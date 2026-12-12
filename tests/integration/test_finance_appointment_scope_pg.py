"""PG15: appointment-scoped finance allocate/refund contracts."""

from __future__ import annotations

import asyncio
import os
from datetime import datetime, timedelta, timezone
from urllib.parse import quote_plus
from uuid import UUID

import asyncpg
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from clinic_ecosystem.infrastructure.ops_schema import apply_ops_schema
from clinic_ecosystem.infrastructure.persistence.finance_ops import SqlFinanceOps
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7
from tests.integration.alembic_runner import upgrade_tenant_plane_async
from tests.integration.beta02_seed import seed_beta02_operations
from tests.integration.docker_probe import DOCKER_AVAILABLE, SKIP_REASON

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_quick_refund_and_balance_are_appointment_line_scoped(plane_topology) -> None:
    if not DOCKER_AVAILABLE:
        pytest.skip(SKIP_REASON)

    os.environ.setdefault("CLINIC_OPS_SCHEMA_MODE", "disposable")
    await upgrade_tenant_plane_async(plane_topology.cloud_tenant.sqlalchemy_async_url())
    conn = await asyncpg.connect(plane_topology.cloud_tenant.asyncpg_dsn())
    try:
        await conn.execute("SET ROLE db_migrator")
        await apply_ops_schema(conn, explicit=True)
        seed = await seed_beta02_operations(conn)
    finally:
        await conn.close()

    tenant_id: UUID = seed.base.tenant_a_id
    patient_id: UUID = seed.base.patient_a_id
    user_id: UUID = seed.owner_account_id
    service_id: UUID = seed.base.service_a_id
    now = datetime.now(timezone.utc)
    appt_a = new_uuid7()
    appt_b = new_uuid7()
    appt_cancelled_empty = new_uuid7()

    dept_id = new_uuid7()
    shift_id = new_uuid7()
    # Insert appointments + department/shift so CASH receipts satisfy ledger checks.
    conn = await asyncpg.connect(plane_topology.cloud_tenant.asyncpg_dsn())
    try:
        await conn.execute("SET ROLE db_migrator")
        await conn.execute(
            "SELECT set_config('app.current_tenant_id', $1, false)", str(tenant_id)
        )
        await conn.execute(
            """
            INSERT INTO departments (
              id, tenant_id, department_code, department_name, is_active,
              aggregate_version, created_at_utc, updated_at_utc
            ) VALUES ($1,$2,'GEN','General',TRUE,1,$3,$3)
            """,
            dept_id,
            tenant_id,
            now,
        )
        await conn.execute(
            """
            INSERT INTO cashier_shifts (
              id, tenant_id, department_id, shift_label, opened_by_user_id,
              opened_at_utc, opening_cash_irr
            ) VALUES ($1,$2,$3,'Morning',$4,$5,0)
            """,
            shift_id,
            tenant_id,
            dept_id,
            user_id,
            now,
        )
        await conn.execute("""
            INSERT INTO clinic_payment_instruments
                (id,tenant_id,instrument_kind,instrument_label,external_reference,is_active,created_at_utc)
            VALUES ($1,$2,'POS_TERMINAL','کارت‌خوان آزمایشی','synthetic-appointment-pos',TRUE,$3)
        """, new_uuid7(), tenant_id, now)
        for appt_id, offset_min in ((appt_a, 60), (appt_b, 120), (appt_cancelled_empty, 180)):
            start = now + timedelta(minutes=offset_min)
            end = start + timedelta(minutes=30)
            await conn.execute(
                """
                INSERT INTO appointments (
                  id, tenant_id, beneficiary_patient_id, service_id, status,
                  scheduled_start_at_utc, scheduled_end_at_utc, booking_channel,
                  capacity_pool, aggregate_version, created_at_utc, updated_at_utc
                ) VALUES (
                  $1, $2, $3, $4, $8,
                  $5, $6, 'MANUAL_STAFF',
                  'MANUAL', 1, $7, $7
                )
                ON CONFLICT DO NOTHING
                """,
                appt_id,
                tenant_id,
                patient_id,
                service_id,
                start,
                end,
                now,
                "CANCELLED" if appt_id == appt_cancelled_empty else "CONFIRMED",
            )
    finally:
        await conn.close()

    pwd = plane_topology.passwords["tp_app_login"]
    ep = plane_topology.cloud_tenant
    url = (
        f"postgresql+asyncpg://{quote_plus('tp_app_login')}:{quote_plus(pwd)}"
        f"@{ep.host}:{ep.port}/tenant_app"
    )
    engine = create_async_engine(url, pool_size=4)
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async with factory() as session:
        finance = SqlFinanceOps(session)
        assert await finance.schema_ready()
        await session.execute(
            text("SELECT set_config('app.current_tenant_id', :t, true)"),
            {"t": str(tenant_id)},
        )
        assert await finance.no_payment_evidence_ready()
        assert await finance.appointment_no_document_statuses(
            tenant_id=tenant_id,
            appointment_ids=[appt_a, appt_b, appt_cancelled_empty, new_uuid7()],
        ) == {appt_a: "NO_INVOICE", appt_b: "NO_INVOICE", appt_cancelled_empty: "NO_PAYMENT"}
        invoice_id = await finance.create_draft_invoice(
            tenant_id=tenant_id,
            patient_id=patient_id,
            department_id=dept_id,
            reception_group_id=None,
            lines=[
                {
                    "line_kind": "SERVICE",
                    "description": "خدمت الف",
                    "code": "SVC-A",
                    "unit_price_irr": 380_000,
                    "appointment_id": appt_a,
                    "service_id": service_id,
                },
                {
                    "line_kind": "SERVICE",
                    "description": "خدمت ب",
                    "code": "SVC-B",
                    "unit_price_irr": 250_000,
                    "appointment_id": appt_b,
                    "service_id": service_id,
                },
            ],
            now=now,
        )
        for appointment_id, expected in ((appt_a, [invoice_id]), (new_uuid7(), [])):
            rows = await finance.list_invoices(
                tenant_id=tenant_id, patient_id=patient_id, appointment_id=appointment_id,
                status=None, limit=10, offset=0,
            )
            assert [row["id"] for row in rows] == expected
        assert (await finance.appointment_balance(tenant_id=tenant_id, appointment_id=appt_a))["draft_only"] is True
        assert await finance.appointment_no_document_statuses(
            tenant_id=tenant_id, appointment_ids=[appt_a, appt_b],
        ) == {appt_a: "UNKNOWN", appt_b: "UNKNOWN"}
        await finance.post_invoice(
            tenant_id=tenant_id, invoice_id=invoice_id, user_id=user_id, now=now
        )
        lines = await finance.list_lines(tenant_id=tenant_id, invoice_id=invoice_id)
        line_a = next(ln for ln in lines if ln["appointment_id"] == appt_a)
        await finance.record_cash_or_pos_receipt(
            tenant_id=tenant_id,
            patient_id=patient_id,
            amount_irr=380_000,
            payment_method="POS",
            department_id=dept_id,
            shift_id=shift_id,
            user_id=user_id,
            invoice_id=invoice_id,
            allocations=[{"invoice_line_id": line_a["id"], "amount_irr": 380_000}],
            now=now,
        )
        await session.commit()

    async with factory() as session:
        finance = SqlFinanceOps(session)
        await session.execute(
            text("SELECT set_config('app.current_tenant_id', :t, true)"),
            {"t": str(tenant_id)},
        )
        bal_a = await finance.appointment_balance(
            tenant_id=tenant_id, appointment_id=appt_a
        )
        bal_b = await finance.appointment_balance(
            tenant_id=tenant_id, appointment_id=appt_b
        )
        assert bal_a is not None and bal_a["financial_status"] == "PAID"
        assert bal_a["outstanding"] == 0
        assert bal_b is not None and bal_b["financial_status"] == "UNPAID"
        assert bal_b["outstanding"] == 250_000

        with pytest.raises(Exception) as exc:
            await finance.quick_refund_for_appointment(
                tenant_id=tenant_id,
                appointment_id=appt_b,
                patient_id=patient_id,
                user_id=user_id,
                reason_code="PATIENT_REQUEST",
                note=None,
                now=now,
            )
        assert "receipt_not_found" in str(exc.value) or "رسید" in str(exc.value)
        await session.rollback()
        await session.execute(
            text("SELECT set_config('app.current_tenant_id', :t, true)"),
            {"t": str(tenant_id)},
        )

        await finance.quick_refund_for_appointment(
            tenant_id=tenant_id, appointment_id=appt_a, patient_id=patient_id,
            user_id=user_id, reason_code="PATIENT_REQUEST", note=None, now=now,
            amount_irr=100_000,
        )
        partial = await finance.appointment_balance(tenant_id=tenant_id, appointment_id=appt_a)
        assert partial is not None
        assert partial["financial_status"] == "PARTIAL_REFUND"
        assert partial["received_attributed_total"] == 380_000
        assert partial["refunded_total"] == 100_000
        assert partial["received_attributed_total"] - partial["refunded_total"] == 280_000
        assert partial["allocated_total"] == 280_000
        assert partial["pending_refund_irr"] == 0
        assert partial["payment_method"] == "POS"
        assert partial["outstanding"] == 100_000
        partial_lines = await finance.appointment_line_outstandings(
            tenant_id=tenant_id, appointment_id=appt_a,
        )
        assert sum(line["outstanding"] for line in partial_lines) == 100_000

        refunded = await finance.quick_refund_for_appointment(
            tenant_id=tenant_id,
            appointment_id=appt_a,
            patient_id=patient_id,
            user_id=user_id,
            reason_code="PATIENT_REQUEST",
            note=None,
            now=now,
        )
        assert int(refunded["amount_irr"]) == 280_000
        await session.commit()
        await session.execute(
            text("SELECT set_config('app.current_tenant_id', :t, true)"),
            {"t": str(tenant_id)},
        )

        outs_b = await finance.appointment_line_outstandings(
            tenant_id=tenant_id, appointment_id=appt_b
        )
        assert sum(x["outstanding"] for x in outs_b) == 250_000
        bal_a_after = await finance.appointment_balance(
            tenant_id=tenant_id, appointment_id=appt_a
        )
        assert bal_a_after is not None
        assert bal_a_after["outstanding"] == 380_000
        assert bal_a_after["allocated_total"] == 0

        manual_id = await finance.record_cash_or_pos_receipt(
            tenant_id=tenant_id, patient_id=patient_id, amount_irr=250_000,
            payment_method="MANUAL_CARD_TRANSFER", department_id=dept_id, shift_id=shift_id,
            user_id=user_id, invoice_id=invoice_id,
            allocations=[{"invoice_line_id": outs_b[0]["invoice_line_id"], "amount_irr": 250_000}],
            now=now,
        )
        await session.commit()
        await session.execute(text("SELECT set_config('app.current_tenant_id', :t, true)"), {"t": str(tenant_id)})
        manual = (await session.execute(text("""
            SELECT payment_method, amount_irr, actor_id, verified_at_utc,
                   provider_reference, verification_evidence_ref, verified_claim_id
            FROM payment_receipts WHERE id=:id AND tenant_id=:tenant
            """), {"id": manual_id, "tenant": tenant_id})).mappings().one()
        assert manual["payment_method"] == "MANUAL_CARD_TRANSFER"
        assert manual["amount_irr"] == 250_000 and manual["actor_id"] == user_id
        for field in ("verified_at_utc", "provider_reference", "verification_evidence_ref", "verified_claim_id"):
            assert manual[field] is None
        paid_b = await finance.appointment_balance(tenant_id=tenant_id, appointment_id=appt_b)
        assert paid_b["financial_status"] == "PAID" and paid_b["outstanding"] == 0
        assert paid_b["payment_method"] == "MANUAL_CARD_TRANSFER"
        # Manual money-out uses actual refund rows; reclassification does not replace a receipt.
        await finance.quick_refund_for_appointment(tenant_id=tenant_id, appointment_id=appt_b,
            patient_id=patient_id,user_id=user_id,reason_code="PATIENT_REQUEST",note=None,now=now,amount_irr=50_000)
        await session.commit()
        await session.execute(text("SELECT set_config('app.current_tenant_id', :t, true)"), {"t":str(tenant_id)})
        refund = (await session.execute(text("""SELECT refund_method,amount_irr,instrument_id,provider_reference,verification_evidence_ref FROM clinic_payment_refunds WHERE original_receipt_id=:r"""),{"r":manual_id})).mappings().one()
        assert refund["refund_method"] == "MANUAL_CARD_TRANSFER" and refund["amount_irr"] == 50_000
        assert all(refund[field] is None for field in ("instrument_id","provider_reference","verification_evidence_ref"))
        for revision, previous, target in [(1,"MANUAL_CARD_TRANSFER","CASH"),(2,"CASH","POS")]:
            await session.execute(text("""INSERT INTO receipt_method_corrections (id,tenant_id,receipt_id,revision,previous_method,new_method,reason,operator_user_id,occurred_at_utc) VALUES (:id,:t,:r,:v,:p,:n,'test correction',:u,:now)"""),{"id":new_uuid7(),"t":tenant_id,"r":manual_id,"v":revision,"p":previous,"n":target,"u":user_id,"now":now})
        await session.commit()
        await session.execute(text("SELECT set_config('app.current_tenant_id', :t, true)"), {"t":str(tenant_id)})
        corrected = (await session.execute(text("SELECT payment_method,effective_payment_method,method_revision,amount_irr,verified_at_utc FROM ops_effective_payment_receipts WHERE id=:r"),{"r":manual_id})).mappings().one()
        assert dict(corrected) == {"payment_method":"MANUAL_CARD_TRANSFER","effective_payment_method":"POS","method_revision":2,"amount_irr":250_000,"verified_at_utc":None}
        balance = await finance.appointment_balance(tenant_id=tenant_id,appointment_id=appt_b)
        assert balance["payment_method"] == "POS" and balance["allocated_total"] == 200_000
        summary = await finance.financial_summary(tenant_id=tenant_id,start_at_utc=now-timedelta(seconds=1),end_at_utc=now+timedelta(seconds=1),include_method_breakdown=True)
        assert any(row["method"]=="POS" and row["amount_irr"]>=250_000 for row in summary["receipt_methods"])
        with pytest.raises(Exception) as stale:
            await session.execute(text("""INSERT INTO receipt_method_corrections (id,tenant_id,receipt_id,revision,previous_method,new_method,reason,operator_user_id,occurred_at_utc) VALUES (:id,:t,:r,3,'CASH','MANUAL_CARD_TRANSFER','stale',:u,:now)"""),{"id":new_uuid7(),"t":tenant_id,"r":manual_id,"u":user_id,"now":now})
        assert "Stale receipt correction" in str(stale.value)
        await session.rollback()
        await session.execute(text("SELECT set_config('app.current_tenant_id', :t, true)"), {"t":str(tenant_id)})
        # A paid-line discount creates pending credit; settling it does not reverse twice.
        from clinic_ecosystem.infrastructure.persistence.line_settlement import SqlLineSettlement
        line_id = outs_b[0]["invoice_line_id"]
        settlement = SqlLineSettlement(session)
        common = dict(tenant_id=tenant_id, invoice_id=invoice_id, line_id=line_id,
                      user_id=user_id, now=now, shift_id=shift_id,
                      reason_code="MANAGER_APPROVED", reason_text="test discount")
        before = dict(payable_irr=250_000, paid_irr=200_000, refundable_irr=200_000, pending_irr=0)
        changed = await settlement.execute(**common, operation="DISCOUNT", amount=75_000,
                                           method=None, expected=before, confirm_money_out=False)
        assert changed["payable_irr"] == 175_000 and changed["pending_irr"] == 25_000
        assert changed["paid_irr"] == 175_000 and not changed["refund_ids"]
        await session.commit()
        await session.execute(text("SELECT set_config('app.current_tenant_id', :t, true)"), {"t":str(tenant_id)})
        pending = await finance.appointment_balance(tenant_id=tenant_id, appointment_id=appt_b)
        assert pending["financial_status"] == "REFUND_PENDING"
        with pytest.raises(Exception) as stale_state:
            await settlement.execute(**common, operation="DISCOUNT", amount=75_000,
                                     method=None, expected=before, confirm_money_out=False)
        assert getattr(stale_state.value, "code", None) == "settlement_stale"
        await session.rollback()
        await session.execute(text("SELECT set_config('app.current_tenant_id', :t, true)"), {"t":str(tenant_id)})
        after_discount = dict(payable_irr=175_000, paid_irr=175_000, refundable_irr=200_000, pending_irr=25_000)
        returned = await settlement.execute(**common, operation="REFUND", amount=25_000,
                                            method="CASH", expected=after_discount, confirm_money_out=True)
        assert returned["paid_irr"] == 175_000 and returned["pending_irr"] == 0
        assert returned["refunded_irr"] == 25_000 and returned["outstanding_irr"] == 0
        await session.commit()
        await session.execute(text("SELECT set_config('app.current_tenant_id', :t, true)"), {"t":str(tenant_id)})
        assert (await session.execute(text("SELECT amount_irr FROM payment_receipts WHERE id=:r"), {"r":manual_id})).scalar_one() == 250_000
        # The verified bank method cannot be activated by this staff receipt API.
        with pytest.raises(Exception) as rejected:
            await finance.record_cash_or_pos_receipt(
                tenant_id=tenant_id, patient_id=patient_id, amount_irr=1,
                payment_method="CARD_TO_CARD", department_id=dept_id, shift_id=shift_id,
                user_id=user_id, invoice_id=invoice_id, allocations=[], now=now,
            )
        assert getattr(rejected.value, "code", None) == "payment_method_unsupported"
        await session.rollback()

    await engine.dispose()
