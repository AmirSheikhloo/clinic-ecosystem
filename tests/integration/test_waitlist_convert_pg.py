from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration


def test_waitlist_conversion_replays_and_rolls_back_rejections(plane_topology):
    generator = make_ops_stack(plane_topology, disposable_ops=True)
    ops = next(generator)
    try:
        owner = ops.owner()
        seed = ops.seed.base
        start = datetime.now(timezone.utc) + timedelta(days=2)
        end = start + timedelta(minutes=30)
        patient, service = str(seed.patient_a_id), str(seed.service_a_id)
        entry = ops.client.post("/api/v1/waitlist/entries", headers=owner, json={
            "patient_id":patient,"service_id":service,
            "preferred_start_utc":(start+timedelta(days=1)).isoformat(),
            "preferred_end_utc":(end+timedelta(days=1)).isoformat()})
        assert entry.status_code == 200,entry.text
        body = {"beneficiary_patient_id":patient,"service_id":service,"resource_ids":[str(seed.resource_a_id)],
                "start_at_utc":start.isoformat(),"end_at_utc":end.isoformat(),"waitlist_entry_id":entry.json()["id"]}
        def book(key, data):
            return ops.client.post("/api/v1/appointments", headers={**owner,"Idempotency-Key":key}, json=data)
        key = str(uuid4())
        blocked = book(key, body)
        assert blocked.status_code == 409,blocked.text
        assert blocked.json()["error"] == "waitlist_preferred_window"
        body["acknowledge_preferred_window"] = True
        made = book(key,body)
        assert made.status_code == 200,made.text
        replay = book(key,body)
        assert replay.json()["appointment_id"] == made.json()["appointment_id"] and replay.json()["replayed"]
        duplicate = book(str(uuid4()),{**body,"start_at_utc":(start+timedelta(hours=1)).isoformat(),
                                      "end_at_utc":(end+timedelta(hours=1)).isoformat()})
        assert duplicate.status_code == 409 and duplicate.json()["error"] == "waitlist_conflict"
        entries = ops.client.get("/api/v1/waitlist/entries?status=CONVERTED",headers=owner).json()["items"]
        assert entry.json()["id"] in {row["id"] for row in entries}
    finally:
        generator.close()
