"""Appointment-scoped operational notes, revisions and retractions."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, ValidationFailed
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.appointment_admin import SqlAppointmentAdmin
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.permissions import appointment_scope_predicate
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.dependencies import AuthenticatedPrincipal, get_authenticated_principal, get_uow
from clinic_ecosystem.presentation.http.note_query import NoteQuery
from clinic_ecosystem.presentation.http.scope_access import deny, load_scopes
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/appointments",tags=["appointment-notes"])
Principal = Annotated[AuthenticatedPrincipal,Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork,Depends(get_uow)]


class NoteIn(BaseModel):
    note_kind: Literal["GENERAL","DELAY","REQUEST","FOLLOW_UP"] = "GENERAL"
    body: str = Field(min_length=1,max_length=2000)
    show_in_report: bool = False


class RetractIn(BaseModel):
    reason: str = Field(min_length=1,max_length=200)


class RevisionIn(RetractIn):
    body: str = Field(min_length=1, max_length=2000)
    expected_version: int = Field(ge=0)


async def revisions_ready(uow: Uow) -> bool:
    return bool(await uow.session.scalar(text("SELECT to_regclass('public.appointment_note_revisions') IS NOT NULL")))


async def _access(principal: Principal, uow: Uow, appointment_id: UUID) -> dict:
    params = {"tenant":principal.claims.tenant_id,"appointment":appointment_id,"author":principal.account.id}
    store = SqlAppointmentAdmin(uow.session)

    async def has(permission):
        return await store.has_appointment_scope(
            tenant_id=params["tenant"],appointment_id=appointment_id,
            scopes=await load_scopes(principal,uow,permission),
        )

    if not await has(perm.APPOINTMENTS_VIEW_DETAILS):
        deny()
    if not await uow.session.scalar(text("SELECT to_regclass('public.appointment_operational_notes') IS NOT NULL")):
        raise Conflict("Operational notes schema unavailable",code="ops_schema_unavailable")
    return {**params,"can_add":await has(perm.APPOINTMENTS_SCHEDULE_MANUAL),
            "can_moderate":await has(perm.APPOINTMENTS_CORRECT_STATUS)}


async def appointments_with_notes(principal: Principal, uow: Uow, ids: list[UUID]) -> set[UUID]:
    if not ids:
        return set()
    scopes = await load_scopes(principal,uow,perm.APPOINTMENTS_VIEW_DETAILS)
    if not scopes or not await uow.session.scalar(
        text("SELECT to_regclass('public.appointment_operational_notes') IS NOT NULL")
    ):
        return set()
    params = {"tenant":principal.claims.tenant_id,"ids":ids}
    predicate = appointment_scope_predicate(scopes,params)
    rows = await uow.session.scalars(text(f"""
        SELECT a.id FROM appointments a WHERE a.tenant_id=:tenant AND a.id=ANY(CAST(:ids AS uuid[]))
          AND ({predicate}) AND EXISTS (
            SELECT 1 FROM appointment_operational_notes n WHERE n.tenant_id=a.tenant_id
              AND n.appointment_id=a.id AND n.retracts_note_id IS NULL AND NOT EXISTS (
                SELECT 1 FROM appointment_operational_notes r WHERE r.tenant_id=n.tenant_id
                  AND r.appointment_id=n.appointment_id AND r.retracts_note_id=n.id
              )
          )
    """),params)
    return set(rows)


@router.get("/{appointment_id}/operational-notes")
async def list_appointment_notes(appointment_id: UUID, principal: Principal, uow: Uow, query: Annotated[NoteQuery, Query()]) -> dict:
    params = {**await _access(principal,uow,appointment_id),**query.sql_params()}
    editable = await revisions_ready(uow)
    latest = """
        LEFT JOIN LATERAL (
            SELECT body,version,edited_at_utc,edited_by_user_id FROM appointment_note_revisions v
            WHERE v.tenant_id=n.tenant_id AND v.appointment_id=n.appointment_id AND v.note_id=n.id
            ORDER BY version DESC LIMIT 1
        ) v ON true
        LEFT JOIN user_accounts editor ON editor.tenant_id=n.tenant_id AND editor.id=v.edited_by_user_id
        LEFT JOIN tenant_persons editor_person ON editor_person.tenant_id=editor.tenant_id AND editor_person.id=editor.person_id
    """ if editable else ""
    body = "COALESCE(v.body,n.body)" if editable else "n.body"
    metadata = """
        CASE WHEN r.id IS NULL OR :can_moderate THEN COALESCE(v.version,0) ELSE 0 END AS version,
        CASE WHEN r.id IS NULL OR :can_moderate THEN v.edited_at_utc END AS edited_at_utc,
        CASE WHEN v.version IS NOT NULL AND (r.id IS NULL OR :can_moderate)
            THEN concat_ws(' ',editor_person.first_name,editor_person.last_name) END AS editor_name,
        (r.id IS NULL AND (:can_moderate OR (:can_add AND n.author_user_id=:author))) AS can_edit,
        (v.version IS NOT NULL AND (:can_moderate OR (r.id IS NULL AND n.author_user_id=:author))) AS can_review_versions
    """ if editable else "0 AS version,NULL AS edited_at_utc,NULL AS editor_name,false AS can_edit,false AS can_review_versions"
    rows = (await uow.session.execute(text(f"""
        SELECT n.id,n.note_kind,n.show_in_report,n.author_user_id,n.created_at_utc,
          CASE WHEN r.id IS NULL OR :can_moderate THEN {body} END AS body,
          concat_ws(' ',p.first_name,p.last_name) AS author_name,
          r.created_at_utc AS retracted_at_utc,
          CASE WHEN :can_moderate OR n.author_user_id=:author THEN r.body END AS retraction_reason,
          (r.id IS NULL AND (:can_moderate OR (:can_add AND n.author_user_id=:author))) AS can_retract,
          {metadata}
        FROM appointment_operational_notes n
        JOIN user_accounts u ON u.tenant_id=n.tenant_id AND u.id=n.author_user_id
        LEFT JOIN tenant_persons p ON p.tenant_id=u.tenant_id AND p.id=u.person_id
        LEFT JOIN appointment_operational_notes r
          ON r.tenant_id=n.tenant_id AND r.appointment_id=n.appointment_id AND r.retracts_note_id=n.id
        {latest}
        WHERE n.tenant_id=:tenant AND n.appointment_id=:appointment AND n.retracts_note_id IS NULL
          AND (NOT :report_only OR (r.id IS NULL AND n.show_in_report))
          AND (:note_query='' OR (r.id IS NULL AND strpos(lower({body}), lower(:note_query))>0))
        ORDER BY n.created_at_utc DESC,n.id DESC LIMIT :note_limit OFFSET :note_offset
    """), params)).mappings().all()
    items, has_more = query.read_page(rows)
    return {"items":items,"has_more":has_more,"can_add":params["can_add"]}


async def _target_note(uow: Uow, params: dict, note_id: UUID) -> dict:
    note = (await uow.session.execute(text("""
        SELECT n.author_user_id,n.body,n.created_at_utc,EXISTS (
            SELECT 1 FROM appointment_operational_notes r WHERE r.tenant_id=n.tenant_id
              AND r.appointment_id=n.appointment_id AND r.retracts_note_id=n.id) AS retracted
        FROM appointment_operational_notes n WHERE n.tenant_id=:tenant AND n.appointment_id=:appointment
          AND n.id=:original AND n.retracts_note_id IS NULL
    """), {**params, "original": note_id})).mappings().one_or_none()
    if note is None:
        raise NotFound("Appointment note not found", code="appointment_note_not_found")
    return dict(note)


async def _editable_note(uow: Uow, params: dict, note_id: UUID) -> dict:
    note = await _target_note(uow, params, note_id)
    if not params["can_moderate"] and not (params["can_add"] and note["author_user_id"] == params["author"]):
        deny()
    return note


async def _write_note(appointment_id: UUID, principal: Principal, uow: Uow, key: str | None,
                      body: NoteIn | RetractIn, original: UUID | None = None) -> dict:
    context = await _access(principal,uow,appointment_id)
    if (original is None and not context["can_add"]) or not (context["can_add"] or context["can_moderate"]):
        deny()
    content = (body.body if isinstance(body,NoteIn) else body.reason).strip()
    if not content:
        raise ValidationFailed("Enter the note or retraction reason",code="appointment_note_required")

    async def authorize_replay(_response):
        if original is not None:
            await _editable_note(uow, context, original)

    async def record() -> dict:
        await uow.session.execute(text("""
            SELECT id FROM appointments WHERE tenant_id=:tenant AND id=:appointment FOR UPDATE
        """), context)
        params = await _access(principal,uow,appointment_id)
        if original is None:
            if not params["can_add"]:
                deny()
        else:
            note = await _editable_note(uow, params, original)
            if note["retracted"]:
                raise Conflict("Appointment note was already retracted",code="appointment_note_retracted")
        note_id = new_uuid7()
        await uow.session.execute(text("""
            INSERT INTO appointment_operational_notes(id,tenant_id,appointment_id,note_kind,body,
              show_in_report,retracts_note_id,author_user_id,created_at_utc)
            VALUES (:id,:tenant,:appointment,:kind,:body,:report,:original,:author,now())
        """),{**params,"id":note_id,"kind":body.note_kind if isinstance(body,NoteIn) else "RETRACTION",
              "body":content,"report":isinstance(body,NoteIn) and body.show_in_report,"original":original})
        await SqlAuditStore(uow.session).append(
            tenant_id=params["tenant"],actor_type="USER_ACCOUNT",actor_id=params["author"],
            operation="appointment.operational_note_retracted" if original else "appointment.operational_note_added",
            target_type="appointment",target_id=appointment_id,
            details={"note_id":str(note_id),"retracts_note_id":str(original) if original else None},
        )
        return {"id":str(note_id)}

    result,replayed = await run_idempotent(
        uow,tenant_id=context["tenant"],principal_id=principal.claims.principal_id,
        scope=f"appointment.operational_note:{appointment_id}:{original or 'new'}",key=validate_key(key),
        request_payload=body.model_dump(mode="json"),action=record,authorize_replay=authorize_replay,
    )
    return {**result,"replayed":replayed}


@router.post("/{appointment_id}/operational-notes")
async def add_appointment_note(appointment_id: UUID, body: NoteIn, principal: Principal, uow: Uow,
                               idempotency_key: Annotated[str | None,Header()] = None) -> dict:
    return await _write_note(appointment_id,principal,uow,idempotency_key,body)


@router.post("/{appointment_id}/operational-notes/{note_id}/retract")
async def retract_appointment_note(appointment_id: UUID,note_id: UUID,body: RetractIn,principal: Principal,uow: Uow,
                                   idempotency_key: Annotated[str | None,Header()] = None) -> dict:
    return await _write_note(appointment_id,principal,uow,idempotency_key,body,note_id)


@router.post("/{appointment_id}/operational-notes/{note_id}/revisions")
async def revise_appointment_note(
    appointment_id: UUID, note_id: UUID, body: RevisionIn, principal: Principal, uow: Uow,
    idempotency_key: Annotated[str | None,Header()] = None,
) -> dict:
    params = await _access(principal, uow, appointment_id)
    if not (params["can_add"] or params["can_moderate"]):
        deny()
    if not await revisions_ready(uow):
        raise Conflict("Operational note revision schema unavailable", code="ops_schema_unavailable")
    content, reason = body.body.strip(), body.reason.strip()
    if not content or not reason:
        raise ValidationFailed("Note content and edit reason required", code="appointment_note_required")
    await uow.session.execute(text("""
        SELECT id FROM appointments WHERE tenant_id=:tenant AND id=:appointment FOR UPDATE
    """), params)
    params = await _access(principal, uow, appointment_id)
    note = await _editable_note(uow, params, note_id)
    revision_params = {**params, "note": note_id, "body": content, "reason": reason}

    async def record() -> dict:
        if note["retracted"]:
            raise Conflict("Appointment note was already retracted", code="appointment_note_retracted")
        previous = await uow.session.scalar(text("""
            SELECT COALESCE(max(version),0) FROM appointment_note_revisions
            WHERE tenant_id=:tenant AND appointment_id=:appointment AND note_id=:note
        """), revision_params)
        if previous != body.expected_version:
            raise Conflict("Appointment note revision changed", code="version_conflict")
        version = previous + 1
        await uow.session.execute(text("""
            INSERT INTO appointment_note_revisions(tenant_id,appointment_id,note_id,version,body,reason,edited_by_user_id,edited_at_utc)
            VALUES (:tenant,:appointment,:note,:version,:body,:reason,:author,now())
        """), {**revision_params, "version": version})
        await SqlAuditStore(uow.session).append(
            tenant_id=params["tenant"], actor_type="USER_ACCOUNT", actor_id=params["author"],
            operation="appointment.operational_note_revised", target_type="appointment", target_id=appointment_id,
            details={"note_id": str(note_id), "version": version},
        )
        return {"id": str(note_id), "version": version}

    result, replayed = await run_idempotent(
        uow, tenant_id=params["tenant"], principal_id=principal.claims.principal_id,
        scope=f"appointment.operational_note_edit:{appointment_id}:{note_id}",
        key=validate_key(idempotency_key), request_payload=body.model_dump(mode="json"), action=record,
    )
    return {**result, "replayed": replayed}


@router.get("/{appointment_id}/operational-notes/{note_id}/revisions")
async def appointment_note_versions(
    appointment_id: UUID, note_id: UUID, principal: Principal, uow: Uow,
    limit: Annotated[int, Query(ge=1, le=25)] = 25, offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    params = await _access(principal, uow, appointment_id)
    if not await revisions_ready(uow):
        raise Conflict("Operational note revision schema unavailable", code="ops_schema_unavailable")
    note = await _target_note(uow, params, note_id)
    if not params["can_moderate"] and (note["retracted"] or note["author_user_id"] != params["author"]):
        deny()
    rows = (await uow.session.execute(text("""
        WITH history AS (
            SELECT version,body,reason,edited_by_user_id AS actor,edited_at_utc AS recorded_at_utc
            FROM appointment_note_revisions WHERE tenant_id=:tenant AND appointment_id=:appointment AND note_id=:note
            UNION ALL
            SELECT 0,body,NULL,author_user_id,created_at_utc FROM appointment_operational_notes
            WHERE tenant_id=:tenant AND appointment_id=:appointment AND id=:note
        )
        SELECT h.version,h.body,h.reason,h.recorded_at_utc,concat_ws(' ',p.first_name,p.last_name) AS actor_name
        FROM history h JOIN user_accounts u ON u.tenant_id=:tenant AND u.id=h.actor
        LEFT JOIN tenant_persons p ON p.tenant_id=u.tenant_id AND p.id=u.person_id
        ORDER BY h.version DESC LIMIT :limit OFFSET :offset
    """), {**params, "note": note_id, "limit": limit + 1, "offset": offset})).mappings().all()
    return {"items": [dict(row) for row in rows[:limit]], "has_more": len(rows) > limit}
