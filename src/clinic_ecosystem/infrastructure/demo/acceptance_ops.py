"""Operational facts unique to the compact disposable preview."""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from uuid import UUID

import asyncpg

from clinic_ecosystem.domain.access import permissions as p
from clinic_ecosystem.infrastructure.auth.demo_aliases import DEMO_SHARED_PASSWORD
from clinic_ecosystem.infrastructure.auth.passwords import hash_password
from clinic_ecosystem.infrastructure.demo.acceptance import DEPARTMENTS, PAST_DAYS, TEHRAN, WORK_STARTS, department_id
from clinic_ecosystem.infrastructure.demo.builders_appointments import AppointmentRow
from clinic_ecosystem.infrastructure.demo.builders_catalog import CatalogBundle
from clinic_ecosystem.infrastructure.demo.builders_people import PeopleBundle
from clinic_ecosystem.infrastructure.demo.ids import demo_uuid


async def persist_acceptance_departments(
    conn: asyncpg.Connection, tenant: UUID, seed: int, created: datetime,
) -> None:
    await conn.executemany("""
        INSERT INTO departments(id,tenant_id,department_code,department_name,is_active,
                                aggregate_version,created_at_utc,updated_at_utc)
        VALUES ($1,$2,$3,$4,true,1,$5,$5)
    """, [(department_id(seed, i), tenant, code, name, created)
          for i, (code, name, _) in enumerate(DEPARTMENTS)])


async def persist_acceptance_roles_and_hours(
    conn: asyncpg.Connection, tenant: UUID, seed: int, staff: PeopleBundle,
    operator: UUID, now: datetime,
) -> None:
    reception = (
        p.DEPARTMENTS_VIEW, p.CATALOG_SERVICES_READ, p.CATALOG_RESOURCES_READ,
        p.APPOINTMENTS_LIST, p.APPOINTMENTS_VIEW_DETAILS, p.APPOINTMENTS_SCHEDULE_MANUAL,
        p.APPOINTMENTS_RESCHEDULE, p.APPOINTMENTS_CANCEL,
        p.PATIENTS_SEARCH, p.PATIENTS_VIEW_PROFILE, p.PATIENTS_VIEW_HISTORY,
        p.WAITLIST_VIEW, p.WAITLIST_MANAGE, p.WAITLIST_CONVERT,
    )
    clinician = (
        p.DEPARTMENTS_VIEW, p.APPOINTMENTS_LIST, p.APPOINTMENTS_VIEW_DETAILS, p.APPOINTMENTS_COMPLETE,
        p.PRACTITIONER_CLINICAL_VIEW, p.PRACTITIONER_CLINICAL_WRITE, p.PRACTITIONER_SHARE_VIEW_OWN,
        p.COURSES_VIEW, p.CATALOG_SERVICES_READ,
    )
    cashier = (
        p.DEPARTMENTS_VIEW, p.CASHIER_SHIFT_MANAGE, p.FINANCE_SUMMARY, p.FINANCE_INVOICE_VIEW,
        p.FINANCE_INVOICE_DRAFT, p.FINANCE_INVOICE_POST, p.FINANCE_RECEIPT_RECORD,
        p.FINANCE_DISCOUNT, p.FINANCE_REFUND, p.PRACTITIONER_SHARE_REPORT,
    )
    roles = (
        (11, "REHAB_DESK", "منشی توان‌بخشی", reception, (0,), None),
        (12, "MULTI_DESK", "منشی چندبخشی", reception, (0, 1), None),
        (13, "CASHIER", "مسئول صندوق", cashier, (), None),
        (14, "STOCK", "مسئول انبار", (p.INVENTORY_VIEW, p.INVENTORY_ADJUST), (), None),
        (0, "CLINICIAN", "درمانگر توان‌بخشی", clinician, (), staff.staff[0].resource_id),
        (1, "CLINICIAN_PEER", "همکار درمانگر توان‌بخشی", clinician, (), staff.staff[1].resource_id),
    )
    password_hash = hash_password(DEMO_SHARED_PASSWORD)
    for index, code, label, permissions, departments, provider in roles:
        role = demo_uuid(seed, "acceptance_role", index)
        account = demo_uuid(seed, "staff_account", index)
        await conn.execute("""
            INSERT INTO tenant_roles(id,tenant_id,role_code,role_name,is_system_defined,created_at_utc)
            VALUES ($1,$2,$3,$4,false,$5)
        """, role, tenant, code, label, now)
        await conn.execute("""
            UPDATE user_accounts SET password_hash_argon2id=$3 WHERE tenant_id=$1 AND id=$2
        """, tenant, account, password_hash)
        await conn.execute("""
            INSERT INTO user_role_assignments(id,tenant_id,user_account_id,role_id,assigned_at_utc)
            VALUES ($1,$2,$3,$4,$5)
        """, demo_uuid(seed, "acceptance_assigned", index), tenant, account, role, now)
        for permission in permissions:
            grant = demo_uuid(seed, f"acceptance_grant_{permission}", index)
            await conn.execute("""
                INSERT INTO role_permission_assignments(id,tenant_id,role_id,permission_code,granted_at_utc)
                VALUES ($1,$2,$3,$4,$5)
            """, grant, tenant, role, permission, now)
            department_scopes = tuple(department_id(seed, i) for i in departments) or (None,)
            for scope_index, department in enumerate(department_scopes):
                # Practitioner self-access is established by its account-to-staff identity.
                # Apply the provider filter to appointment permissions and preserve course-team sharing.
                provider_scope = provider if permission in (
                    p.APPOINTMENTS_LIST, p.APPOINTMENTS_VIEW_DETAILS, p.APPOINTMENTS_COMPLETE,
                ) else None
                await conn.execute("""
                    INSERT INTO role_permission_scopes(id,tenant_id,role_permission_assignment_id,
                        scope_mode,department_id,provider_resource_id,created_by_user_id,created_at_utc)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
                """, demo_uuid(seed, f"acceptance_scope_{permission}_{index}", scope_index),
                    tenant, grant, "FILTER" if department or provider_scope else "ALL",
                    department, provider_scope, operator, now)

    today = now.astimezone(TEHRAN).date()
    # Working-hours storage follows the settings API: Monday=0, HH:MM windows.
    for index, (practitioner, hour) in enumerate([(None, 8)] + [
        (staff.staff[i].resource_id, WORK_STARTS[i]) for i in range(10)
    ]):
        hours = [{"start": f"{hour:02d}:00", "end": f"{19 if practitioner is None else hour + 9:02d}:00"}]
        weekly = {str(day): hours if day != 4 else [] for day in range(7)}
        exceptions = {today.isoformat(): hours} if today.isoweekday() == 5 else {}
        await conn.execute("""
            INSERT INTO operational_working_hours(id,tenant_id,practitioner_resource_id,weekly,
                                                  exceptions,version,updated_at_utc)
            VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,1,$6)
        """, demo_uuid(seed, "acceptance_hours", index), tenant, practitioner,
            json.dumps(weekly), json.dumps(exceptions), now)


async def persist_acceptance_share_rules(
    conn: asyncpg.Connection, tenant: UUID, seed: int, staff: PeopleBundle,
    catalog: CatalogBundle, operator: UUID, now: datetime,
) -> None:
    rules = (
        (0, 1, "PERCENT_BPS", 2000, "AFFECTS_SHARE", PAST_DAYS + 3),
        (0, 2, "PERCENT_BPS", 2500, "AFFECTS_SHARE", 7),
        (1, 1, "FIXED_IRR", 85_000, "CLINIC_FUNDED", PAST_DAYS + 3),
    )
    await conn.executemany("""
        INSERT INTO practitioner_share_rule_versions(id,tenant_id,staff_profile_id,service_id,version,
            rule_kind,rule_value,discount_policy,is_active,created_by_user_id,created_at_utc)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10)
    """, [(demo_uuid(seed, "acceptance_share", i), tenant, staff.staff[provider].id, catalog.services[0].id,
           version, kind, value, policy, operator, now - timedelta(days=age))
          for i, (provider, version, kind, value, policy, age) in enumerate(rules)])


async def persist_acceptance_course(
    conn: asyncpg.Connection, tenant: UUID, seed: int, appointments: list[AppointmentRow],
    mappings: dict[UUID, UUID], operator: UUID, now: datetime,
) -> None:
    cases = {a.case_key: a for a in appointments if a.case_key}
    history = [cases["FIN-03"], cases["FIN-04"]]
    booked = cases["COURSE-NEXT"]
    primary = history[0].practitioner_resource_id
    course = demo_uuid(seed, "acceptance_course", 0)
    started = history[0].start_utc - timedelta(days=1)
    await conn.execute("""
        INSERT INTO treatment_courses(id,tenant_id,patient_id,service_id,planned_sessions,
            completed_session_count,status,interval_kind,interval_value,created_at_utc,updated_at_utc,
            next_suggested_date_tehran,last_completion_date_tehran)
        VALUES ($1,$2,$3,$4,4,2,'ACTIVE','FIXED_DAYS',7,$5,$6,$7,$8)
    """, course, tenant, booked.patient_id, booked.service_id, started, now,
        booked.start_utc.astimezone(TEHRAN).date(), history[-1].end_utc.astimezone(TEHRAN).date())
    for i, resource in enumerate((primary, booked.practitioner_resource_id)):
        await conn.execute("""
            INSERT INTO treatment_course_team_versions(id,tenant_id,course_id,practitioner_mapping_id,
                 version,is_active,can_share_notes,operator_user_id,recorded_at_utc)
            VALUES ($1,$2,$3,$4,1,true,true,$5,$6)
        """, demo_uuid(seed, "acceptance_course_member", i), tenant, course, mappings[resource], operator, started)
    for i, appointment in enumerate((*history, booked), start=1):
        complete = i < 3
        record = await conn.fetchval("""
            SELECT id FROM service_records WHERE tenant_id=$1 AND appointment_id=$2 AND record_kind='PERFORMED'
        """, tenant, appointment.id) if complete else None
        await conn.execute("""
            INSERT INTO treatment_course_sessions(id,tenant_id,course_id,patient_id,service_id,session_no,
                status,appointment_id,service_record_id,completion_tehran_date,completion_at_utc,
                created_at_utc,updated_at_utc)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        """, demo_uuid(seed, "acceptance_session", i), tenant, course, booked.patient_id, booked.service_id,
            i, "COMPLETED" if complete else "BOOKED", appointment.id, record,
            appointment.end_utc.astimezone(TEHRAN).date() if complete else None,
            appointment.end_utc if complete else None, min(now, appointment.start_utc), now)

    follow_up = "ادامه تمرین‌های خانگی با شدت ملایم تا جلسه آینده."
    await conn.execute("""
        INSERT INTO encounter_clinical_notes(id,tenant_id,appointment_id,author_account_id,
            body,follow_up_date,created_at_utc,shared_course_id,show_in_report)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)
    """, demo_uuid(seed, "acceptance_clinical_note", 0), tenant, history[-1].id,
        demo_uuid(seed, "staff_account", 0), follow_up, booked.start_utc.astimezone(TEHRAN).date(),
        history[-1].end_utc, course)
    await conn.execute("""
        INSERT INTO appointment_operational_notes(id,tenant_id,appointment_id,note_kind,body,
            show_in_report,author_user_id,created_at_utc)
        VALUES ($1,$2,$3,'FOLLOW_UP','پیش از مراجعه برای تأیید ساعت تماس بگیرید.',$4,$5,$6)
    """, demo_uuid(seed, "acceptance_operational_note", 0), tenant, booked.id, True, operator, now)
    history_notes = (
        "کد رهگیری تماس اولیه روی برگه پذیرش ثبت شد.",
        "بیمار تماس پیامکی را برای هماهنگی ترجیح داد.",
        "نشانی بخش از راه پیامک ارسال شد.",
        "مسیر ورودی همکف به همراه بیمار توضیح داده شد.",
        "درخواست دسترسی به آسانسور ثبت شد.",
        "ساعت پایان تقریبی جلسه به همراه اعلام شد.",
        "بیمار فاصلهٔ زمانی تا مراجعهٔ بعدی را پرسید.",
        "برگهٔ نوبت در پروندهٔ پذیرش بایگانی شد.",
        "شمارهٔ تماس جایگزین بدون تغییر پرونده بررسی شد.",
        "درخواست رسید کاغذی به مسئول صندوق منتقل شد.",
        "بیمار زمان دریافت نسخهٔ صورتحساب را پیگیری کرد.",
        "زمان تماس مجدد با مسئول پذیرش هماهنگ شد.",
        "پاسخ پرسش دربارهٔ موقعیت بخش ثبت شد.",
        "مسیر ورود جایگزین در صورت بسته‌بودن در توضیح داده شد.",
        "درخواست صندلی برای همراه به پذیرش بخش منتقل شد.",
        "مسیر پیگیری نوبت بعدی به بیمار اعلام شد.",
        "دسترسی به پرونده از میز پذیرش بررسی شد.",
        "مسئول شیفت پیام پیگیری را دریافت کرد.",
        "نام بخش روی برگهٔ نوبت تطبیق داده شد.",
        "درخواست زمان صبح برای مراجعهٔ بعدی ثبت شد.",
        "بیمار یادآوری روز قبل را تأیید کرد.",
        "توضیح شیوهٔ دریافت رسید به همراه ارائه شد.",
        "بیمار امکان تماس با بخش را بررسی کرد.",
        "درخواست اطلاعات جای پارک پاسخ داده شد.",
        "بیمار دریافت پیام نشانی را تأیید کرد.",
        "ترجیح تماس بعد از ظهر به مسئول شیفت منتقل شد.",
        "برگهٔ راهنمای پذیرش در اختیار بیمار قرار گرفت.",
        "هماهنگی جلسهٔ بعدی به کارشناس بخش ارجاع شد.",
        "درخواست یک نسخه از برگهٔ نوبت ثبت شد.",
        "مسیر پیگیری پرسش‌های مالی اعلام شد.",
        "پایان تماس پیگیری نوبت در پرونده ثبت شد.",
    )
    await conn.executemany("""
        INSERT INTO appointment_operational_notes(id,tenant_id,appointment_id,note_kind,body,
            show_in_report,author_user_id,created_at_utc)
        VALUES ($1,$2,$3,'FOLLOW_UP',$4,$5,$6,$7)
    """, [
        (demo_uuid(seed, "acceptance_operational_note", index), tenant, history[-1].id,
         note, index % 3 == 1, operator, history[-1].end_utc + timedelta(seconds=index))
        for index, note in enumerate(history_notes, start=1)
    ])


async def persist_acceptance_stock_cases(
    conn: asyncpg.Connection, tenant: UUID, seed: int, catalog: CatalogBundle,
    operator: UUID, now: datetime,
) -> None:
    today = now.astimezone(TEHRAN).date()
    received = now - timedelta(days=8)
    # The first lot has 2.50 mL. One 3.25 mL service uses 2.50 from it
    # and 0.75 from the next eligible lot. The expired lot is never eligible.
    extra_lots = (
        (0, "ژل-دیرتر", 65, 550, 2, "AVAILABLE"),
        (0, "ژل-منقضی", -3, 150, 2, "QUARANTINE"),
        (2, "چسب-بازرسی", 42, 4, 0, "QUARANTINE"),
    )
    for index, (item_index, label, expiry, quantity, scale, status) in enumerate(extra_lots):
        item = demo_uuid(seed, "inv_item", item_index)
        lot = demo_uuid(seed, "acceptance_lot", index)
        await conn.execute("""
            INSERT INTO inventory_lots(id,tenant_id,item_id,lot_code,is_lot_tracked,requires_expiry,
                expires_on,lot_status,received_at_utc,created_at_utc,updated_at_utc,aggregate_version)
            VALUES ($1,$2,$3,$4,true,true,$5,'AVAILABLE',$6,$6,$6,1)
        """, lot, tenant, item, label, today + timedelta(days=expiry), received)
        await conn.execute("""
            INSERT INTO stock_movements(id,tenant_id,item_id,lot_id,movement_kind,quantity_delta,
                quantity_scale,reason_code,operator_user_id,actor_type,actor_id,correlation_id,
                occurred_at_utc,created_at_utc)
            VALUES ($1,$2,$3,$4,'PURCHASE_RECEIPT',$5,$6,'تحویل از انبار مرکزی',$7,
                    'STAFF_USER',$7,$8,$9,$9)
        """, demo_uuid(seed, "acceptance_receipt", index), tenant, item, lot, quantity, scale,
            operator, demo_uuid(seed, "acceptance_stock_ref", index), received)
        if status != "AVAILABLE":
            label = "انقضا در زمان بازرسی" if expiry < 0 else "نیازمند بررسی بسته‌بندی"
            await conn.execute("""
                INSERT INTO inventory_lot_state_events(id,tenant_id,item_id,lot_id,old_status,
                    new_status,reason_code,operator_user_id,occurred_at_utc,created_at_utc)
                VALUES ($1,$2,$3,$4,'AVAILABLE',$5,$6,$7,$8,$8)
            """, demo_uuid(seed, "acceptance_lot_state", index), tenant, item, lot, status, label, operator, now)
            await conn.execute("""
                UPDATE inventory_lots SET lot_status=$3,aggregate_version=2,updated_at_utc=$4
                WHERE tenant_id=$1 AND id=$2
            """, tenant, lot, status, now)

    await conn.execute("""
        UPDATE inventory_items SET low_stock_threshold_scaled=5 WHERE tenant_id=$1 AND id=$2
    """, tenant, demo_uuid(seed, "inv_item", 1))
    await conn.execute("""
        INSERT INTO service_item_suggestions(id,tenant_id,service_id,inventory_item_id,
            default_quantity_scaled,quantity_scale,bom_version,is_active,created_at_utc)
        VALUES ($1,$2,$3,$4,325,2,'acceptance-v1',true,$5)
    """, demo_uuid(seed, "acceptance_bom", 0), tenant, catalog.services[2].id,
        demo_uuid(seed, "inv_item", 0), now)

    from clinic_ecosystem.application.treatment_courses.course_defaults import CourseDefaults
    for index, sessions in [(0, 5), (1, 6), (2, 10), (13, 4)]:
        terms = CourseDefaults(sessions=sessions, allow_count=True, interval_value=7, advance_some=True, advance_all=True)
        await conn.execute("""
            INSERT INTO desk_service_policy(tenant_id,service_id,mode,capacity,online_capacity,
                                            first_minute,last_minute,version,course_defaults)
            VALUES($1,$2,'FREE',1,1,480,1080,1,$3::jsonb)
        """,tenant,catalog.services[index].id,terms.model_dump_json())
    for index,(service,item,quantity) in enumerate([(1,13,2),(1,14,1),(8,1,1),(8,2,1)],1):
        await conn.execute("""
            INSERT INTO service_item_suggestions(id,tenant_id,service_id,inventory_item_id,
                default_quantity_scaled,quantity_scale,bom_version,is_active,created_at_utc)
            VALUES ($1,$2,$3,$4,$5,0,'acceptance-v1',true,$6)
        """,demo_uuid(seed,"acceptance_bom",index),tenant,catalog.services[service].id,
            demo_uuid(seed,"inv_item",item),quantity,now)


async def localize_acceptance_base(conn: asyncpg.Connection, tenant: UUID) -> None:
    """Keep the minimal topology fixtures readable in the manual profile."""
    for code, name in (
        ("CONSULT", "ویزیت آشنایی"),
        ("INACTIVE", "ویزیت دوره‌ای قدیمی"),
        ("NOREQ", "مشاوره کوتاه"),
        ("MULTI", "ارزیابی حضوری مشترک"),
    ):
        await conn.execute("""
            UPDATE services SET service_name=$3 WHERE tenant_id=$1 AND service_code=$2
        """, tenant, code, name)
    for code, name in (
        ("CLINIC_OWNER_ROLE", "مالک کلینیک"),
        ("CLINIC_MANAGER_ROLE", "مدیر کلینیک"),
        ("DEPUTY_ADMIN_ROLE", "معاون مدیر"),
        ("CUSTOM_FRONTDESK", "پذیرش سفارشی"),
        ("RECEPTIONIST", "منشی پذیرش"),
        ("CLERK_NO_PERMS", "کارشناس بدون دسترسی"),
        ("OVERBOOK_ONLY", "مجوز هم‌پوشانی"),
        ("SCHED_NO_OVERBOOK", "پذیرش بدون هم‌پوشانی"),
    ):
        await conn.execute("""
            UPDATE tenant_roles SET role_name=$3 WHERE tenant_id=$1 AND role_code=$2
        """, tenant, code, name)
    for previous, name in (
        ("Room Alpha", "اتاق معاینه پذیرش"),
        ("Room Inactive", "اتاق قدیمی کلینیک"),
        ("Dr Alpha", "دکتر پریسا یوسفی"),
    ):
        await conn.execute("""
            UPDATE bookable_resources SET resource_name=$3 WHERE tenant_id=$1 AND resource_name=$2
        """, tenant, previous, name)
    await conn.execute("""
        UPDATE tenant_persons SET last_name='انصاری'
        WHERE tenant_id=$1 AND first_name='پویا' AND last_name='Alpha'
    """, tenant)


async def persist_acceptance_package(
    conn: asyncpg.Connection, tenant: UUID, seed: int, appointment: AppointmentRow, operator: UUID, shift: UUID,
) -> None:
    """Create an authentic typed package, one real installment and one redemption."""
    package,invoice,line,receipt,allocation,use = (demo_uuid(seed, f"acceptance_package_{kind}", 0)
                                                  for kind in ("agreement","invoice","line","receipt","allocation","use"))
    department,patient,service = appointment.department_id,appointment.patient_id,appointment.service_id
    agreed_at = appointment.created_at - timedelta(days=1)
    paid_at = agreed_at + timedelta(hours=1)
    performed_at = appointment.end_utc
    record = await conn.fetchval("""
        SELECT id FROM effective_service_records WHERE tenant_id=$1 AND appointment_id=$2 AND record_kind='PERFORMED'
    """,tenant,appointment.id)
    if record is None:
        raise RuntimeError("The acceptance package requires the seeded effective service record")
    async with conn.transaction():
        await conn.execute("""
            INSERT INTO invoice_documents
                (id,tenant_id,status,beneficiary_patient_id,department_id,currency_code,aggregate_version,created_at_utc,updated_at_utc)
            VALUES ($1,$2,'DRAFT',$3,$4,'IRR',1,$5,$5)
        """,invoice,tenant,patient,department,agreed_at)
        await conn.execute("""
            INSERT INTO invoice_lines (id,tenant_id,invoice_id,beneficiary_patient_id,line_no,line_status,department_id,line_kind,
                description_snapshot,code_snapshot,quantity_scaled,quantity_scale,unit_code_snapshot,unit_price_irr,gross_service_amount,
                patient_payable_amount,pricing_rule_version,payer_policy_version,revenue_policy_version,created_at_utc)
            VALUES ($1,$2,$3,$4,1,'ACTIVE',$5,'PACKAGE','بسته دو جلسه‌ای مراقبت','PKG-ACCEPTANCE',1,0,'EA',500000,500000,
                500000,'price-v1','payer-v1','rev-v1',$6)
        """,line,tenant,invoice,patient,department,agreed_at)
        await conn.execute("""
            INSERT INTO treatment_package_agreements (
              id,tenant_id,patient_id,department_id,invoice_id,invoice_line_id,agreement_reference,title,
              agreed_irr,maximum_cancellation_fee_irr,units_count,operator_user_id,recorded_at_utc)
            VALUES ($1,$2,$3,$4,$5,$6,'توافق پذیرش 01','بسته دو جلسه‌ای مراقبت',500000,0,2,$7,$8)
        """,package,tenant,patient,department,invoice,line,operator,agreed_at)
        await conn.execute("""
            INSERT INTO treatment_package_units (tenant_id,package_id,ordinal,service_id,weight,value_irr)
            SELECT $1,$2,n,$3,1,250000 FROM generate_series(1,2) n
        """,tenant,package,service)
        await conn.execute("""
            UPDATE invoice_documents SET status='POSTED',invoice_number='ACCEPT-PACKAGE-01',issued_at_utc=$3,
              posted_at_utc=$3,posted_by_user_id=$4,updated_at_utc=$3,aggregate_version=2 WHERE tenant_id=$1 AND id=$2
        """,tenant,invoice,agreed_at,operator)
        await conn.execute("""
            INSERT INTO payment_receipts (
              id,tenant_id,receipt_number,amount_irr,currency_code,payment_method,occurred_at_utc,operator_user_id,actor_type,actor_id,
              correlation_id,payer_patient_id,credit_beneficiary_patient_id,payer_source,department_id,shift_id,verified_at_utc,created_at_utc)
            VALUES ($1,$2,'ACCEPT-PACKAGE-PAY-01',200000,'IRR','CASH',$3,$4,'STAFF_USER',$4,$1,$5,$5,'patient',$6,$7,$3,$3)
        """,receipt,tenant,paid_at,operator,patient,department,shift)
        await conn.execute("""
            INSERT INTO receipt_allocations (
              id,tenant_id,receipt_id,invoice_id,invoice_line_id,allocation_kind,amount_irr,operator_user_id,correlation_id,
              occurred_at_utc,created_at_utc)
            VALUES ($1,$2,$3,$4,$5,'APPLY',200000,$6,$1,$7,$7)
        """,allocation,tenant,receipt,invoice,line,operator,paid_at)
        await conn.execute("""
            INSERT INTO treatment_package_uses
              (id,tenant_id,package_id,unit_ordinal,service_record_id,operator_user_id,recorded_at_utc)
            VALUES ($1,$2,$3,1,$4,$5,$6)
        """,use,tenant,package,record,operator,performed_at)
