"""Manual appointment scheduling, group booking and day listing."""

from __future__ import annotations

import json
from dataclasses import replace
from hashlib import sha256
from datetime import datetime, timezone
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from clinic_ecosystem.application.scheduling.exceptions import (
    GroupManualOverlapAcknowledgementRequired,
    IdempotencyConflict,
    IdempotencyInProgress,
    ManualOverlapAcknowledgementRequired,
    ServiceRequirementsNotMet,
    UnauthorizedScheduling,
)
from clinic_ecosystem.application.scheduling.handler import ScheduleAppointmentHandler, ScheduleAppointmentGroupResult
from clinic_ecosystem.application.shared.errors import Conflict, NotFound
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.waitlist_ops import SqlWaitlistOps
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope
from clinic_ecosystem.domain.scheduling.exceptions import (
    CapacityConflictException,
    InvalidAppointmentSchedule,
)
from clinic_ecosystem.infrastructure.auth.settings import (
    APPOINTMENTS_LIST,
    APPOINTMENTS_SCHEDULE_MANUAL,
)
from clinic_ecosystem.infrastructure.persistence.appointment_admin import SqlAppointmentAdmin
from clinic_ecosystem.infrastructure.persistence.appointment_queries import (
    SqlAppointmentQueryRepository,
)
from clinic_ecosystem.infrastructure.persistence.compose import build_handler_for_session
from clinic_ecosystem.infrastructure.persistence.patients import SqlPatientRepository
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.dependencies import (
    AuthenticatedPrincipal,
    get_authenticated_principal,
    get_engine,
    get_uow,
    require_permission,
)
from clinic_ecosystem.presentation.http.schedule_validation import (
    require_department_eligibility,
    require_schedule_scope,
    require_staff_service_eligibility,
    validate_schedule_catalog,
)
from clinic_ecosystem.presentation.scheduling import (
    command_from_api_payload,
    group_command_from_api_payload,
    serialize_group_manual_conflict_response,
    serialize_manual_conflict_response,
)
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/appointments", tags=["appointments"])


class ScheduleAppointmentRequest(BaseModel):
    beneficiary_patient_id: UUID
    service_id: UUID
    department_id: UUID | None = None
    resource_ids: list[UUID] = Field(min_length=1, max_length=20)
    start_at_utc: datetime
    end_at_utc: datetime
    patient_booking_note: str | None = Field(default=None, max_length=2000)
    acknowledge_overlap: bool = False
    acknowledged_conflict_ids: list[UUID] = Field(default_factory=list)
    # Reception workflow is fixed to MANUAL_STAFF / MANUAL — not client-overridable.
    booking_channel: str = "MANUAL_STAFF"
    capacity_pool: str = "MANUAL"
    immediate_check_in: Literal[False] = False
    waitlist_entry_id: UUID | None = None
    acknowledge_preferred_window: bool = False


class ScheduleAppointmentResponse(BaseModel):
    appointment_id: str
    replayed: bool
    status: str | None = None


class ReceptionStockItem(BaseModel):
    item_id: UUID
    quantity_scaled: int = Field(strict=True, gt=0, le=1_000_000_000)


class ReceptionStockPlan(BaseModel):
    expected_bom_version: str | None = Field(default=None, max_length=64)
    items: list[ReceptionStockItem] = Field(max_length=40)


class DeskCourseChoice(BaseModel):
    course_id: UUID | None = None
    sessions: int | None = Field(default=None,ge=1,le=100)
    policy_version: int | None = Field(default=None,ge=0)
    new_group: UUID | None = None


class GroupScheduleLineRequest(BaseModel):
    course: DeskCourseChoice | None = None
    confirm_visit: bool = False
    stock_plan: ReceptionStockPlan | None = None
    client_line_id: str = Field(min_length=1, max_length=128)
    service_id: UUID
    department_id: UUID | None = None
    resource_ids: list[UUID] = Field(min_length=1, max_length=20)
    start_at_utc: datetime
    end_at_utc: datetime
    patient_booking_note: str | None = Field(default=None, max_length=2000)
    acknowledge_overlap: bool = False
    acknowledged_conflict_ids: list[UUID] = Field(default_factory=list)


class GroupScheduleRequest(BaseModel):
    beneficiary_patient_id: UUID
    lines: list[GroupScheduleLineRequest] = Field(min_length=1, max_length=20)
    immediate_check_in: Literal[False] = False
    booking_channel: str = "MANUAL_STAFF"
    capacity_pool: str = "MANUAL"


class GroupScheduleLineResponse(BaseModel):
    client_line_id: str
    appointment_id: str
    status: str


class GroupScheduleResponse(BaseModel):
    lines: list[GroupScheduleLineResponse]
    replayed: bool


class AppointmentListItemResponse(BaseModel):
    appointment_id: str
    patient_profile_id: str
    patient_first_name: str
    patient_last_name: str
    service_id: str
    service_name: str
    status: str
    booking_channel: str
    capacity_pool: str
    scheduled_start_at_utc: datetime
    scheduled_end_at_utc: datetime


class AppointmentListResponse(BaseModel):
    items: list[AppointmentListItemResponse]


def _ensure_aware_utc(value: datetime, *, field: str) -> datetime:
    if value.tzinfo is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "invalid_datetime",
                "message": f"{field} must include a timezone offset (prefer UTC)",
            },
        )
    return value.astimezone(timezone.utc)


def _raise_schedule_http(exc: BaseException) -> None:
    if isinstance(exc, ManualOverlapAcknowledgementRequired):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=serialize_manual_conflict_response(exc),
        ) from None
    if isinstance(exc, GroupManualOverlapAcknowledgementRequired):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=serialize_group_manual_conflict_response(exc),
        ) from None
    if isinstance(exc, UnauthorizedScheduling):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "error": "permission_denied",
                "message": "Required scheduling permission is missing for this principal",
            },
        ) from None
    if isinstance(exc, IdempotencyConflict):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "idempotency_conflict",
                "message": "Idempotency key reused with a different request fingerprint",
            },
        ) from None
    if isinstance(exc, IdempotencyInProgress):
        raise HTTPException(
            status_code=status.HTTP_425_TOO_EARLY,
            detail={
                "error": "idempotency_in_progress",
                "message": "A matching request is still in progress",
            },
        ) from None
    if isinstance(exc, CapacityConflictException):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"error": "capacity_conflict", "message": str(exc)},
        ) from None
    if isinstance(exc, ServiceRequirementsNotMet):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"error": "invalid_resources", "message": str(exc)},
        ) from None
    if isinstance(exc, InvalidAppointmentSchedule):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"error": "invalid_appointment", "message": str(exc)},
        ) from None
    raise exc


def _validate_idempotency_key(idempotency_key: str) -> str:
    key = idempotency_key.strip()
    if not key or len(key) > 128:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "invalid_idempotency_key",
                "message": "Idempotency-Key is required (1..128 characters)",
            },
        )
    return key


def _list_item_response(item: Any) -> AppointmentListItemResponse:
    return AppointmentListItemResponse(
        appointment_id=str(item.appointment_id),
        patient_profile_id=str(item.patient_profile_id),
        patient_first_name=item.patient_first_name,
        patient_last_name=item.patient_last_name,
        service_id=str(item.service_id),
        service_name=item.service_name,
        status="CONFIRMED" if item.status == "CHECKED_IN" else item.status,
        booking_channel=item.booking_channel,
        capacity_pool=item.capacity_pool,
        scheduled_start_at_utc=item.scheduled_start_at_utc,
        scheduled_end_at_utc=item.scheduled_end_at_utc,
    )


async def require_conflict_visibility(principal, uow, appointment_ids) -> None:
    scopes = await load_scopes(principal, uow, APPOINTMENTS_LIST)
    admin = SqlAppointmentAdmin(uow.session)
    for appointment_id in set(appointment_ids):
        if not await admin.has_appointment_scope(
            tenant_id=principal.claims.tenant_id, appointment_id=appointment_id, scopes=scopes,
        ):
            raise Conflict("An overlapping appointment is outside your access", code="overlap_outside_scope")


async def _stock_plan_ready(session: AsyncSession) -> bool:
    return bool(await session.scalar(text("""
        SELECT EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='appointments'
            AND column_name='reception_stock_plan')
          AND to_regclass('public.service_item_suggestions') IS NOT NULL
          AND to_regclass('public.inventory_items') IS NOT NULL
    """)))


async def _stock_plan_catalog(session: AsyncSession, tenant: UUID, service: UUID):
    params = {"tenant": tenant, "service": service}
    rows = (await session.execute(text("""
        SELECT i.id AS item_id, i.item_name, i.unit_code, i.quantity_scale,
               s.default_quantity_scaled, s.bom_version
        FROM inventory_items i
        LEFT JOIN service_item_suggestions s ON s.tenant_id=i.tenant_id
          AND s.inventory_item_id=i.id AND s.service_id=:service AND s.is_active
        WHERE i.tenant_id=:tenant AND i.is_active
        ORDER BY i.item_name, i.id
    """), params)).mappings().all()
    versions = {row["bom_version"] for row in rows if row["bom_version"] is not None}
    if len(versions) > 1:
        raise Conflict("Multiple active stock recipes", code="inventory_bom_ambiguous")
    return rows, next(iter(versions), None)


@router.get("/reception-consumables")
async def reception_consumables(
    principal: Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
    service_id: UUID,
    resource_ids: Annotated[list[UUID], Query(min_length=1, max_length=20)],
    department_id: UUID | None = None,
):
    await require_permission(APPOINTMENTS_SCHEDULE_MANUAL, principal=principal, uow=uow)
    tenant = principal.claims.tenant_id
    practitioners = await validate_schedule_catalog(uow=uow, tenant_id=tenant,
        service_id=service_id, resource_ids=resource_ids)
    await require_schedule_scope(principal, uow, APPOINTMENTS_SCHEDULE_MANUAL,
        department_id=department_id, service_id=service_id, practitioner_ids=practitioners)
    await require_staff_service_eligibility(uow, tenant_id=tenant, service_id=service_id,
        practitioner_ids=practitioners)
    if department_id is not None:
        await require_department_eligibility(uow, tenant_id=tenant, department_id=department_id,
            service_id=service_id, practitioner_ids=practitioners)
    if not await _stock_plan_ready(uow.session):
        return {"enabled": False, "bom_version": None, "items": []}
    rows, version = await _stock_plan_catalog(uow.session, tenant, service_id)
    return {"enabled": True, "bom_version": version, "items": [
        {"item_id": str(row["item_id"]), "item_name": row["item_name"],
         "unit_code": row["unit_code"], "quantity_scale": row["quantity_scale"],
         "default_quantity_scaled": row["default_quantity_scaled"] or 0}
        for row in rows
    ]}


async def _save_reception_stock_plan(session: AsyncSession, tenant: UUID,
        appointment: UUID, service: UUID, plan: ReceptionStockPlan, actor: UUID) -> None:
    if not await _stock_plan_ready(session):
        raise Conflict("Reception stock plan unavailable", code="ops_schema_unavailable")
    # Same lock as manager recipe replacement: stale choices never silently overwrite.
    await session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key,0))"),
                          {"key": f"inventory.bom:{tenant}:{service}"})
    rows, version = await _stock_plan_catalog(session, tenant, service)
    if version != plan.expected_bom_version:
        raise Conflict("Service stock recipe changed; reload before saving", code="inventory_bom_stale")
    requested = {item.item_id: item.quantity_scaled for item in plan.items}
    if len(requested) != len(plan.items):
        raise Conflict("Duplicate stock item", code="inventory_item_duplicate")
    by_id = {row["item_id"]: row for row in rows}
    if not set(requested).issubset(by_id):
        raise Conflict("Stock item unavailable", code="inventory_item_not_found")
    snapshot_version = str(new_uuid7())
    snapshot = {"bom_version": snapshot_version, "source_bom_version": version, "items": [
        {"item_id": str(item_id), "quantity": requested[item_id],
         "quantity_scale": by_id[item_id]["quantity_scale"]} for item_id in sorted(requested)
    ]}
    await session.execute(text("""
        UPDATE appointments SET reception_stock_plan=CAST(:plan AS jsonb)
        WHERE tenant_id=:tenant AND id=:appointment
    """), {"plan": json.dumps(snapshot), "tenant": tenant, "appointment": appointment})
    await SqlAuditStore(session).append(tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=actor,
        operation="inventory.reception_stock_plan_saved", target_type="appointment",
        target_id=appointment, details=snapshot)


@router.post("/group", response_model=GroupScheduleResponse)
async def schedule_appointment_group(
    body: GroupScheduleRequest,
    principal: Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
    engine: Annotated[AsyncEngine, Depends(get_engine)],
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> GroupScheduleResponse:
    """Atomically schedule multiple MANUAL lines under one group Idempotency-Key."""
    await require_permission(
        APPOINTMENTS_SCHEDULE_MANUAL, principal=principal, uow=uow
    )
    if body.booking_channel != "MANUAL_STAFF" or body.capacity_pool != "MANUAL":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "invalid_booking_mode",
                "message": "Reception group scheduling requires MANUAL_STAFF / MANUAL",
            },
        )
    key = _validate_idempotency_key(idempotency_key)
    seen_line_ids: set[str] = set()
    for line in body.lines:
        if line.client_line_id in seen_line_ids:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "error": "duplicate_client_line_id",
                    "message": f"Duplicate client_line_id: {line.client_line_id}",
                },
            )
        seen_line_ids.add(line.client_line_id)
        start = _ensure_aware_utc(line.start_at_utc, field="start_at_utc")
        end = _ensure_aware_utc(line.end_at_utc, field="end_at_utc")
        if end <= start:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "error": "invalid_time_range",
                    "message": "end_at_utc must be after start_at_utc",
                },
            )
        line.start_at_utc = start
        line.end_at_utc = end

    patients = SqlPatientRepository(uow.session)
    patient = await patients.get_by_profile_id(
        tenant_id=principal.claims.tenant_id,
        patient_profile_id=body.beneficiary_patient_id,
    )
    if patient is None or not patient.is_active:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"error": "patient_not_found", "message": "Patient not found"},
        )

    peer_ids = {ScheduleAppointmentHandler.peer_conflict_id(line.client_line_id) for line in body.lines}
    requirements = [APPOINTMENTS_SCHEDULE_MANUAL]
    practitioners_by_line = {}
    for line in body.lines:
        practitioners = await validate_schedule_catalog(
            uow=uow,
            tenant_id=principal.claims.tenant_id,
            service_id=line.service_id,
            resource_ids=list(line.resource_ids),
        )
        practitioners_by_line[line.client_line_id] = practitioners
        if line.course:
            await require_permission(perm.COURSES_MANAGE, principal=principal, uow=uow)
            require_object_scope(await load_scopes(principal,uow,perm.COURSES_MANAGE),service_id=line.service_id)
        if line.confirm_visit:
            await require_permission(perm.APPOINTMENTS_COMPLETE,principal=principal,uow=uow)
            await require_schedule_scope(principal,uow,perm.APPOINTMENTS_COMPLETE,department_id=line.department_id,
                                         service_id=line.service_id,practitioner_ids=practitioners)
        for permission in requirements:
            await require_schedule_scope(
                principal, uow, permission, department_id=line.department_id, service_id=line.service_id,
                practitioner_ids=practitioners,
            )

    payload = {
        "beneficiary_patient_id": str(body.beneficiary_patient_id),
        "booker_person_id": str(principal.account.person_id),
        "booking_channel": "MANUAL_STAFF",
        "capacity_pool": "MANUAL",
        "immediate_check_in": body.immediate_check_in,
        "lines": [
            {
                "client_line_id": line.client_line_id,
                "service_id": str(line.service_id),
                "department_id": str(line.department_id) if line.department_id else None,
                "resource_ids": [str(rid) for rid in line.resource_ids],
                "start_at_utc": line.start_at_utc.isoformat(),
                "end_at_utc": line.end_at_utc.isoformat(),
                "acknowledge_overlap": line.acknowledge_overlap,
                "acknowledged_conflict_ids": [
                    str(cid) for cid in line.acknowledged_conflict_ids
                ],
                "patient_booking_note": line.patient_booking_note,
            }
            for line in body.lines
        ],
    }
    command = group_command_from_api_payload(
        verified_tenant_id=principal.claims.tenant_id,
        verified_principal_id=principal.claims.principal_id,
        actor_type="USER",
        payload=payload,
        idempotency_key=key,
        correlation_id=new_uuid7(),
    )

    plans = {line.client_line_id: line.stock_plan.model_dump(mode="json")
             for line in body.lines if line.stock_plan is not None}
    extra = {line.client_line_id: [line.course.model_dump(mode="json") if line.course else None,line.confirm_visit]
             for line in body.lines if line.course or line.confirm_visit}
    if extra:
        command = replace(command, request_fingerprint=sha256(
            (command.request_fingerprint+json.dumps(extra,sort_keys=True)).encode()).hexdigest())
    if plans:
        for plan in plans.values():
            plan["items"].sort(key=lambda row: row["item_id"])
        command = replace(command, request_fingerprint=sha256(
            (command.request_fingerprint + json.dumps(plans, sort_keys=True)).encode()
        ).hexdigest())

    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    session = factory()

    async def finish_group(result: ScheduleAppointmentGroupResult) -> None:
        tenant = principal.claims.tenant_id
        booking_uow = SqlAlchemyUnitOfWork(session, owns_session=False)
        group_id = new_uuid7()
        appointments = {line.client_line_id: line.appointment_id for line in result.lines}
        group_table_ready = await session.scalar(text("SELECT to_regclass('public.reception_group_appointments') IS NOT NULL"))
        if group_table_ready:
            await session.execute(text("""
                INSERT INTO reception_groups (id,tenant_id,patient_id,created_by_user_id,correlation_id,created_at_utc)
                VALUES (:id,:tenant,:patient,:actor,:correlation,now())
            """), {"id":group_id, "tenant":tenant, "patient":body.beneficiary_patient_id,
                   "actor":principal.account.id, "correlation":command.correlation_id})
        new_groups = {}
        previous_session = {}
        schedules = None
        for line_no, line in enumerate(body.lines, start=1):
            practitioners = practitioners_by_line[line.client_line_id]
            for permission in requirements:
                await require_schedule_scope(principal, booking_uow, permission, department_id=line.department_id,
                    service_id=line.service_id, practitioner_ids=practitioners)
            await require_staff_service_eligibility(booking_uow,tenant_id=tenant,service_id=line.service_id,practitioner_ids=practitioners)
            # MANUAL_STAFF / MANUAL is validated above. Online availability is
            # never a hard restriction for a receptionist's manual booking.
            if line.department_id is not None:
                await require_department_eligibility(booking_uow, tenant_id=tenant, department_id=line.department_id,
                    service_id=line.service_id, practitioner_ids=practitioners)
                await session.execute(text("""
                    UPDATE appointments SET department_id=:dept WHERE tenant_id=:tenant AND id=:appointment
                """), {"dept": line.department_id, "tenant": tenant, "appointment": appointments[line.client_line_id]})
            if line.stock_plan is not None:
                await _save_reception_stock_plan(session, tenant, appointments[line.client_line_id],
                    line.service_id, line.stock_plan, principal.account.id)
            if line.course:
                from clinic_ecosystem.application.treatment_courses.desk import reserve
                from clinic_ecosystem.infrastructure.persistence.working_hours import disallowed_scopes, get_schedules

                series = line.course.course_id or line.course.new_group
                if series is not None:
                    if series in previous_session:
                        previous_start, had_provider = previous_session[series]
                        if line.start_at_utc <= previous_start:
                            raise Conflict("Course dates out of order", code="course_order_invalid")
                        if had_provider and not practitioners:
                            raise Conflict("Practitioner required", code="course_provider_mismatch")
                        if practitioners:
                            if schedules is None:
                                schedules = await get_schedules(session, tenant)
                            for provider in practitioners:
                                hours = [r for r in schedules if r["practitioner_resource_id"] == provider]
                                if not hours or disallowed_scopes(hours, line.department_id, {provider},
                                                                 line.start_at_utc, line.end_at_utc):
                                    raise Conflict("Outside therapist hours", code="course_provider_hours")
                    previous_session[series] = (line.start_at_utc, bool(practitioners))
                require_object_scope(await load_scopes(principal,booking_uow,perm.COURSES_MANAGE),service_id=line.service_id)
                await reserve(session,tenant=tenant,patient=body.beneficiary_patient_id,actor=principal.account.id,
                              appointment=appointments[line.client_line_id],line=line,providers=practitioners,new_groups=new_groups)
            if line.confirm_visit:
                from clinic_ecosystem.application.appointment_admin.service import AppointmentLifecycleService
                from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo
                from clinic_ecosystem.presentation.http.common import actor_of
                await require_schedule_scope(principal,booking_uow,perm.APPOINTMENTS_COMPLETE,department_id=line.department_id,
                                             service_id=line.service_id,practitioner_ids=practitioners)
                tz = require_tehran_zoneinfo()
                if line.start_at_utc.astimezone(tz).date()!=datetime.now(tz).date():
                    raise Conflict("Only a visit today can be confirmed",code="appointment_date_mismatch")
                await AppointmentLifecycleService(booking_uow).complete(actor_of(principal),appointments[line.client_line_id],1)
            if group_table_ready:
                await session.execute(text("""
                    INSERT INTO reception_group_appointments (id,tenant_id,group_id,patient_id,
                        appointment_id,line_key,line_no,created_at_utc)
                    VALUES (:id,:tenant,:group,:patient,:appointment,:key,:line_no,now())
                """), {"id":new_uuid7(), "tenant":tenant, "group":group_id, "patient":body.beneficiary_patient_id,
                       "appointment":appointments[line.client_line_id],"key":line.client_line_id,"line_no":line_no})

    try:
        handler = build_handler_for_session(session)
        result = await handler.handle_group(command, after_book=finish_group)
    except Exception as exc:  # noqa: BLE001
        if isinstance(exc, GroupManualOverlapAcknowledgementRequired):
            await require_conflict_visibility(principal, uow, (
                conflict.appointment_id for row in exc.conflicts_by_line.values() for conflict in row
                if conflict.appointment_id not in peer_ids
            ))
        _raise_schedule_http(exc)
        raise  # pragma: no cover
    finally:
        await session.close()

    return GroupScheduleResponse(
        lines=[
            GroupScheduleLineResponse(
                client_line_id=line.client_line_id,
                appointment_id=str(line.appointment_id),
                status="COMPLETED" if any(x.confirm_visit and x.client_line_id==line.client_line_id for x in body.lines) else line.status,
            )
            for line in result.lines
        ],
        replayed=result.replayed,
    )


@router.post("", response_model=ScheduleAppointmentResponse)
async def schedule_appointment(
    body: ScheduleAppointmentRequest,
    principal: Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
    engine: Annotated[AsyncEngine, Depends(get_engine)],
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> ScheduleAppointmentResponse:
    """Schedule a MANUAL_STAFF appointment via the existing ScheduleAppointmentHandler.

    Uses a request-scoped session (build_handler_for_session) so concurrent requests
    never share mutable holder/proxy scheduling state.
    """
    await require_permission(
        APPOINTMENTS_SCHEDULE_MANUAL, principal=principal, uow=uow
    )

    if body.booking_channel != "MANUAL_STAFF" or body.capacity_pool != "MANUAL":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "invalid_booking_mode",
                "message": "Reception scheduling requires MANUAL_STAFF / MANUAL",
            },
        )

    key = _validate_idempotency_key(idempotency_key)

    start = _ensure_aware_utc(body.start_at_utc, field="start_at_utc")
    end = _ensure_aware_utc(body.end_at_utc, field="end_at_utc")
    if end <= start:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "invalid_time_range",
                "message": "end_at_utc must be after start_at_utc",
            },
        )

    patients = SqlPatientRepository(uow.session)
    patient = await patients.get_by_profile_id(
        tenant_id=principal.claims.tenant_id,
        patient_profile_id=body.beneficiary_patient_id,
    )
    if patient is None or not patient.is_active:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"error": "patient_not_found", "message": "Patient not found"},
        )

    practitioners = await validate_schedule_catalog(
        uow=uow,
        tenant_id=principal.claims.tenant_id,
        service_id=body.service_id,
        resource_ids=list(body.resource_ids),
    )

    payload = {
        "beneficiary_patient_id": str(body.beneficiary_patient_id),
        "service_id": str(body.service_id),
        "resource_ids": [str(rid) for rid in body.resource_ids],
        "booking_channel": "MANUAL_STAFF",
        "capacity_pool": "MANUAL",
        "start_at_utc": start.isoformat(),
        "end_at_utc": end.isoformat(),
        "acknowledge_overlap": body.acknowledge_overlap,
        "acknowledged_conflict_ids": [
            str(cid) for cid in body.acknowledged_conflict_ids
        ],
        "patient_booking_note": body.patient_booking_note,
        "booker_person_id": str(principal.account.person_id),
        "immediate_check_in": body.immediate_check_in,
    }
    command = command_from_api_payload(
        verified_tenant_id=principal.claims.tenant_id,
        verified_principal_id=principal.claims.principal_id,
        actor_type="USER",
        payload=payload,
        idempotency_key=key,
        correlation_id=new_uuid7(),
    )

    entry_sql = """
        SELECT patient_id,service_id,department_id,preferred_resource_id,
               preferred_start_utc,preferred_end_utc,status
        FROM appointment_waitlist_entries WHERE tenant_id=:tenant AND id=:entry
    """

    async def scoped_waitlist(session_uow, *, lock=False):
        params = {"tenant": principal.claims.tenant_id, "entry": body.waitlist_entry_id}
        row = (await session_uow.session.execute(
            text(entry_sql + (" FOR UPDATE" if lock else "")), params)).mappings().one_or_none()
        if row is None:
            raise NotFound("Waitlist entry not found", code="waitlist_conflict")
        require_object_scope(await load_scopes(principal, session_uow, perm.WAITLIST_CONVERT),
            department_id=row["department_id"], service_id=row["service_id"],
            provider_resource_id=row["preferred_resource_id"])
        return row

    entry_id = body.waitlist_entry_id
    department_id = body.department_id
    if entry_id is not None:
        await require_permission(perm.WAITLIST_CONVERT, principal=principal, uow=uow)
        if not await SqlWaitlistOps(uow.session).schema_ready():
            raise Conflict("Waitlist schema unavailable", code="ops_schema_unavailable")
        entry = await scoped_waitlist(uow)
        if department_id is not None and department_id != entry["department_id"]:
            raise Conflict("Booking department must match the waitlist entry", code="waitlist_conflict")
        department_id = entry["department_id"]
        command = replace(command, operation_scope="waitlist.convert",
            request_fingerprint=sha256(
                f"{command.request_fingerprint}:{entry_id}:{body.acknowledge_preferred_window}".encode()
            ).hexdigest())
    if department_id is not None:
        command = replace(command, request_fingerprint=sha256(
            f"{command.request_fingerprint}:{department_id}".encode()
        ).hexdigest())
    permissions = [APPOINTMENTS_SCHEDULE_MANUAL]
    for permission in permissions:
        await require_schedule_scope(principal, uow, permission, department_id=department_id,
                                     service_id=body.service_id, practitioner_ids=practitioners)

    async def finish_booking(result):
        # Department eligibility and waitlist conversion share the booking transaction.
        tenant = principal.claims.tenant_id
        booking_uow = SqlAlchemyUnitOfWork(session, owns_session=False)
        for permission in permissions:
            await require_schedule_scope(principal, booking_uow, permission, department_id=department_id,
                                         service_id=body.service_id, practitioner_ids=practitioners)
        await require_staff_service_eligibility(booking_uow,tenant_id=tenant,service_id=body.service_id,practitioner_ids=practitioners)
        # Manual reception is independent of online working-hour configuration.
        if department_id is not None:
            await require_department_eligibility(booking_uow, tenant_id=tenant, department_id=department_id,
                                                 service_id=body.service_id, practitioner_ids=practitioners)
            await session.execute(text("""
                UPDATE appointments SET department_id=:dept WHERE tenant_id=:tenant AND id=:appointment
            """), {"dept": department_id, "tenant": tenant, "appointment": result.appointment_id})
        if entry_id is None:
            return
        params = {"tenant": tenant, "entry": entry_id}
        row = await scoped_waitlist(booking_uow, lock=True)
        if (row["status"] not in {"OPEN", "CONTACTED"} or row["patient_id"] != body.beneficiary_patient_id
                or row["service_id"] != body.service_id or row["department_id"] != department_id):
            raise Conflict("Waitlist entry changed or mismatched", code="waitlist_conflict")
        if row["preferred_resource_id"] and row["preferred_resource_id"] not in body.resource_ids:
            raise Conflict("Preferred practitioner must be included", code="waitlist_preferred_resource")
        if not body.acknowledge_preferred_window and (
            (row["preferred_start_utc"] is not None and start < row["preferred_start_utc"]) or
            (row["preferred_end_utc"] is not None and end > row["preferred_end_utc"])
        ):
            raise Conflict("Confirm booking outside preferred window", code="waitlist_preferred_window")
        await session.execute(text("""
            UPDATE appointment_waitlist_entries SET status='CONVERTED', converted_appointment_id=:appointment,
                updated_at_utc=now(), updated_by_user_id=:user, aggregate_version=aggregate_version+1
            WHERE tenant_id=:tenant AND id=:entry
        """), {**params, "appointment": result.appointment_id, "user": principal.account.id})
        await SqlAuditStore(session).append(tenant_id=tenant, actor_type="USER_ACCOUNT",
            actor_id=principal.account.id, operation="waitlist.converted", target_type="waitlist_entry",
            target_id=entry_id, details={"appointment_id": str(result.appointment_id),
                "preferred_window_override": body.acknowledge_preferred_window})

    # Separate transactional unit owned by the scheduling handler (existing design).
    factory = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
    session = factory()
    try:
        handler = build_handler_for_session(session)
        result = await handler.handle(command, after_book=finish_booking)
    except Exception as exc:  # noqa: BLE001
        if isinstance(exc, ManualOverlapAcknowledgementRequired):
            await require_conflict_visibility(principal, uow, (row.appointment_id for row in exc.conflicts))
        _raise_schedule_http(exc)
        raise  # pragma: no cover
    finally:
        await session.close()

    return ScheduleAppointmentResponse(
        appointment_id=str(result.appointment_id),
        replayed=result.replayed,
        status=result.status,
    )


@router.get("", response_model=AppointmentListResponse)
async def list_appointments(
    principal: Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
    start_at_utc: Annotated[datetime, Query()],
    end_at_utc: Annotated[datetime, Query()],
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
) -> AppointmentListResponse:
    await require_permission(APPOINTMENTS_LIST, principal=principal, uow=uow)
    start = _ensure_aware_utc(start_at_utc, field="start_at_utc")
    end = _ensure_aware_utc(end_at_utc, field="end_at_utc")
    if end <= start:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "invalid_time_range",
                "message": "end_at_utc must be after start_at_utc",
            },
        )
    # Bound day-range queries (max 7 days) for reception listing.
    if (end - start).total_seconds() > 7 * 24 * 3600:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error": "range_too_large",
                "message": "Appointment listing range must be at most 7 days",
            },
        )
    repo = SqlAppointmentQueryRepository(uow.session)
    rows = await repo.list_in_range(
        tenant_id=principal.claims.tenant_id,
        start_at_utc=start,
        end_at_utc=end,
        limit=limit,
        scopes=await load_scopes(principal, uow, APPOINTMENTS_LIST),
    )
    return AppointmentListResponse(items=[_list_item_response(item) for item in rows])
