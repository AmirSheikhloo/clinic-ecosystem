"""Appointment calendar, list, upcoming and lifecycle HTTP routes (Workstream D)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response, status
from pydantic import BaseModel, Field

from clinic_ecosystem.application.appointment_admin.service import AppointmentLifecycleService
from clinic_ecosystem.application.shared.errors import NotFound, ValidationFailed
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.application.shared.preconditions import parse_if_match
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.domain.scheduling.transitions import correction_eligible
from clinic_ecosystem.infrastructure.persistence.appointment_admin import SqlAppointmentAdmin
from clinic_ecosystem.infrastructure.persistence.finance_ops import SqlFinanceOps
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.infrastructure.persistence.resources_catalog import (
    SqlResourcesCatalogRepository,
)
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.common import actor_of, load_granted, require, set_etag
from clinic_ecosystem.presentation.http.dependencies import (
    AuthenticatedPrincipal,
    get_authenticated_principal,
    get_uow,
)
from clinic_ecosystem.presentation.http.scope_access import deny, load_scopes
from clinic_ecosystem.presentation.http.clinical_encounters import available_clinical_encounter
from clinic_ecosystem.presentation.http.appointment_notes import appointments_with_notes

router = APIRouter(prefix="/api/v1/appointments", tags=["appointment-admin"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]

MAX_CALENDAR_DAYS = 42
CALENDAR_STATUSES = (
    "PENDING_PAYMENT_HOLD", "CONFIRMED", "CHECKED_IN", "COMPLETED",
    "CANCELLED", "EXPIRED_HOLD", "NO_SHOW",
)
SORT_OPTIONS = ("time", "patient", "service")
BOOKING_CHANNEL_FILTERS = ("MANUAL_STAFF", "ONLINE_WEB", "ONLINE_BOT")
CAPACITY_POOL_FILTERS = ("MANUAL", "ONLINE")


class CancelBody(BaseModel):
    reason: str | None = Field(default=None, max_length=200)


class CorrectStatusBody(BaseModel):
    """Explicit correction, separate from ordinary lifecycle transitions."""

    reason: str = Field(min_length=1, max_length=200)
    target_status: Literal["CONFIRMED", "COMPLETED", "CANCELLED", "NO_SHOW"] = "CONFIRMED"
    acknowledge_overlap: bool = False
    acknowledged_conflict_ids: list[UUID] = Field(default_factory=list, max_length=50)


class RescheduleBody(BaseModel):
    start_at_utc: datetime
    end_at_utc: datetime
    acknowledge_overlap: bool = False
    acknowledged_conflict_ids: list[UUID] = Field(default_factory=list, max_length=50)


def _aware_utc(value: datetime, field: str) -> datetime:
    if value.tzinfo is None:
        raise ValidationFailed(f"{field} must include a timezone offset", code="invalid_datetime")
    return value.astimezone(timezone.utc)


def _iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat()


def _item(r: dict[str, Any]) -> dict[str, Any]:
    return {
        "appointment_id": str(r["appointment_id"]),
        "patient_profile_id": str(r["patient_profile_id"]),
        "patient_first_name": r["patient_first_name"],
        "patient_last_name": r["patient_last_name"],
        "service_id": str(r["service_id"]),
        "service_name": r["service_name"],
        "status": r["status"],
        "booking_channel": r["booking_channel"],
        "capacity_pool": r["capacity_pool"],
        "scheduled_start_at_utc": _iso(r["scheduled_start_at_utc"]),
        "scheduled_end_at_utc": _iso(r["scheduled_end_at_utc"]),
        "resource_names": list(r["resource_names"]),
        "aggregate_version": int(r["aggregate_version"]),
    }


async def _items_with_notes(principal: Principal, uow: Uow, rows: list[dict[str,Any]]) -> list[dict]:
    with_notes = await appointments_with_notes(principal, uow, [row["appointment_id"] for row in rows])
    return [{**_item(row),"has_operational_notes":row["appointment_id"] in with_notes} for row in rows]


def validate_management_channel_filters(
    booking_channel: str | None,
    capacity_pool: str | None,
) -> None:
    """Reject unknown booking_channel / capacity_pool query values."""
    if booking_channel and booking_channel not in BOOKING_CHANNEL_FILTERS:
        raise ValidationFailed("Unknown booking_channel filter", code="invalid_booking_channel")
    if capacity_pool and capacity_pool not in CAPACITY_POOL_FILTERS:
        raise ValidationFailed("Unknown capacity_pool filter", code="invalid_capacity_pool")


def apply_management_channel_filters(
    rows: list[dict[str, Any]],
    *,
    booking_channel: str | None,
    capacity_pool: str | None,
) -> list[dict[str, Any]]:
    """Filter scoped management rows by optional channel/pool (before pagination)."""
    scoped = rows
    if booking_channel:
        scoped = [r for r in scoped if r.get("booking_channel") == booking_channel]
    if capacity_pool:
        scoped = [r for r in scoped if r.get("capacity_pool") == capacity_pool]
    return scoped


def _parse_range(start_at_utc: datetime, end_at_utc: datetime) -> tuple[datetime, datetime]:
    start = _aware_utc(start_at_utc, "start_at_utc")
    end = _aware_utc(end_at_utc, "end_at_utc")
    if end <= start:
        raise ValidationFailed("end_at_utc must be after start_at_utc", code="invalid_time_range")
    if (end - start).days > MAX_CALENDAR_DAYS:
        raise ValidationFailed(
            f"Calendar range must be at most {MAX_CALENDAR_DAYS} days", code="range_too_large"
        )
    return start, end


def infer_calendar_period(start: datetime, end: datetime) -> str:
    """Classify requested UTC window into day/week/month/custom (Tehran-day oriented)."""
    hours = (end - start).total_seconds() / 3600.0
    if hours <= 26:
        return "day"
    if hours <= 7 * 26:
        return "week"
    if hours <= 42 * 26:
        return "month"
    return "custom"


def build_calendar_aggregates(
    scoped: list[dict[str, Any]],
    *,
    period: str,
) -> dict[str, Any]:
    """Scope-aware period totals (Tehran local day buckets; includes terminal/cancelled)."""
    from zoneinfo import ZoneInfo

    tehran = ZoneInfo("Asia/Tehran")
    by_status: dict[str, int] = {}
    by_day: dict[str, int] = {}
    for row in scoped:
        st = str(row.get("status") or "")
        by_status[st] = by_status.get(st, 0) + 1
        start = row.get("scheduled_start_at_utc")
        if start is not None:
            if getattr(start, "tzinfo", None) is None:
                start = start.replace(tzinfo=timezone.utc)
            day_key = start.astimezone(tehran).date().isoformat()
            by_day[day_key] = by_day.get(day_key, 0) + 1
    return {
        "total": len(scoped),
        "by_status": by_status,
        "by_day": [{"date": d, "count": by_day[d]} for d in sorted(by_day)],
        "period": period,
        "cancelled_count": int(by_status.get("CANCELLED", 0)),
        "completed_count": int(by_status.get("COMPLETED", 0)),
        "no_show_count": int(by_status.get("NO_SHOW", 0)),
    }


# Back-compat alias used by older call sites / tests.
def _calendar_aggregates(
    scoped: list[dict[str, Any]], *, period: str = "custom"
) -> dict[str, Any]:
    return build_calendar_aggregates(scoped, period=period)


@router.get("/calendar")
async def calendar(
    principal: Principal,
    uow: Uow,
    start_at_utc: Annotated[datetime, Query()],
    end_at_utc: Annotated[datetime, Query()],
    service_id: UUID | None = None,
    resource_id: UUID | None = None,
    patient_profile_id: UUID | None = None,
    status_filter: Annotated[str | None, Query(alias="status", max_length=32)] = None,
    booking_channel: Annotated[str | None, Query(max_length=32)] = None,
    capacity_pool: Annotated[str | None, Query(max_length=16)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 300,
) -> dict:
    require(await load_granted(principal, uow), perm.APPOINTMENTS_LIST)
    scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
    start, end = _parse_range(start_at_utc, end_at_utc)
    period = infer_calendar_period(start, end)
    empty_agg = build_calendar_aggregates([], period=period)
    if not scopes:
        return {"items": [], "truncated": False, "limit": limit, "aggregates": empty_agg}
    if status_filter and status_filter not in CALENDAR_STATUSES:
        raise ValidationFailed("Unknown status filter", code="invalid_status")
    validate_management_channel_filters(booking_channel, capacity_pool)
    # Fetch full period window for authoritative aggregates, then page items.
    rows = await SqlAppointmentAdmin(uow.session).list_calendar(
        tenant_id=principal.claims.tenant_id,
        start_at_utc=start, end_at_utc=end,
        service_id=service_id, resource_id=resource_id,
        status=status_filter, patient_profile_id=patient_profile_id,
        booking_channel=booking_channel,
        capacity_pool=capacity_pool,
        limit=2000,
        scopes=scopes,
    )
    aggregates = build_calendar_aggregates(rows, period=period)
    truncated = len(rows) > limit
    return {
        "items": await _items_with_notes(principal, uow, rows[:limit]),
        "truncated": truncated,
        "limit": limit,
        "aggregates": aggregates,
    }


@router.get("/management")
async def management_list(
    principal: Principal,
    uow: Uow,
    start_at_utc: Annotated[datetime, Query()],
    end_at_utc: Annotated[datetime, Query()],
    service_id: UUID | None = None,
    resource_id: UUID | None = None,
    patient_profile_id: UUID | None = None,
    status_filter: Annotated[str | None, Query(alias="status", max_length=32)] = None,
    booking_channel: Annotated[str | None, Query(max_length=32)] = None,
    capacity_pool: Annotated[str | None, Query(max_length=16)] = None,
    q: Annotated[str | None, Query(max_length=120)] = None,
    sort: Annotated[str, Query(max_length=16)] = "time",
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0, le=10_000)] = 0,
) -> dict:
    require(await load_granted(principal, uow), perm.APPOINTMENTS_LIST)
    scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
    if not scopes:
        return {"items": [], "total": 0, "limit": limit, "offset": offset, "truncated": False}
    start, end = _parse_range(start_at_utc, end_at_utc)
    if status_filter and status_filter not in CALENDAR_STATUSES:
        raise ValidationFailed("Unknown status filter", code="invalid_status")
    validate_management_channel_filters(booking_channel, capacity_pool)
    if sort not in SORT_OPTIONS:
        raise ValidationFailed("Unknown sort", code="invalid_sort")
    term = (q or "").strip() or None
    admin = SqlAppointmentAdmin(uow.session)
    tenant_id = principal.claims.tenant_id
    list_kwargs = dict(
        tenant_id=tenant_id,
        start_at_utc=start,
        end_at_utc=end,
        service_id=service_id,
        resource_id=resource_id,
        status=status_filter,
        patient_profile_id=patient_profile_id,
        q=term,
        sort=sort,
        booking_channel=booking_channel,
        capacity_pool=capacity_pool,
    )
    total = await admin.count_calendar(
        tenant_id=tenant_id,
        start_at_utc=start,
        end_at_utc=end,
        service_id=service_id,
        resource_id=resource_id,
        status=status_filter,
        patient_profile_id=patient_profile_id,
        q=term,
        booking_channel=booking_channel,
        capacity_pool=capacity_pool,
        scopes=scopes,
    )
    page = apply_management_channel_filters(
        await admin.list_calendar(**list_kwargs, limit=limit, offset=offset, scopes=scopes),
        booking_channel=booking_channel,
        capacity_pool=capacity_pool,
    )
    items = await _items_with_notes(principal, uow, page)
    finance_scopes = await load_scopes(principal, uow, perm.FINANCE_INVOICE_VIEW)
    finance = SqlFinanceOps(uow.session)
    if items and SqlPermissionService(uow.session).is_unrestricted(finance_scopes) and await finance.schema_ready():
        ids = [row["appointment_id"] for row in page]
        balances = await finance.balances_for_appointments(tenant_id=tenant_id, appointment_ids=ids)
        cancelled = await finance.cancelled_without_recorded_finance(
            tenant_id=tenant_id,
            appointment_ids=[row["appointment_id"] for row in page if row["status"] == "CANCELLED"],
        ) if await finance.no_payment_evidence_ready() else set()
        for row, item in zip(page, items, strict=True):
            balance = balances.get(row["appointment_id"])
            code = balance["financial_status"] if balance else "NO_PAYMENT" if row["appointment_id"] in cancelled else "UNKNOWN"
            outstanding = balance["outstanding"] if balance else None
            item.update(
                financial_status_code=code,
                outstanding_irr=outstanding,
                pending_refund_irr=balance["pending_refund_irr"] if balance else None,
                finance_review_reason="ردیف مالی فعالی برای این نوبت یافت نشد." if code == "UNKNOWN" and not balance else None,
                payment_method=balance["payment_method"] if balance else None,
                finance_review_required=(
                    (item["status"] == "COMPLETED" and code in {"UNPAID", "UNKNOWN"})
                    or (code == "REFUND_PENDING" and outstanding is not None and outstanding > 0)
                ),
            )
    return {
        "items": items,
        "total": total,
        "limit": limit,
        "offset": offset,
        "truncated": (offset + len(page)) < total,
    }


@router.get("/upcoming")
async def upcoming(
    principal: Principal,
    uow: Uow,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    start_at_utc: Annotated[datetime | None, Query()] = None,
    end_at_utc: Annotated[datetime | None, Query()] = None,
) -> dict:
    require(await load_granted(principal, uow), perm.APPOINTMENTS_LIST)
    scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
    if not scopes:
        return {"items": [], "limit": limit}
    day_start = day_end = None
    if start_at_utc is not None or end_at_utc is not None:
        if start_at_utc is None or end_at_utc is None:
            raise ValidationFailed(
                "Both start_at_utc and end_at_utc are required for day bounds",
                code="invalid_time_range",
            )
        day_start, day_end = _parse_range(start_at_utc, end_at_utc)
    rows = await SqlAppointmentAdmin(uow.session).list_upcoming(
        tenant_id=principal.claims.tenant_id,
        now=datetime.now(timezone.utc),
        limit=limit,
        scopes=scopes,
        day_start_at_utc=day_start,
        day_end_at_utc=day_end,
    )
    return {"items": [_item(r) for r in rows], "limit": limit}


@router.get("/waiting-room")
async def waiting_room(
    principal: Principal,
    uow: Uow,
    start_at_utc: Annotated[datetime, Query()],
    end_at_utc: Annotated[datetime, Query()],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0, le=10_000)] = 0,
) -> dict:
    """Physical waiting room: CHECKED_IN appointments in the Tehran-day window (read model)."""
    require(await load_granted(principal, uow), perm.APPOINTMENTS_LIST)
    scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
    if not scopes:
        return {"items": [], "total": 0, "limit": limit, "offset": offset}
    start, end = _parse_range(start_at_utc, end_at_utc)
    admin = SqlAppointmentAdmin(uow.session)
    tenant_id = principal.claims.tenant_id
    total = await admin.count_calendar(
        tenant_id=tenant_id, start_at_utc=start, end_at_utc=end, status="CHECKED_IN", scopes=scopes,
    )
    page = await admin.list_calendar(
        tenant_id=tenant_id,
        start_at_utc=start,
        end_at_utc=end,
        status="CHECKED_IN",
        sort="time",
        limit=limit,
        offset=offset,
        scopes=scopes,
    )
    return {
        "items": [_item(r) for r in page],
        "total": total,
        "limit": limit,
        "offset": offset,
        "truncated": (offset + len(page)) < total,
    }


@router.get("/{appointment_id}")
async def appointment_details(
    appointment_id: UUID, principal: Principal, uow: Uow, response: Response
) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.APPOINTMENTS_VIEW_DETAILS)
    scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_VIEW_DETAILS)
    admin = SqlAppointmentAdmin(uow.session)
    tenant_id = principal.claims.tenant_id
    row = await admin.get_appointment(tenant_id=tenant_id, appointment_id=appointment_id, scopes=scopes)
    if row is None:
        raise NotFound("Appointment not found", code="appointment_not_found")
    allocations = await admin.get_allocations(tenant_id=tenant_id, appointment_id=appointment_id)
    action_permissions = {
        perm.APPOINTMENTS_CANCEL, perm.APPOINTMENTS_RESCHEDULE, perm.APPOINTMENTS_CHECK_IN,
        perm.APPOINTMENTS_COMPLETE, perm.APPOINTMENTS_MARK_NO_SHOW, perm.APPOINTMENTS_CORRECT_STATUS,
    }
    allowed_actions = {
        permission for permission in granted & action_permissions
        if await admin.has_appointment_scope(
            tenant_id=tenant_id, appointment_id=appointment_id,
            scopes=await load_scopes(principal, uow, permission),
        )
    }
    requirements = await SqlResourcesCatalogRepository(
        uow.session
    ).list_requirements_for_service(tenant_id=tenant_id, service_id=row["service_id"])
    set_etag(response, int(row["aggregate_version"]))
    manual = row["capacity_pool"] == "MANUAL"
    status_now = row["status"]
    # Only surface real allocated resources — never fabricate optional room/device rows.
    visible_allocations = [
        {
            "resource_id": str(a["resource_id"]),
            "resource_name": a["resource_name"],
            "resource_type": a["resource_type"],
            "allocation_status": a["allocation_status"],
        }
        for a in allocations
        if a.get("resource_name")
    ]
    allocated_types = {a["resource_type"] for a in visible_allocations}
    missing_required = [
        {
            "requirement_group": r.requirement_group,
            "required_resource_type": r.required_resource_type,
            "quantity_required": r.quantity_required,
        }
        for r in requirements
        if r.required_resource_type not in allocated_types
    ]
    online_reviewed = False
    if str(row.get("booking_channel") or "").startswith("ONLINE"):
        from sqlalchemy import text as sa_text

        reviews_ready = await uow.session.execute(
            sa_text(
                "SELECT to_regclass('public.online_booking_reviews') IS NOT NULL AS ok"
            )
        )
        if bool(reviews_ready.mappings().one()["ok"]):
            reviewed_row = await uow.session.execute(
                sa_text(
                    """
                    SELECT 1 FROM online_booking_reviews
                    WHERE tenant_id = :tenant_id AND appointment_id = :appointment_id
                    LIMIT 1
                    """
                ),
                {"tenant_id": tenant_id, "appointment_id": appointment_id},
            )
            online_reviewed = reviewed_row.first() is not None

    return {
        "appointment_id": str(row["appointment_id"]),
        "patient_profile_id": str(row["patient_profile_id"]),
        "patient_first_name": row["patient_first_name"],
        "patient_last_name": row["patient_last_name"],
        "service_id": str(row["service_id"]),
        "service_name": row["service_name"],
        "status": status_now,
        "booking_channel": row["booking_channel"],
        "capacity_pool": row["capacity_pool"],
        "online_reviewed": online_reviewed,
        "scheduled_start_at_utc": _iso(row["scheduled_start_at_utc"]),
        "scheduled_end_at_utc": _iso(row["scheduled_end_at_utc"]),
        "aggregate_version": int(row["aggregate_version"]),
        "created_at_utc": _iso(row["created_at_utc"]),
        "updated_at_utc": _iso(row["updated_at_utc"]),
        "allocations": visible_allocations,
        "service_requirements": [
            {
                "requirement_group": r.requirement_group,
                "required_resource_type": r.required_resource_type,
                "specific_resource_id": str(r.specific_resource_id)
                if r.specific_resource_id
                else None,
                "quantity_required": r.quantity_required,
            }
            for r in requirements
        ],
        "missing_required_resources": missing_required,
        "can_view_clinical_encounter": perm.PRACTITIONER_CLINICAL_VIEW in granted and
            await available_clinical_encounter(principal,uow,appointment_id),
        "can_cancel": manual and status_now in {"CONFIRMED", "CHECKED_IN"}
            and perm.APPOINTMENTS_CANCEL in allowed_actions,
        "can_reschedule": manual and status_now == "CONFIRMED"
            and perm.APPOINTMENTS_RESCHEDULE in allowed_actions,
        "can_check_in": manual and status_now == "CONFIRMED"
            and perm.APPOINTMENTS_CHECK_IN in allowed_actions,
        "can_complete": manual and status_now == "CHECKED_IN"
            and perm.APPOINTMENTS_COMPLETE in allowed_actions,
        "can_mark_no_show": manual and status_now == "CONFIRMED"
            and perm.APPOINTMENTS_MARK_NO_SHOW in allowed_actions,
        "can_correct_outcome": manual
            and correction_eligible(status_now)
            and perm.APPOINTMENTS_CORRECT_STATUS in allowed_actions,
        "can_correct_to_confirmed": manual
            and correction_eligible(status_now)
            and perm.APPOINTMENTS_CORRECT_STATUS in allowed_actions
            and datetime.now(timezone.utc) < row["scheduled_start_at_utc"],
    }


async def _require_appointment_permission(principal: Principal, uow: Uow, appointment_id: UUID, permission: str) -> None:
    if not await SqlAppointmentAdmin(uow.session).has_appointment_scope(
        tenant_id=principal.claims.tenant_id, appointment_id=appointment_id,
        scopes=await load_scopes(principal, uow, permission),
    ):
        deny()


async def _idempotent_lifecycle(
    *,
    uow: Uow,
    principal: Principal,
    response: Response,
    appointment_id: UUID,
    if_match: str | None,
    idempotency_key: str | None,
    permission: str,
    scope: str,
    action,
) -> dict:
    require(await load_granted(principal, uow), permission)
    await _require_appointment_permission(principal, uow, appointment_id, permission)
    expected = parse_if_match(if_match)
    key = validate_key(idempotency_key)
    actor = actor_of(principal)
    result, replayed = await run_idempotent(
        uow,
        tenant_id=actor.tenant_id,
        principal_id=actor.account_id,
        scope=scope,
        key=key,
        request_payload={"expected_version": expected},
        action=lambda: action(actor, expected),
    )
    if replayed:
        response.headers["Idempotent-Replay"] = "true"
    set_etag(response, int(result["aggregate_version"]))
    return result


@router.post("/{appointment_id}/cancel")
async def cancel_appointment(
    appointment_id: UUID,
    body: CancelBody,
    principal: Principal,
    uow: Uow,
    response: Response,
    if_match: Annotated[str | None, Header()] = None,
    idempotency_key: Annotated[str | None, Header()] = None,
) -> dict:
    require(await load_granted(principal, uow), perm.APPOINTMENTS_CANCEL)
    await _require_appointment_permission(principal, uow, appointment_id, perm.APPOINTMENTS_CANCEL)
    expected = parse_if_match(if_match)
    key = validate_key(idempotency_key)
    actor = actor_of(principal)
    service = AppointmentLifecycleService(uow)
    result, replayed = await run_idempotent(
        uow,
        tenant_id=actor.tenant_id,
        principal_id=actor.account_id,
        scope=f"appointment.cancel:{appointment_id}",
        key=key,
        request_payload={"expected_version": expected, "reason": (body.reason or "").strip()},
        action=lambda: service.cancel(actor, appointment_id, expected, body.reason),
    )
    if replayed:
        response.headers["Idempotent-Replay"] = "true"
    set_etag(response, int(result["aggregate_version"]))
    return result


@router.post("/{appointment_id}/check-in")
async def check_in_appointment(
    appointment_id: UUID,
    principal: Principal,
    uow: Uow,
    response: Response,
    if_match: Annotated[str | None, Header()] = None,
    idempotency_key: Annotated[str | None, Header()] = None,
) -> dict:
    service = AppointmentLifecycleService(uow)
    return await _idempotent_lifecycle(
        uow=uow, principal=principal, response=response,
        appointment_id=appointment_id, if_match=if_match,
        idempotency_key=idempotency_key, permission=perm.APPOINTMENTS_CHECK_IN,
        scope=f"appointment.check_in:{appointment_id}",
        action=lambda actor, expected: service.check_in(actor, appointment_id, expected),
    )


@router.post("/{appointment_id}/complete")
async def complete_appointment(
    appointment_id: UUID,
    principal: Principal,
    uow: Uow,
    response: Response,
    if_match: Annotated[str | None, Header()] = None,
    idempotency_key: Annotated[str | None, Header()] = None,
) -> dict:
    service = AppointmentLifecycleService(uow)
    return await _idempotent_lifecycle(
        uow=uow, principal=principal, response=response,
        appointment_id=appointment_id, if_match=if_match,
        idempotency_key=idempotency_key, permission=perm.APPOINTMENTS_COMPLETE,
        scope=f"appointment.complete:{appointment_id}",
        action=lambda actor, expected: service.complete(actor, appointment_id, expected),
    )


@router.post("/{appointment_id}/no-show")
async def no_show_appointment(
    appointment_id: UUID,
    principal: Principal,
    uow: Uow,
    response: Response,
    if_match: Annotated[str | None, Header()] = None,
    idempotency_key: Annotated[str | None, Header()] = None,
) -> dict:
    service = AppointmentLifecycleService(uow)
    return await _idempotent_lifecycle(
        uow=uow, principal=principal, response=response,
        appointment_id=appointment_id, if_match=if_match,
        idempotency_key=idempotency_key, permission=perm.APPOINTMENTS_MARK_NO_SHOW,
        scope=f"appointment.no_show:{appointment_id}",
        action=lambda actor, expected: service.mark_no_show(actor, appointment_id, expected),
    )


@router.get("/{appointment_id}/correction-impact")
async def appointment_correction_impact(
    appointment_id: UUID,
    principal: Principal,
    uow: Uow,
    target_status: Literal["CONFIRMED", "COMPLETED", "CANCELLED", "NO_SHOW"],
) -> dict:
    await _require_appointment_permission(principal, uow, appointment_id, perm.APPOINTMENTS_VIEW_DETAILS)
    await _require_appointment_permission(principal, uow, appointment_id, perm.APPOINTMENTS_CORRECT_STATUS)
    granted = await load_granted(principal,uow)
    impact = await AppointmentLifecycleService(uow).correction_impact(actor_of(principal),appointment_id,target_status,
        allow_manual_overbooking=perm.ALLOW_MANUAL_OVERBOOKING in granted)
    all_facts = impact.pop("facts")
    visible = {name: all_facts[name] for name in ("arrival", "performed")}
    for names, permission in (
        (("invoice","payment","refund","adjustment"),perm.FINANCE_INVOICE_VIEW),
        (("course",),perm.COURSES_VIEW), (("stock",),perm.INVENTORY_VIEW),
        (("share",),perm.PRACTITIONER_SHARE_REPORT),
    ):
        scopes = await load_scopes(principal, uow, permission)
        if any(scope.scope_mode == "ALL" for scope in scopes):
            visible.update({name:all_facts[name] for name in names})
    return {**impact, "facts": visible}


@router.post("/{appointment_id}/correct-status")
async def correct_appointment_status(
    appointment_id: UUID,
    body: CorrectStatusBody,
    principal: Principal,
    uow: Uow,
    response: Response,
    if_match: Annotated[str | None, Header()] = None,
    idempotency_key: Annotated[str | None, Header()] = None,
) -> dict:
    """Correct an outcome directly, with future-only waiting.

    Distinct from cancel / complete / no-show. Never simulated in the frontend —
    capacity, overlap, version and permission checks run on the server.
    """
    granted = await load_granted(principal, uow)
    require(granted, perm.APPOINTMENTS_CORRECT_STATUS)
    await _require_appointment_permission(principal, uow, appointment_id, perm.APPOINTMENTS_CORRECT_STATUS)
    expected = parse_if_match(if_match)
    key = validate_key(idempotency_key)
    actor = actor_of(principal)
    service = AppointmentLifecycleService(uow)
    result, replayed = await run_idempotent(
        uow,
        tenant_id=actor.tenant_id,
        principal_id=actor.account_id,
        scope=f"appointment.correct_status:{appointment_id}",
        key=key,
        request_payload={
            "expected_version": expected,
            "reason": body.reason.strip(),
            "target_status": body.target_status,
            "acknowledge_overlap": body.acknowledge_overlap,
            "acknowledged_conflict_ids": sorted(
                str(i) for i in body.acknowledged_conflict_ids
            ),
        },
        action=lambda: service.correct_status(
            actor,
            granted,
            appointment_id,
            expected,
            body.reason,
            target_status=body.target_status,
            acknowledge_overlap=body.acknowledge_overlap,
            acknowledged_conflict_ids=body.acknowledged_conflict_ids,
        ),
    )
    if replayed:
        response.headers["Idempotent-Replay"] = "true"
    set_etag(response, int(result["aggregate_version"]))
    return result


@router.post("/{appointment_id}/reschedule", status_code=status.HTTP_200_OK)
async def reschedule_appointment(
    appointment_id: UUID,
    body: RescheduleBody,
    principal: Principal,
    uow: Uow,
    response: Response,
    if_match: Annotated[str | None, Header()] = None,
    idempotency_key: Annotated[str | None, Header()] = None,
) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.APPOINTMENTS_RESCHEDULE)
    await _require_appointment_permission(principal, uow, appointment_id, perm.APPOINTMENTS_RESCHEDULE)
    expected = parse_if_match(if_match)
    key = validate_key(idempotency_key)
    start = _aware_utc(body.start_at_utc, "start_at_utc")
    end = _aware_utc(body.end_at_utc, "end_at_utc")
    actor = actor_of(principal)
    service = AppointmentLifecycleService(uow)
    result, replayed = await run_idempotent(
        uow,
        tenant_id=actor.tenant_id,
        principal_id=actor.account_id,
        scope=f"appointment.reschedule:{appointment_id}",
        key=key,
        request_payload={
            "expected_version": expected,
            "start_at_utc": _iso(start),
            "end_at_utc": _iso(end),
            "acknowledge_overlap": body.acknowledge_overlap,
            "acknowledged_conflict_ids": sorted(str(i) for i in body.acknowledged_conflict_ids),
        },
        action=lambda: service.reschedule(
            actor, granted, appointment_id, expected, start, end,
            body.acknowledge_overlap, body.acknowledged_conflict_ids,
        ),
    )
    if replayed:
        response.headers["Idempotent-Replay"] = "true"
    set_etag(response, int(result["aggregate_version"]))
    return result
