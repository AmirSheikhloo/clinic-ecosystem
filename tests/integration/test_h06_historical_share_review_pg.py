"""Protect unresolved historical shares and compensate only reviewed ledger sources."""

import hashlib
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest

from tests.integration.test_round3_share_realization_pg import FINANCE, SHARES, clinic, ops

pytestmark = pytest.mark.integration


def test_historical_review_requires_original_scope_evidence_and_charge_link(ops, clinic):
    resource, staff = clinic
    owner, client, seed = ops.owner(), ops.client, ops.seed.base
    patient, service = str(seed.patient_a_id), str(seed.service_no_req_id)

    def post(path, body=None, *, version=None, expected=200, account=None, key=None):
        headers = {**(account or owner), "Idempotency-Key": key or str(uuid4())}
        if version is not None:
            headers["If-Match"] = str(version)
        result = client.post(path, headers=headers, json=body)
        assert result.status_code == expected, result.text
        return result.json()

    def get(path, **params):
        result = client.get(path, headers=owner, params=params)
        assert result.status_code == 200, result.text
        return result.json()

    now = datetime.now(timezone.utc)
    slot = now + timedelta(days=46)
    appointment = post("/api/v1/appointments", {
        "beneficiary_patient_id": patient, "service_id": service, "resource_ids": [resource],
        "start_at_utc": slot.isoformat(), "end_at_utc": (slot + timedelta(minutes=30)).isoformat(),
    })["appointment_id"]
    appointment_url = f"/api/v1/appointments/{appointment}"
    invoice_id = post(FINANCE + "/invoices/draft", {"patient_id": patient, "lines": [{
        "line_kind": "SERVICE", "description": "Synthetic documented historical review", "code": "H06-LEGACY",
        "service_id": service, "appointment_id": appointment, "unit_price_irr": 500_000,
    }]})["id"]
    invoice = f"{FINANCE}/invoices/{invoice_id}"
    line = UUID(get(invoice)["lines"][0]["id"])
    original = uuid4()
    ops.admin_query("""
        INSERT INTO revenue_share_allocations (
            id,tenant_id,invoice_id,invoice_line_id,beneficiary_kind,staff_profile_id,
            basis_irr,rule_kind,rule_value,amount_irr,policy_version,created_at_utc
        ) VALUES ($1,$2,$3,$4,'DOCTOR',$5,500000,'FIXED_IRR',90000,90000,'synthetic-history-v1',now())
        RETURNING id
    """, original, seed.tenant_a_id, UUID(invoice_id), line, UUID(staff))
    post(invoice + "/post", {"expected_version": 1})
    post(appointment_url + "/complete", version=get(appointment_url)["aggregate_version"])
    review = appointment_url + "/exceptional-review"
    query = {"assessment": "ERRONEOUS", "target_status": "CANCELLED"}
    plan = get(review, **query)
    share = plan["facts"]["historical_share"][0]
    assert share["net"] == 90_000 and share["evidence_eligible"]
    assert set(plan["pending_effects"]) == {"FINANCE", "SHARE"}
    payload = {
        **query, "plan_token": plan["plan_token"], "expected_version": plan["appointment"]["aggregate_version"],
        "reason": "ثبت انجام در بازبینی آزمایشی اصلاح شد", "evidence_reference": "مدرک عملیاتی آزمایشی",
        "confirm_financial_release": True,
    }
    before = get(invoice)
    pending = post(review, payload)
    assert pending["state"] == "AWAITING_EFFECTS" and pending["pending_effects"] == ["SHARE"]
    assert get(invoice) == before and get(appointment_url)["status"] == "COMPLETED"

    source = {"original_share_ids": [str(original)], "archive_reference": "بایگانی آزمایشی سهم ۸",
              "document_sha256": hashlib.sha256(b"synthetic verified historical ledger fixture").hexdigest(),
              "verified_original": True}
    plan = get(review, **query)
    payload.update(plan_token=plan["plan_token"], resume_review_id=pending["id"])
    post(review, {**payload, "historical_share_evidence": {**source, "original_share_ids": [str(uuid4())]}}, expected=400)
    post(review, {**payload, "historical_share_evidence": source}, account=ops.unauthorized(), expected=403)
    key = str(uuid4())
    applied = post(review, {**payload, "historical_share_evidence": source}, key=key)
    assert applied["state"] == "APPLIED"
    assert post(review, {**payload, "historical_share_evidence": source}, key=key)["replayed"]

    latest = get(invoice)
    assert latest["outstanding"] == 0 and latest["refunds"] == latest["allocations"] == []
    assert len(latest["adjustments"]) == 1
    assert latest["adjustments"][0]["patient_delta_irr"] == -500_000
    assert get(appointment_url)["status"] == "CANCELLED"
    adjustment = ops.admin_query("""
        SELECT a.delta_irr,a.correlation_id,a.financial_adjustment_id
        FROM revenue_share_adjustments a WHERE a.original_share_id=$1
    """, original)
    assert [tuple(row) for row in adjustment] == [
        (-90_000, UUID(applied["id"]), UUID(latest["adjustments"][0]["id"])),
    ]
    assert ops.admin_query("SELECT amount_irr FROM revenue_share_allocations WHERE id=$1", original)[0]["amount_irr"] == 90_000
    reported = get(SHARES + "/recorded", start_at_utc=(now - timedelta(days=1)).isoformat(),
                   end_at_utc=(now + timedelta(days=1)).isoformat(), staff_id=staff)
    assert reported["range_net_irr"] == "0"
