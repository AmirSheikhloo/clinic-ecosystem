"""Minimal, batched course labels for already authorized appointment pages."""

from sqlalchemy import text

from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.presentation.http.common import load_granted
from clinic_ecosystem.presentation.http.scope_access import load_scopes


async def course_labels(principal, uow, appointment_ids):
    if not appointment_ids:
        return {}
    granted = await load_granted(principal, uow)
    scopes = []
    for permission in (perm.COURSES_VIEW, perm.COURSES_MANAGE):
        if permission in granted:
            scopes.extend(await load_scopes(principal, uow, permission))
    if not scopes or not await uow.session.scalar(
        text("SELECT to_regclass('public.desk_service_policy') IS NOT NULL")
    ):
        return {}
    access = SqlPermissionService(uow.session)
    rows = (
        await uow.session.execute(
            text("""
        SELECT s.appointment_id, s.session_no, c.service_id, c.planned_sessions, c.display_number
        FROM treatment_course_sessions s
        JOIN treatment_courses c ON c.tenant_id=s.tenant_id AND c.id=s.course_id
        WHERE s.tenant_id=:tenant AND s.status IN ('BOOKED','COMPLETED')
          AND s.appointment_id=ANY(CAST(:ids AS uuid[]))
    """),
            {"tenant": principal.claims.tenant_id, "ids": list(appointment_ids)},
        )
    ).mappings()
    return {
        str(r["appointment_id"]): {
            "course_session": {
                "number": str(r["display_number"]).zfill(4),
                "session": r["session_no"],
                "total": r["planned_sessions"],
            }
        }
        for r in rows
        if access.allows(scopes, service_id=r["service_id"])
    }
