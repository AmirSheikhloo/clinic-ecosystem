"""Treatment course operations and rolling recall HTTP routes."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, PreconditionFailed, PreconditionRequired, ValidationFailed
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.application.treatment_courses.service import TreatmentCourseService
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.treatment_courses import (
    SqlTreatmentCourseStore,
)
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.common import load_granted, require, require_any
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.infrastructure.persistence.services_catalog import SqlServicesCatalogRepository
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7
from clinic_ecosystem.presentation.http.dependencies import (
    AuthenticatedPrincipal,
    get_authenticated_principal,
    get_uow,
)

router = APIRouter(prefix="/api/v1/courses", tags=["treatment-courses"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]


class EnrollIn(BaseModel):
    patient_id: UUID
    service_id: UUID
    planned_sessions: int = Field(ge=1, le=100)
    interval_kind: Literal["JALALI_CALENDAR_MONTH", "FIXED_DAYS", "CALENDAR_MONTH"] = (
        "JALALI_CALENDAR_MONTH"
    )
    interval_value: int = Field(default=1, ge=1, le=366)
    reminder_lead_days: int = Field(default=2, ge=0, le=30)
    template_version_id: UUID | None = None
    # Explicitly rejected if true — prepaid remains disabled.
    prepaid_entitlement_enabled: bool = False


class TemplatePolicyIn(BaseModel):
    planned_sessions: int = Field(ge=1, le=100)
    interval_kind: Literal["JALALI_CALENDAR_MONTH", "FIXED_DAYS"]
    interval_value: int = Field(ge=1, le=366)
    reminder_lead_days: int = Field(default=2, ge=0, le=30)


class TemplateCreateIn(TemplatePolicyIn):
    service_id: UUID
    template_code: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    template_name: str = Field(min_length=1, max_length=120)


class TemplatePublishIn(TemplatePolicyIn):
    expected_version: int = Field(ge=1)
    template_name: str = Field(min_length=1, max_length=120)


async def _course_scopes(principal: Principal, uow: Uow, granted: set[str]):
    scopes = []
    for permission in (perm.COURSES_VIEW, perm.COURSES_MANAGE):
        if permission in granted:
            scopes.extend(await load_scopes(principal, uow, permission))
    return scopes


async def _require_service(principal: Principal, uow: Uow, service_id: UUID):
    require_object_scope(await load_scopes(principal, uow, perm.COURSES_MANAGE), service_id=service_id)
    service = await SqlServicesCatalogRepository(uow.session).get_by_id(
        tenant_id=principal.claims.tenant_id, service_id=service_id
    )
    if service is None or not service.is_active:
        raise ValidationFailed("Service is not active", code="course_service_inactive")


async def _publish_template_version(uow: Uow, *, tenant_id: UUID, template_id: UUID,
                                    service_id: UUID, version: int, body: TemplatePolicyIn):
    version_id = new_uuid7()
    await uow.session.execute(text("""
        INSERT INTO service_course_template_versions (
          id, tenant_id, template_id, service_id, version_no, planned_sessions,
          scheduling_mode, interval_kind, interval_value, reminder_lead_days,
          billing_mode, published_at_utc
        ) VALUES (:id, :tenant, :template, :service, :version, :planned,
                  'ROLLING', :kind, :interval, :lead, 'PAY_PER_SESSION', :now)
        """), dict(id=version_id, tenant=tenant_id, template=template_id, service=service_id,
                  version=version, planned=body.planned_sessions, kind=body.interval_kind,
                  interval=body.interval_value, lead=body.reminder_lead_days,
                  now=datetime.now(timezone.utc)))
    return {"id": str(template_id), "template_version_id": str(version_id), "version_no": version}


class CompleteSessionIn(BaseModel):
    service_record_id: UUID
    appointment_id: UUID | None = None
    idempotency_key: str = Field(min_length=8, max_length=200)


class LifecycleIn(BaseModel):
    reason: str | None = Field(default=None, max_length=200)
    status: Literal["ACTIVE", "PAUSED", "TERMINATED", "REASSESSMENT_REQUIRED", "COMPLETED"]


class CourseTeamMemberIn(BaseModel):
    expected_version: int = Field(ge=0, lt=2_147_483_647)
    is_active: bool
    can_share_notes: bool = False


async def _course_team_access(principal: Principal, uow: Uow, course_id: UUID) -> dict:
    await _require_courses_schema(uow)
    if not await uow.session.scalar(text("SELECT to_regclass('public.current_treatment_course_team') IS NOT NULL")):
        raise Conflict("Course team schema unavailable", code="ops_schema_unavailable")
    tenant = principal.claims.tenant_id
    course = await SqlTreatmentCourseStore(uow.session).get_course(tenant, course_id)
    require_object_scope(await load_scopes(principal,uow,perm.COURSES_MANAGE), service_id=course["service_id"])
    return {"tenant":tenant, "course":course_id, "operator":principal.account.id}


@router.get("/{course_id}/team")
async def course_team(course_id: UUID, principal: Principal, uow: Uow) -> dict:
    params = await _course_team_access(principal,uow,course_id)
    rows = (await uow.session.execute(text("""
        SELECT m.id, concat_ws(' ',p.first_name,p.last_name) AS name,
          COALESCE(t.version,0) AS version, COALESCE(t.is_active,false) AS is_active,
          COALESCE(t.can_share_notes,false) AS can_share_notes,
          (m.is_active AND s.is_active) AS eligible
        FROM staff_practitioner_resources m
        JOIN staff_profiles s ON s.tenant_id=m.tenant_id AND s.id=m.staff_profile_id
        JOIN tenant_persons p ON p.tenant_id=s.tenant_id AND p.id=s.person_id
        LEFT JOIN current_treatment_course_team t
          ON t.tenant_id=m.tenant_id AND t.practitioner_mapping_id=m.id AND t.course_id=:course
        WHERE m.tenant_id=:tenant AND ((m.is_active AND s.is_active) OR t.version IS NOT NULL)
        ORDER BY COALESCE(t.is_active,false) DESC, name,m.id LIMIT 200
    """), params)).mappings().all()
    return {"items":[dict(row) for row in rows]}


@router.put("/{course_id}/team/{mapping_id}")
async def update_course_team(course_id: UUID, mapping_id: UUID, body: CourseTeamMemberIn,
                             principal: Principal, uow: Uow) -> dict:
    params = {**await _course_team_access(principal,uow,course_id), "mapping":mapping_id}
    await uow.session.execute(text("""
        SELECT id FROM treatment_courses WHERE tenant_id=:tenant AND id=:course FOR UPDATE
    """), params)
    await _course_team_access(principal,uow,course_id)
    current = (await uow.session.execute(text("""
        SELECT (m.is_active AND s.is_active) AS eligible, COALESCE(t.version,0) AS version,
          COALESCE(t.is_active,false) AS is_active, COALESCE(t.can_share_notes,false) AS can_share_notes
        FROM staff_practitioner_resources m JOIN staff_profiles s
          ON s.tenant_id=m.tenant_id AND s.id=m.staff_profile_id
        LEFT JOIN current_treatment_course_team t ON t.tenant_id=m.tenant_id
          AND t.practitioner_mapping_id=m.id AND t.course_id=:course
        WHERE m.tenant_id=:tenant AND m.id=:mapping
    """), params)).mappings().one_or_none()
    if current is None or (body.is_active and not current["eligible"]):
        raise NotFound("Practitioner mapping is unavailable", code="practitioner_not_found")
    if current["version"] != body.expected_version:
        raise PreconditionFailed("Course membership was changed", extra={"current_version":current["version"]})
    share = body.is_active and body.can_share_notes
    if body.is_active == current["is_active"] and share == current["can_share_notes"]:
        return {"version":current["version"]}
    version = current["version"]+1
    await uow.session.execute(text("""
        INSERT INTO treatment_course_team_versions(id,tenant_id,course_id,practitioner_mapping_id,
          version,is_active,can_share_notes,operator_user_id,recorded_at_utc)
        VALUES (:id,:tenant,:course,:mapping,:version,:active,:share,:operator,now())
    """), {**params,"id":new_uuid7(),"version":version,"active":body.is_active,"share":share})
    await SqlAuditStore(uow.session).append(
        tenant_id=params["tenant"], actor_type="USER_ACCOUNT", actor_id=params["operator"],
        operation="course.team_member_changed",target_type="treatment_course",target_id=course_id,
        details={"practitioner_mapping_id":str(mapping_id),"version":version,
                 "is_active":body.is_active,"can_share_notes":share},
    )
    await uow.commit()
    return {"version":version}


async def _require_courses_schema(uow: Uow) -> None:
    store = SqlTreatmentCourseStore(uow.session)
    if not await store.schema_ready():
        raise Conflict(
            "Treatment courses schema unavailable",
            code="ops_schema_unavailable",
        )


def _parse_if_match(raw: str | None) -> int | None:
    if raw is None:
        return None
    token = raw.strip().strip('"')
    return int(token) if token.isdigit() else None


@router.get("/patients/{patient_id}")
async def list_patient_courses(
    patient_id: UUID, principal: Principal, uow: Uow
) -> dict[str, Any]:
    granted = await load_granted(principal, uow)
    require_any(granted, perm.COURSES_VIEW, perm.COURSES_MANAGE)
    await _require_courses_schema(uow)
    store = SqlTreatmentCourseStore(uow.session)
    rows = await store.list_courses_for_patient(
        tenant_id=principal.claims.tenant_id, patient_id=patient_id
    )
    scopes = await _course_scopes(principal, uow, granted)
    permission_service = SqlPermissionService(uow.session)
    manage_scopes = await load_scopes(principal, uow, perm.COURSES_MANAGE) if perm.COURSES_MANAGE in granted else []
    rows = [r for r in rows if permission_service.allows(scopes, service_id=r["service_id"])]
    return {
        "items": [
            {
                "id": str(r["id"]),
                "service_id": str(r["service_id"]),
                "service_name": r.get("service_name"),
                "template_version_id": str(r["template_version_id"]) if r.get("template_version_id") else None,
                "planned_sessions": r["planned_sessions"],
                "number": str(r["display_number"]).zfill(4),
                "valid_through": r["valid_through"],
                "created_at_utc":r["created_at_utc"],
                "booked":r["booked"], "deducted":r["deducted"], "next_slot":r["next_slot"],
                "terms":{"interval_kind":r["interval_kind"],"interval_value":r["interval_value"],
                         **{k:v for k,v in r["desk_terms"].items() if k!="providers"}},
                "completed_session_count": r["completed_session_count"],
                "status": r["status"],
                "billing_mode": r["billing_mode"],
                "next_suggested_date_tehran": (
                    r["next_suggested_date_tehran"].isoformat()
                    if r["next_suggested_date_tehran"]
                    else None
                ),
                "last_completion_date_tehran": (
                    r["last_completion_date_tehran"].isoformat()
                    if r["last_completion_date_tehran"]
                    else None
                ),
                "interval_kind": r["interval_kind"],
                "interval_value": r["interval_value"],
                "reminder_lead_days": r["reminder_lead_days"],
                "aggregate_version": r["aggregate_version"],
                "can_manage": r["status"] not in {"COMPLETED", "TERMINATED"} and permission_service.allows(manage_scopes, service_id=r["service_id"]),
                "pay_per_session": True,
                "prepaid_enabled": False,
            }
            for r in rows
        ],
        "prepaid_entitlement_enabled": False,
        "shared_settlement_enabled": False,
    }


@router.post("/enroll")
async def enroll_course(body: EnrollIn, principal: Principal, uow: Uow,
                        idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None) -> dict[str, Any]:
    granted = await load_granted(principal, uow)
    require(granted, perm.COURSES_MANAGE)
    await _require_courses_schema(uow)
    if body.prepaid_entitlement_enabled:
        raise ValidationFailed(
            "prepaid entitlement is disabled pending ratification",
            code="prepaid_disabled",
        )
    await _require_service(principal, uow, body.service_id)
    tenant_id = principal.claims.tenant_id
    # The selected immutable version must belong to an active template and the service.
    if body.template_version_id is not None:
        version = (await uow.session.execute(text("""
            SELECT v.id, v.planned_sessions, v.interval_kind, v.interval_value,
                   v.reminder_lead_days, v.billing_mode, v.scheduling_mode
            FROM service_course_template_versions v
            JOIN service_course_templates t ON t.tenant_id=v.tenant_id AND t.id=v.template_id
            WHERE v.tenant_id=:t AND v.id=:v AND v.service_id=:s AND t.is_active
            """), {"t": tenant_id, "v": body.template_version_id, "s": body.service_id})).mappings().one_or_none()
        if version is None or version["billing_mode"] != "PAY_PER_SESSION" or version["scheduling_mode"] != "ROLLING":
            raise ValidationFailed("Template version unavailable", code="course_template_unavailable")
        expected = (version["planned_sessions"], version["interval_kind"], version["interval_value"], version["reminder_lead_days"])
        supplied = (body.planned_sessions, body.interval_kind, body.interval_value, body.reminder_lead_days)
        if supplied != expected:
            raise ValidationFailed("Course policy differs from immutable template version", code="course_template_policy_mismatch")
    async def action():
        active = (await uow.session.execute(text("""
            SELECT EXISTS (SELECT 1 FROM patient_profiles WHERE tenant_id=:tenant AND id=:patient AND is_active)
        """), {"tenant": tenant_id, "patient": body.patient_id})).scalar_one()
        if not active:
            raise NotFound("Active patient not found", code="patient_not_found")
        row = await TreatmentCourseService(uow.session).enroll_pay_per_session(
            tenant_id=tenant_id, patient_id=body.patient_id, service_id=body.service_id,
            template_version_id=body.template_version_id, planned_sessions=body.planned_sessions,
            interval_kind=body.interval_kind, interval_value=body.interval_value,
            reminder_lead_days=body.reminder_lead_days, actor_user_id=principal.account.id,
        )
        return jsonable_encoder(row)
    if idempotency_key is None:  # compatibility with existing disposable callers
        result = await action()
        await uow.commit()
        return result
    result, _ = await run_idempotent(uow, tenant_id=tenant_id,
        principal_id=principal.claims.principal_id, scope="courses.enroll",
        key=validate_key(idempotency_key), request_payload=body.model_dump(mode="json"), action=action)
    return result


@router.get("/{course_id}/sessions")
async def course_sessions(course_id: UUID, principal: Principal, uow: Uow) -> dict:
    granted = await load_granted(principal, uow)
    require_any(granted, perm.COURSES_VIEW, perm.COURSES_MANAGE)
    await _require_courses_schema(uow)
    tenant = principal.claims.tenant_id
    course = await SqlTreatmentCourseStore(uow.session).get_course(tenant, course_id)
    require_object_scope(await _course_scopes(principal, uow, granted), service_id=course["service_id"])
    params = {"tenant": tenant, "course": course_id, "patient": course["patient_id"], "service": course["service_id"]}
    sessions = (await uow.session.execute(text("""
        SELECT id, session_no, completion_at_utc, appointment_id, status, forfeited
        FROM treatment_course_sessions WHERE tenant_id=:tenant AND course_id=:course
        ORDER BY session_no DESC, created_at_utc DESC, id DESC
        LIMIT 100
    """), params)).mappings().all()
    can_record = (
        perm.COURSES_MANAGE in granted and course["status"] in {"ACTIVE", "REASSESSMENT_REQUIRED"}
        and SqlPermissionService(uow.session).allows(
            await load_scopes(principal, uow, perm.COURSES_MANAGE), service_id=course["service_id"],
        )
    )
    candidates = []
    if can_record:
        candidates = (await uow.session.execute(text("""
            SELECT sr.id, sr.appointment_id, sr.occurred_at_utc
            FROM effective_service_records sr
            WHERE sr.tenant_id=:tenant AND sr.patient_id=:patient AND sr.service_id=:service
              AND sr.record_kind='PERFORMED'
              AND NOT EXISTS (
                SELECT 1 FROM treatment_course_sessions s WHERE s.tenant_id=sr.tenant_id
                  AND s.service_record_id=sr.id AND s.status='COMPLETED'
              )
            ORDER BY sr.occurred_at_utc DESC, sr.id DESC LIMIT 100
        """), params)).mappings().all()
    return {"items": [{k:v for k,v in row.items() if k!="forfeited" or v} for row in sessions], "candidates": [dict(row) for row in candidates],
            "can_record": can_record, "aggregate_version": course["aggregate_version"]}


@router.post("/{course_id}/sessions/complete")
async def complete_session(
    course_id: UUID,
    body: CompleteSessionIn,
    principal: Principal,
    uow: Uow,
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
) -> dict[str, Any]:
    granted = await load_granted(principal, uow)
    require(granted, perm.COURSES_MANAGE)
    await _require_courses_schema(uow)
    course = await SqlTreatmentCourseStore(uow.session).get_course(principal.claims.tenant_id, course_id)
    require_object_scope(await load_scopes(principal, uow, perm.COURSES_MANAGE), service_id=course["service_id"])
    expected = _parse_if_match(if_match)
    svc = TreatmentCourseService(uow.session)
    result = await svc.record_session_completion(
        tenant_id=principal.claims.tenant_id,
        course_id=course_id,
        service_record_id=body.service_record_id,
        appointment_id=body.appointment_id,
        idempotency_key=body.idempotency_key,
        expected_version=expected,
    )
    await uow.commit()
    return {
        "course_id": str(result.course_id),
        "session_id": str(result.session_id),
        "session_no": result.session_no,
        "suggested_date_tehran": result.suggested_date_tehran.isoformat(),
        "reminder_date_tehran": result.reminder_date_tehran.isoformat(),
        "schedule_version": result.schedule_version,
        "replayed": result.replayed,
        "billing_mode": "PAY_PER_SESSION",
        "prepaid_enabled": False,
    }


@router.post("/{course_id}/lifecycle")
async def course_lifecycle(
    course_id: UUID,
    body: LifecycleIn,
    principal: Principal,
    uow: Uow,
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
) -> dict[str, Any]:
    granted = await load_granted(principal, uow)
    require(granted, perm.COURSES_MANAGE)
    await _require_courses_schema(uow)
    course = await SqlTreatmentCourseStore(uow.session).get_course(principal.claims.tenant_id, course_id)
    require_object_scope(await load_scopes(principal, uow, perm.COURSES_MANAGE), service_id=course["service_id"])
    expected = _parse_if_match(if_match)
    if expected is None or expected < 1:
        raise PreconditionRequired("Course version is required")
    await SqlTreatmentCourseStore(uow.session).get_course_for_update(principal.claims.tenant_id,course_id)
    if body.status == "TERMINATED" and not (body.reason or "").strip():
        raise ValidationFailed("Termination reason required", code="course_reason_required")
    if body.status in {"TERMINATED","COMPLETED"} and await uow.session.scalar(text("""
        SELECT 1 FROM treatment_course_sessions WHERE tenant_id=:t AND course_id=:c AND status='BOOKED' LIMIT 1
    """),dict(t=principal.claims.tenant_id,c=course_id)):
        raise Conflict("Resolve remaining reservations first",code="course_reservations_pending")
    svc = TreatmentCourseService(uow.session)
    row = await svc.set_lifecycle(
        tenant_id=principal.claims.tenant_id,
        course_id=course_id,
        status=body.status,
        expected_version=expected,
    )
    await SqlAuditStore(uow.session).append(tenant_id=principal.claims.tenant_id,actor_type="USER_ACCOUNT",
        actor_id=principal.account.id,operation="course.status_changed",target_type="treatment_course",
        target_id=course_id,details={"before":course["status"],"after":body.status,"reason":(body.reason or "").strip()})
    await uow.commit()
    return row


@router.get("/templates")
async def list_templates(principal: Principal, uow: Uow) -> dict[str, Any]:
    """Course template catalog stub (pay-per-session only)."""
    granted = await load_granted(principal, uow)
    require_any(granted, perm.COURSES_VIEW, perm.COURSES_MANAGE)
    await _require_courses_schema(uow)
    result = await uow.session.execute(
        text(
            """
            SELECT t.id, t.service_id, t.template_code, t.template_name,
                   t.current_version_no, t.is_active,
                   v.id AS template_version_id, v.planned_sessions, v.interval_kind, v.interval_value,
                   v.reminder_lead_days, v.billing_mode, v.scheduling_mode
            FROM service_course_templates t
            LEFT JOIN service_course_template_versions v
              ON v.tenant_id = t.tenant_id
             AND v.template_id = t.id
             AND v.version_no = t.current_version_no
            WHERE t.tenant_id = :tenant_id
            ORDER BY t.template_code
            """
        ),
        {"tenant_id": principal.claims.tenant_id},
    )
    scopes = await _course_scopes(principal, uow, granted)
    items = []
    manage_scopes = await load_scopes(principal, uow, perm.COURSES_MANAGE) if perm.COURSES_MANAGE in granted else []
    for r in result.mappings().all():
        if not SqlPermissionService(session=None).allows(scopes, service_id=r["service_id"]):
            continue
        items.append(
            {
                "id": str(r["id"]),
                "service_id": str(r["service_id"]),
                "template_version_id": str(r["template_version_id"]) if r["template_version_id"] else None,
                "template_code": r["template_code"],
                "template_name": r["template_name"],
                "version_no": r["current_version_no"],
                "can_manage": SqlPermissionService(uow.session).allows(manage_scopes, service_id=r["service_id"]),
                "is_active": r["is_active"],
                "planned_sessions": r["planned_sessions"],
                "interval_kind": r["interval_kind"],
                "interval_value": r["interval_value"],
                "reminder_lead_days": r["reminder_lead_days"],
                "billing_mode": r["billing_mode"],
                "scheduling_mode": r["scheduling_mode"],
                "prepaid_enabled": False,
            }
        )
    return {"items": items, "prepaid_entitlement_enabled": False}


@router.post("/templates")
async def create_template(body: TemplateCreateIn, principal: Principal, uow: Uow,
                          idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None):
    require(await load_granted(principal, uow), perm.COURSES_MANAGE)
    await _require_courses_schema(uow)
    await _require_service(principal, uow, body.service_id)
    if not body.template_name.strip():
        raise ValidationFailed("Template name required")
    tenant = principal.claims.tenant_id
    async def action():
        template_id = new_uuid7()
        now = datetime.now(timezone.utc)
        inserted = await uow.session.execute(text("""
            INSERT INTO service_course_templates (
                id, tenant_id, service_id, template_code, template_name, current_version_no,
                is_active, created_at_utc, updated_at_utc
            ) VALUES (:id, :t, :s, :code, :name, 1, TRUE, :now, :now)
            ON CONFLICT (tenant_id, template_code) DO NOTHING RETURNING id
            """), dict(id=template_id, t=tenant, s=body.service_id, code=body.template_code.upper(),
                       name=body.template_name.strip(), now=now))
        if inserted.scalar_one_or_none() is None:
            raise Conflict("Template code already exists", code="course_template_duplicate")
        result = await _publish_template_version(uow, tenant_id=tenant, template_id=template_id,
                                                 service_id=body.service_id, version=1, body=body)
        await SqlAuditStore(uow.session).append(tenant_id=tenant, actor_type="USER_ACCOUNT",
            actor_id=principal.account.id, operation="course.template_created", target_type="course_template",
            target_id=template_id, details={"version_no": 1})
        return result
    result, _ = await run_idempotent(uow, tenant_id=tenant, principal_id=principal.claims.principal_id,
        scope="courses.template.create", key=validate_key(idempotency_key),
        request_payload=body.model_dump(mode="json"), action=action)
    return result


@router.post("/templates/{template_id}/versions")
async def publish_template(template_id: UUID, body: TemplatePublishIn, principal: Principal, uow: Uow,
                           idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None):
    require(await load_granted(principal, uow), perm.COURSES_MANAGE)
    await _require_courses_schema(uow)
    if not body.template_name.strip():
        raise ValidationFailed("Template name required")
    tenant = principal.claims.tenant_id
    head = (await uow.session.execute(text("""
        SELECT service_id FROM service_course_templates WHERE tenant_id=:t AND id=:id
        """), {"t":tenant,"id":template_id})).mappings().one_or_none()
    if head is None:
        raise NotFound("Template not found")
    await _require_service(principal, uow, head["service_id"])
    async def action():
        row = (await uow.session.execute(text("""
            SELECT service_id, current_version_no, is_active FROM service_course_templates
            WHERE tenant_id=:t AND id=:id FOR UPDATE
            """), {"t":tenant,"id":template_id})).mappings().one_or_none()
        if row is None or not row["is_active"]:
            raise Conflict("Template unavailable", code="course_template_unavailable")
        if row["current_version_no"] != body.expected_version:
            raise Conflict("Template version conflict", code="course_version_conflict")
        version = body.expected_version + 1
        result = await _publish_template_version(uow, tenant_id=tenant, template_id=template_id,
                                                 service_id=row["service_id"], version=version, body=body)
        await uow.session.execute(text("""
            UPDATE service_course_templates SET current_version_no=:v, template_name=:name,
              updated_at_utc=:now WHERE tenant_id=:t AND id=:id
            """), dict(v=version, name=body.template_name.strip(), now=datetime.now(timezone.utc),
                       t=tenant, id=template_id))
        await SqlAuditStore(uow.session).append(tenant_id=tenant, actor_type="USER_ACCOUNT",
            actor_id=principal.account.id, operation="course.template_published", target_type="course_template",
            target_id=template_id, details={"version_no": version})
        return result
    result, _ = await run_idempotent(uow, tenant_id=tenant, principal_id=principal.claims.principal_id,
        scope="courses.template.publish", key=validate_key(idempotency_key),
        request_payload={"template_id": str(template_id), **body.model_dump(mode="json")}, action=action)
    return result


@router.get("/health/synthetic-reminders")
async def synthetic_reminder_health(principal: Principal, uow: Uow) -> dict[str, Any]:
    """Ops visibility for synthetic sink — never claims live SMS."""
    granted = await load_granted(principal, uow)
    require_any(granted, perm.COURSES_VIEW, perm.COURSES_MANAGE)
    await _require_courses_schema(uow)
    pending_n = 0
    delivered_n = 0
    outbox_ready = await uow.session.execute(
        text(
            "SELECT to_regclass('public.notification_outbox_synthetic') IS NOT NULL"
        )
    )
    if bool(outbox_ready.scalar()):
        pending = await uow.session.execute(
            text(
                """
                SELECT COUNT(*)::INT AS n
                FROM notification_outbox_synthetic
                WHERE tenant_id = :tenant_id
                  AND work_state IN ('PENDING', 'RETRYABLE', 'CLAIMED')
                """
            ),
            {"tenant_id": principal.claims.tenant_id},
        )
        pending_n = pending.mappings().one()["n"]
    deliveries_ready = await uow.session.execute(
        text(
            "SELECT to_regclass('public.synthetic_notification_deliveries') IS NOT NULL"
        )
    )
    if bool(deliveries_ready.scalar()):
        delivered = await uow.session.execute(
            text(
                """
                SELECT COUNT(*)::INT AS n
                FROM synthetic_notification_deliveries
                WHERE tenant_id = :tenant_id
                """
            ),
            {"tenant_id": principal.claims.tenant_id},
        )
        delivered_n = delivered.mappings().one()["n"]
    return {
        "pending_jobs": pending_n,
        "synthetic_deliveries": delivered_n,
        "real_sms_enabled": False,
        "real_bot_enabled": False,
        "as_of_utc": datetime.utcnow().isoformat() + "Z",
    }


class CourseAmendment(BaseModel):
    planned_sessions: int = Field(ge=1, le=100)
    extension_days: int = Field(default=0, ge=0, le=3650)
    reason: Literal["PATIENT_REQUEST", "PROVIDER_REVIEW", "ENTRY_CORRECTION"]


@router.put("/{course_id}/agreement")
async def amend_course(course_id: UUID, body: CourseAmendment, principal: Principal, uow: Uow,
                       if_match: Annotated[str | None, Header(alias="If-Match")] = None,
                       idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None):
    from datetime import timedelta
    from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo

    tenant=principal.claims.tenant_id
    granted=await load_granted(principal,uow)
    require(granted,perm.COURSES_MANAGE)
    await _require_courses_schema(uow)
    store=SqlTreatmentCourseStore(uow.session)
    course=await store.get_course(tenant,course_id)
    require_object_scope(await load_scopes(principal,uow,perm.COURSES_MANAGE),service_id=course["service_id"])
    expected=_parse_if_match(if_match)
    if expected is None or expected<1:
        raise PreconditionRequired("Course version is required")

    async def action():
        current=await store.get_course_for_update(tenant,course_id)
        if current["aggregate_version"]!=expected:
            raise PreconditionFailed("Course changed",extra={"current_version":current["aggregate_version"]})
        if current["status"] not in {"ACTIVE","PAUSED","REASSESSMENT_REQUIRED"} or current["billing_mode"]!="PAY_PER_SESSION":
            raise Conflict("Inactive or prepaid course",code="course_not_active")
        minimum=await uow.session.scalar(text("""
            SELECT coalesce(max(session_no),0) FROM treatment_course_sessions
            WHERE tenant_id=:tenant AND course_id=:course
            AND (status IN ('BOOKED','COMPLETED','PLANNED') OR forfeited)
        """),dict(tenant=tenant,course=course_id))
        if body.planned_sessions<max(minimum,current["completed_session_count"]):
            raise Conflict("Course has protected sessions",code="course_reservations_pending")
        until=current["valid_through"]
        if body.extension_days:
            if until is None:
                raise Conflict("Course has no expiry",code="course_has_no_expiry")
            today=datetime.now(require_tehran_zoneinfo()).date()
            until=max(until,today-timedelta(days=1))+timedelta(days=body.extension_days)
        if not body.extension_days and body.planned_sessions==current["planned_sessions"]:
            raise ValidationFailed("No changes",code="course_no_changes")
        await uow.session.execute(text("""
            UPDATE treatment_courses SET planned_sessions=:n, valid_through=:until,
              updated_at_utc=now(),aggregate_version=aggregate_version+1
            WHERE tenant_id=:t AND id=:id
        """),dict(n=body.planned_sessions,until=until,t=tenant,id=course_id))
        before=jsonable_encoder({k:current[k] for k in ("planned_sessions","valid_through","aggregate_version")})
        after=jsonable_encoder(dict(planned_sessions=body.planned_sessions,valid_through=until,aggregate_version=expected+1))
        await SqlAuditStore(uow.session).append(tenant_id=tenant,actor_type="USER_ACCOUNT",actor_id=principal.account.id,
            operation="course.agreement_changed",target_type="treatment_course",target_id=course_id,
            details=dict(before=before,after=after,reason=body.reason))
        return after
    result,_=await run_idempotent(uow,tenant_id=tenant,principal_id=principal.claims.principal_id,
        scope="course.agreement",key=validate_key(idempotency_key),
        request_payload={"id":str(course_id),"version":expected,**body.model_dump()},action=action)
    return result
