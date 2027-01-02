"""Tenant-scoped staff sessions and single-use refresh credentials."""

from __future__ import annotations

import hashlib
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7


@dataclass(frozen=True, slots=True)
class StaffSession:
    id: UUID
    account_id: UUID
    idle_expires_at: datetime
    absolute_expires_at: datetime
    revoked_at: datetime | None

    def termination_reason(self, now: datetime) -> str | None:
        if self.revoked_at is not None:
            return "session_revoked"
        if self.absolute_expires_at <= now:
            return "absolute_expired"
        if self.idle_expires_at <= now:
            return "idle_expired"
        return None


def credential_digest(credential: str) -> bytes:
    return hashlib.sha256(credential.encode("utf-8")).digest()


class SqlStaffSessions:
    def __init__(self, session: AsyncSession, tenant_id: UUID) -> None:
        self.db = session
        self.tenant_id = tenant_id

    async def create(self, account_id: UUID, now: datetime, idle_seconds: int) -> StaffSession:
        session_id = new_uuid7()
        policy = await self.db.scalar(text("SELECT minutes FROM staff_idle_policy WHERE tenant_id=:t"),
                                      {"t": self.tenant_id})
        if policy is not None:
            idle_seconds = policy * 60 if policy else 43200
        idle_expiry = now + timedelta(seconds=idle_seconds)
        absolute_expiry = now + timedelta(hours=12)
        await self.db.execute(
            text("""
                INSERT INTO staff_sessions
                    (tenant_id, id, account_id, started_at, absolute_expires_at, idle_expires_at, idle_seconds)
                VALUES (:tenant, :session, :account, :now, :absolute, :idle, :idle_seconds)
            """),
            {"tenant": self.tenant_id, "session": session_id, "account": account_id, "now": now,
             "absolute": absolute_expiry, "idle": idle_expiry, "idle_seconds": idle_seconds},
        )
        return StaffSession(session_id, account_id, idle_expiry, absolute_expiry, None)

    async def get(self, session_id: UUID, *, lock: bool = False) -> StaffSession | None:
        locking = "FOR UPDATE" if lock else ""
        row = (await self.db.execute(
            text(f"""
                SELECT id, account_id, idle_expires_at, absolute_expires_at, revoked_at
                FROM staff_sessions WHERE tenant_id=:tenant AND id=:session {locking}
            """), {"tenant": self.tenant_id, "session": session_id},
        )).mappings().one_or_none()
        return StaffSession(**row) if row is not None else None

    async def issue_credential(self, session_id: UUID, now: datetime) -> str:
        value = secrets.token_urlsafe(32)
        await self.db.execute(
            text("""
                INSERT INTO staff_session_credentials (tenant_id, session_id, digest, issued_at)
                VALUES (:tenant, :session, :digest, :now)
            """), {"tenant": self.tenant_id, "session": session_id, "digest": credential_digest(value), "now": now},
        )
        return value

    async def find_credential(self, digest: bytes) -> UUID | None:
        return (await self.db.execute(
            text("SELECT session_id FROM staff_session_credentials WHERE tenant_id=:tenant AND digest=:digest"),
            {"tenant": self.tenant_id, "digest": digest},
        )).scalar_one_or_none()

    async def consume(self, session_id: UUID, digest: bytes, now: datetime) -> bool:
        row = await self.db.execute(
            text("""
                UPDATE staff_session_credentials SET consumed_at=GREATEST(issued_at, :now)
                WHERE tenant_id=:tenant AND session_id=:session AND digest=:digest AND consumed_at IS NULL
                RETURNING session_id
            """), {"tenant": self.tenant_id, "session": session_id, "digest": digest, "now": now},
        )
        return row.scalar_one_or_none() is not None

    async def touch(self, session_id: UUID, account_id: UUID, now: datetime) -> StaffSession | None:
        row = (await self.db.execute(
            text("""
                UPDATE staff_sessions
                SET idle_expires_at=LEAST(absolute_expires_at, GREATEST(
                    idle_expires_at, CAST(:now AS timestamptz) + make_interval(secs => idle_seconds)
                ))
                WHERE tenant_id=:tenant AND id=:session AND account_id=:account
                  AND revoked_at IS NULL AND idle_expires_at>:now AND absolute_expires_at>:now
                RETURNING id, account_id, idle_expires_at, absolute_expires_at, revoked_at
            """), {"tenant": self.tenant_id, "session": session_id, "account": account_id, "now": now},
        )).mappings().one_or_none()
        return StaffSession(**row) if row is not None else None

    async def revoke(self, session_id: UUID, now: datetime, reason: str) -> None:
        await self.db.execute(
            text("""
                UPDATE staff_sessions SET revoked_at=:now, revoked_reason=:reason
                WHERE tenant_id=:tenant AND id=:session AND revoked_at IS NULL
            """), {"tenant": self.tenant_id, "session": session_id, "now": now, "reason": reason},
        )

    async def revoke_account(self, account_id: UUID) -> int:
        result = await self.db.execute(
            text("""
                UPDATE staff_sessions SET revoked_at=clock_timestamp(), revoked_reason='administrative'
                WHERE tenant_id=:tenant AND account_id=:account AND revoked_at IS NULL
                  AND absolute_expires_at>clock_timestamp() AND idle_expires_at>clock_timestamp()
            """), {"tenant": self.tenant_id, "account": account_id},
        )
        return result.rowcount
