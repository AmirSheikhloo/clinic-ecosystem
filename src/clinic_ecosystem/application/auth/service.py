"""Login and principal resolution for BETA-01A."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from uuid import UUID

from clinic_ecosystem.application.auth.exceptions import (
    AccountUnavailable,
    AuthRealmUnavailable,
    InvalidCredentials,
    SessionEnded,
)
from clinic_ecosystem.infrastructure.auth.access_tokens import (
    AccessTokenClaims,
    issue_access_token,
)
from clinic_ecosystem.infrastructure.auth.demo_aliases import resolve_login_identifier
from clinic_ecosystem.infrastructure.auth.passwords import verify_password
from clinic_ecosystem.infrastructure.auth.settings import (
    AuthSettings,
    require_usable_auth_realm,
    AuthSettingsError,
)
from clinic_ecosystem.infrastructure.persistence.staff_sessions import (
    SqlStaffSessions, StaffSession, credential_digest,
)
from clinic_ecosystem.infrastructure.persistence.user_accounts import (
    SqlUserAccountRepository,
    UserAccountRecord,
)
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork


@dataclass(frozen=True, slots=True)
class LoginResult:
    access_token: str
    token_type: str
    expires_in: int
    claims: AccessTokenClaims
    account: UserAccountRecord
    staff_session: StaffSession | None = None
    refresh_credential: str | None = None


def normalize_login_identifier(raw: str) -> str:
    return raw.strip().lower()


class AuthService:
    def __init__(self, *, settings: AuthSettings) -> None:
        self._settings = settings

    async def login(
        self,
        *,
        uow: SqlAlchemyUnitOfWork,
        login_identifier: str,
        password: str,
        now: datetime | None = None,
    ) -> LoginResult:
        current = now or datetime.now(timezone.utc)
        try:
            realm_tenant_id = require_usable_auth_realm(self._settings)
        except AuthSettingsError as exc:
            raise AuthRealmUnavailable() from exc

        # Pre-auth scope: bind ONLY the server-configured synthetic realm tenant.
        # Never accept a client-supplied tenant_id for app.current_tenant_id.
        await uow.bind_tenant(realm_tenant_id)
        users = SqlUserAccountRepository(uow.session)
        # Isolated-preview aliases only (fail closed when catalog disabled).
        resolved = resolve_login_identifier(login_identifier)
        normalized = normalize_login_identifier(resolved)
        # Row lock serializes concurrent failure counting / successful reset.
        account = await users.find_by_normalized_login(
            tenant_id=realm_tenant_id,
            normalized_login=normalized,
            for_update=True,
        )
        if account is None:
            raise InvalidCredentials()

        if not account.is_active:
            raise AccountUnavailable()
        if account.locked_until_utc is not None and account.locked_until_utc > current:
            raise AccountUnavailable()

        if not verify_password(account.password_hash_argon2id, password):
            await users.record_failed_login(
                tenant_id=realm_tenant_id,
                account_id=account.id,
                max_failed_attempts=self._settings.max_failed_login_attempts,
                lockout_minutes=self._settings.lockout_minutes,
                now=current,
            )
            await uow.commit()
            raise InvalidCredentials()

        await users.clear_failed_logins(
            tenant_id=realm_tenant_id, account_id=account.id, now=current
        )
        staff_session = None
        credential = None
        if self._settings.staff_sessions_enabled:
            sessions = SqlStaffSessions(uow.session, realm_tenant_id)
            session_start = now or datetime.now(timezone.utc)
            staff_session = await sessions.create(account.id, session_start, self._settings.staff_idle_seconds)
            credential = await sessions.issue_credential(staff_session.id, session_start)
        result = self._issue(account, now or datetime.now(timezone.utc), staff_session, credential)
        await uow.commit()
        return result

    def _issue(
        self, account: UserAccountRecord, current: datetime,
        staff_session: StaffSession | None, credential: str | None,
    ) -> LoginResult:
        token, claims = issue_access_token(
            settings=self._settings,
            principal_id=account.id,
            tenant_id=account.tenant_id,
            now=current,
            session_id=staff_session.id if staff_session else None,
            expires_by=staff_session.absolute_expires_at if staff_session else None,
        )
        return LoginResult(
            access_token=token,
            token_type="Bearer",
            expires_in=max(0, int((claims.expires_at - current).total_seconds())),
            claims=claims,
            account=account,
            staff_session=staff_session,
            refresh_credential=credential,
        )

    async def _refresh_store(self, uow: SqlAlchemyUnitOfWork) -> SqlStaffSessions:
        if not self._settings.staff_sessions_enabled:
            raise SessionEnded("session_unavailable")
        try:
            tenant_id = require_usable_auth_realm(self._settings)
        except AuthSettingsError as exc:
            raise AuthRealmUnavailable() from exc
        await uow.bind_tenant(tenant_id)
        return SqlStaffSessions(uow.session, tenant_id)

    async def renew(
        self, *, uow: SqlAlchemyUnitOfWork, credential: str, now: datetime | None = None
    ) -> LoginResult:
        sessions = await self._refresh_store(uow)
        digest = credential_digest(credential)
        session_id = await sessions.find_credential(digest)
        if session_id is None:
            raise SessionEnded()
        family = await sessions.get(session_id)
        if family is None:
            raise SessionEnded()
        # Account updates acquire this same row before the session trigger runs.
        account = await SqlUserAccountRepository(uow.session).get_by_id(
            tenant_id=sessions.tenant_id, account_id=family.account_id, for_update=True,
        )
        family = await sessions.get(session_id, lock=True)
        current = now or datetime.now(timezone.utc)
        if not family or not account or not account.is_active:
            raise SessionEnded()
        if reason := family.termination_reason(current):
            raise SessionEnded(reason)
        if account.locked_until_utc and account.locked_until_utc > current:
            raise SessionEnded()
        if not await sessions.consume(session_id, digest, current):
            await sessions.revoke(session_id, current, "credential_reuse")
            await uow.commit()
            raise SessionEnded()
        next_credential = await sessions.issue_credential(session_id, current)
        result = self._issue(account, current, family, next_credential)
        await uow.commit()
        return result

    async def logout(self, *, uow: SqlAlchemyUnitOfWork, credential: str) -> None:
        sessions = await self._refresh_store(uow)
        session_id = await sessions.find_credential(credential_digest(credential))
        if session_id is not None:
            await sessions.revoke(session_id, datetime.now(timezone.utc), "logout")
        await uow.commit()

    async def active_session(
        self, *, uow: SqlAlchemyUnitOfWork, claims: AccessTokenClaims,
    ) -> StaffSession | None:
        if claims.session_id is None:
            return None
        sessions = SqlStaffSessions(uow.session, claims.tenant_id)
        session = await sessions.get(claims.session_id)
        if session is None or session.account_id != claims.principal_id:
            raise SessionEnded()
        if reason := session.termination_reason(datetime.now(timezone.utc)):
            raise SessionEnded(reason)
        return session

    async def mark_activity(
        self, *, uow: SqlAlchemyUnitOfWork, claims: AccessTokenClaims, now: datetime | None = None,
    ) -> StaffSession:
        if claims.session_id is None:
            raise SessionEnded("session_unavailable")
        sessions = SqlStaffSessions(uow.session, claims.tenant_id)
        session = await sessions.touch(claims.session_id, claims.principal_id, now or datetime.now(timezone.utc))
        if session is None:
            await self.active_session(uow=uow, claims=claims)
            raise SessionEnded()
        await uow.commit()
        return session

    async def load_active_account(
        self,
        *,
        uow: SqlAlchemyUnitOfWork,
        tenant_id: UUID,
        principal_id: UUID,
        now: datetime | None = None,
    ) -> UserAccountRecord:
        current = now or datetime.now(timezone.utc)
        await uow.bind_tenant(tenant_id)
        users = SqlUserAccountRepository(uow.session)
        account = await users.get_by_id(tenant_id=tenant_id, account_id=principal_id)
        if account is None or not account.is_active:
            raise InvalidCredentials()
        if account.locked_until_utc is not None and account.locked_until_utc > current:
            raise InvalidCredentials()
        if account.tenant_id != tenant_id:
            raise InvalidCredentials()
        return account
