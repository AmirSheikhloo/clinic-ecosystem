"""Permission grant helpers that stay correct with or without ACR-D0.11 scopes."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

import asyncpg

from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7


async def grant_permission(
    conn: asyncpg.Connection,
    *,
    tenant_id: UUID,
    role_id: UUID,
    permission_code: str,
    now: datetime,
    created_by_user_id: UUID | None = None,
) -> UUID:
    """Insert a role permission grant; add ALL scope when scopes table exists."""
    grant_id = new_uuid7()
    await conn.execute(
        """
        INSERT INTO role_permission_assignments (
            id, tenant_id, role_id, permission_code, granted_at_utc
        ) VALUES ($1, $2, $3, $4, $5)
        """,
        grant_id,
        tenant_id,
        role_id,
        permission_code,
        now,
    )
    scopes_ready = await conn.fetchval(
        "SELECT to_regclass('public.role_permission_scopes') IS NOT NULL"
    )
    if scopes_ready:
        if created_by_user_id is None:
            raise ValueError(
                "created_by_user_id is required when role_permission_scopes exists"
            )
        await conn.execute(
            """
            INSERT INTO role_permission_scopes (
              id, tenant_id, role_permission_assignment_id, scope_mode,
              department_id, service_id, provider_resource_id,
              created_by_user_id, created_at_utc
            ) VALUES ($1, $2, $3, 'ALL', NULL, NULL, NULL, $4, $5)
            """,
            new_uuid7(),
            tenant_id,
            grant_id,
            created_by_user_id,
            now,
        )
    return grant_id
