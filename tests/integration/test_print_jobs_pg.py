"""Real PG15 print projection and append-only print-job regressions."""
from uuid import uuid4

import pytest

from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def print_ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_print_projection_and_persistence_do_not_mutate_invoice(print_ops):
    ops = print_ops
    rec = ops.receptionist()
    seed = ops.seed.base

    def checkout():
        response = ops.client.post(
            "/api/v1/finance/desk-checkout",
            headers={**rec, "Idempotency-Key": str(uuid4())},
            json={
                "patient_id": str(seed.patient_a_id),
                "post": True,
                "lines": [{
                    "service_id": str(seed.service_a_id),
                    "charge_without_service_reason": "synthetic print regression",
                }],
            },
        )
        assert response.status_code == 200, response.text
        return response.json()["id"]

    invoice_id = checkout()
    base_url = f"/api/v1/finance/invoices/{invoice_id}"
    before = ops.client.get(base_url, headers=rec)
    assert before.status_code == 200, before.text

    def snapshot():
        response = ops.client.get(f"{base_url}/print-snapshot", headers=rec)
        assert response.status_code == 200, response.text
        return response.json()

    assert snapshot()["course_session_hint"] is None
    for service, expected in (
        (seed.service_no_req_id, None),
        (seed.service_a_id, "جلسات تکمیل‌شده: 0 از 4"),
    ):
        response = ops.client.post(
            "/api/v1/courses/enroll",
            headers={**rec, "Idempotency-Key": str(uuid4())},
            json={
                "patient_id": str(seed.patient_a_id),
                "service_id": str(service),
                "planned_sessions": 4,
                "interval_kind": "FIXED_DAYS",
                "interval_value": 30,
            },
        )
        assert response.status_code == 200, response.text
        assert snapshot()["course_session_hint"] == expected

    snap = snapshot()
    body = {
        "invoice_id": invoice_id,
        "workstation_id": "ws-pg15-regression",
        "width_mm": 80,
        "job_kind": "RECEIPT",
        "rendered_text": "نمونه آزمایشی رسید",
        "snapshot": {
            "invoiceNumber": snap["invoice_number"],
            "patientDisplay": snap["patient_display"],
            "totalPayableIrr": snap["total_payable_irr"],
            "synthetic": True,
        },
        "status": "SPOOLED",
        "adapter_mode": "simulated",
        "hardware_claim": "none",
        "auto_intent_key": f"auto:{invoice_id}",
    }
    url = "/api/v1/finance/print-jobs"
    printed = ops.client.post(url, headers=rec, json=body)
    assert printed.status_code == 200, printed.text
    original = printed.json()
    assert original["finance_mutated"] is False
    assert original["hardware_claim"] == "none"
    duplicate = ops.client.post(url, headers=rec, json=body)
    assert duplicate.status_code == 409, duplicate.text
    assert duplicate.json()["error"] == "auto_print_duplicate"
    copy_body = {
        **body, "job_kind": "REPRINT", "parent_job_id": original["id"],
        "auto_intent_key": None,
    }
    copied = ops.client.post(url, headers=rec, json=copy_body)
    assert copied.status_code == 200, copied.text
    assert copied.json()["id"] != original["id"]
    assert copied.json()["finance_mutated"] is False

    wrong_invoice = ops.client.post(
        url, headers=rec, json={**copy_body, "invoice_id": checkout()},
    )
    assert 400 <= wrong_invoice.status_code < 500, wrong_invoice.text
    assert wrong_invoice.json()["error"] == "print_parent_invalid"
    false_claim = ops.client.post(
        url, headers=rec, json={**copy_body, "hardware_claim": "browser_dialog"},
    )
    assert 400 <= false_claim.status_code < 500, false_claim.text
    assert false_claim.json()["error"] == "false_hardware_claim"

    denied = ops.unauthorized()
    for endpoint in (f"{base_url}/print-snapshot", f"{base_url}/print-jobs"):
        assert ops.client.get(endpoint, headers=denied).status_code == 403
    assert ops.client.post(url, headers=denied, json=copy_body).status_code == 403

    history = ops.client.get(f"{base_url}/print-jobs", headers=rec)
    assert history.status_code == 200, history.text
    jobs = {row["id"]: row for row in history.json()["items"]}
    assert set(jobs) == {original["id"], copied.json()["id"]}
    assert jobs[copied.json()["id"]]["parent_job_id"] == original["id"]
    assert all(row["hardware_claim"] == "none" for row in jobs.values())
    after = ops.client.get(base_url, headers=rec)
    assert after.status_code == 200, after.text
    assert after.json() == before.json()
