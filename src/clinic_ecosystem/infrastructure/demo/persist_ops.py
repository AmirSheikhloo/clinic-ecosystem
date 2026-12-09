"""Persist ACR-D0.11 disposable ops demo rows through valid contracts."""

from __future__ import annotations

from collections import Counter
from datetime import date, datetime, timedelta, timezone
from typing import Any
from uuid import UUID

import asyncpg

from clinic_ecosystem.infrastructure.demo.acceptance import (
    DEPARTMENTS, ITEMS, PAST_DAYS, acceptance_agreement_cases, acceptance_online_finance_cases, department_id,
)
from clinic_ecosystem.infrastructure.demo.acceptance_ops import (
    persist_acceptance_course, persist_acceptance_package, persist_acceptance_roles_and_hours,
    persist_acceptance_share_rules, persist_acceptance_stock_cases,
)
from clinic_ecosystem.infrastructure.demo.builders_appointments import AppointmentBundle, AppointmentRow, tehran_day_window
from clinic_ecosystem.infrastructure.demo.builders_catalog import CatalogBundle
from clinic_ecosystem.infrastructure.demo.builders_people import PeopleBundle
from clinic_ecosystem.infrastructure.demo.ids import demo_uuid
from clinic_ecosystem.infrastructure.demo.profiles import DemoTargets
from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo

TEHRAN = require_tehran_zoneinfo()


def demo_invoice_appointments(
    appointments: list[AppointmentRow], *, today: date, invoice_budget: int
) -> list[AppointmentRow]:
    """Allocate real appointment-linked demo invoices first, not chance matches.

    Cover every eligible appointment today. Retain standalone historical invoice
    examples in the remaining budget; cancelled/no-show rows are not charged by
    this fixture planner. Each appointment is selected at most once.
    """
    if invoice_budget <= 0:
        return []
    eligible = {a.id: a for a in appointments
                if a.status in {"COMPLETED", "CONFIRMED"}}
    today_rows = sorted(
        (a for a in eligible.values() if a.start_utc.astimezone(TEHRAN).date() == today),
        key=lambda a: (a.start_utc, a.id),
    )
    other_rows = sorted(
        (a for a in eligible.values() if a.start_utc.astimezone(TEHRAN).date() != today),
        key=lambda a: (a.start_utc, a.id), reverse=True,
    )
    return today_rows + other_rows[:max(0, (invoice_budget - len(today_rows)) // 2)]


def _acceptance_finance_additions(appointments: list[AppointmentRow], *, now: datetime) -> list[AppointmentRow]:
    today = now.astimezone(TEHRAN).date()
    preserved = {appointment.id for appointment in acceptance_agreement_cases(appointments, now)}
    by_day: dict[date, list[AppointmentRow]] = {}
    for appointment in appointments:
        day = appointment.start_utc.astimezone(TEHRAN).date()
        if (appointment.case_key is None and appointment.id not in preserved and day <= today
                and appointment.status == "COMPLETED"):
            by_day.setdefault(day, []).append(appointment)
    prior_days = sorted((day for day in by_day if day < today), reverse=True)
    history = []
    for day in (prior_days[3], prior_days[12], prior_days[27]):
        representatives = {}
        for appointment in by_day[day]:
            representatives.setdefault(appointment.department_id, appointment)
        history.extend(representatives.values())
    return [*by_day.get(today, []), *history]


async def ops_schema_present(conn: asyncpg.Connection) -> bool:
    return bool(await conn.fetchval("SELECT to_regclass('public.invoice_documents') IS NOT NULL"))


async def persist_ops_demo(
    conn: asyncpg.Connection,
    *,
    tenant_id: UUID,
    targets: DemoTargets,
    people: PeopleBundle,
    staff: PeopleBundle,
    catalog: CatalogBundle,
    appts: AppointmentBundle,
    operator_account_id: UUID,
    now: datetime,
    acceptance_statuses: dict[UUID, str] | None = None,
) -> dict[str, Any]:
    """Seed departments, eligibility, waitlist, finance, inventory when schema exists."""
    if not await ops_schema_present(conn):
        return {"skipped": True, "reason": "ops_schema_absent"}

    seed = targets.seed
    acceptance = acceptance_statuses is not None
    catalog_since = now - timedelta(days=PAST_DAYS + 7) if acceptance else now
    dept_id = demo_uuid(seed, "department", 0)
    if acceptance:
        dept_id = department_id(seed, 0)
    else:
        await conn.execute(
            """
            INSERT INTO departments (
              id, tenant_id, department_code, department_name, is_active,
              aggregate_version, created_at_utc, updated_at_utc
            ) VALUES ($1,$2,'GEN','عمومی',TRUE,1,$3,$3)
            ON CONFLICT (tenant_id, department_code) DO NOTHING
            """,
            dept_id,
            tenant_id,
            now,
        )
        # Resolve actual id if conflict
        dept_id = await conn.fetchval(
            "SELECT id FROM departments WHERE tenant_id=$1 AND department_code='GEN'",
            tenant_id,
        )

    # Department ↔ services
    for i, svc in enumerate(catalog.services):
        await conn.execute(
            """
            INSERT INTO department_service_links (
              id, tenant_id, department_id, service_id, is_active, created_at_utc, updated_at_utc
            ) VALUES ($1,$2,$3,$4,TRUE,$5,$5)
            ON CONFLICT (tenant_id, department_id, service_id) DO NOTHING
            """,
            demo_uuid(seed, "dept_svc", i),
            tenant_id,
            department_id(seed, i // 4) if acceptance else dept_id,
            svc.id,
            catalog_since,
        )

    # Practitioner resources for practitioner staff + eligibility for all services
    pract_mappings: list[UUID] = []
    pract_by_resource: dict[UUID, UUID] = {}
    pract_staff = [
        s for s in staff.staff if s.staff_kind in {"PRACTITIONER", "MULTI_PRACTITIONER"}
    ]
    rooms = catalog.rooms
    for i, st in enumerate(pract_staff):
        resource_id = st.resource_id or (rooms[i % len(rooms)].id if rooms else None)
        if resource_id is None or (acceptance and not st.is_active):
            continue
        mapping_id = demo_uuid(seed, "pract_map", i)
        await conn.execute(
            """
            INSERT INTO staff_practitioner_resources (
              id, tenant_id, staff_profile_id, bookable_resource_id, is_active,
              created_at_utc, updated_at_utc
            ) VALUES ($1,$2,$3,$4,TRUE,$5,$5)
            ON CONFLICT (tenant_id, staff_profile_id) DO NOTHING
            """,
            mapping_id,
            tenant_id,
            st.id,
            resource_id,
            catalog_since,
        )
        actual = await conn.fetchval(
            "SELECT id FROM staff_practitioner_resources WHERE tenant_id=$1 AND staff_profile_id=$2",
            tenant_id,
            st.id,
        )
        if actual:
            pract_mappings.append(actual)
            pract_by_resource[resource_id] = actual
            await conn.execute(
                """
                INSERT INTO department_practitioner_links (
                  id, tenant_id, department_id, practitioner_mapping_id, is_active,
                  created_at_utc, updated_at_utc
                ) VALUES ($1,$2,$3,$4,TRUE,$5,$5)
                ON CONFLICT (tenant_id, department_id, practitioner_mapping_id) DO NOTHING
                """,
                demo_uuid(seed, "dept_pract", i),
                tenant_id,
                department_id(seed, i // 2) if acceptance else dept_id,
                actual,
                catalog_since,
            )
            for j, svc in enumerate(catalog.services):
                if acceptance and j // 4 != i // 2:
                    continue
                await conn.execute(
                    """
                    INSERT INTO staff_service_links (
                      id, tenant_id, practitioner_mapping_id, service_id, is_active,
                      aggregate_version, created_at_utc, updated_at_utc
                    ) VALUES ($1,$2,$3,$4,TRUE,1,$5,$5)
                    ON CONFLICT (tenant_id, practitioner_mapping_id, service_id) DO NOTHING
                    """,
                    demo_uuid(seed, "elig", i * 1000 + j),
                    tenant_id,
                    actual,
                    svc.id,
                    catalog_since,
                )

    if acceptance:
        await persist_acceptance_roles_and_hours(conn, tenant_id, seed, staff, operator_account_id, now)
        await persist_acceptance_share_rules(conn, tenant_id, seed, staff, catalog, operator_account_id, now)

    # Cashier shift + instruments
    cash_inst = demo_uuid(seed, "cash_inst", 0)
    pos_inst = demo_uuid(seed, "pos_inst", 0)
    await conn.execute(
        """
        INSERT INTO clinic_payment_instruments (
          id, tenant_id, instrument_kind, instrument_label, external_reference,
          department_id, is_active, created_at_utc
        ) VALUES
          ($1,$2,'CASH_REGISTER','صندوق نقدی','CASH-DEMO-1',$3,TRUE,$4),
          ($5,$2,'POS_TERMINAL','کارتخوان شبیه‌سازی','POS-SIM-DEMO',$3,TRUE,$4)
        ON CONFLICT DO NOTHING
        """,
        cash_inst,
        tenant_id,
        dept_id,
        now,
        pos_inst,
    )
    shift_id = demo_uuid(seed, "shift", 0)
    # Open well before historical demo receipts so shift-window guards pass.
    shift_opened = now - timedelta(days=120)
    await conn.execute(
        """
        INSERT INTO cashier_shifts (
          id, tenant_id, department_id, shift_label, opened_by_user_id,
          opened_at_utc, opening_cash_irr
        ) VALUES ($1,$2,$3,$6,$4,$5,0)
        ON CONFLICT (tenant_id, id) DO NOTHING
        """,
        shift_id,
        tenant_id,
        dept_id,
        operator_account_id,
        shift_opened,
        "صندوق توان‌بخشی" if acceptance else "شیفت نمایشی",
    )

    department_payment = {}
    if acceptance:
        for index in range(1, 5):
            department = department_id(seed, index)
            terminal = demo_uuid(seed, "pos_inst", index)
            shift = demo_uuid(seed, "shift", index)
            await conn.execute("""
                INSERT INTO clinic_payment_instruments(id,tenant_id,instrument_kind,instrument_label,
                    external_reference,department_id,is_active,created_at_utc)
                VALUES ($1,$2,'POS_TERMINAL',$3,$4,$5,true,$6)
            """, terminal, tenant_id, f"کارت‌خوان {DEPARTMENTS[index][1]}", f"POS-ACCEPT-{index + 1}", department, shift_opened)
            await conn.execute("""
                INSERT INTO cashier_shifts(id,tenant_id,department_id,shift_label,opened_by_user_id,
                    opened_at_utc,opening_cash_irr)
                VALUES ($1,$2,$3,$4,$5,$6,0)
            """, shift, tenant_id, department, f"صندوق {DEPARTMENTS[index][1]}", operator_account_id, shift_opened)
            department_payment[department] = (shift, terminal)

        await conn.execute("""
            INSERT INTO cashier_shifts(id,tenant_id,department_id,shift_label,opened_by_user_id,
                opened_at_utc,opening_cash_irr,closed_by_user_id,closed_at_utc,
                expected_cash_irr,counted_cash_irr,variance_irr)
            VALUES ($1,$2,$3,'صندوق پایان هفته',$4,$5,150000,$4,$6,150000,145000,-5000)
        """, demo_uuid(seed, "acceptance_closed_shift", 0), tenant_id, dept_id,
            operator_account_id, now - timedelta(days=4, hours=8), now - timedelta(days=4))

    # Billable + inventory items
    item_count = targets.billable_or_inventory_items
    for i in range(item_count):
        bid = demo_uuid(seed, "billable", i)
        unit, scale = ("ML", 2) if acceptance and i == 0 else ("EA", 0)
        item_name = ITEMS[i] if acceptance else f"قلم مصرفی {i + 1}"
        stock_received = now - timedelta(days=8) if acceptance else now
        stock_qty = (250 if i == 0 else 2 if i == 1 else 12 + i) if acceptance else 100
        await conn.execute(
            """
            INSERT INTO billable_items (
              id, tenant_id, item_code, item_name, unit_code, quantity_scale,
              default_price_irr, is_active, aggregate_version, created_at_utc, updated_at_utc
            ) VALUES ($1,$2,$3,$4,$7,$8,$5,TRUE,1,$6,$6)
            ON CONFLICT (tenant_id, item_code) DO NOTHING
            """,
            bid,
            tenant_id,
            f"ITM-{i:04d}",
            item_name,
            10_000 + (i % 50) * 500,
            stock_received,
            unit,
            scale,
        )
        # Half linked to inventory
        if acceptance or i % 2 == 0:
            iid = demo_uuid(seed, "inv_item", i)
            await conn.execute(
                """
                INSERT INTO inventory_items (
                  id, tenant_id, billable_item_id, item_code, item_name, unit_code,
                  quantity_scale, is_lot_tracked, requires_expiry, is_active,
                  aggregate_version, created_at_utc, updated_at_utc
                ) VALUES ($1,$2,$3,$4,$5,$7,$8,TRUE,TRUE,TRUE,1,$6,$6)
                ON CONFLICT (tenant_id, item_code) DO NOTHING
                """,
                iid,
                tenant_id,
                bid,
                f"INV-{i:04d}",
                item_name if acceptance else f"موجودی {i + 1}",
                stock_received,
                unit,
                scale,
            )
            lot = demo_uuid(seed, "inv_lot", i)
            expires = (now.astimezone(TEHRAN).date() if acceptance else date.today()) + timedelta(days=18 if acceptance and i == 0 else 90 + i)
            await conn.execute(
                """
                INSERT INTO inventory_lots (
                  id, tenant_id, item_id, lot_code, is_lot_tracked, requires_expiry,
                  expires_on, lot_status, received_at_utc, created_at_utc, updated_at_utc,
                  aggregate_version
                ) VALUES ($1,$2,$3,$4,TRUE,TRUE,$5,'AVAILABLE',$6,$6,$6,1)
                ON CONFLICT (tenant_id, item_id, lot_code) DO NOTHING
                """,
                lot,
                tenant_id,
                iid,
                f"LOT-{i:04d}",
                expires,
                stock_received,
            )
            await conn.execute(
                """
                INSERT INTO stock_movements (
                  id, tenant_id, item_id, lot_id, movement_kind, quantity_delta, quantity_scale,
                  reason_code, operator_user_id, actor_type, actor_id, correlation_id,
                  occurred_at_utc, created_at_utc
                ) VALUES ($1,$2,$3,$4,'PURCHASE_RECEIPT',$8,$9,$10,$5,'STAFF_USER',$5,$6,$7,$7)
                ON CONFLICT (tenant_id, id) DO NOTHING
                """,
                demo_uuid(seed, "stock_recv", i),
                tenant_id,
                iid,
                lot,
                operator_account_id,
                demo_uuid(seed, "stock_corr", i),
                stock_received,
                stock_qty,
                scale,
                "تحویل از تأمین‌کننده" if acceptance else "RECV",
            )

    if acceptance:
        await persist_acceptance_stock_cases(conn, tenant_id, seed, catalog, operator_account_id, now)

    # Future waitlist
    waitlist_n = targets.future_waitlist_entries
    patients = [p for p in people.patients if p.is_active]
    next_working_day = next(
        (a.start_utc.astimezone(TEHRAN).date() for a in appts.appointments if a.case_key == "COURSE-NEXT"), None,
    )
    for i in range(waitlist_n):
        patient = patients[i % len(patients)]
        svc = catalog.services[i % len(catalog.services)]
        preferred = tehran_day_window(next_working_day, 9 if i % 2 == 0 else 14, 0, 180) if next_working_day else (None, None)
        await conn.execute(
            """
            INSERT INTO appointment_waitlist_entries (
              id, tenant_id, patient_id, service_id, department_id, priority,
              status, contact_state, notes, created_by_user_id, updated_by_user_id,
              aggregate_version, created_at_utc, updated_at_utc,
              preferred_resource_id, preferred_start_utc, preferred_end_utc
            ) VALUES ($1,$2,$3,$4,$5,$6,'OPEN','NONE',$7,$8,$8,1,$9,$9,$10,$11,$12)
            ON CONFLICT (tenant_id, id) DO NOTHING
            """,
            demo_uuid(seed, "waitlist", i),
            tenant_id,
            patient.id,
            svc.id,
            department_id(seed, i // 4) if acceptance else dept_id,
            50 + (i % 200),
            (("ترجیح مراجعه در ابتدای صبح؛ پیش از رزرو تماس بگیرید." if i % 2 == 0 else
              "مراجعه بعد از ساعت 14؛ زمان پیشنهادی را پیش از ثبت تأیید کنید.")
             if acceptance else f"لیست انتظار نمایشی {i + 1}"),
            operator_account_id,
            now,
            staff.staff[(i // 4) * 2].resource_id if acceptance else None,
            *preferred,
        )

    # Physical waiting + completed history via required side facts (same UoW as status).
    today = now.astimezone(TEHRAN).date()
    confirmed_today = [
        a
        for a in appts.appointments
        if a.status == "CONFIRMED" and a.start_utc.astimezone(TEHRAN).date() == today
        and a.start_utc <= now
    ]
    confirmed_past = [
        a
        for a in appts.appointments
        if a.status == "CONFIRMED" and a.start_utc.astimezone(TEHRAN).date() < today
    ]
    completed_count = 0

    async def complete(i: int, appt: Any) -> None:
        nonlocal completed_count
        async with conn.transaction():
            await conn.execute(
                """
                INSERT INTO service_records (
                  id, tenant_id, patient_id, service_id, appointment_id, visit_id,
                  department_id, record_kind, occurred_at_utc, operator_user_id,
                  created_at_utc
                ) SELECT $1, $2, $3, $4, $5, va.visit_id, $6, 'PERFORMED', $7, $8, $7
                  FROM (SELECT 1) AS seed
                  LEFT JOIN visit_appointments va ON va.tenant_id = $2 AND va.appointment_id = $5
                ON CONFLICT (tenant_id, id) DO NOTHING
                """,
                demo_uuid(seed, "svc_rec", i), tenant_id, appt.patient_id, appt.service_id,
                appt.id, appt.department_id or dept_id, appt.end_utc, operator_account_id,
            )
            await conn.execute(
                """
                UPDATE appointments
                SET status = 'COMPLETED', updated_at_utc = $3,
                    aggregate_version = aggregate_version + 1
                WHERE tenant_id = $1 AND id = $2 AND status = 'CONFIRMED'
                """,
                tenant_id, appt.id, appt.end_utc,
            )
            await conn.execute(
                """
                UPDATE appointment_resource_allocations SET allocation_status = 'COMPLETED'
                WHERE tenant_id = $1 AND appointment_id = $2 AND allocation_status = 'CONFIRMED'
                """,
                tenant_id, appt.id,
            )
        appt.status = "COMPLETED"
        appt.allocation_status = "COMPLETED"
        completed_count += 1

    if acceptance:
        for i, appointment in enumerate(appts.appointments):
            if acceptance_statuses.get(appointment.id) == "COMPLETED":
                await complete(i, appointment)
        await persist_acceptance_course(conn, tenant_id, seed, appts.appointments,
                                        pract_by_resource, operator_account_id, now)
    else:
        elapsed = [a for a in confirmed_today if a.end_utc <= now]
        for j, appt in enumerate(elapsed[:max(targets.appointments_today // 3, 4)]):
            await complete(5_000 + j, appt)

        complete_target = min(len(confirmed_past), max(targets.appointments // 5, 10))
        for j, appt in enumerate(confirmed_past[:complete_target]):
            await complete(10_000 + j, appt)

    # Invoices: mix of unpaid / partial / paid / discounted / refunded
    invoice_plan = demo_invoice_appointments(appts.appointments, today=today, invoice_budget=targets.invoices)
    online_case_by_id = {}
    ordinary_performed_ids = set()
    if acceptance:
        missing, preserved, _ = acceptance_agreement_cases(appts.appointments, now)
        online_cases = acceptance_online_finance_cases(appts.appointments, now)
        online_case_by_id = {row.id: key for key, row in online_cases.items()}
        finance_cases = {a.case_key: a for a in appts.appointments if a.case_key}
        invoice_plan = [
            *(finance_cases[f"FIN-{i:02d}"] for i in range(8)),
            *(finance_cases[f"FIN-TODAY-{i}"] for i in range(4)),
            *(finance_cases[f"FIN-{i:02d}"] for i in range(12, 17)),
            *_acceptance_finance_additions(appts.appointments, now=now),
            finance_cases["COR-LEGACY-SHARE"],
            *online_cases.values(),
        ]
        evidence_dates = {appointment.start_utc.astimezone(TEHRAN).date().isoformat() for appointment in invoice_plan}
        existing = {appointment.id for appointment in invoice_plan}
        existing.update((missing.id, preserved.id, finance_cases["FIN-PACKAGE-UNIT"].id))
        ordinary_performed = [appointment for appointment in appts.appointments
                              if appointment.status == "COMPLETED" and appointment.id not in existing]
        ordinary_performed_ids = {appointment.id for appointment in ordinary_performed}
        invoice_plan.extend(ordinary_performed)
    invoice_n = len(invoice_plan) if acceptance else max(targets.invoices, len(invoice_plan))
    discount_budget = targets.discounts
    refund_budget = targets.refunds
    primary_acceptance_cases = 17
    discounts_made = 0
    refunds_made = 0
    receipts_made = 0
    patients_by_id = {p.id: p for p in people.patients}
    services_by_id = {s.id: s for s in catalog.services}

    if acceptance:
        # Explicit preserved-price and pre-performance funding exercises only.
        funding = finance_cases["FIN-FUND-EXERCISE"]
        agreements = [(preserved, 750_000), (funding, services_by_id[funding.service_id].price_irr)]
        await conn.executemany("""
            INSERT INTO appointment_agreed_charges (
              tenant_id,appointment_id,service_id,patient_id,agreed_amount_irr,agreed_at_utc,recorded_by_user_id
            ) VALUES ($1,$2,$3,$4,$5,$6,$7)
        """, [(tenant_id, a.id, a.service_id, a.patient_id, amount, a.created_at, operator_account_id)
              for a, amount in agreements])

    for i in range(invoice_n):
        appointment = invoice_plan[i] if i < len(invoice_plan) else None
        if appointment is not None:
            patient = patients_by_id[appointment.patient_id]
            svc = services_by_id[appointment.service_id]
            linked_appt = appointment.id
            pract = pract_by_resource.get(appointment.practitioner_resource_id)
        else:
            patient = patients[i % len(patients)]
            svc = catalog.services[i % len(catalog.services)]
            linked_appt = None
            pract = None
        online_case = online_case_by_id.get(linked_appt)
        ordinary_performed = linked_appt in ordinary_performed_ids
        inv_id = demo_uuid(seed, "invoice", i)
        line_id = demo_uuid(seed, "inv_line", i)
        legacy_share = acceptance and appointment is not None and appointment.case_key == "COR-LEGACY-SHARE"
        unit_price = 500_000 if legacy_share else svc.price_irr
        if acceptance and i in {12, 14}:
            unit_price = 750_000 if i == 12 else 0
        discount = 0
        if acceptance and i in {15,16}:
            discount = unit_price
            discounts_made += 1
        elif acceptance and i in {0, 4, 5}:
            discount = 40_000
            discounts_made += 1
        elif not acceptance and discounts_made < discount_budget and i % max(1, invoice_n // max(1, discount_budget)) == 0:
            discount = min(10_000 + (i % 5) * 1_000, unit_price // 4)
            discounts_made += 1
        payable = unit_price - discount
        created = now - timedelta(days=(i % 60), hours=(i % 12))
        if acceptance:
            appointment_day = appointment.start_utc.astimezone(TEHRAN).date()
            if appointment_day < today:
                created = appointment.end_utc + timedelta(minutes=5)
            else:
                created = now - timedelta(minutes=90 if i in {12, 13} else 20)
            created = now if online_case else min(created, now-timedelta(minutes=6))
        received_at = created if online_case else created + timedelta(minutes=5)
        invoice_department = (appointment.department_id if appointment else dept_id) or dept_id
        # Cycle: unpaid, partial, paid, paid+refund
        if online_case:
            mode = {"FIN-ONLINE-DRAFT": 0, "FIN-ONLINE-UNPAID": 0, "FIN-ONLINE-PARTIAL": 1, "FIN-ONLINE-PAID": 3}[online_case]
        elif ordinary_performed:
            # Routine historic checkout has a matching staff cash receipt.
            # The fixture's exercise-therapy cohort leaves ordinary charges
            # open, so the named fixed/percentage realization cases are isolated.
            mode = 0 if svc.id == catalog.services[0].id else 3
        elif legacy_share:
            mode = 0
        elif acceptance and i >= primary_acceptance_cases:
            mode = (0,1,3,3,0,2,3,0)[(i-primary_acceptance_cases) % 8]
            if svc.id == catalog.services[0].id:
                mode = 0  # Preserve named commission fixtures on the shared test service.
        elif acceptance and i >= 8:
            mode = (0,1,3,0,7,7,0,0,0)[i-8]
        else:
            mode = i % 10
        active_shift, terminal_instrument = department_payment.get(invoice_department, (shift_id, pos_inst))
        inv_number = f"DI{str(inv_id).replace('-', '')[:30]}"
        # Guards require DRAFT birth then POST transition.
        await conn.execute(
            """
            INSERT INTO invoice_documents (
              id, tenant_id, status, beneficiary_patient_id, department_id,
              currency_code, aggregate_version, created_at_utc, updated_at_utc
            ) VALUES ($1,$2,'DRAFT',$3,$4,'IRR',1,$5,$5)
            ON CONFLICT (tenant_id, id) DO NOTHING
            """,
            inv_id,
            tenant_id,
            patient.id,
            invoice_department,
            created,
        )
        charge_reason = None if linked_appt else ("هزینه مستقل بررسی پرونده" if acceptance else "demo_charge_without_linked_service")
        await conn.execute(
            """
            INSERT INTO invoice_lines (
              id, tenant_id, invoice_id, beneficiary_patient_id, line_no, line_status,
              department_id, practitioner_mapping_id, appointment_id, service_id, line_kind,
              description_snapshot, code_snapshot, quantity_scaled, quantity_scale,
              unit_code_snapshot, unit_price_irr, gross_service_amount, discount_amount,
              patient_payable_amount, pricing_rule_version, payer_policy_version,
              revenue_policy_version, charge_without_service_reason, created_at_utc
            ) VALUES (
              $1,$2,$3,$4,1,'ACTIVE',$5,$6,$7,$8,'SERVICE',
              $9,$10,1,0,'EA',$11,$11,$12,$13,
              'price-v1','payer-v1','rev-v1',$14,$15
            )
            ON CONFLICT (tenant_id, id) DO NOTHING
            """,
            line_id,
            tenant_id,
            inv_id,
            patient.id,
            invoice_department,
            pract,
            linked_appt,
            svc.id,
            svc.name,
            svc.code,
            unit_price,
            discount,
            payable,
            charge_reason,
            created,
        )
        if discount > 0:
            await conn.execute(
                """
                INSERT INTO draft_discount_actions (
                  id, tenant_id, invoice_id, invoice_line_id, discount_scope,
                  calculation_kind, requested_value, reason_code, operator_user_id,
                  policy_version, occurred_at_utc, created_at_utc
                ) VALUES ($1,$2,$3,$4,'LINE','FIXED_IRR',$5,$8,$6,'disc-v1',$7,$7)
                ON CONFLICT (tenant_id, id) DO NOTHING
                """,
                demo_uuid(seed, "discount", i),
                tenant_id,
                inv_id,
                line_id,
                discount,
                operator_account_id,
                created,
                "تخفیف پیگیری درمان" if acceptance else "DEMO",
            )
        if legacy_share:
            await conn.execute("""
                INSERT INTO revenue_share_allocations (
                  id,tenant_id,invoice_id,invoice_line_id,beneficiary_kind,staff_profile_id,
                  basis_irr,rule_kind,rule_value,amount_irr,policy_version,created_at_utc
                ) VALUES ($1,$2,$3,$4,'DOCTOR',$5,500000,'FIXED_IRR',90000,90000,'acceptance-legacy-share', $6)
            """, demo_uuid(seed, "acceptance_legacy_share", 0), tenant_id, inv_id, line_id, staff.staff[4].id, created)

        if online_case == "FIN-ONLINE-DRAFT":
            continue

        await conn.execute(
            """
            UPDATE invoice_documents SET
              status='POSTED', invoice_number=$1, issued_at_utc=$2, posted_at_utc=$2,
              posted_by_user_id=$3, aggregate_version=2, updated_at_utc=$2
            WHERE tenant_id=$4 AND id=$5 AND status='DRAFT'
            """,
            inv_number,
            created,
            operator_account_id,
            tenant_id,
            inv_id,
        )

        pay_amount = 0
        if mode in {1, 2, 3, 4, 5, 6, 7}:  # partial or paid
            pay_amount = payable if mode >= 3 else max(1, payable // 2)
        if pay_amount > 0:
            receipt_id = demo_uuid(seed, "receipt", i)
            method = "CASH" if ordinary_performed or online_case or i % 2 == 0 else "POS"
            evidence = None if method == "CASH" else f"pos-sim-evidence-{i}"
            instrument = None if method == "CASH" else terminal_instrument
            terminal = None if method == "CASH" else "SETTLED"
            await conn.execute(
                """
                INSERT INTO payment_receipts (
                  id, tenant_id, receipt_number, amount_irr, currency_code, payment_method,
                  occurred_at_utc, operator_user_id, actor_type, actor_id, correlation_id,
                  payer_patient_id, credit_beneficiary_patient_id, payer_source,
                  department_id, shift_id, instrument_id, verification_evidence_ref,
                  terminal_state, verified_at_utc, created_at_utc
                ) VALUES (
                  $1,$2,$3,$4,'IRR',$5,$6,$7,'STAFF_USER',$7,$8,$9,$9,'patient',
                  $10,$11,$12,$13,$14,$6,$6
                )
                ON CONFLICT (tenant_id, id) DO NOTHING
                """,
                receipt_id,
                tenant_id,
                f"DR{str(receipt_id).replace('-', '')[:30]}",
                pay_amount,
                method,
                received_at,
                operator_account_id,
                demo_uuid(seed, "rcpt_corr", i),
                patient.id,
                invoice_department,
                active_shift,
                instrument,
                evidence,
                terminal,
            )
            alloc_id = demo_uuid(seed, "alloc", i)
            await conn.execute(
                """
                INSERT INTO receipt_allocations (
                  id, tenant_id, receipt_id, invoice_id, invoice_line_id, allocation_kind,
                  amount_irr, operator_user_id, correlation_id, occurred_at_utc, created_at_utc
                ) VALUES ($1,$2,$3,$4,$5,'APPLY',$6,$7,$8,$9,$9)
                ON CONFLICT (tenant_id, id) DO NOTHING
                """,
                alloc_id,
                tenant_id,
                receipt_id,
                inv_id,
                line_id,
                pay_amount,
                operator_account_id,
                demo_uuid(seed, "alloc_corr", i),
                received_at,
            )
            receipts_made += 1

            if mode == 7 and (acceptance or refunds_made < refund_budget) and pay_amount >= 10_000:
                if acceptance:
                    refund_amt = {7: 50_000, 12: 57_000, 13: pay_amount}[i]
                    reversal_amount = pay_amount if i == 12 else refund_amt
                else:
                    refund_amt = min(pay_amount, 50_000 + (i % 10) * 1_000)
                    reversal_amount = pay_amount
                rev_id = demo_uuid(seed, "alloc_rev", i)
                await conn.execute(
                    """
                    INSERT INTO receipt_allocations (
                      id, tenant_id, receipt_id, invoice_id, invoice_line_id, allocation_kind,
                      reverses_allocation_id, amount_irr, operator_user_id, correlation_id,
                      reason_code, occurred_at_utc, created_at_utc
                    ) VALUES ($1,$2,$3,$4,$5,'REVERSE',$6,$7,$8,$9,$11,$10,$10)
                    ON CONFLICT (tenant_id, id) DO NOTHING
                    """,
                    rev_id,
                    tenant_id,
                    receipt_id,
                    inv_id,
                    line_id,
                    alloc_id,
                    reversal_amount,
                    operator_account_id,
                    demo_uuid(seed, "rev_corr", i),
                    created + timedelta(minutes=30),
                    "برگشت بخشی از پرداخت" if acceptance else "FULL",
                )
                refund_evidence = None if method == "CASH" else f"pos-refund-evidence-{i}"
                refund_instrument = None if method == "CASH" else terminal_instrument
                await conn.execute(
                    """
                    INSERT INTO clinic_payment_refunds (
                      id, tenant_id, refund_number, original_receipt_id, invoice_id,
                      invoice_line_id, original_allocation_id, amount_irr, currency_code,
                      refund_method, instrument_id, verification_evidence_ref, reason_code,
                      operator_user_id, actor_type, actor_id, department_id, shift_id,
                      correlation_id, occurred_at_utc, created_at_utc
                    ) VALUES (
                      $1,$2,$3,$4,$5,$6,$7,$8,'IRR',$9,$10,$11,$17,
                      $12,'STAFF_USER',$12,$13,$14,$15,$16,$16
                    )
                    ON CONFLICT (tenant_id, id) DO NOTHING
                    """,
                    demo_uuid(seed, "refund", i),
                    tenant_id,
                    f"RF{str(demo_uuid(seed, 'refund', i)).replace('-', '')[:30]}",
                    receipt_id,
                    inv_id,
                    line_id,
                    alloc_id,
                    refund_amt,
                    method,
                    refund_instrument,
                    refund_evidence,
                    operator_account_id,
                    invoice_department,
                    active_shift,
                    demo_uuid(seed, "refund_corr", i),
                    created + timedelta(hours=1),
                    "اصلاح مبلغ دریافت‌شده" if acceptance else "DEMO_REFUND",
                )
                refunds_made += 1

    if acceptance:
        package_appointment = finance_cases["FIN-PACKAGE-UNIT"]
        package_shift = department_payment[package_appointment.department_id][0]
        await persist_acceptance_package(conn,tenant_id,seed,package_appointment,operator_account_id,package_shift)
        receipts_made += 1

        # A separate verified receipt remains unapplied for the existing credit workflow.
        credit = demo_uuid(seed, "acceptance_credit_receipt", 0)
        patient = finance_cases["FIN-01"].patient_id
        await conn.execute("""
            INSERT INTO payment_receipts(id,tenant_id,receipt_number,amount_irr,currency_code,
                payment_method,occurred_at_utc,operator_user_id,actor_type,actor_id,correlation_id,
                payer_patient_id,credit_beneficiary_patient_id,payer_source,department_id,shift_id,
                verified_at_utc,created_at_utc)
            VALUES ($1,$2,'ACCEPTANCE-CREDIT-01',70000,'IRR','CASH',$3,$4,'STAFF_USER',$4,$5,$6,$6,
                    'patient',$7,$8,$3,$3)
        """, credit, tenant_id, now - timedelta(minutes=5), operator_account_id,
            demo_uuid(seed, "acceptance_credit_ref", 0), patient, dept_id, shift_id)
        receipts_made += 1

    # ACR-D0.11: backfill explicit ALL scopes for existing flat grants (demo cutover).
    # Without scope rows the scope-aware resolver default-denies every permission.
    scope_rows = 0
    grant_rows = await conn.fetch(
        """
        SELECT rpa.id AS grant_id
        FROM role_permission_assignments rpa
        WHERE rpa.tenant_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM role_permission_scopes rps
            WHERE rps.tenant_id = rpa.tenant_id
              AND rps.role_permission_assignment_id = rpa.id
          )
        """,
        tenant_id,
    )
    for idx, row in enumerate(grant_rows):
        inserted = await conn.fetchval(
            """
            INSERT INTO role_permission_scopes (
              id, tenant_id, role_permission_assignment_id, scope_mode,
              department_id, service_id, provider_resource_id,
              created_by_user_id, created_at_utc
            )
            SELECT $1,$2,$3,'ALL',NULL,NULL,NULL,$4,$5
            WHERE NOT EXISTS (
              SELECT 1 FROM role_permission_scopes
              WHERE tenant_id = $2 AND role_permission_assignment_id = $3
            )
            RETURNING id
            """,
            demo_uuid(seed, "scope_all", idx),
            tenant_id,
            row["grant_id"],
            operator_account_id,
            now,
        )
        if inserted is not None:
            scope_rows += 1

    # Scoped receptionist demo: FILTER department grant for PATIENTS_VIEW_PROFILE only
    # on a dedicated role so ALL vs FILTER mutual exclusivity stays intact.
    scoped_role_id = demo_uuid(seed, "scoped_recv_role", 0)
    await conn.execute(
        """
        INSERT INTO tenant_roles (
          id, tenant_id, role_code, role_name, is_system_defined, created_at_utc
        ) VALUES ($1,$2,'SCOPED_RECEPTIONIST','پذیرش محدود بخش',FALSE,$3)
        ON CONFLICT (tenant_id, role_code) DO NOTHING
        """,
        scoped_role_id,
        tenant_id,
        now,
    )
    scoped_role_id = await conn.fetchval(
        "SELECT id FROM tenant_roles WHERE tenant_id=$1 AND role_code='SCOPED_RECEPTIONIST'",
        tenant_id,
    )
    scoped_grant_id = demo_uuid(seed, "scoped_recv_grant", 0)
    await conn.execute(
        """
        INSERT INTO role_permission_assignments (
          id, tenant_id, role_id, permission_code, granted_at_utc
        ) VALUES ($1,$2,$3,'BETA02_PATIENTS_VIEW_PROFILE',$4)
        ON CONFLICT (tenant_id, role_id, permission_code) DO NOTHING
        """,
        scoped_grant_id,
        tenant_id,
        scoped_role_id,
        now,
    )
    scoped_grant_id = await conn.fetchval(
        """
        SELECT id FROM role_permission_assignments
        WHERE tenant_id=$1 AND role_id=$2 AND permission_code='BETA02_PATIENTS_VIEW_PROFILE'
        """,
        tenant_id,
        scoped_role_id,
    )
    if scoped_grant_id is not None:
        await conn.execute(
            """
            INSERT INTO role_permission_scopes (
              id, tenant_id, role_permission_assignment_id, scope_mode,
              department_id, service_id, provider_resource_id,
              created_by_user_id, created_at_utc
            ) VALUES ($1,$2,$3,'FILTER',$4,NULL,NULL,$5,$6)
            ON CONFLICT DO NOTHING
            """,
            demo_uuid(seed, "scope_filter", 0),
            tenant_id,
            scoped_grant_id,
            dept_id,
            operator_account_id,
            now,
        )

    # Clinic insurers + patient coverage facts (dashboard insurance column).
    insurers_made = 0
    coverages_made = 0
    insurers_ok = await conn.fetchval(
        "SELECT to_regclass('public.clinic_insurers') IS NOT NULL"
    )
    coverages_ok = await conn.fetchval(
        "SELECT to_regclass('public.patient_insurance_coverages') IS NOT NULL"
    )
    insurer_ids: list[UUID] = []
    if insurers_ok:
        catalog = (
            ("TAMIN", "تأمین اجتماعی"),
            ("SALAMAT", "بیمه سلامت"),
            ("NIROU", "نیروهای مسلح"),
            ("IRAN", "بیمه ایران"),
        )
        for i, (code, name) in enumerate(catalog):
            insurer_id = demo_uuid(seed, "clinic_insurer", i)
            await conn.execute(
                """
                INSERT INTO clinic_insurers (
                  id, tenant_id, is_active, created_at_utc, insurer_code, insurer_name
                ) VALUES ($1,$2,TRUE,$3,$4,$5)
                ON CONFLICT DO NOTHING
                """,
                insurer_id,
                tenant_id,
                now,
                code,
                name,
            )
            insurer_ids.append(insurer_id)
            insurers_made += 1
    if coverages_ok and insurer_ids:
        patients = await conn.fetch(
            """
            SELECT id FROM patient_profiles
            WHERE tenant_id = $1 AND is_active = TRUE
            ORDER BY created_at_utc ASC, id ASC
            """,
            tenant_id,
        )
        for i, prow in enumerate(patients):
            r = i % 10
            if r < 7:
                status = "RECORDED"
                insurer_id = insurer_ids[i % len(insurer_ids)]
            elif r < 8:
                status = "UNINSURED"
                insurer_id = None
            else:
                status = "UNKNOWN"
                insurer_id = None
            await conn.execute(
                """
                INSERT INTO patient_insurance_coverages (
                  id, tenant_id, patient_profile_id, coverage_status, insurer_id, created_at_utc
                ) VALUES ($1,$2,$3,$4,$5,$6)
                ON CONFLICT (tenant_id, patient_profile_id) DO NOTHING
                """,
                demo_uuid(seed, "patient_insurance", i),
                tenant_id,
                prow["id"],
                status,
                insurer_id,
                now,
            )
            coverages_made += 1

    # Online booking reviews + staff notifications (dashboard R2 disposable tables).
    reviews_made = 0
    notifications_made = 0
    reviews_ok = await conn.fetchval(
        "SELECT to_regclass('public.online_booking_reviews') IS NOT NULL"
    )
    notif_ok = await conn.fetchval(
        "SELECT to_regclass('public.clinic_staff_notifications') IS NOT NULL"
    )
    online_confirmed = [
        a
        for a in appts.appointments
        if a.status == "CONFIRMED"
        and a.booking_channel in {"ONLINE_WEB", "ONLINE_BOT"}
    ]
    if reviews_ok and online_confirmed:
        # Review a minority so online_unreviewed_count stays visible.
        review_n = max(1, min(len(online_confirmed) // 4, 40))
        for i, appt in enumerate(online_confirmed[:review_n]):
            await conn.execute(
                """
                INSERT INTO online_booking_reviews (
                  id, tenant_id, appointment_id, reviewed_by_user_id,
                  reviewed_at_utc, note, created_at_utc
                ) VALUES ($1,$2,$3,$4,$5,$6,$5)
                ON CONFLICT (tenant_id, appointment_id) DO NOTHING
                """,
                demo_uuid(seed, "online_review", i),
                tenant_id,
                appt.id,
                operator_account_id,
                now,
                "بررسی نمایشی نوبت آنلاین",
            )
            reviews_made += 1
    if notif_ok:
        samples = [
            ("ONLINE_BOOKING", "نوبت آنلاین جدید", "یک نوبت از وب‌سایت ثبت شد."),
            ("ONLINE_BOOKING", "نوبت ربات", "یک نوبت از ربات ثبت شد."),
            ("OPS", "یادآوری شیفت", "شیفت صندوق نمایشی باز است."),
        ]
        for i, (kind, title, body) in enumerate(samples):
            related = online_confirmed[i].id if i < len(online_confirmed) else None
            await conn.execute(
                """
                INSERT INTO clinic_staff_notifications (
                  id, tenant_id, notification_kind, title, body,
                  related_appointment_id, created_at_utc
                ) VALUES ($1,$2,$3,$4,$5,$6,$7)
                ON CONFLICT (tenant_id, id) DO NOTHING
                """,
                demo_uuid(seed, "staff_notif", i),
                tenant_id,
                kind,
                title,
                body,
                related,
                now - timedelta(hours=i + 1),
            )
            notifications_made += 1
        # Mark the oldest sample as read for the operator.
        if notifications_made:
            await conn.execute(
                """
                INSERT INTO clinic_notification_reads (
                  id, tenant_id, notification_id, reader_user_id, read_at_utc
                ) VALUES ($1,$2,$3,$4,$5)
                ON CONFLICT (tenant_id, notification_id, reader_user_id) DO NOTHING
                """,
                demo_uuid(seed, "notif_read", 0),
                tenant_id,
                demo_uuid(seed, "staff_notif", len(samples) - 1),
                operator_account_id,
                now,
            )

    appointment_days = Counter(a.start_utc.astimezone(TEHRAN).date().isoformat() for a in appts.appointments)
    posted_days = Counter(a.start_utc.astimezone(TEHRAN).date().isoformat() for a in invoice_plan
                          if online_case_by_id.get(a.id) != "FIN-ONLINE-DRAFT")
    if acceptance:
        posted_days.setdefault(package_appointment.start_utc.astimezone(TEHRAN).date().isoformat(),0)
    evidence_days = {day: {"appointments": appointment_days[day], "posted_invoices": count}
                     for day,count in sorted(posted_days.items()) if not acceptance or day in evidence_dates}
    return {
        "skipped": False,
        "department_id": str(dept_id),
        "practitioner_mappings": len(pract_mappings),
        "billable_items": item_count,
        "waitlist_entries": waitlist_n,
        "completed_via_service_records": completed_count,
        "invoices": invoice_n + int(acceptance),
        "appointment_linked_invoices": len(invoice_plan),
        "today_appointment_linked_invoices": sum(a.start_utc.astimezone(TEHRAN).date() == today for a in invoice_plan),
        **({"finance_fixture_model": "h016-checkout-cohorts", "booking_charge_agreements": len(agreements),
            "performed_without_invoice_or_package": 2, "finance_fixture_days": evidence_days,
            "independent_packages": 1} if acceptance else {}),
        "discounts": discounts_made,
        "receipts": receipts_made,
        "refunds": refunds_made,
        "permission_scopes_all_backfill": scope_rows,
        "scoped_receptionist_role_id": str(scoped_role_id) if scoped_role_id else None,
        "clinic_insurers": insurers_made,
        "patient_insurance_coverages": coverages_made,
        "online_booking_reviews": reviews_made,
        "staff_notifications": notifications_made,
    }
