"""Clinical encounter projection for a practitioner assigned through a resource."""

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, ValidationFailed
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.application.treatment_courses.service import TreatmentCourseService
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.permissions import appointment_scope_predicate
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.dependencies import AuthenticatedPrincipal, get_authenticated_principal, get_uow
from clinic_ecosystem.presentation.http.note_query import NoteQuery
from clinic_ecosystem.presentation.http.scope_access import deny, load_scopes
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/appointments", tags=["clinical-encounters"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]

# The authenticated person must be linked to an active staff profile and an
# active practitioner mapping for one of the recorded appointment allocations.
_ASSIGNED = """EXISTS (
    SELECT 1 FROM appointment_resource_allocations r
    JOIN staff_practitioner_resources m ON m.tenant_id=r.tenant_id AND m.bookable_resource_id=r.resource_id AND m.is_active
    JOIN staff_profiles p ON p.tenant_id=m.tenant_id AND p.id=m.staff_profile_id AND p.is_active
    WHERE r.tenant_id=a.tenant_id AND r.appointment_id=a.id AND p.person_id=:person
)"""
_MY_TEAM = """
    SELECT t.course_id,bool_or(t.can_share_notes) AS can_share_notes FROM current_treatment_course_team t
    JOIN staff_practitioner_resources m
      ON m.tenant_id=t.tenant_id AND m.id=t.practitioner_mapping_id AND m.is_active
    JOIN staff_profiles p ON p.tenant_id=m.tenant_id AND p.id=m.staff_profile_id AND p.is_active
    WHERE t.tenant_id=:tenant AND t.is_active AND p.person_id=:person
    GROUP BY t.course_id
"""


class ClinicalNoteIn(BaseModel):
    body: str | None = Field(default=None, max_length=2000)
    follow_up_date: date | None = None
    shared_course_id: UUID | None = None
    show_in_report: bool = False


class ClinicalNoteRetractionIn(BaseModel):
    reason: str = Field(min_length=1,max_length=200)


class ClinicalSessionIn(BaseModel):
    course_id: UUID
    expected_version: int = Field(ge=1)


async def _encounter_access(principal: Principal, uow: Uow, appointment_id: UUID, permission: str) -> dict:
    scopes = await load_scopes(principal, uow, permission)
    if not scopes:
        deny()
    if not await uow.session.scalar(text("SELECT to_regclass('public.current_treatment_course_team') IS NOT NULL")):
        raise Conflict("Clinical note schema unavailable", code="ops_schema_unavailable")
    params = {"tenant": principal.claims.tenant_id, "person": principal.account.person_id,
              "appointment": appointment_id, "author": principal.account.id}
    scope = appointment_scope_predicate(scopes, params)
    row = (await uow.session.execute(text(f"""
        SELECT a.beneficiary_patient_id AS patient,a.status,a.service_id AS service,a.department_id AS department,
               (a.status IN ('CHECKED_IN', 'COMPLETED') OR
                (a.status = 'CONFIRMED' AND a.scheduled_start_at_utc <= now())) AS note_stage_open
        FROM appointments a
        WHERE a.tenant_id=:tenant AND a.id=:appointment AND ({scope}) AND ({_ASSIGNED})
    """), params)).mappings().one_or_none()
    if row is None:
        deny()
    return {**params, **dict(row), "scope": scope}


async def available_clinical_encounter(
    principal: Principal, uow: Uow, appointment_id: UUID, *, permission: str = perm.PRACTITIONER_CLINICAL_VIEW,
) -> bool:
    try:
        await _encounter_access(principal,uow,appointment_id,permission)
    except (HTTPException, Conflict) as exc:
        if (isinstance(exc, HTTPException) and exc.status_code == 403) or (
            isinstance(exc, Conflict) and exc.code == "ops_schema_unavailable"
        ):
            return False
        raise
    return True


def _own_appointments(context: dict) -> str:
    return f"""SELECT a.id FROM appointments a WHERE a.tenant_id=:tenant AND a.beneficiary_patient_id=:patient
                AND ({context['scope']}) AND ({_ASSIGNED})"""


@router.get("/clinical-encounter/assigned-course-progress")
async def assigned_course_progress(principal: Principal, uow: Uow) -> dict:
    scopes = await load_scopes(principal,uow,perm.PRACTITIONER_CLINICAL_VIEW)
    if not scopes:
        deny()
    if not await uow.session.scalar(text("SELECT to_regclass('public.current_treatment_course_team') IS NOT NULL")):
        raise Conflict("Course team schema unavailable",code="ops_schema_unavailable")
    params = {"tenant":principal.claims.tenant_id,"person":principal.account.person_id}
    predicate = appointment_scope_predicate(scopes,params)
    rows = (await uow.session.execute(text(f"""
        SELECT c.id,s.service_name,concat_ws(' ',person.first_name,person.last_name) AS patient_name,
          c.planned_sessions,c.completed_session_count AS completed_sessions,c.status,
          c.next_suggested_date_tehran AS next_suggested_date,encounter.appointment_id,encounter.appointment_date
        FROM ({_MY_TEAM}) member
        JOIN treatment_courses c ON c.tenant_id=:tenant AND c.id=member.course_id
        JOIN services s ON s.tenant_id=c.tenant_id AND s.id=c.service_id
        JOIN patient_profiles p ON p.tenant_id=c.tenant_id AND p.id=c.patient_id
        JOIN tenant_persons person ON person.tenant_id=p.tenant_id AND person.id=p.person_id
        JOIN LATERAL (
          SELECT a.id AS appointment_id,(a.scheduled_start_at_utc AT TIME ZONE 'Asia/Tehran')::date AS appointment_date
          FROM appointments a WHERE a.tenant_id=c.tenant_id AND a.beneficiary_patient_id=c.patient_id
            AND a.service_id=c.service_id AND ({predicate}) AND ({_ASSIGNED})
          ORDER BY a.scheduled_start_at_utc DESC,a.id LIMIT 1
        ) encounter ON true
        WHERE c.status IN ('ACTIVE','REASSESSMENT_REQUIRED','PAUSED')
        ORDER BY c.next_suggested_date_tehran NULLS LAST,c.id LIMIT 15
    """),params)).mappings().all()
    return {"items":[dict(row) for row in rows]}


@router.get("/{appointment_id}/clinical-encounter")
async def get_clinical_encounter(appointment_id: UUID, principal: Principal, uow: Uow, query: Annotated[NoteQuery, Query()]) -> dict:
    context = await _encounter_access(principal,uow,appointment_id,perm.PRACTITIONER_CLINICAL_VIEW)
    own = _own_appointments(context)
    notes = (await uow.session.execute(text(f"""
        SELECT n.id,n.appointment_id,
          CASE WHEN retracted.id IS NULL THEN n.body END AS body,
          CASE WHEN retracted.id IS NULL THEN n.follow_up_date END AS follow_up_date,
          n.created_at_utc,n.shared_course_id,n.show_in_report,
          (retracted.id IS NULL AND n.author_account_id=:author) AS can_retract,
          retracted.created_at_utc AS retracted_at_utc,retracted.reason AS retraction_reason
        FROM encounter_clinical_notes n JOIN appointments source
          ON source.tenant_id=n.tenant_id AND source.id=n.appointment_id
        LEFT JOIN encounter_clinical_note_retractions retracted
          ON retracted.tenant_id=n.tenant_id AND retracted.note_id=n.id
        WHERE n.tenant_id=:tenant AND (
          (n.shared_course_id IS NULL AND n.author_account_id=:author AND n.appointment_id IN ({own}))
          OR (
            source.department_id IS NOT DISTINCT FROM CAST(:department AS uuid)
            AND EXISTS (
              SELECT 1 FROM treatment_courses c JOIN ({_MY_TEAM}) member ON member.course_id=c.id
              WHERE c.tenant_id=:tenant AND c.id=n.shared_course_id AND c.patient_id=:patient AND
                c.service_id=:service AND member.can_share_notes
            )
          )
        ) AND (retracted.id IS NULL OR n.author_account_id=:author)
          AND (NOT :report_only OR (retracted.id IS NULL AND n.show_in_report))
          AND (:note_query='' OR (retracted.id IS NULL AND strpos(lower(n.body), lower(:note_query))>0))
        ORDER BY n.created_at_utc DESC,n.id DESC LIMIT :note_limit OFFSET :note_offset
    """), {**context,**query.sql_params()})).mappings().all()
    items, has_more = query.read_page(notes)
    if query.report_only:
        return {"notes":items,"has_more":has_more,"history":[],"courses":[]}
    history = (await uow.session.execute(text(f"""
        SELECT sr.appointment_id,s.service_name,sr.occurred_at_utc
        FROM effective_service_records sr JOIN ({own}) own ON own.id=sr.appointment_id
        JOIN services s ON s.tenant_id=sr.tenant_id AND s.id=sr.service_id
        WHERE sr.tenant_id=:tenant AND sr.record_kind='PERFORMED'
        ORDER BY sr.occurred_at_utc DESC,sr.id DESC LIMIT 25
    """), context)).mappings().all()
    courses = (await uow.session.execute(text(f"""
        WITH related AS (
          SELECT t.course_id, count(*) AS completed FROM treatment_course_sessions t
          JOIN effective_service_records sr ON sr.id=t.service_record_id AND sr.tenant_id=t.tenant_id
          WHERE t.tenant_id=:tenant AND t.status='COMPLETED' AND sr.appointment_id IN ({own})
          GROUP BY t.course_id
        )
        SELECT c.id,s.service_name,COALESCE(related.completed,0) AS related_completed_sessions,c.aggregate_version,
          CASE WHEN member.course_id IS NOT NULL THEN c.planned_sessions END AS planned_sessions,
          CASE WHEN member.course_id IS NOT NULL THEN c.completed_session_count END AS completed_sessions,
          CASE WHEN member.course_id IS NOT NULL THEN c.status END AS course_status,
          CASE WHEN member.course_id IS NOT NULL THEN c.next_suggested_date_tehran END AS next_suggested_date,
          COALESCE(member.can_share_notes,false) AS can_share_notes,
          (c.status IN ('ACTIVE','REASSESSMENT_REQUIRED') AND c.service_id=:service AND EXISTS (
            SELECT 1 FROM effective_service_records current_record
            WHERE current_record.tenant_id=:tenant AND current_record.appointment_id=:appointment
              AND current_record.record_kind='PERFORMED'
              AND NOT EXISTS (SELECT 1 FROM treatment_course_sessions taken
                WHERE taken.tenant_id=current_record.tenant_id AND taken.service_record_id=current_record.id
                  AND taken.status='COMPLETED')
          )) AS can_record
        FROM treatment_courses c
        JOIN services s ON s.tenant_id=c.tenant_id AND s.id=c.service_id
        LEFT JOIN related ON related.course_id=c.id
        LEFT JOIN ({_MY_TEAM}) member ON member.course_id=c.id
        WHERE c.tenant_id=:tenant AND c.patient_id=:patient AND c.service_id=:service
          AND (member.course_id IS NOT NULL OR (related.completed>0 AND NOT EXISTS (
            SELECT 1 FROM current_treatment_course_team team WHERE team.tenant_id=c.tenant_id AND team.course_id=c.id)))
        ORDER BY s.service_name,c.id LIMIT 25
    """), context)).mappings().all()
    can_write = context["note_stage_open"] and await available_clinical_encounter(
        principal, uow, appointment_id, permission=perm.PRACTITIONER_CLINICAL_WRITE,
    )
    return {"notes": items, "has_more": has_more, "history": [dict(row) for row in history],
            "courses": [dict(row) for row in courses], "can_write_note": can_write}


@router.post("/{appointment_id}/clinical-encounter/notes")
async def add_clinical_note(appointment_id: UUID, body: ClinicalNoteIn, principal: Principal, uow: Uow,
                            idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None) -> dict:
    await _encounter_access(principal,uow,appointment_id,perm.PRACTITIONER_CLINICAL_VIEW)
    context = await _encounter_access(principal,uow,appointment_id,perm.PRACTITIONER_CLINICAL_WRITE)
    note = (body.body or "").strip() or None
    if note is None and body.follow_up_date is None:
        raise ValidationFailed("A note or a follow-up date is required", code="clinical_note_required")

    async def record() -> dict:
        await uow.session.execute(text("SELECT id FROM appointments WHERE tenant_id=:tenant AND id=:appointment FOR UPDATE"), context)
        checked = await _encounter_access(principal,uow,appointment_id,perm.PRACTITIONER_CLINICAL_WRITE)
        if not checked["note_stage_open"]:
            raise Conflict("Clinical notes require a service encounter", code="clinical_encounter_not_started")
        if body.shared_course_id is not None:
            await _lock_course(uow, checked, body.shared_course_id)
            has_share_grant = await uow.session.scalar(text(f"""
                SELECT EXISTS (SELECT 1 FROM treatment_courses c JOIN ({_MY_TEAM}) member ON member.course_id=c.id
                  WHERE c.tenant_id=:tenant AND c.id=:course AND c.patient_id=:patient
                    AND c.service_id=:service AND member.can_share_notes)
            """), {**checked,"course":body.shared_course_id})
            if not has_share_grant:
                deny()
        note_id = new_uuid7()
        await uow.session.execute(text("""
            INSERT INTO encounter_clinical_notes (id,tenant_id,appointment_id,author_account_id,
              body,follow_up_date,shared_course_id,show_in_report,created_at_utc)
            VALUES (:id,:tenant,:appointment,:author,:body,:follow,:shared,:report,now())
        """), {**checked,"id":note_id,"body":note,"follow":body.follow_up_date,
               "shared":body.shared_course_id,"report":body.show_in_report})
        await SqlAuditStore(uow.session).append(
            tenant_id=checked["tenant"], actor_type="USER_ACCOUNT", actor_id=checked["author"],
            operation="appointment.clinical_note_added", target_type="appointment", target_id=appointment_id,
            details={"id":str(note_id),"has_follow_up":body.follow_up_date is not None,
                     "shared_course_id":str(body.shared_course_id) if body.shared_course_id else None},
        )
        return {"id":str(note_id)}

    result, replayed = await run_idempotent(uow, tenant_id=context["tenant"], principal_id=context["author"],
        scope=f"appointment.clinical_note:{appointment_id}", key=validate_key(idempotency_key),
        request_payload=body.model_dump(mode="json"), action=record)
    return {**result,"replayed":replayed}


@router.post("/{appointment_id}/clinical-encounter/notes/{note_id}/retract")
async def retract_clinical_note(appointment_id: UUID,note_id: UUID,body: ClinicalNoteRetractionIn,
                                principal: Principal,uow: Uow,
                                idempotency_key: Annotated[str | None,Header()] = None) -> dict:
    await _encounter_access(principal,uow,appointment_id,perm.PRACTITIONER_CLINICAL_VIEW)
    context = await _encounter_access(principal,uow,appointment_id,perm.PRACTITIONER_CLINICAL_WRITE)
    reason = body.reason.strip()
    if not reason:
        raise ValidationFailed("A retraction reason is required",code="appointment_note_required")

    async def record() -> dict:
        await uow.session.execute(text("SELECT id FROM appointments WHERE tenant_id=:tenant AND id=:appointment FOR UPDATE"),context)
        params = {**await _encounter_access(principal,uow,appointment_id,perm.PRACTITIONER_CLINICAL_WRITE),"note":note_id}
        note = (await uow.session.execute(text("""
            SELECT n.shared_course_id,r.id AS retraction FROM encounter_clinical_notes n
            LEFT JOIN encounter_clinical_note_retractions r ON r.tenant_id=n.tenant_id AND r.note_id=n.id
            WHERE n.tenant_id=:tenant AND n.appointment_id=:appointment AND n.author_account_id=:author AND n.id=:note
        """),params)).mappings().one_or_none()
        if note is None:
            deny()
        if note["shared_course_id"] is not None:
            await _lock_course(uow,params,note["shared_course_id"])
            allowed = await uow.session.scalar(text(f"""
                SELECT EXISTS (SELECT 1 FROM ({_MY_TEAM}) member WHERE course_id=:course AND can_share_notes)
            """),{**params,"course":note["shared_course_id"]})
            if not allowed:
                deny()
        if note["retraction"] is not None:
            raise Conflict("Clinical note was already retracted",code="appointment_note_retracted")
        event = new_uuid7()
        await uow.session.execute(text("""
            INSERT INTO encounter_clinical_note_retractions(id,tenant_id,note_id,author_account_id,reason,created_at_utc)
            VALUES (:id,:tenant,:note,:author,:reason,now())
        """),{**params,"id":event,"reason":reason})
        await SqlAuditStore(uow.session).append(
            tenant_id=params["tenant"],actor_type="USER_ACCOUNT",actor_id=params["author"],
            operation="appointment.clinical_note_retracted",target_type="appointment",target_id=appointment_id,
            details={"clinical_note_id":str(note_id),"retraction_id":str(event)},
        )
        return {"id":str(event)}

    result,replayed = await run_idempotent(uow,tenant_id=context["tenant"],principal_id=context["author"],
        scope=f"appointment.clinical_note_retract:{appointment_id}:{note_id}",key=validate_key(idempotency_key),
        request_payload=body.model_dump(mode="json"),action=record)
    return {**result,"replayed":replayed}


async def _lock_course(uow: Uow, context: dict, course_id: UUID) -> None:
    await uow.session.execute(text("""
        SELECT id FROM treatment_courses WHERE tenant_id=:tenant AND id=:course
           AND patient_id=:patient AND service_id=:service FOR UPDATE
    """), {**context,"course":course_id})


@router.post("/{appointment_id}/clinical-encounter/session")
async def record_clinical_session(appointment_id: UUID, body: ClinicalSessionIn, principal: Principal, uow: Uow,
                                 idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None) -> dict:
    view = await _encounter_access(principal,uow,appointment_id,perm.PRACTITIONER_CLINICAL_VIEW)
    await _encounter_access(principal,uow,appointment_id,perm.PRACTITIONER_CLINICAL_WRITE)
    key = validate_key(idempotency_key)

    async def record() -> dict:
        await uow.session.execute(text("SELECT id FROM appointments WHERE tenant_id=:tenant AND id=:appointment FOR UPDATE"), view)
        context = await _encounter_access(principal,uow,appointment_id,perm.PRACTITIONER_CLINICAL_WRITE)
        if context["status"] != "COMPLETED":
            raise Conflict("Complete the encounter before recording the course session", code="clinical_encounter_not_started")
        await _lock_course(uow, context, body.course_id)
        own = _own_appointments(context)
        evidence = await uow.session.scalar(text(f"""
            SELECT current_record.id FROM effective_service_records current_record
            WHERE current_record.tenant_id=:tenant AND current_record.appointment_id=:appointment
              AND current_record.record_kind='PERFORMED'
              AND EXISTS (
                SELECT 1 FROM treatment_courses c
                WHERE c.tenant_id=:tenant AND c.id=:course AND c.patient_id=:patient AND c.service_id=:service
                  AND (c.id IN (SELECT course_id FROM ({_MY_TEAM}) member) OR (
                    NOT EXISTS (SELECT 1 FROM current_treatment_course_team t
                                WHERE t.tenant_id=c.tenant_id AND t.course_id=c.id)
                    AND EXISTS (
                      SELECT 1 FROM treatment_course_sessions t JOIN effective_service_records sr
                        ON sr.id=t.service_record_id AND sr.tenant_id=t.tenant_id
                      WHERE t.tenant_id=c.tenant_id AND t.course_id=c.id AND t.status='COMPLETED'
                        AND sr.appointment_id IN ({own})
                    )
                  ))
              )
        """), {**context, "course": body.course_id})
        if evidence is None:
            deny()
        completed = await TreatmentCourseService(uow.session).record_session_completion(
            tenant_id=context["tenant"], course_id=body.course_id, service_record_id=evidence,
            appointment_id=appointment_id, idempotency_key=f"encounter:{appointment_id}:{key}",
            expected_version=body.expected_version,
        )
        await SqlAuditStore(uow.session).append(
            tenant_id=context["tenant"], actor_type="USER_ACCOUNT", actor_id=context["author"],
            operation="appointment.clinical_session_added", target_type="appointment", target_id=appointment_id,
            details={"session_id":str(completed.session_id),"course_id":str(completed.course_id)},
        )
        return {"id":str(completed.session_id),"next_suggested_date":completed.suggested_date_tehran.isoformat()}

    result, replayed = await run_idempotent(uow, tenant_id=view["tenant"], principal_id=view["author"],
        scope=f"appointment.clinical_session:{appointment_id}", key=key,
        request_payload=body.model_dump(mode="json"), action=record)
    return {**result,"replayed":replayed}
