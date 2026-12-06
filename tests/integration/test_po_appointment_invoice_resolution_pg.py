"""PostgreSQL 15 evidence for scoped, idempotent appointment invoice recovery."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Barrier
from uuid import uuid4

import asyncpg
import pytest

from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration
FINANCE = "/api/v1/finance"


@pytest.fixture(scope="module")
def ops(isolated_plane_topology):
    yield from make_ops_stack(isolated_plane_topology, disposable_ops=True)


def test_concurrent_draft_creation_keeps_one_invoice_and_valid_receipt(ops):
    seed = ops.seed.base
    appointment = uuid4()
    completed = uuid4()
    cancelled = uuid4()

    async def seed_visits():
        now = datetime.now(timezone.utc)
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("SELECT set_config('app.current_tenant_id', $1, false)", str(seed.tenant_a_id))
            for appointment_id, status, start in (
                (appointment, "CONFIRMED", now + timedelta(days=7)),
                (completed, "CONFIRMED", now - timedelta(days=7)),
                (cancelled, "CANCELLED", now + timedelta(days=7)),
            ):
                await conn.execute("""
                    INSERT INTO appointments (
                        id, tenant_id, beneficiary_patient_id, service_id, status,
                        scheduled_start_at_utc, scheduled_end_at_utc, booking_channel,
                        capacity_pool, aggregate_version, created_at_utc, updated_at_utc
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,'MANUAL_STAFF','MANUAL',1,$8,$8)
                """, appointment_id, seed.tenant_a_id, seed.patient_a_id,
                    seed.service_a_id, status, start, start + timedelta(minutes=30), now)
        finally:
            await conn.close()

    asyncio.run(seed_visits())
    headers = ops.owner()
    client = ops.client
    patient = str(seed.patient_a_id)

    def quote(appointment_id, auth):
        return client.get(f"{FINANCE}/appointments/{appointment_id}/draft-quote",
                          params={"patient_id": patient}, headers=auth)

    historical_quote = quote(completed, headers).json()
    assert historical_quote["state"] == "HISTORICAL_PRICE_REQUIRED"
    assert historical_quote["evidence_review"]["service_id"] == str(seed.service_a_id)
    assert quote(cancelled, headers).json() == {"state": "CANCELLED"}
    assert quote(appointment, ops.unauthorized()).status_code == 403
    available = quote(appointment, headers).json()
    assert available["state"] == "AVAILABLE"
    price = available["price_irr"]
    path = f"{FINANCE}/appointments/{appointment}/draft"
    wrong_price = client.post(path, headers={**headers, "Idempotency-Key": str(uuid4())},
                              json={"patient_id": patient, "expected_price_irr": price + 10})
    assert wrong_price.status_code == 409
    assert wrong_price.json()["error"] == "price_mismatch"
    agreement_path = f"{FINANCE}/appointments/{appointment}/agree-tariff"
    agreement_headers = {**headers, "Idempotency-Key": str(uuid4())}
    agreement_body = {"patient_id": patient, "expected_price_irr": price}
    agreement = client.post(agreement_path, headers=agreement_headers, json=agreement_body)
    assert agreement.status_code == 200, agreement.text
    assert agreement.json()["agreed_amount_irr"] == price
    assert client.post(agreement_path, headers=agreement_headers, json=agreement_body).json()["replayed"] is True

    async def update_tariff():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("UPDATE services SET default_price_irr=850000 WHERE tenant_id=$1 AND id=$2",
                               seed.tenant_a_id, seed.service_a_id)
        finally:
            await conn.close()

    asyncio.run(update_tariff())
    assert price != 850_000
    assert quote(appointment, headers).json() == {
        "price_irr": price, "state": "AVAILABLE", "price_source": "AGREEMENT", "service_id": str(seed.service_a_id),
    }

    barrier = Barrier(2)

    def create(key):
        barrier.wait(timeout=10)
        return client.post(path, headers={**headers, "Idempotency-Key": key},
                           json={"patient_id": patient, "expected_price_irr": price})

    keys = [str(uuid4()), str(uuid4())]
    with ThreadPoolExecutor(2) as executor:
        results = list(executor.map(create, keys))
    assert sorted(result.status_code for result in results) == [200, 409]
    response = next(result for result in results if result.status_code == 200)
    invoice = response.json()["id"]
    winner = keys[results.index(response)]
    replay = client.post(path, headers={**headers, "Idempotency-Key": winner},
                         json={"patient_id": patient, "expected_price_irr": price})
    assert replay.json()["id"] == invoice
    assert replay.json()["replayed"] is True
    listing = client.get(f"{FINANCE}/invoices", params={"appointment_id": str(appointment)}, headers=headers)
    assert [(row["id"], row["status"]) for row in listing.json()["items"]] == [(invoice, "DRAFT")]
    assert quote(appointment, headers).json() == {"state": "REFER_TO_FINANCE"}

    post_path = f"{FINANCE}/invoices/{invoice}/post"
    assert client.post(post_path, json={"expected_version": 1}, headers=ops.unauthorized()).status_code == 403
    assert client.post(post_path, json={"expected_version": 1}, headers=headers).status_code == 200
    info = f"{FINANCE}/invoices/{invoice}"
    selected = {"appointment_actions_for": str(appointment)}
    response = client.get(info, params=selected, headers=headers)
    assert response.status_code == 200, response.text
    posted = response.json()
    assert posted["appointment_actions"] == {
        "quick_receipt": False, "manual_card_receipt": False,
        "refund_line_ids": [], "shift_closed": True,
    }
    assert client.get(info, params=selected, headers=ops.unauthorized()).status_code == 403
    other = client.get(info, params={"appointment_actions_for": str(completed)}, headers=headers).json()
    assert "appointment_actions" not in other
    assert posted["outstanding"] == price
    line = posted["lines"][0]
    assert line["appointment_id"] == str(appointment) and line["unit_price_irr"] == price
    payment_body = {
        "invoice_id": invoice, "payment_method": "MANUAL_CARD_TRANSFER", "amount_irr": price,
        "allocations": [{"invoice_line_id": line["id"], "amount_irr": price}],
    }
    closed_cashier = client.post(f"{FINANCE}/receipts", headers={**headers, "Idempotency-Key": str(uuid4())},
                                 json=payment_body)
    assert closed_cashier.status_code == 409
    assert closed_cashier.json()["error"] == "cashier_shift_required"
    shift = client.post(f"{FINANCE}/shifts", headers={**headers, "Idempotency-Key": str(uuid4())},
                        json={"label": "صندوق آزمایشی", "opening_cash_irr": 0, "department_id": posted["department_id"]})
    assert shift.status_code == 200, shift.text
    payment = client.post(f"{FINANCE}/receipts", headers={**headers, "Idempotency-Key": str(uuid4())},
                          json=payment_body)
    assert payment.status_code == 200, payment.text
    paid = client.get(f"{FINANCE}/invoices/{invoice}", headers=headers).json()
    assert paid["financial_status"] == "PAID" and paid["outstanding"] == 0

    eligible = client.get(info, params=selected, headers=headers).json()["appointment_actions"]
    assert eligible["quick_receipt"] and eligible["manual_card_receipt"]
    assert eligible["refund_line_ids"] == [line["id"]]
    assert paid["allocations"][0]["refundable_irr"] == price
    stale_quick = client.post(f"/api/v1/dashboard/appointments/{appointment}/finance-quick",
        headers={**headers, "Idempotency-Key": str(uuid4())}, json={"patient_id": patient, "action": "CASH"})
    assert stale_quick.status_code == 409
    assert stale_quick.json()["error"] == "use_finance_detail"

    evidence_path = f"{FINANCE}/appointments/{completed}/evidence-draft"
    evidence = {
        "patient_id": patient, "service_id": str(seed.service_a_id), "source_kind": "SIGNED_QUOTE",
        "source_reference": "پیشنهاد قیمت بایگانی 104",
        "source_sha256": "a" * 64,
        "agreed_date_tehran": historical_quote["evidence_review"]["latest_agreement_date"],
        "agreed_amount_irr": 750_000,
        "reason": "سند امضاشده مبلغ توافق قبلی را نشان می‌دهد",
        "verified_document": True,
    }
    assert price != evidence["agreed_amount_irr"]

    def record_evidence(body, auth=headers, key=None):
        return client.post(evidence_path, json=body, headers={**auth, "Idempotency-Key": key or str(uuid4())})

    assert record_evidence(evidence, ops.unauthorized()).status_code == 403
    assert record_evidence({**evidence, "source_sha256": ""}).status_code == 422
    assert record_evidence({**evidence, "verified_document": False}).status_code == 422
    assert record_evidence({**evidence, "service_id": str(uuid4())}).status_code == 404
    delayed = record_evidence({**evidence, "agreed_date_tehran": "2099-01-01"})
    assert delayed.status_code == 400
    assert delayed.json()["error"] == "historical_evidence_invalid"

    historical_barrier = Barrier(2)

    def reconstruct(key):
        historical_barrier.wait(timeout=10)
        return record_evidence(evidence, key=key)

    evidence_keys = [str(uuid4()), str(uuid4())]
    with ThreadPoolExecutor(2) as executor:
        reconstructions = list(executor.map(reconstruct, evidence_keys))
    assert sorted(response.status_code for response in reconstructions) == [200, 409], [r.text for r in reconstructions]
    winner_index = next(i for i, response in enumerate(reconstructions) if response.status_code == 200)
    historical_id = reconstructions[winner_index].json()["id"]
    replay = record_evidence(evidence, key=evidence_keys[winner_index])
    assert replay.json() == {"id": historical_id, "status": "DRAFT", "agreed_amount_irr": 750_000, "replayed": True}
    response = client.post(f"{FINANCE}/invoices/{historical_id}/post", json={"expected_version": 1}, headers=headers)
    assert response.status_code == 200, response.text
    historical = client.get(f"{FINANCE}/invoices/{historical_id}", headers=headers).json()
    assert historical["outstanding"] == 750_000 and historical["allocations"] == []
    assert historical["lines"][0]["appointment_id"] == str(completed)
    assert historical["historical_evidence"]["source_sha256"] == evidence["source_sha256"]
    assert historical["historical_evidence"]["agreed_amount_irr"] == 750_000
