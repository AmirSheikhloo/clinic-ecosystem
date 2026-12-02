"""PostgreSQL 15 coverage for weekly hours, dated exceptions and atomic bookings."""

from datetime import datetime, time, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration
HOURS = "/api/v1/ops/working-hours"


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_weekly_working_hours_and_exceptions_govern_committed_bookings(ops):
    client, owner = ops.client, ops.owner()
    seed = ops.seed.base
    day = datetime.now(ZoneInfo("Asia/Tehran")).date() + timedelta(days=2)
    day_start = datetime.combine(day, time(), ZoneInfo("Asia/Tehran"))
    created = client.post("/api/v1/ops/departments", headers=owner,
        json={"department_code": "HOURS", "department_name": "Synthetic hours"})
    assert created.status_code == 200, created.text
    department = created.json()["id"]
    linked = client.put(f"/api/v1/ops/departments/{department}/links", headers=owner,
        json={"kind": "service", "target_id": str(seed.service_a_id), "is_active": True})
    assert linked.status_code == 200, linked.text

    def line(hour, *, key):
        start = day_start + timedelta(hours=hour)
        return {"client_line_id": key, "service_id": str(seed.service_a_id), "department_id": department,
                "resource_ids": [str(seed.resource_a_id)], "start_at_utc": start.isoformat(),
                "end_at_utc": (start + timedelta(minutes=30)).isoformat()}

    def book(hour):
        return client.post("/api/v1/appointments", headers={**owner,"Idempotency-Key":str(uuid4())},
                           json={"beneficiary_patient_id": str(seed.patient_a_id), **line(hour, key="single")})

    existing = book(12)
    assert existing.status_code == 200, existing.text
    existing_id = existing.json()["appointment_id"]
    weekday = str(day.weekday())
    weekly = {weekday: [{"start":"08:00","end":"11:00"},{"start":"13:00","end":"18:00"}]}
    settings = {"weekly": weekly, "expected_version": 0}
    assert client.put(HOURS, headers=ops.receptionist(), json=settings).status_code == 403
    collision = client.put(HOURS, headers=owner, json={**settings,"weekly":{weekday:[
        {"start":"08:00","end":"12:00"},{"start":"11:00","end":"13:00"}]}})
    assert collision.status_code == 400, collision.text
    saved = client.put(HOURS, headers=owner, json=settings)
    assert saved.status_code == 200, saved.text
    assert client.put(HOURS, headers=owner, json=settings).status_code == 412
    actual = client.get(HOURS+"/affected", headers=owner)
    assert actual.status_code == 200, actual.text
    assert [row["id"] for row in actual.json()["items"]] == [existing_id]
    unchanged = client.get(f"/api/v1/appointments/{existing_id}", headers=owner)
    assert unchanged.json()["status"] == "CONFIRMED"

    reschedule = client.post(f"/api/v1/appointments/{existing_id}/reschedule", headers={**owner,
        "If-Match":str(unchanged.json()["aggregate_version"]),"Idempotency-Key":str(uuid4())},
        json={k:v for k,v in line(11,key="reschedule").items() if k.endswith("_at_utc")})
    assert reschedule.status_code == 409 and reschedule.json()["error"] == "working_hours_closed", reschedule.text
    assert book(11).json()["error"] == "working_hours_closed"
    department_schedule = {"department_id": department, "weekly": None,
                           "exceptions": {day.isoformat(): [{"start":"10:00","end":"16:00"}]}, "expected_version":0}
    assert client.put(HOURS, headers=owner, json=department_schedule).status_code == 200
    assert book(9).json()["error"] == "working_hours_closed"
    assert book(14).status_code == 200

    count = lambda: ops.admin_query("SELECT count(*) FROM appointments WHERE tenant_id=$1", seed.tenant_a_id)[0]["count"]
    before = count()
    rejected = client.post("/api/v1/appointments/group", headers={**owner,"Idempotency-Key":str(uuid4())},
        json={"beneficiary_patient_id": str(seed.patient_a_id), "lines":[line(10,key="allowed"),line(17,key="closed")]})
    assert rejected.status_code == 409 and rejected.json()["error"] == "working_hours_closed", rejected.text
    assert count() == before
    original_scope = client.get(HOURS, headers=owner).json()["schedules"]
    assert any(row["department_id"] == department and row["exceptions"] == department_schedule["exceptions"] for row in original_scope)
    practitioner_schedule = {"practitioner_resource_id": str(seed.resource_a2_id), "weekly": None,
        "exceptions": {day.isoformat(): []}, "expected_version": 0}
    assert client.put(HOURS, headers=owner, json=practitioner_schedule).status_code == 200
    practitioner_line = {**line(15, key="practitioner"), "department_id": None,
        "service_id": str(seed.service_no_req_id), "resource_ids": [str(seed.resource_a2_id)]}
    practitioner = client.post("/api/v1/appointments", headers={**owner,"Idempotency-Key":str(uuid4())},
        json={"beneficiary_patient_id":str(seed.patient_a_id), **practitioner_line})
    assert practitioner.status_code == 409, practitioner.text
    assert practitioner.json()["error"] == "working_hours_closed"
    assert practitioner.json()["scopes"] == ["practitioner"]
