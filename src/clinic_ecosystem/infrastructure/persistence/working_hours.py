"""Disposable operations schedule boundary and read-side interval evaluation."""

from datetime import datetime, time, timedelta
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from clinic_ecosystem.application.shared.errors import Conflict
from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo


async def schema_ready(session: AsyncSession) -> bool:
    return bool(await session.scalar(text("SELECT to_regclass('public.operational_working_hours') IS NOT NULL")))


async def lock_configuration(session: AsyncSession, tenant_id: UUID, *, exclusive: bool = False) -> None:
    operation = "pg_advisory_xact_lock" if exclusive else "pg_advisory_xact_lock_shared"
    await session.execute(text(f"SELECT {operation}(hashtextextended(:key, 0))"),
                          {"key": f"ops.working-hours:{tenant_id}"})


def minutes(value: str) -> int:
    hours, minute = value.split(":")
    return int(hours) * 60 + int(minute)


def permits(schedule: dict, start: datetime, end: datetime) -> bool:
    """Use local civil-day segments; adjacent intervals may meet at midnight."""
    tz = require_tehran_zoneinfo()
    cursor, end = start.astimezone(tz), end.astimezone(tz)
    while cursor < end:
        day = cursor.date()
        tomorrow = datetime.combine(day + timedelta(days=1), time(), tz)
        until = min(end, tomorrow)
        day_key = day.isoformat()
        windows = schedule["exceptions"].get(day_key)
        if windows is None and schedule["weekly"] is not None:
            windows = schedule["weekly"].get(str(day.weekday()), [])
        if windows is not None:
            first = (cursor - datetime.combine(day, time(), tz)).total_seconds()
            last = (until - datetime.combine(day, time(), tz)).total_seconds()
            if not any(minutes(window["start"]) * 60 <= first and last <= minutes(window["end"]) * 60 for window in windows):
                return False
        cursor = until
    return True


async def get_schedules(session: AsyncSession, tenant_id: UUID) -> list[dict]:
    return [dict(row) for row in (await session.execute(text("""
        SELECT department_id,practitioner_resource_id,weekly,exceptions,version
        FROM operational_working_hours WHERE tenant_id=:tenant
    """), {"tenant": tenant_id})).mappings().all()]


def disallowed_scopes(schedules: list[dict], department: UUID | None, resources: set[UUID], start: datetime, end: datetime) -> set[str]:
    reasons = set()
    for schedule in schedules:
        department_id, resource_id = schedule["department_id"], schedule["practitioner_resource_id"]
        if (department_id is not None and department_id != department) or (resource_id is not None and resource_id not in resources):
            continue
        if not permits(schedule, start, end):
            reasons.add("department" if department_id else "practitioner" if resource_id else "clinic")
    return reasons


async def require_open_hours(session: AsyncSession, tenant_id: UUID, department: UUID | None,
                             resources: list[UUID], start: datetime, end: datetime, *,
                             appointment_id: UUID | None = None, allow_outside_practitioner_hours: bool = False) -> None:
    if not await schema_ready(session):
        return
    await lock_configuration(session, tenant_id)
    if appointment_id is not None:
        department = await session.scalar(text("SELECT department_id FROM appointments WHERE tenant_id=:tenant AND id=:id"),
                                          {"tenant": tenant_id, "id": appointment_id})
    schedules = await get_schedules(session, tenant_id)
    reasons = disallowed_scopes(schedules, department, set(resources), start, end)
    if allow_outside_practitioner_hours:
        reasons.discard("practitioner")
    if reasons:
        raise Conflict("Appointment is outside the configured working hours", code="working_hours_closed",
                       extra={"scopes": sorted(reasons)})
