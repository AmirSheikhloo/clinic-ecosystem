"""Explicit scopes for permissions assigned to custom clinic roles."""

from hashlib import sha256
import json
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, Forbidden, NotFound, PreconditionFailed, ValidationFailed
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.access_admin import SqlAccessAdmin
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.dependencies import AuthenticatedPrincipal, get_authenticated_principal, get_uow
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/access/roles", tags=["role-scopes"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]


class ScopeRow(BaseModel):
    scope_mode: Literal["ALL", "FILTER"]
    department_id: UUID | None = None
    service_id: UUID | None = None
    provider_resource_id: UUID | None = None


class ScopeChange(BaseModel):
    scopes: list[ScopeRow] = Field(max_length=40)
    expected_revision: str = Field(pattern=r"^[0-9a-f]{64}$")


def _revision(items: list[dict]) -> str:
    return sha256(json.dumps(items, default=str, sort_keys=True).encode()).hexdigest()


async def _verify(principal: Principal, uow: Uow, role_id: UUID, *, write: bool = False) -> dict:
    require_object_scope(await load_scopes(principal,uow,perm.ROLES_MANAGE))
    tenant = principal.claims.tenant_id
    admin = SqlAccessAdmin(uow.session)
    role = await admin.get_role(tenant_id=tenant,role_id=role_id,for_update=write)
    if role is None:
        raise NotFound("Role not found",code="role_not_found")
    if role["is_system_defined"]:
        raise Forbidden("System-defined roles are immutable",code="system_role_immutable")
    if not await uow.session.scalar(text("SELECT to_regclass('public.role_permission_scopes') IS NOT NULL")):
        raise Conflict("Role scope schema unavailable",code="ops_schema_unavailable")
    params = {"tenant":tenant,"role":role_id,"actor":principal.account.id}
    if write:
        protected = await uow.session.scalar(text("""
            SELECT EXISTS (
              SELECT 1 FROM user_role_assignments r JOIN user_accounts a
                ON a.tenant_id=r.tenant_id AND a.id=r.user_account_id
              JOIN tenant_governance_assignments g ON g.tenant_id=a.tenant_id AND g.person_id=a.person_id
              WHERE r.tenant_id=:tenant AND r.role_id=:role AND g.governance_role='CLINIC_OWNER'
            )
        """), params)
        if protected and "CLINIC_OWNER" not in await admin.person_governance(tenant_id=tenant,person_id=principal.account.person_id):
            raise Forbidden("Owner roles are protected",code="owner_protected")
    return params


async def _scopes(uow: Uow, params: dict) -> list[dict]:
    rows = (await uow.session.execute(text("""
        SELECT s.scope_mode,s.department_id,s.service_id,s.provider_resource_id
        FROM role_permission_scopes s WHERE s.tenant_id=:tenant AND s.role_permission_assignment_id=:grant_id
        ORDER BY s.scope_mode,s.department_id,s.service_id,s.provider_resource_id
    """), params)).mappings().all()
    return [dict(row) for row in rows]


@router.get("/{role_id}/permission-scopes")
async def role_scopes(principal: Principal, uow: Uow, role_id: UUID) -> dict:
    params = await _verify(principal,uow,role_id)
    grants = (await uow.session.execute(text("""
        SELECT id,permission_code FROM role_permission_assignments
        WHERE tenant_id=:tenant AND role_id=:role ORDER BY permission_code
    """), params)).mappings().all()
    definitions = []
    for grant in grants:
        code = grant["permission_code"]
        scopes = await _scopes(uow,{**params,"grant_id":grant["id"]})
        can_edit = any(scope.scope_mode == "ALL" for scope in await load_scopes(principal,uow,code))
        definitions.append({"code":code,"scopes":scopes,"revision":_revision(scopes),"can_edit":can_edit})
    options = {}
    for key, query in (
        ("departments", "SELECT id,department_name AS label FROM departments WHERE tenant_id=:tenant AND is_active"),
        ("services", "SELECT id,service_name AS label FROM services WHERE tenant_id=:tenant AND is_active"),
        ("practitioners", """SELECT r.id,r.resource_name AS label FROM staff_practitioner_resources m JOIN bookable_resources r
            ON r.tenant_id=m.tenant_id AND r.id=m.bookable_resource_id WHERE m.tenant_id=:tenant AND m.is_active AND r.is_active"""),
    ):
        options[key] = [dict(row) for row in (await uow.session.execute(text(query+" ORDER BY label,id"),params)).mappings().all()]
    return {"permissions":definitions, **options}


@router.put("/{role_id}/permission-scopes/{permission_code}")
async def update_role_scope(role_id: UUID, permission_code: str, body: ScopeChange, principal: Principal, uow: Uow) -> dict:
    params = await _verify(principal,uow,role_id,write=True)
    require_object_scope(await load_scopes(principal,uow,permission_code))
    grant_id = await uow.session.scalar(text("""
        SELECT id FROM role_permission_assignments WHERE tenant_id=:tenant AND role_id=:role AND permission_code=:code
    """), {**params,"code":permission_code})
    if grant_id is None:
        raise NotFound("Role permission not assigned",code="permission_unknown")
    params["grant_id"] = grant_id
    current = await _scopes(uow,params)
    if _revision(current) != body.expected_revision:
        raise PreconditionFailed("Permission scopes changed")
    entries = [item.model_dump() for item in body.scopes]
    if len({tuple(row.values()) for row in entries}) != len(entries):
        raise ValidationFailed("Duplicate scope row", code="permission_scope_invalid")
    if len(entries) > 1 and any(row["scope_mode"]=="ALL" for row in entries):
        raise ValidationFailed("ALL and FILTER cannot be combined",code="permission_scope_invalid")
    for row in entries:
        has_filters = any(value for name,value in row.items() if name!="scope_mode")
        if has_filters != (row["scope_mode"]=="FILTER"):
            raise ValidationFailed("Each filtered row needs a valid dimension",code="permission_scope_invalid")
        for col, table, column in (
            ("department_id","departments","id"),("service_id","services","id"),
            ("provider_resource_id","staff_practitioner_resources","bookable_resource_id"),
        ):
            if row[col] and not await uow.session.scalar(text(f"SELECT {column} FROM {table} WHERE tenant_id=:tenant AND {column}=:target AND is_active"),
                    {**params,"target":row[col]}):
                raise ValidationFailed("Scope target unavailable",code="permission_scope_invalid")
    await uow.session.execute(text("DELETE FROM role_permission_scopes WHERE tenant_id=:tenant AND role_permission_assignment_id=:grant_id"),params)
    for row in entries:
        await uow.session.execute(text("""
            INSERT INTO role_permission_scopes (id,tenant_id,role_permission_assignment_id,scope_mode,department_id,
                service_id,provider_resource_id,created_by_user_id,created_at_utc)
            VALUES (:id,:tenant,:grant_id,:scope_mode,:department_id,:service_id,:provider_resource_id,:actor,now())
        """), {**params,**row,"id":new_uuid7()})
    await SqlAuditStore(uow.session).append(
        tenant_id=params["tenant"],actor_type="USER_ACCOUNT",actor_id=params["actor"],operation="role.permission_scopes_changed",
        target_type="tenant_role",target_id=role_id,details={"permission_code":permission_code,"scopes":[row.model_dump(mode="json") for row in body.scopes]},
    )
    saved = await _scopes(uow,params)
    await uow.commit()
    return {"scopes":saved,"revision":_revision(saved)}
