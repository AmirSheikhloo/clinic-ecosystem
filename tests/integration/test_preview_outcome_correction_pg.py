"""Verify direct outcome correction with real disposable PG15 arrival/service facts."""
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest

from tests.integration.beta02_support import make_ops_stack
from tests.integration.test_beta02_appointment_lifecycle import _create, _correct, _post, _version

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def preview_ops(plane_topology):
    # The legacy ops fixture only installs official migrations. Explicitly install
    # the proposed schema here; never weaken the application evidence requirement.
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_direct_terminal_corrections_preserve_actual_service_facts(preview_ops):
    ops = preview_ops
    rec = ops.receptionist()
    start = datetime.now(timezone.utc) - timedelta(hours=2)
    appt = _create(ops, rec, start=start, end=start + timedelta(minutes=30))
    assert _post(ops, rec, appt, "no-show", _version(ops, rec, appt)).status_code == 200
    version = _version(ops, rec, appt)
    key = str(uuid4())
    completed = _correct(ops, rec, appt, version, key=key, target_status="COMPLETED")
    assert completed.status_code == 200, completed.text
    assert completed.json()["status"] == "COMPLETED"
    replay = _correct(ops, rec, appt, version, key=key, target_status="COMPLETED")
    assert replay.status_code == 200, replay.text
    assert replay.json()["aggregate_version"] == completed.json()["aggregate_version"]
    original = ops.admin_query(
        "SELECT id, occurred_at_utc FROM service_records WHERE appointment_id=$1 AND record_kind='PERFORMED'",
        UUID(appt),
    )
    assert len(original) == 1
    arrivals = ops.admin_query(
        "SELECT id FROM appointment_arrival_facts WHERE appointment_id=$1", UUID(appt)
    )
    assert len(arrivals) == 1
    for target in ("CANCELLED", "NO_SHOW", "COMPLETED"):
        corrected = _correct(ops, rec, appt, _version(ops, rec, appt), target_status=target)
        assert corrected.status_code == 200, corrected.text
        assert corrected.json()["status"] == target
        detail = ops.client.get(f"/api/v1/appointments/{appt}", headers=rec).json()
        assert {a["allocation_status"] for a in detail["allocations"]} == {target}
    after = ops.admin_query(
        "SELECT id, occurred_at_utc FROM service_records WHERE appointment_id=$1 AND record_kind='PERFORMED'",
        UUID(appt),
    )
    assert [dict(row) for row in after] == [dict(row) for row in original]
    assert len(ops.admin_query("SELECT id FROM appointment_arrival_facts WHERE appointment_id=$1", UUID(appt))) == 1
    rejected = _correct(ops, rec, appt, _version(ops, rec, appt), target_status="CONFIRMED")
    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"] == "correction_waiting_past"
