"""Scoped service settings and read-only availability for the internal desk."""

from datetime import date, datetime, time, timedelta
from typing import Annotated, Literal
from uuid import UUID
import json

from fastapi import APIRouter, Depends, Header, Query
from clinic_ecosystem.application.treatment_courses.course_defaults import CourseDefaults
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import (
    Conflict,
    NotFound,
    ValidationFailed,
)
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.infrastructure.persistence.working_hours import (
    get_schedules,
    disallowed_scopes,
)
from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo
from clinic_ecosystem.presentation.http.common import load_granted, require
from clinic_ecosystem.presentation.http.dependencies import (
    AuthenticatedPrincipal,
    get_authenticated_principal,
    get_uow,
)
from clinic_ecosystem.presentation.http.scope_access import (
    load_scopes,
    require_object_scope,
)

router = APIRouter(prefix="/api/v1/desk-policy", tags=["desk"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]


class Policy(BaseModel):
    mode: Literal["FREE", "SHARED", "SEPARATE"] = "FREE"
    capacity: int = Field(default=1, ge=1, le=1000)
    online_capacity: int = Field(default=1, ge=1, le=1000)
    first_minute: int = Field(default=480, ge=0, lt=1440)
    last_minute: int = Field(default=1080, ge=1, le=1440)
    version: int = Field(default=0, ge=0)
    course_defaults: CourseDefaults = Field(default_factory=CourseDefaults)


async def _read(uow, tenant, service, *, lock=False):
    params = {"t": tenant, "s": service}
    duration = await uow.session.scalar(
        text(
            """
        SELECT default_duration_minutes FROM services WHERE tenant_id=:t AND id=:s AND is_active
    """
            + (" FOR UPDATE" if lock else "")
        ),
        params,
    )
    if not duration:
        raise NotFound("Unknown service", code="service_not_found")
    row = (
        (
            await uow.session.execute(
                text(
                    """
        SELECT * FROM desk_service_policy WHERE tenant_id=:t AND service_id=:s
    """
                    + (" FOR UPDATE" if lock else "")
                ),
                params,
            )
        )
        .mappings()
        .one_or_none()
    )
    return Policy.model_validate(dict(row)) if row else Policy(), duration


class IdlePolicy(BaseModel):
    minutes: int = Field(strict=True, ge=0, le=120)
    version: int = Field(strict=True, ge=0)


async def _policy_manager(principal, uow):
    require(await load_granted(principal, uow), perm.GOVERNANCE_MANAGE)
    require_object_scope(await load_scopes(principal, uow, perm.GOVERNANCE_MANAGE))
    return principal.claims.tenant_id


@router.get("/session/idle")
async def read_idle(principal: Principal, uow: Uow):
    tenant = await _policy_manager(principal, uow)
    result = await uow.session.execute(text(
        "SELECT minutes,version FROM staff_idle_policy WHERE tenant_id=:t"), {"t": tenant})
    return result.mappings().first() or {"minutes": None, "version": 0}


@router.put("/session/idle")
async def set_idle(body: IdlePolicy, principal: Principal, uow: Uow):
    tenant = await _policy_manager(principal, uow)
    if 0 < body.minutes < 5:
        raise ValidationFailed("Minimum idle interval is five minutes")
    sql = """UPDATE staff_idle_policy SET minutes=:m,version=version+1
             WHERE tenant_id=:t AND version=:v RETURNING version""" if body.version else """
             INSERT INTO staff_idle_policy (tenant_id,minutes) VALUES (:t,:m)
             ON CONFLICT DO NOTHING RETURNING version"""
    version = await uow.session.scalar(text(sql), {"t":tenant,"m":body.minutes,"v":body.version})
    if not version:
        raise Conflict("Session policy changed", code="stale_version")
    await SqlAuditStore(uow.session).append(
        tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
        operation="staff.idle_policy.updated", target_type="tenant", target_id=tenant,
        details={"minutes":body.minutes,"version":version})
    await uow.commit()
    return {"minutes":body.minutes,"version":version}


class DisplayPolicy(BaseModel):
    masked: bool = Field(strict=True)
    version: int = Field(strict=True, ge=0)


@router.get("/display/status")
async def display_status(principal: Principal, uow: Uow):
    from clinic_ecosystem.infrastructure.persistence.patient_contacts import masked_policy

    return {"masked": await masked_policy(uow.session, principal.claims.tenant_id)}


@router.get("/settings/display")
async def get_display_policy(principal: Principal, uow: Uow):
    tenant = await _policy_manager(principal, uow)
    result = await uow.session.execute(text(
        "SELECT masked,version FROM patient_display_policy WHERE tenant_id=:t"), {"t": tenant})
    return result.mappings().first() or {"masked": False, "version": 0}


@router.put("/settings/display")
async def set_display_policy(body: DisplayPolicy, principal: Principal, uow: Uow):
    tenant = await _policy_manager(principal, uow)
    sql = """UPDATE patient_display_policy SET masked=:m,version=version+1
             WHERE tenant_id=:t AND version=:v RETURNING version""" if body.version else """
             INSERT INTO patient_display_policy (tenant_id,masked) VALUES (:t,:m)
             ON CONFLICT DO NOTHING RETURNING version"""
    version = await uow.session.scalar(text(sql), {"t":tenant,"m":body.masked,"v":body.version})
    if not version:
        raise Conflict("Display policy changed", code="stale_version")
    await SqlAuditStore(uow.session).append(
        tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
        operation="patient.display_policy.updated", target_type="tenant", target_id=tenant,
        details={"masked":body.masked,"version":version})
    await uow.commit()
    return {"masked":body.masked,"version":version}


class ReceiptBrand(BaseModel):
    clinic_name: str = Field(min_length=1, max_length=120)
    show_software_name: bool = Field(strict=True)
    version: int = Field(strict=True, ge=0)


@router.get("/receipt-brand")
async def get_receipt_brand(principal: Principal, uow: Uow):
    from clinic_ecosystem.infrastructure.persistence.receipt_settings import receipt_brand

    return await receipt_brand(uow.session, principal.claims.tenant_id)


@router.put("/receipt-brand")
async def save_receipt_brand(body: ReceiptBrand, principal: Principal, uow: Uow):
    tenant = await _policy_manager(principal, uow)
    name = body.clinic_name.strip()
    if not name or any(ord(c) < 32 for c in name):
        raise ValidationFailed("Invalid clinic name")
    sql = """UPDATE clinic_receipt_settings SET clinic_name=:n,show_software_name=:s,version=version+1
             WHERE tenant_id=:t AND version=:v RETURNING version""" if body.version else """
             INSERT INTO clinic_receipt_settings (tenant_id,clinic_name,show_software_name) VALUES (:t,:n,:s)
             ON CONFLICT DO NOTHING RETURNING version"""
    version = await uow.session.scalar(text(sql), {"t":tenant,"n":name,"s":body.show_software_name,"v":body.version})
    if not version:
        raise Conflict("Receipt settings changed", code="stale_version")
    await SqlAuditStore(uow.session).append(
        tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
        operation="clinic.receipt_brand.updated", target_type="tenant", target_id=tenant,
        details={"version":version})
    await uow.commit()
    return {"clinic_name":name,"show_software_name":body.show_software_name,"version":version}


@router.put("/{service}")
async def save_policy(
    service: UUID,
    body: Policy,
    principal: Principal,
    uow: Uow,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
):
    tenant = principal.claims.tenant_id
    for code in (perm.CATALOG_SERVICES_MANAGE, perm.COURSES_MANAGE):
        require(await load_granted(principal, uow), code)
        require_object_scope(
            await load_scopes(principal, uow, code), service_id=service
        )

    async def action():
        old, duration = await _read(uow, tenant, service, lock=True)
        if body.version != old.version:
            raise Conflict("Policy changed", code="version_conflict")
        if body.last_minute - body.first_minute < (
            duration if body.mode != "FREE" else 1
        ):
            raise ValidationFailed("Invalid working window", code="invalid_time_range")
        data = body.model_dump()
        data["version"] += 1
        await uow.session.execute(
            text("""
            INSERT INTO desk_service_policy(tenant_id,service_id,mode,capacity,online_capacity,first_minute,
                last_minute,version,course_defaults) VALUES (:t,:s,:mode,:capacity,:online_capacity,:first_minute,
                :last_minute,:version,CAST(:course_defaults AS jsonb))
            ON CONFLICT(tenant_id,service_id) DO UPDATE SET mode=excluded.mode,capacity=excluded.capacity,
              online_capacity=excluded.online_capacity,first_minute=excluded.first_minute,last_minute=excluded.last_minute,
              version=excluded.version,course_defaults=excluded.course_defaults
        """),
            dict(
                data,
                t=tenant,
                s=service,
                course_defaults=json.dumps(data["course_defaults"]),
            ),
        )
        await SqlAuditStore(uow.session).append(
            tenant_id=tenant,
            actor_type="USER_ACCOUNT",
            actor_id=principal.account.id,
            operation="desk.policy_updated",
            target_type="service",
            target_id=service,
            details={"before": old.model_dump(), "after": data},
        )
        return data

    result, _ = await run_idempotent(
        uow,
        tenant_id=tenant,
        principal_id=principal.claims.principal_id,
        scope="desk.service_policy",
        key=validate_key(idempotency_key),
        request_payload={"service": str(service), **body.model_dump()},
        action=action,
    )
    return result


@router.get("/{service}")
async def availability(
    service: UUID,
    principal: Principal,
    uow: Uow,
    day: date | None = None,
    provider: UUID | None = None,
    department: UUID | None = None,
    clock: Annotated[
        str | None, Query(pattern="^([01][0-9]|2[0-3]):[0-5][0-9]$")
    ] = None,
):
    tenant = principal.claims.tenant_id
    grant = perm.APPOINTMENTS_SCHEDULE_MANUAL if day else perm.CATALOG_SERVICES_MANAGE
    require(await load_granted(principal, uow), grant)
    require_object_scope(
        await load_scopes(principal, uow, grant),
        service_id=service,
        department_id=department,
        provider_resource_id=provider,
    )
    policy, duration = await _read(uow, tenant, service)
    result = {**policy.model_dump(), "slots": [], "warning": False}
    if not day:
        return result
    tz = require_tehran_zoneinfo()
    start = datetime.combine(day, time(), tz)
    schedules = await get_schedules(uow.session, tenant)
    if provider and clock:
        at = datetime.combine(day, time.fromisoformat(clock), tz)
        specific = [s for s in schedules if s["practitioner_resource_id"] == provider]
        result["warning"] = not specific or bool(
            disallowed_scopes(
                specific, department, {provider}, at, at + timedelta(minutes=duration)
            )
        )
    if policy.mode == "FREE":
        return result
    rows = (
        await uow.session.execute(
            text("""
        SELECT scheduled_start_at_utc AS a, scheduled_end_at_utc AS b FROM appointments
        WHERE tenant_id=:t AND service_id=:s AND (:shared OR capacity_pool='MANUAL')
          AND status IN ('CONFIRMED','CHECKED_IN','PENDING_PAYMENT_HOLD')
          AND scheduled_start_at_utc<:until AND scheduled_end_at_utc>:start
    """),
            {
                "t": tenant,
                "s": service,
                "shared": policy.mode == "SHARED",
                "start": start,
                "until": start + timedelta(days=1),
            },
        )
    ).all()
    for minute in range(
        policy.first_minute, policy.last_minute - duration + 1, duration
    ):
        a = start + timedelta(minutes=minute)
        b = a + timedelta(minutes=duration)
        used = sum(1 for row in rows if row.a < b and row.b > a)
        result["slots"].append(
            {"time": a.strftime("%H:%M"), "available": max(0, policy.capacity - used)}
        )
    return result
