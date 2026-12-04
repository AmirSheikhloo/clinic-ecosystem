"""Record a performed appointment as an immutable course session on PG15."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from tests.integration.beta02_support import make_ops_stack
from tests.integration.test_beta02_appointment_lifecycle import _create, _post, _version

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_course_sessions_expose_only_unassigned_real_evidence_and_replay_stably(ops):
    owner = ops.owner()
    client = ops.client
    seed = ops.seed.base
    start = datetime.now(timezone.utc) - timedelta(hours=2)
    appointment = _create(ops, owner, start=start, end=start + timedelta(minutes=30))
    for action in ("check-in", "complete"):
        response = _post(ops, owner, appointment, action, _version(ops, owner, appointment))
        assert response.status_code == 200, response.text

    enroll = client.post("/api/v1/courses/enroll", headers={**owner, "Idempotency-Key": str(uuid4())}, json={
        "patient_id": str(seed.patient_a_id), "service_id": str(seed.service_a_id),
        "planned_sessions": 1, "interval_kind": "FIXED_DAYS", "interval_value": 7,
    })
    assert enroll.status_code == 200, enroll.text
    course_id = enroll.json()["id"]
    url = f"/api/v1/courses/{course_id}/sessions"
    assert client.get(url, headers=ops.unauthorized()).status_code == 403
    read = client.get(url, headers=owner)
    assert read.status_code == 200, read.text
    info = read.json()
    assert info["can_record"] and info["items"] == []
    candidate = next(row for row in info["candidates"] if row["appointment_id"] == appointment)
    body = {"service_record_id": candidate["id"], "idempotency_key": str(uuid4())}
    headers = {**owner, "If-Match": str(info["aggregate_version"])}
    bad = client.post(url + "/complete", headers=headers, json={**body, "appointment_id": str(uuid4())})
    assert bad.status_code == 400, bad.text
    assert bad.json()["error"] == "course_appointment_mismatch"

    completed = client.post(url + "/complete", headers=headers, json=body)
    assert completed.status_code == 200, completed.text
    replay = client.post(url + "/complete", headers=headers, json=body)
    assert replay.status_code == 200, replay.text
    assert replay.json() == {**completed.json(), "replayed": True}
    mismatch = client.post(url + "/complete", headers=headers, json={**body, "service_record_id": str(uuid4())})
    assert mismatch.status_code == 409, mismatch.text

    final = client.get(url, headers=owner).json()
    assert final["candidates"] == [] and not final["can_record"]
    assert final["items"] == [{
        "id": completed.json()["session_id"], "appointment_id": appointment, "session_no": 1,
        "completion_at_utc": candidate["occurred_at_utc"], "status": "COMPLETED",
    }]
