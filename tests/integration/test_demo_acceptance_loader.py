"""Verify the compact preview on the same PostgreSQL 15 schema as the browser stack."""

from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import asyncpg
import pytest

from clinic_ecosystem.infrastructure.demo.acceptance import DAILY_APPOINTMENTS, DEVICE_BY_SERVICE
from clinic_ecosystem.application.scheduling.ports import validate_resource_set
from clinic_ecosystem.application.scheduling.exceptions import ServiceRequirementsNotMet
from clinic_ecosystem.infrastructure.demo.acceptance_guide import render_scenario_index
from clinic_ecosystem.infrastructure.demo.crypto_hooks import preview_demo_pii_env
from clinic_ecosystem.infrastructure.demo.loader import load_demo_dataset
from clinic_ecosystem.infrastructure.demo.ids import demo_uuid
from clinic_ecosystem.infrastructure.demo.validate import validate_demo_counts
from tests.integration.alembic_runner import upgrade_tenant_plane_async
from tests.integration.beta02_seed import seed_beta02_operations
from tests.integration.docker_probe import DOCKER_AVAILABLE, SKIP_REASON
from clinic_ecosystem.infrastructure.ops_schema import apply_ops_schema

pytestmark = pytest.mark.integration
CLOCK = datetime(2026, 12, 3, 10, 0, tzinfo=timezone.utc)  # 13:30 Tehran


@pytest.mark.asyncio
async def test_compact_acceptance_ledger_and_working_days(plane_topology, monkeypatch):
    if not DOCKER_AVAILABLE:
        pytest.skip(SKIP_REASON)
    for key, value in preview_demo_pii_env().items():
        monkeypatch.setenv(key, value)
    monkeypatch.setenv("CLINIC_ENV", "test")
    monkeypatch.setenv("CLINIC_OPS_SCHEMA_MODE", "disposable")
    endpoint = plane_topology.cloud_tenant
    await upgrade_tenant_plane_async(endpoint.sqlalchemy_async_url())
    conn = await asyncpg.connect(endpoint.asyncpg_dsn())
    try:
        assert 150000 <= int(await conn.fetchval("SHOW server_version_num")) < 160000
        await conn.execute("SET ROLE db_migrator")
        await apply_ops_schema(conn, explicit=True)
        seed = (await seed_beta02_operations(conn)).base
        tenant = seed.tenant_a_id
        demo = await load_demo_dataset(
            conn, tenant_id=tenant, receptionist_person_id=seed.receptionist_person_id,
            receptionist_account_id=seed.receptionist_account_id, profile="acceptance", now_utc=CLOCK,
        )
        await conn.execute("SET ROLE db_migrator")
        counts = await validate_demo_counts(conn, tenant_id=tenant, profile="acceptance", now_utc=CLOCK)
        assert counts.ok, counts.failures
        assert counts.counts["patients"] == 72
        assert counts.counts["services"] == 24
        assert await conn.fetchval("SELECT count(*) FROM departments WHERE tenant_id=$1", tenant) == 5
        assert await conn.fetchval("SELECT count(*) FROM inventory_items WHERE tenant_id=$1", tenant) == 16

        days = await conn.fetch("""
            SELECT (scheduled_start_at_utc AT TIME ZONE 'Asia/Tehran')::date AS day, count(*)
            FROM appointments WHERE tenant_id=$1 GROUP BY day ORDER BY day
        """, tenant)
        today = CLOCK.date()
        assert (today - days[0]["day"]).days in (59, 60)
        assert (days[-1]["day"] - today).days >= 45
        assert all(r["count"] == DAILY_APPOINTMENTS for r in days)
        assert all(r["day"].weekday() != 4 for r in days if r["day"] != today)
        assert sum(r["count"] for r in days) == demo.counts["appointments"]
        assert not await conn.fetchval("""
            SELECT COUNT(*) FROM appointments WHERE tenant_id=$1 AND (
                (scheduled_start_at_utc>$2 AND status IN ('COMPLETED','CHECKED_IN','NO_SHOW'))
                OR (scheduled_end_at_utc>$2 AND status='COMPLETED')
                OR (status='NO_SHOW' AND updated_at_utc<scheduled_end_at_utc)
                OR created_at_utc>$2 OR updated_at_utc>$2
            )
        """, tenant, CLOCK)
        assert not await conn.fetchval("""
            SELECT COUNT(*) FROM appointment_resource_allocations a
            JOIN appointment_resource_allocations b
              ON a.tenant_id=b.tenant_id AND a.resource_id=b.resource_id AND a.id<b.id
             AND a.time_slot && b.time_slot
            WHERE a.tenant_id=$1
        """, tenant)
        assert not await conn.fetchval("""
            SELECT COUNT(*) FROM appointments a JOIN service_resource_requirements q
              ON q.tenant_id=a.tenant_id AND q.service_id=a.service_id
            WHERE a.tenant_id=$1 AND NOT EXISTS (
                SELECT 1 FROM appointment_resource_allocations al JOIN bookable_resources r
                  ON r.tenant_id=al.tenant_id AND r.id=al.resource_id
                WHERE al.tenant_id=a.tenant_id AND al.appointment_id=a.id AND r.resource_type=q.required_resource_type
                  AND (q.specific_resource_id IS NULL OR al.resource_id=q.specific_resource_id)
            )
        """, tenant)
        # Verify the same persisted requirements reject a device of the wrong service,
        # even when supplied directly to scheduling instead of using the UI.
        for service_idx, device_idx in DEVICE_BY_SERVICE.items():
            service_id = demo_uuid(demo.manifest["seed"], "service", service_idx)
            requirements = [dict(r) for r in await conn.fetch("""
                SELECT requirement_group, required_resource_type, quantity_required, specific_resource_id
                FROM service_resource_requirements WHERE tenant_id=$1 AND service_id=$2
            """, tenant, service_id)]
            device_id = demo_uuid(demo.manifest["seed"], "device", device_idx)
            assert [r["specific_resource_id"] for r in requirements
                    if r["required_resource_type"] == "DEVICE"] == [device_id]
            appointment = await conn.fetchrow("""
                SELECT id FROM appointments WHERE tenant_id=$1 AND service_id=$2 LIMIT 1
            """, tenant, service_id)
            resources = {r["id"]: r["resource_type"] for r in await conn.fetch("""
                SELECT r.id, r.resource_type FROM appointment_resource_allocations al
                JOIN bookable_resources r ON r.tenant_id=al.tenant_id AND r.id=al.resource_id
                WHERE al.tenant_id=$1 AND al.appointment_id=$2
            """, tenant, appointment["id"])}
            validate_resource_set(requirements, resources, list(resources))
            wrong_device = demo_uuid(demo.manifest["seed"], "device", 2 if device_idx == 0 else 0)
            wrong_resources = {**resources, wrong_device: "DEVICE"}
            wrong_selection = [wrong_device if rid == device_id else rid for rid in resources]
            with pytest.raises(ServiceRequirementsNotMet):
                validate_resource_set(requirements, wrong_resources, wrong_selection)
        shares = await conn.fetch("""
            SELECT l.patient_payable_amount, max(e.position) AS last_position,
                   (array_agg(e.cumulative_irr ORDER BY e.position DESC))[1] AS paid
            FROM revenue_share_realization_events e
            JOIN invoice_lines l ON l.tenant_id=e.tenant_id AND l.id=e.invoice_line_id
            WHERE e.tenant_id=$1 AND l.id=ANY($2::uuid[]) GROUP BY l.id ORDER BY paid
        """, tenant, [demo_uuid(demo.manifest["seed"],"inv_line",i) for i in range(8)])
        assert [r["paid"] for r in shares] == [0, 42500, 80000, 85000, 87500, 90000]
        refunds = await conn.fetch("""
            SELECT r.amount_irr, a.amount_irr AS received, d.gross_service_amount,
                   COALESCE((SELECT SUM(rev.amount_irr) FROM receipt_allocations rev
                             WHERE rev.reverses_allocation_id=a.id),0) AS reversed
            FROM clinic_payment_refunds r
            JOIN receipt_allocations a ON a.tenant_id=r.tenant_id AND a.id=r.original_allocation_id
            JOIN invoice_lines d ON d.tenant_id=r.tenant_id AND d.id=r.invoice_line_id
            WHERE r.tenant_id=$1 ORDER BY r.amount_irr
        """, tenant)
        partial = next(r for r in refunds if r["amount_irr"] == 57_000)
        assert tuple(partial) == (57_000, 750_000, 750_000, 750_000)
        assert partial["received"] - partial["amount_irr"] == 693_000
        assert partial["reversed"] - partial["amount_irr"] == 693_000
        assert len(refunds) == 3 and refunds[-1]["amount_irr"] == refunds[-1]["received"]
        assert await conn.fetchval("""
            SELECT COUNT(*) FROM treatment_course_sessions WHERE tenant_id=$1 AND status='COMPLETED'
        """, tenant) == 2
        assert await conn.fetchval("""
            SELECT COUNT(*) FROM current_treatment_course_team WHERE tenant_id=$1 AND is_active
        """, tenant) == 2
        guide = render_scenario_index(demo.manifest)
        assert "1405/09/12" in guide and "87,500" in guide and "desk.multi" in guide
        assert all(f"### {case['id']} —" in guide for case in demo.manifest["acceptance_cases"])
        note_case = next(case for case in demo.manifest["acceptance_cases"] if case["id"] == "NOTE-OPS")
        note_appointment = UUID(parse_qs(urlsplit(note_case["target"]).query)["open"][0])
        assert await conn.fetchval("""
            SELECT n.body FROM appointment_operational_notes n
            WHERE n.tenant_id=$1 AND n.appointment_id=$2 AND n.retracts_note_id IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM appointment_operational_notes r
                WHERE r.tenant_id=n.tenant_id AND r.appointment_id=n.appointment_id AND r.retracts_note_id=n.id
            )
        """, tenant, note_appointment) == "پیش از مراجعه برای تأیید ساعت تماس بگیرید."
        online_cases = {
            case["id"]: UUID(parse_qs(urlsplit(case["target"]).query)["open"][0])
            for case in demo.manifest["acceptance_cases"] if case["id"].startswith("FIN-ONLINE-")
        }
        assert set(online_cases) == {"FIN-ONLINE-DRAFT", "FIN-ONLINE-UNPAID", "FIN-ONLINE-PARTIAL", "FIN-ONLINE-PAID"}
        online_invoices = {row["appointment_id"]: row for row in await conn.fetch("""
            SELECT a.id AS appointment_id, a.booking_channel, a.status AS appointment_status,
              d.status AS invoice_status, il.patient_payable_amount AS payable,
              coalesce(sum(ra.amount_irr), 0) AS allocated
            FROM appointments a JOIN invoice_lines il ON il.tenant_id=a.tenant_id AND il.appointment_id=a.id
            JOIN invoice_documents d ON d.tenant_id=il.tenant_id AND d.id=il.invoice_id
            LEFT JOIN receipt_allocations ra ON ra.tenant_id=il.tenant_id AND ra.invoice_line_id=il.id
            WHERE a.tenant_id=$1 AND a.id=ANY($2::uuid[]) AND d.created_at_utc >= a.created_at_utc
              AND a.created_at_utc <= $3 AND (a.created_at_utc AT TIME ZONE 'Asia/Tehran')::date = $4
            GROUP BY a.id, d.status, il.patient_payable_amount
        """, tenant, list(online_cases.values()), CLOCK, today)}
        assert len(online_invoices) == 4
        assert not await conn.fetchval("""
            SELECT EXISTS (SELECT 1 FROM online_booking_reviews WHERE tenant_id=$1 AND appointment_id=ANY($2::uuid[]))
        """, tenant, list(online_cases.values()))
        assert {row["booking_channel"] for row in online_invoices.values()} == {"ONLINE_WEB", "ONLINE_BOT"}
        assert all(row["appointment_status"] == "CONFIRMED" for row in online_invoices.values())
        for key, appointment_id in online_cases.items():
            row = online_invoices[appointment_id]
            assert row["invoice_status"] == ("DRAFT" if key.endswith("DRAFT") else "POSTED")
            expected = row["payable"] if key == "FIN-ONLINE-PAID" else row["payable"] // 2 if key.endswith("PARTIAL") else 0
            assert row["allocated"] == expected
        assert "Clinic123!" not in guide
        assert await conn.fetchval("""
            SELECT count(*) FROM invoice_lines l JOIN appointments a ON a.tenant_id=l.tenant_id AND a.id=l.appointment_id
            WHERE l.tenant_id=$1 AND l.id=ANY($2::uuid[]) AND (a.scheduled_start_at_utc AT TIME ZONE 'Asia/Tehran')::date=$3
        """,tenant,[demo_uuid(demo.manifest["seed"],"inv_line",i) for i in range(15)],today) == 7
        assert 7 <= demo.counts["ops"]["today_appointment_linked_invoices"] < DAILY_APPOINTMENTS
        free = await conn.fetch("""
            SELECT l.gross_service_amount,l.discount_amount,l.patient_payable_amount,
                sum(e.delta_irr) AS share, count(a.id) AS allocations,
                bool_or(e.event_kind='CLINIC_ORIGIN') AS funded
            FROM invoice_lines l LEFT JOIN revenue_share_realization_events e
                ON e.tenant_id=l.tenant_id AND e.invoice_line_id=l.id
            LEFT JOIN receipt_allocations a ON a.tenant_id=l.tenant_id AND a.invoice_line_id=l.id
            WHERE l.tenant_id=$1 AND l.id=ANY($2::uuid[])
            GROUP BY l.id ORDER BY share
        """,tenant,[demo_uuid(demo.manifest["seed"],"inv_line",i) for i in (15,16)])
        assert [tuple(row) for row in free] == [(400_000,400_000,0,0,0,False),(400_000,400_000,0,85_000,0,True)]
        case_appointments = {case["id"]: parse_qs(urlsplit(case["target"]).query).get("open", [None])[0]
                             for case in demo.manifest["acceptance_cases"]}
        missing_documents = await conn.fetch("""
            SELECT s.appointment_id FROM effective_service_records s
            WHERE s.tenant_id=$1 AND s.record_kind='PERFORMED'
              AND NOT EXISTS (SELECT 1 FROM invoice_lines l JOIN invoice_documents d
                              ON d.tenant_id=l.tenant_id AND d.id=l.invoice_id
                              WHERE l.tenant_id=s.tenant_id AND l.appointment_id=s.appointment_id
                                AND l.line_status='ACTIVE' AND d.status='POSTED')
              AND NOT EXISTS (SELECT 1 FROM effective_package_uses u
                              WHERE u.tenant_id=s.tenant_id AND u.service_record_id=s.id)
        """, tenant)
        assert {str(row[0]) for row in missing_documents} == {
            case_appointments["FIN-UNKNOWN"], case_appointments["FIN-PRESERVED-PRICE"],
        }
        agreements = await conn.fetch("SELECT appointment_id FROM appointment_agreed_charges WHERE tenant_id=$1", tenant)
        assert {str(row[0]) for row in agreements} == {
            case_appointments["FIN-PRESERVED-PRICE"], case_appointments["FIN-FUND-CREATE"],
        }
        assert await conn.fetchval("""
            SELECT count(*) FROM appointments a WHERE a.tenant_id=$1 AND a.status='CONFIRMED'
              AND a.scheduled_start_at_utc > $2
              AND NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.tenant_id=a.tenant_id AND l.appointment_id=a.id)
              AND NOT EXISTS (SELECT 1 FROM appointment_agreed_charges c WHERE c.tenant_id=a.tenant_id AND c.appointment_id=a.id)
        """, tenant, CLOCK) > 1500
        assert not await conn.fetchval("""
            SELECT EXISTS (SELECT appointment_id FROM invoice_lines
              WHERE tenant_id=$1 AND appointment_id IS NOT NULL AND line_status='ACTIVE'
              GROUP BY appointment_id HAVING count(*) > 1)
        """, tenant)
        package_fixture = await conn.fetchrow("""
            SELECT p.agreed_irr,u.value_irr,r.amount_irr,i.status
            FROM treatment_package_agreements p JOIN invoice_documents i ON i.tenant_id=p.tenant_id AND i.id=p.invoice_id
            JOIN effective_package_uses x ON x.tenant_id=p.tenant_id AND x.package_id=p.id
            JOIN treatment_package_units u ON u.tenant_id=x.tenant_id AND u.package_id=x.package_id AND u.ordinal=x.unit_ordinal
            JOIN receipt_allocations r ON r.tenant_id=p.tenant_id AND r.invoice_line_id=p.invoice_line_id AND r.allocation_kind='APPLY'
            WHERE p.tenant_id=$1
        """,tenant)
        assert tuple(package_fixture)==(500_000,250_000,200_000,"POSTED")
        preserved = next(case for case in demo.manifest["acceptance_cases"] if case["id"] == "FIN-PRESERVED-PRICE")
        preserved_id = UUID(parse_qs(urlsplit(preserved["target"]).query)["open"][0])
        amounts = await conn.fetchrow("""
            SELECT c.agreed_amount_irr,s.default_price_irr FROM appointment_agreed_charges c
            JOIN services s ON s.tenant_id=c.tenant_id AND s.id=c.service_id
            WHERE c.tenant_id=$1 AND c.appointment_id=$2
        """, tenant, preserved_id)
        assert amounts[0] == 750_000 and amounts[1] != amounts[0]
        assert await conn.fetchval("""
            SELECT count(*) FROM appointment_waitlist_entries WHERE tenant_id=$1 AND
                preferred_resource_id IS NOT NULL AND preferred_end_utc > preferred_start_utc
        """, tenant) == 6
        assert await conn.fetchval("""
            SELECT sum(m.quantity_delta) FROM stock_movements m JOIN inventory_lots l
              ON m.tenant_id=l.tenant_id AND m.item_id=l.item_id AND m.lot_id=l.id
            JOIN inventory_items i ON i.tenant_id=l.tenant_id AND i.id=l.item_id
            WHERE m.tenant_id=$1 AND i.item_name='ژل رسانای فیزیوتراپی'
              AND l.lot_status='AVAILABLE'
        """, tenant) == 800
        assert await conn.fetchval("""
            SELECT variance_irr FROM cashier_shifts WHERE tenant_id=$1 AND shift_label='صندوق پایان هفته'
        """, tenant) == -5000
        early = await validate_demo_counts(
            conn, tenant_id=tenant, profile="acceptance", now_utc=CLOCK - timedelta(hours=10),
        )
        assert early.ok, early.failures
    finally:
        await conn.close()
