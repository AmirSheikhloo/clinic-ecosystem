"""Bind a reservation to the existing course aggregate inside the booking transaction."""

import json
from datetime import datetime, timedelta, timezone

from sqlalchemy import text
from .course_defaults import CourseDefaults

from clinic_ecosystem.application.shared.errors import Conflict
from clinic_ecosystem.application.treatment_courses.service import (
    TreatmentCourseService,
)
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.treatment_courses import (
    SqlTreatmentCourseStore,
)
from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7


async def reserve(
    session, *, tenant, patient, actor, appointment, line, providers, new_groups
):
    choice = line.course
    service = line.service_id
    zone = require_tehran_zoneinfo()
    day = line.start_at_utc.astimezone(zone).date()
    today = datetime.now(zone).date()
    store = SqlTreatmentCourseStore(session)
    course_id = choice.course_id
    if choice.new_group and choice.new_group in new_groups:
        course_id, first = new_groups[choice.new_group]
        if first != choice:
            raise Conflict("Group policy mismatch", code="course_version_conflict")
    created = course_id is None
    if created:
        # Serialize a first booking with a concurrent first policy save.
        await session.execute(text("SELECT id FROM services WHERE tenant_id=:t AND id=:s FOR SHARE"),
                              {"t":tenant, "s":service})
        policy = (
            (
                await session.execute(
                    text("""
            SELECT course_defaults,version FROM desk_service_policy
            WHERE tenant_id=:t AND service_id=:s FOR SHARE
        """),
                    {"t": tenant, "s": service},
                )
            )
            .mappings()
            .one_or_none()
        )
        if choice.policy_version != (policy["version"] if policy else 0):
            raise Conflict("Course defaults changed", code="course_version_conflict")
        terms = dict(policy["course_defaults"]) if policy else CourseDefaults().model_dump()
        count = choice.sessions
        if (
            not count
            or (not terms["sessions"] and not terms["allow_custom"])
            or (
                terms["sessions"]
                and count != terms["sessions"]
                and not terms["allow_count"]
            )
        ):
            raise Conflict("Invalid session agreement", code="course_count_forbidden")
        if terms["same_provider"] and not providers:
            raise Conflict("Practitioner required", code="course_provider_mismatch")
        terms["providers"] = sorted(map(str, providers))
        course = await TreatmentCourseService(session).enroll_pay_per_session(
            tenant_id=tenant,
            patient_id=patient,
            service_id=service,
            template_version_id=None,
            planned_sessions=count,
            interval_kind=terms["interval_kind"],
            interval_value=terms["interval_value"],
            reminder_lead_days=terms["lead"],
            actor_user_id=actor,
        )
        course_id = course["id"]
        if choice.new_group:
            new_groups[choice.new_group] = (course_id, choice)
        until = (
            today + timedelta(days=terms["validity_days"] - 1)
            if terms["validity_days"]
            else None
        )
        await session.execute(
            text("""
            UPDATE treatment_courses SET desk_terms=CAST(:terms AS jsonb),valid_through=:until,
                scheduling_mode=:mode, fixed_anchor=:anchor WHERE tenant_id=:t AND id=:id
        """),
            dict(
                terms=json.dumps(terms),
                until=until,
                mode=terms["scheduling_mode"],
                anchor=day,
                t=tenant,
                id=course_id,
            ),
        )
    course = await store.get_course_for_update(tenant, course_id)
    if (
        course["patient_id"] != patient
        or course["service_id"] != service
        or course["status"] != "ACTIVE"
        or course["valid_through"]
        and max(today, day) > course["valid_through"]
    ):
        raise Conflict("Course unavailable", code="course_not_active")
    terms = course["desk_terms"]
    if terms.get("same_provider") and terms["providers"] != sorted(map(str, providers)):
        raise Conflict("Different practitioner", code="course_provider_mismatch")
    number = await store.first_available_completion_slot(
        tenant_id=tenant, course_id=course_id, planned=course["planned_sessions"]
    )
    await session.execute(
        text("""
        INSERT INTO treatment_course_sessions(id,tenant_id,course_id,patient_id,service_id,session_no,
            appointment_id,status,created_at_utc,updated_at_utc)
        VALUES (:id,:t,:c,:p,:s,:n,:a,'BOOKED',now(),now())
    """),
        dict(
            id=new_uuid7(),
            t=tenant,
            c=course_id,
            p=patient,
            s=service,
            n=number,
            a=appointment,
        ),
    )
    await session.execute(
        text("""
        UPDATE treatment_courses SET aggregate_version=aggregate_version+1,updated_at_utc=now()
        WHERE tenant_id=:t AND id=:c
    """),
        dict(t=tenant, c=course_id),
    )
    await SqlAuditStore(session).append(
        tenant_id=tenant,
        actor_type="USER_ACCOUNT",
        actor_id=actor,
        operation="course.session_reserved",
        target_type="treatment_course",
        target_id=course_id,
        details={
            "appointment": str(appointment),
            "session": number,
            "created": created,
            "planned": course["planned_sessions"],
        },
    )


async def on_outcome(session, actor, appointment, outcome, record=None):
    tenant = actor.tenant_id
    if not await session.scalar(
        text("SELECT to_regclass('public.desk_service_policy') IS NOT NULL")
    ):
        return
    row = (
        (
            await session.execute(
                text("""
        SELECT c.id,c.desk_terms,s.session_no,s.id AS session_id FROM treatment_course_sessions s
        JOIN treatment_courses c ON c.tenant_id=s.tenant_id AND c.id=s.course_id
        WHERE s.tenant_id=:t AND s.appointment_id=:a AND s.status='BOOKED' FOR UPDATE OF c,s
    """),
                dict(t=tenant, a=appointment),
            )
        )
        .mappings()
        .one_or_none()
    )
    if not row:
        if outcome == "COMPLETED" and await session.scalar(
            text("""
            SELECT 1 FROM treatment_course_sessions WHERE tenant_id=:t AND appointment_id=:a
            AND status='VOIDED' LIMIT 1
        """),
            dict(t=tenant, a=appointment),
        ):
            raise Conflict(
                "Reconcile the cancelled session first",
                code="correction_linked_facts_require_review",
            )
        return
    deduct = False
    if outcome == "COMPLETED":
        if not record:
            raise Conflict(
                "Performed record required", code="course_performance_required"
            )
        await TreatmentCourseService(session).record_session_completion(
            tenant_id=tenant,
            course_id=row["id"],
            service_record_id=record,
            appointment_id=appointment,
            idempotency_key=f"desk-performed:{record}",
        )
    else:
        deduct = row["desk_terms"].get(
            "deduct_cancel" if outcome == "CANCELLED" else "deduct_absence", False
        )
        await session.execute(
            text("""
            UPDATE treatment_course_sessions SET status='VOIDED',void_reason=:outcome,
                forfeited=:deduct,updated_at_utc=now() WHERE tenant_id=:t AND id=:id
        """),
            dict(t=tenant, id=row["session_id"], outcome=outcome, deduct=deduct),
        )
        await session.execute(
            text("""
            UPDATE treatment_courses SET aggregate_version=aggregate_version+1,updated_at_utc=now(),
                voided_session_count=voided_session_count+1 WHERE tenant_id=:t AND id=:id
        """),
            dict(t=tenant, id=row["id"]),
        )
    await SqlAuditStore(session).append(
        tenant_id=tenant,
        actor_type="USER_ACCOUNT",
        actor_id=actor.account_id,
        operation="course.session_outcome",
        target_type="treatment_course",
        target_id=row["id"],
        details={
            "appointment": str(appointment),
            "session": row["session_no"],
            "before": "BOOKED",
            "after": outcome,
            "deducted": deduct,
        },
    )


async def check_move(session, tenant, appointment, start):
    if not await session.scalar(
        text("SELECT to_regclass('public.desk_service_policy') IS NOT NULL")
    ):
        return
    row = (
        (
            await session.execute(
                text("""
        SELECT c.valid_through,c.status FROM treatment_course_sessions s
        JOIN treatment_courses c ON c.tenant_id=s.tenant_id AND c.id=s.course_id
        WHERE s.tenant_id=:tenant AND s.appointment_id=:appointment AND s.status='BOOKED' FOR UPDATE OF c
    """),
                dict(tenant=tenant, appointment=appointment),
            )
        )
        .mappings()
        .one_or_none()
    )
    if row and (
        row["status"] != "ACTIVE"
        or row["valid_through"]
        and start.astimezone(require_tehran_zoneinfo()).date() > row["valid_through"]
    ):
        raise Conflict("Course unavailable on that date", code="course_not_active")
