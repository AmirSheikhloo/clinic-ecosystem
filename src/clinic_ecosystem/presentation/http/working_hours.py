"""Manage clinic, department and practitioner working hours in the operations preview."""

import json
from datetime import date, datetime, timedelta, timezone
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, PreconditionFailed, ValidationFailed
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.permissions import appointment_scope_predicate
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.infrastructure.persistence.working_hours import (
    disallowed_scopes, get_schedules, lock_configuration, minutes, schema_ready,
)
from clinic_ecosystem.presentation.http.dependencies import AuthenticatedPrincipal, get_authenticated_principal, get_uow
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/ops/working-hours", tags=["working-hours"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]
ClockInput = Annotated[str, Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$")]


class Window(BaseModel):
    start: ClockInput
    end: ClockInput


DayPlan = Annotated[list[Window], Field(max_length=8)]


class WorkingHoursIn(BaseModel):
    department_id: UUID | None = None
    practitioner_resource_id: UUID | None = None
    weekly: dict[str, DayPlan] | None = Field(default=None, max_length=7)
    exceptions: dict[date, DayPlan] = Field(default_factory=dict, max_length=366)
    expected_version: int = Field(ge=0, lt=2_147_483_647)


def _windows(items: DayPlan) -> list[dict[str, str]]:
    windows: list[dict[str, str]] = []
    for item in sorted(items, key=lambda row: minutes(row.start)):
        if minutes(item.start) >= minutes(item.end) or (windows and windows[-1]["end"] > item.start):
            raise ValidationFailed("Working-hour windows must be increasing and disjoint", code="working_hours_invalid_windows")
        if windows and windows[-1]["end"] == item.start:
            windows[-1]["end"] = item.end
        else:
            windows.append({"start": item.start, "end": item.end})
    return windows


async def _management(principal: Principal, uow: Uow) -> UUID:
    require_object_scope(await load_scopes(principal, uow, perm.WORKING_HOURS_MANAGE))
    if not await schema_ready(uow.session):
        raise Conflict("Working hours schema unavailable", code="ops_schema_unavailable")
    return principal.claims.tenant_id


@router.get("")
async def working_hours(principal: Principal, uow: Uow) -> dict:
    tenant = await _management(principal, uow)
    practitioners = (await uow.session.execute(text("""
        SELECT id,resource_name FROM bookable_resources WHERE tenant_id=:tenant
          AND resource_type='PRACTITIONER' AND is_active ORDER BY resource_name,id
    """), {"tenant": tenant})).mappings().all()
    departments = (await uow.session.execute(text("""
        SELECT id,department_name FROM departments WHERE tenant_id=:tenant
          AND is_active ORDER BY department_name,id
    """), {"tenant": tenant})).mappings().all()
    return {"schedules": await get_schedules(uow.session, tenant),
            "practitioners": [dict(row) for row in practitioners],
            "departments": [dict(row) for row in departments]}


@router.put("")
async def save_working_hours(principal: Principal, uow: Uow, body: WorkingHoursIn) -> dict:
    tenant = await _management(principal, uow)
    if body.department_id and body.practitioner_resource_id:
        raise ValidationFailed("Select one schedule scope", code="working_hours_invalid_target")
    if body.weekly is not None and set(body.weekly) - set("0123456"):
        raise ValidationFailed("Unknown weekday", code="working_hours_invalid_windows")
    weekly = {key: _windows(items) for key, items in body.weekly.items()} if body.weekly is not None else None
    exceptions = {key.isoformat(): _windows(items) for key, items in body.exceptions.items()}
    await lock_configuration(uow.session, tenant, exclusive=True)
    params = {"tenant": tenant, "department": body.department_id, "resource": body.practitioner_resource_id}
    if body.department_id and not await uow.session.scalar(text("""
        SELECT id FROM departments WHERE tenant_id=:tenant AND id=:department AND is_active
    """), params):
        raise NotFound("Department not found", code="working_hours_invalid_target")
    if body.practitioner_resource_id and not await uow.session.scalar(text("""
        SELECT id FROM bookable_resources WHERE tenant_id=:tenant AND id=:resource AND resource_type='PRACTITIONER' AND is_active
    """), params):
        raise NotFound("Practitioner not found", code="working_hours_invalid_target")
    current = (await uow.session.execute(text("""
        SELECT id,version FROM operational_working_hours WHERE tenant_id=:tenant
          AND department_id IS NOT DISTINCT FROM CAST(:department AS uuid)
          AND practitioner_resource_id IS NOT DISTINCT FROM CAST(:resource AS uuid)
    """), params)).mappings().one_or_none()
    if body.expected_version != (current["version"] if current else 0):
        raise PreconditionFailed("Working hours changed")
    schedule_id = current["id"] if current else new_uuid7()
    version = body.expected_version + 1
    await uow.session.execute(text("""
        INSERT INTO operational_working_hours (id,tenant_id,department_id,practitioner_resource_id,weekly,exceptions,version,updated_at_utc)
        VALUES (:id,:tenant,:department,:resource,CAST(:weekly AS jsonb),CAST(:exceptions AS jsonb),:version,now())
        ON CONFLICT (tenant_id,department_id,practitioner_resource_id) DO UPDATE
        SET weekly=EXCLUDED.weekly, exceptions=EXCLUDED.exceptions, version=EXCLUDED.version, updated_at_utc=now()
    """), {**params, "id": schedule_id, "weekly": json.dumps(weekly) if weekly is not None else None,
            "exceptions": json.dumps(exceptions), "version": version})
    await SqlAuditStore(uow.session).append(
        tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
        operation="ops.working_hours_saved", target_type="working_hours", target_id=schedule_id,
        details={"version": version, "department_id": str(body.department_id) if body.department_id else None,
                 "practitioner_resource_id": str(body.practitioner_resource_id) if body.practitioner_resource_id else None,
                 "weekly": weekly, "exceptions": exceptions},
    )
    await uow.commit()
    return {"version": version}


@router.get("/affected")
async def affected_working_hours(principal: Principal, uow: Uow,
                                 days: Annotated[int, Query(ge=1, le=31)] = 31,
                                 offset: Annotated[int, Query(ge=0)] = 0,
                                 limit: Annotated[int, Query(ge=1, le=100)] = 25) -> dict:
    tenant = await _management(principal, uow)
    scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
    now = datetime.now(timezone.utc)
    params = {"tenant": tenant, "start": now, "end": now + timedelta(days=days)}
    scope = appointment_scope_predicate(scopes, params)
    schedules = await get_schedules(uow.session, tenant)
    if not schedules:
        return {"items": [], "total": 0, "days": days}
    rows = (await uow.session.execute(text(f"""
        SELECT a.id, a.department_id, a.scheduled_start_at_utc, a.scheduled_end_at_utc, s.service_name,
          ARRAY(SELECT r.resource_id FROM appointment_resource_allocations r
            WHERE r.tenant_id=a.tenant_id AND r.appointment_id=a.id) AS resources
        FROM appointments a JOIN services s ON s.tenant_id=a.tenant_id AND s.id=a.service_id
        WHERE a.tenant_id=:tenant AND a.status IN ('CONFIRMED','CHECKED_IN','PENDING_PAYMENT_HOLD')
          AND a.scheduled_start_at_utc >= :start AND a.scheduled_start_at_utc < :end AND ({scope})
        ORDER BY a.scheduled_start_at_utc,a.id
    """), params)).mappings()
    affected = []
    for row in rows:
        reasons = disallowed_scopes(schedules, row["department_id"], set(row["resources"]),
                                    row["scheduled_start_at_utc"], row["scheduled_end_at_utc"])
        if reasons:
            affected.append({"id": row["id"], "service_name": row["service_name"],
                             "start": row["scheduled_start_at_utc"], "scopes": sorted(reasons)})
    return {"items": affected[offset:offset+limit], "total": len(affected), "days": days}
