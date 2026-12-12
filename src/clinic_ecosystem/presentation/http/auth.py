"""Authentication HTTP routes for BETA-01A."""

from __future__ import annotations

from datetime import datetime
from hashlib import sha256
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field

from clinic_ecosystem.application.auth.exceptions import (
    AccountUnavailable,
    AuthApplicationError,
    AuthRealmUnavailable,
    InvalidCredentials,
    SessionEnded,
)
from clinic_ecosystem.application.auth.service import AuthService, LoginResult
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.auth.demo_aliases import load_demo_alias_catalog
from clinic_ecosystem.infrastructure.persistence.access_admin import SqlAccessAdmin
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.dependencies import (
    AuthenticatedPrincipal,
    get_auth_service,
    get_authenticated_principal,
    get_uow,
)

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


class LoginRequest(BaseModel):
    login_identifier: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=1024)


class SessionExpiry(BaseModel):
    idle_expires_at_utc: datetime | None = None
    absolute_expires_at_utc: datetime | None = None


class LoginResponse(SessionExpiry):
    access_token: str
    token_type: str
    expires_in: int
    account_id: str
    tenant_id: str
    refresh_credential: str | None = None


class MeResponse(SessionExpiry):
    account_id: str
    tenant_id: str
    login_identifier: str
    is_active: bool
    access_expires_at_utc: datetime
    first_name: str = ""
    last_name: str = ""
    job_title: str | None = None
    permissions: list[str] = []
    governance_roles: list[str] = []
    dashboard_scope_revision: str | None = None


class DemoAliasRole(BaseModel):
    alias: str
    label_fa: str


class DemoAliasCatalogResponse(BaseModel):
    enabled: bool
    password_hint: str | None = None
    roles: list[DemoAliasRole] = []


@router.get("/demo-aliases", response_model=DemoAliasCatalogResponse)
async def demo_alias_catalog() -> DemoAliasCatalogResponse:
    """Expose one-click demo roles only when isolated preview aliases are enabled."""
    catalog = load_demo_alias_catalog()
    if not catalog.enabled:
        return DemoAliasCatalogResponse(enabled=False, roles=[])
    roles = [
        DemoAliasRole(alias=alias, label_fa=catalog.labels_fa.get(alias, alias))
        for alias in catalog.aliases
    ]
    return DemoAliasCatalogResponse(
        enabled=True,
        password_hint=catalog.password,
        roles=roles,
    )


@router.post("/login", response_model=LoginResponse)
async def login(
    body: LoginRequest,
    response: Response,
    auth_service: Annotated[AuthService, Depends(get_auth_service)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
) -> LoginResponse:
    try:
        result = await auth_service.login(
            uow=uow,
            login_identifier=body.login_identifier,
            password=body.password,
        )
    except (InvalidCredentials, AccountUnavailable):
        # Generic response — do not distinguish unknown user / bad password / locked.
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"error": "invalid_credentials", "message": "Invalid credentials"},
        ) from None
    except AuthRealmUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"error": exc.code, "message": exc.message},
        ) from None
    except AuthApplicationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"error": exc.code, "message": exc.message},
        ) from None

    response.headers["Cache-Control"] = "no-store"
    return _login_response(result)


def _login_response(result: LoginResult) -> LoginResponse:
    session = result.staff_session
    return LoginResponse(
        access_token=result.access_token,
        token_type=result.token_type,
        expires_in=result.expires_in,
        account_id=str(result.account.id),
        tenant_id=str(result.account.tenant_id),
        refresh_credential=result.refresh_credential,
        idle_expires_at_utc=session.idle_expires_at if session else None,
        absolute_expires_at_utc=session.absolute_expires_at if session else None,
    )


class RefreshRequest(BaseModel):
    credential: str = Field(min_length=43, max_length=43)


def _session_ended(exc: SessionEnded) -> HTTPException:
    return HTTPException(status_code=401, detail={"error": exc.code, "message": exc.message},
                         headers={"Cache-Control": "no-store"})


@router.post("/session/refresh", response_model=LoginResponse)
async def refresh(
    body: RefreshRequest,
    response: Response,
    auth_service: Annotated[AuthService, Depends(get_auth_service)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
) -> LoginResponse:
    try:
        result = await auth_service.renew(uow=uow, credential=body.credential)
    except SessionEnded as exc:
        raise _session_ended(exc) from None
    response.headers["Cache-Control"] = "no-store"
    return _login_response(result)


@router.post("/session/logout", status_code=204)
async def end_session(
    body: RefreshRequest,
    auth_service: Annotated[AuthService, Depends(get_auth_service)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
) -> Response:
    try:
        await auth_service.logout(uow=uow, credential=body.credential)
    except SessionEnded as exc:
        raise _session_ended(exc) from None
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.post("/session/activity", response_model=SessionExpiry)
async def activity(
    response: Response,
    principal: Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)],
    auth_service: Annotated[AuthService, Depends(get_auth_service)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
) -> SessionExpiry:
    try:
        session = await auth_service.mark_activity(uow=uow, claims=principal.claims)
    except SessionEnded as exc:
        raise _session_ended(exc) from None
    response.headers["Cache-Control"] = "no-store"
    return SessionExpiry(idle_expires_at_utc=session.idle_expires_at,
                         absolute_expires_at_utc=session.absolute_expires_at)


@router.get("/me", response_model=MeResponse)
async def me(
    response: Response,
    principal: Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)],
    uow: Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)],
) -> MeResponse:
    permissions = SqlPermissionService(uow.session)
    granted = await permissions.effective_permissions(
        tenant_id=principal.account.tenant_id, principal_id=principal.account.id
    )
    governance = await permissions.governance_roles(
        tenant_id=principal.account.tenant_id, person_id=principal.account.person_id
    )
    dashboard_scope_revision = None
    if perm.APPOINTMENTS_LIST in granted:
        scopes = []
        for code in (perm.APPOINTMENTS_LIST, perm.APPOINTMENTS_VIEW_DETAILS, perm.FINANCE_INVOICE_VIEW):
            if code in granted:
                scopes.extend(await permissions.permission_scopes(
                    tenant_id=principal.account.tenant_id, principal_id=principal.account.id,
                    permission_code=code,
                ))
        # Invalidation key for retained dashboard rows. Scopes remain enforced server-side.
        rows = sorted({
            (scope.permission_code, scope.scope_mode, str(scope.department_id or ""),
             str(scope.service_id or ""), str(scope.provider_resource_id or ""))
            for scope in scopes
        })
        dashboard_scope_revision = sha256(repr(rows).encode("utf-8")).hexdigest()
    admin = SqlAccessAdmin(uow.session)
    name = await admin.person_display(
        tenant_id=principal.account.tenant_id, person_id=principal.account.person_id
    )
    job_title = await admin.staff_job_title(
        tenant_id=principal.account.tenant_id, person_id=principal.account.person_id
    )
    response.headers["Cache-Control"] = "no-store"
    session = principal.staff_session
    return MeResponse(
        first_name=name[0] if name else "",
        last_name=name[1] if name else "",
        job_title=job_title,
        permissions=sorted(granted),
        governance_roles=sorted(governance),
        dashboard_scope_revision=dashboard_scope_revision,
        account_id=str(principal.account.id),
        tenant_id=str(principal.account.tenant_id),
        login_identifier=principal.account.login_identifier,
        is_active=principal.account.is_active,
        access_expires_at_utc=principal.claims.expires_at,
        idle_expires_at_utc=session.idle_expires_at if session else None,
        absolute_expires_at_utc=session.absolute_expires_at if session else None,
    )
