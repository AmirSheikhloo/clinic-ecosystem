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
    impact = ops.client.get(f"/api/v1/appointments/{appt}/correction-impact", headers=rec,
                            params={"target_status": "COMPLETED"})
    assert impact.status_code == 200, impact.text
    assert impact.json()["aggregate_version"] == version
    assert impact.json()["records_service"] is True
    assert impact.json()["blocker"] is None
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


def test_posted_service_charge_requires_review_before_changing_outcome(preview_ops):
    ops = preview_ops
    owner, rec = ops.owner(), ops.receptionist()
    start = datetime.now(timezone.utc) - timedelta(hours=4)
    appt = _create(ops, rec, start=start, end=start + timedelta(minutes=30))
    assert _post(ops, rec, appt, "check-in", _version(ops, rec, appt)).status_code == 200
    assert _post(ops, rec, appt, "complete", _version(ops, rec, appt)).status_code == 200
    version = _version(ops, rec, appt)
    charge = ops.client.post("/api/v1/finance/desk-checkout",
        headers={**owner, "Idempotency-Key": str(uuid4())}, json={
            "patient_id": str(ops.seed.base.patient_a_id),
            "lines": [{"appointment_id": appt, "service_id": str(ops.seed.base.service_a_id)}],
            "post": True,
        })
    assert charge.status_code == 200, charge.text
    assert charge.json()["status"] == "POSTED"
    url = f"/api/v1/appointments/{appt}/correction-impact"
    params = {"target_status": "CANCELLED"}
    assert ops.client.get(url, headers=ops.unauthorized(), params=params).status_code == 403
    result = ops.client.get(url, headers=owner, params=params)
    assert result.status_code == 200, result.text
    assert result.json()["facts"]["performed"] and result.json()["facts"]["invoice"]
    assert result.json()["blocker"] == "correction_linked_facts_require_review"
    rejected = _correct(ops, rec, appt, version, target_status="CANCELLED")
    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"] == result.json()["blocker"]
    assert _version(ops, rec, appt) == version
    rows = ops.admin_query("SELECT status FROM invoice_documents WHERE id=$1", UUID(charge.json()["id"]))
    assert rows[0]["status"] == "POSTED"
    assert len(ops.admin_query("SELECT id FROM service_records WHERE appointment_id=$1", UUID(appt))) == 1
