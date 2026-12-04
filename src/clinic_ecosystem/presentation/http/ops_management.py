"""Supporting ops management: departments, eligibility, online closures, inventory view."""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from clinic_ecosystem.application.shared.errors import Conflict, Forbidden, NotFound, ValidationFailed
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.presentation.http.scope_access import filter_rows_by_scope, load_scopes, require_object_scope
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.common import load_granted, require, require_any
from clinic_ecosystem.presentation.http.dependencies import (
    AuthenticatedPrincipal,
    get_authenticated_principal,
    get_uow,
)
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/ops", tags=["ops-management"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]


async def _ops_table(uow: Uow, name: str) -> bool:
    row = await uow.session.execute(
        text("SELECT to_regclass(:q) IS NOT NULL AS ok"),
        {"q": f"public.{name}"},
    )
    return bool(row.mappings().one()["ok"])


class DepartmentIn(BaseModel):
    department_code: str = Field(min_length=1, max_length=64)
    department_name: str = Field(min_length=1, max_length=200)


class EligibilityIn(BaseModel):
    practitioner_mapping_id: UUID
    service_id: UUID
    is_active: bool = True


class OnlineClosureIn(BaseModel):
    service_id: UUID
    closure_date: str = Field(min_length=10, max_length=10, description="YYYY-MM-DD Tehran calendar day")
    starts_at_utc: datetime
    ends_at_utc: datetime
    reason: str = Field(min_length=1, max_length=200)


@router.get("/departments")
async def list_departments(principal: Principal, uow: Uow) -> dict:
    granted = await load_granted(principal, uow)
    # Manage-only roles may open Ops UI; list must accept VIEW or MANAGE.
    if perm.DEPARTMENTS_VIEW not in granted and perm.DEPARTMENTS_MANAGE not in granted:
        require(granted, perm.DEPARTMENTS_VIEW)
    if not await _ops_table(uow, "departments"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    result = await uow.session.execute(
        text(
            """
            SELECT id, department_code, department_name, is_active, aggregate_version
            FROM departments
            WHERE tenant_id = :tenant_id
            ORDER BY department_code
            """
        ),
        {"tenant_id": principal.claims.tenant_id},
    )
    scopes = []
    for permission in (perm.DEPARTMENTS_VIEW,perm.DEPARTMENTS_MANAGE):
        if permission in granted:
            scopes.extend(await load_scopes(principal,uow,permission))
    rows = filter_rows_by_scope(scopes, [dict(row) for row in result.mappings().all()], department_key="id")
    return {
        "items": [
            {
                "id": str(r["id"]),
                "department_code": r["department_code"],
                "department_name": r["department_name"],
                "is_active": r["is_active"],
                "aggregate_version": r["aggregate_version"],
            }
            for r in rows
        ]
    }


@router.post("/departments")
async def create_department(principal: Principal, uow: Uow, body: DepartmentIn) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.DEPARTMENTS_MANAGE)
    require_object_scope(await load_scopes(principal,uow,perm.DEPARTMENTS_MANAGE))
    if not await _ops_table(uow, "departments"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    now = datetime.now(timezone.utc)
    dept_id = new_uuid7()
    await uow.session.execute(
        text(
            """
            INSERT INTO departments (
              id, tenant_id, department_code, department_name, is_active,
              aggregate_version, created_at_utc, updated_at_utc
            ) VALUES (:id, :tenant_id, :code, :name, TRUE, 1, :now, :now)
            """
        ),
        {
            "id": dept_id,
            "tenant_id": principal.claims.tenant_id,
            "code": body.department_code,
            "name": body.department_name,
            "now": now,
        },
    )
    await SqlAuditStore(uow.session).append(
        tenant_id=principal.claims.tenant_id,
        actor_type="USER_ACCOUNT",
        actor_id=principal.account.id,
        operation="ops.department_created",
        target_type="department",
        target_id=dept_id,
        details={"department_code": body.department_code},
    )
    await uow.commit()
    return {"id": str(dept_id), "department_code": body.department_code}


class DepartmentUpdateIn(BaseModel):
    department_name: str | None = Field(default=None, min_length=1, max_length=200)
    is_active: bool | None = None
    reason: str | None = Field(default=None, max_length=200)
    expected_version: int = Field(ge=1)


@router.patch("/departments/{department_id}")
async def update_department(principal: Principal, uow: Uow, department_id: UUID, body: DepartmentUpdateIn) -> dict:
    require(await load_granted(principal,uow),perm.DEPARTMENTS_MANAGE)
    require_object_scope(await load_scopes(principal,uow,perm.DEPARTMENTS_MANAGE),department_id=department_id)
    if not await _ops_table(uow,"departments"):
        raise Conflict("Ops schema unavailable",code="ops_schema_unavailable")
    name = body.department_name.strip() if body.department_name is not None else None
    reason = (body.reason or "").strip()
    if name == "" or (name is None and body.is_active is None):
        raise ValidationFailed("Department change is required",code="invalid_department_name")
    if body.is_active is not None and not reason:
        raise ValidationFailed("A status-change reason is required",code="department_reason_required")
    version = await uow.session.scalar(text("""
        UPDATE departments SET department_name=COALESCE(:name,department_name),
            is_active=COALESCE(:active,is_active), aggregate_version=aggregate_version+1, updated_at_utc=now()
        WHERE tenant_id=:tenant AND id=:id AND aggregate_version=:version
        RETURNING aggregate_version
    """), {"tenant":principal.claims.tenant_id,"id":department_id,"name":name,"active":body.is_active,
           "version":body.expected_version})
    if version is None:
        raise Conflict("Department missing or changed",code="version_conflict")
    await SqlAuditStore(uow.session).append(tenant_id=principal.claims.tenant_id,
        actor_type="USER_ACCOUNT",actor_id=principal.account.id,
        operation="ops.department_renamed" if body.is_active is None else "ops.department_status_changed",
        target_type="department",target_id=department_id,
        details={"department_name":name,"is_active":body.is_active,"reason":reason or None})
    await uow.commit()
    return {"id":str(department_id),"aggregate_version":version}


class DepartmentLinkIn(BaseModel):
    kind: Literal["service", "practitioner"]
    target_id: UUID
    is_active: bool


@router.get("/departments/{department_id}/links")
async def list_department_links(principal: Principal, uow: Uow, department_id: UUID) -> dict:
    require(await load_granted(principal, uow), perm.DEPARTMENTS_MANAGE)
    require_object_scope(await load_scopes(principal, uow, perm.DEPARTMENTS_MANAGE), department_id=department_id)
    if not await _ops_table(uow, "department_service_links"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    params = {"tenant": principal.claims.tenant_id, "dept": department_id}
    rows = (await uow.session.execute(text("""
        SELECT 'service' AS kind, s.id AS target_id, s.service_name AS label, l.is_active
        FROM department_service_links l
        JOIN services s ON s.tenant_id=l.tenant_id AND s.id=l.service_id
        WHERE l.tenant_id=:tenant AND l.department_id=:dept
        UNION ALL
        SELECT 'practitioner', m.id, r.resource_name, l.is_active
        FROM department_practitioner_links l
        JOIN staff_practitioner_resources m ON m.tenant_id=l.tenant_id AND m.id=l.practitioner_mapping_id
        JOIN bookable_resources r ON r.tenant_id=m.tenant_id AND r.id=m.bookable_resource_id
        WHERE l.tenant_id=:tenant AND l.department_id=:dept
        ORDER BY kind,label,target_id
    """), params)).mappings().all()
    return {"items": [dict(row) for row in rows]}


@router.put("/departments/{department_id}/links")
async def save_department_link(principal: Principal, uow: Uow, department_id: UUID, body: DepartmentLinkIn) -> dict:
    require(await load_granted(principal, uow), perm.DEPARTMENTS_MANAGE)
    require_object_scope(await load_scopes(principal, uow, perm.DEPARTMENTS_MANAGE), department_id=department_id)
    if not await _ops_table(uow, "department_service_links"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    table, target_column, target_table = {
        "service": ("department_service_links", "service_id", "services"),
        "practitioner": ("department_practitioner_links", "practitioner_mapping_id", "staff_practitioner_resources"),
    }[body.kind]
    tenant = principal.claims.tenant_id
    params = {"tenant": tenant, "dept": department_id, "target": body.target_id,
              "active": body.is_active, "id": new_uuid7()}
    link_id = await uow.session.scalar(text(f"""
        INSERT INTO {table} (id,tenant_id,department_id,{target_column},is_active,created_at_utc,updated_at_utc)
        SELECT :id,d.tenant_id,d.id,target.id,:active,now(),now()
        FROM departments d JOIN {target_table} target ON target.tenant_id=d.tenant_id
        WHERE d.tenant_id=:tenant AND d.id=:dept AND target.id=:target
          AND (target.is_active OR NOT :active)
        ON CONFLICT (tenant_id,department_id,{target_column})
        DO UPDATE SET is_active=EXCLUDED.is_active, updated_at_utc=now()
        RETURNING id
    """), params)
    if link_id is None:
        raise NotFound("Department or eligible target not found", code="department_link_target_not_found")
    await SqlAuditStore(uow.session).append(
        tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
        operation="ops.department_link_saved", target_type="department", target_id=department_id,
        details={"kind": body.kind, "target_id": str(body.target_id), "is_active": body.is_active},
    )
    await uow.commit()
    return {"id": link_id, "is_active": body.is_active}


@router.get("/eligibility")
async def list_eligibility(
    principal: Principal,
    uow: Uow,
    service_id: Annotated[UUID | None, Query()] = None,
) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.ELIGIBILITY_MANAGE)
    scopes = await load_scopes(principal,uow,perm.ELIGIBILITY_MANAGE)
    if not await _ops_table(uow, "staff_service_links"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    clauses = ["ssl.tenant_id = :tenant_id"]
    params: dict[str, Any] = {"tenant_id": principal.claims.tenant_id}
    if service_id:
        clauses.append("ssl.service_id = :service_id")
        params["service_id"] = service_id
    where = " AND ".join(clauses)
    result = await uow.session.execute(
        text(
            f"""
            SELECT ssl.id, ssl.service_id, ssl.practitioner_mapping_id, ssl.is_active,
                   s.service_name, spr.bookable_resource_id, br.resource_name AS practitioner_name
            FROM staff_service_links ssl
            JOIN services s ON s.tenant_id = ssl.tenant_id AND s.id = ssl.service_id
            JOIN staff_practitioner_resources spr
              ON spr.tenant_id = ssl.tenant_id AND spr.id = ssl.practitioner_mapping_id
            JOIN bookable_resources br
              ON br.tenant_id = spr.tenant_id AND br.id = spr.bookable_resource_id
            WHERE {where}
            ORDER BY s.service_name, br.resource_name, ssl.id
            """
        ),
        params,
    )
    items = [
        {
            "id": str(r["id"]),
            "service_id": str(r["service_id"]),
            "service_name": r["service_name"],
            "practitioner_mapping_id": str(r["practitioner_mapping_id"]),
            "bookable_resource_id": str(r["bookable_resource_id"]),
            "practitioner_name": r["practitioner_name"],
            "is_active": r["is_active"],
        }
        for r in filter_rows_by_scope(scopes, [dict(row) for row in result.mappings().all()],
                                      provider_key="bookable_resource_id")
    ]
    # Practitioners with a mapping row — needed so first-time service links can be created.
    mappings = await uow.session.execute(
        text(
            """
            SELECT spr.id AS practitioner_mapping_id, spr.bookable_resource_id,
                   br.resource_name AS practitioner_name
            FROM staff_practitioner_resources spr
            JOIN bookable_resources br
              ON br.tenant_id = spr.tenant_id AND br.id = spr.bookable_resource_id
            WHERE spr.tenant_id = :tenant_id
            ORDER BY br.resource_name, spr.id
            """
        ),
        {"tenant_id": principal.claims.tenant_id},
    )
    available_mappings = [
        {
            "practitioner_mapping_id": str(r["practitioner_mapping_id"]),
            "bookable_resource_id": str(r["bookable_resource_id"]),
            "practitioner_name": r["practitioner_name"],
        }
        for r in filter_rows_by_scope(scopes, [dict(row, service_id=service_id) for row in mappings.mappings().all()],
                                      provider_key="bookable_resource_id")
    ]
    return {"items": items, "available_mappings": available_mappings,
            "can_map_practitioners": SqlPermissionService(uow.session).is_unrestricted(scopes)}


@router.post("/eligibility")
async def upsert_eligibility(principal: Principal, uow: Uow, body: EligibilityIn) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.ELIGIBILITY_MANAGE)
    if not await _ops_table(uow, "staff_service_links"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    target = await uow.session.scalar(text("""
        SELECT mapping.bookable_resource_id FROM staff_practitioner_resources mapping
        JOIN services s ON s.tenant_id=mapping.tenant_id AND s.id=:service
        WHERE mapping.tenant_id=:tenant AND mapping.id=:mapping AND (NOT :active OR (s.is_active AND mapping.is_active))
    """), {"service":body.service_id,"tenant":principal.claims.tenant_id,
           "mapping":body.practitioner_mapping_id,"active":body.is_active})
    if target is None:
        raise NotFound("Practitioner or service not available",code="department_link_target_not_found")
    require_object_scope(await load_scopes(principal,uow,perm.ELIGIBILITY_MANAGE),
                         service_id=body.service_id,provider_resource_id=target)
    now = datetime.now(timezone.utc)
    link_id = new_uuid7()
    await uow.session.execute(
        text(
            """
            INSERT INTO staff_service_links (
              id, tenant_id, practitioner_mapping_id, service_id, is_active,
              aggregate_version, created_at_utc, updated_at_utc
            ) VALUES (:id, :tenant_id, :mapping, :service_id, :active, 1, :now, :now)
            ON CONFLICT (tenant_id, practitioner_mapping_id, service_id)
            DO UPDATE SET
              is_active = EXCLUDED.is_active,
              updated_at_utc = EXCLUDED.updated_at_utc,
              aggregate_version = staff_service_links.aggregate_version + 1
            """
        ),
        {
            "id": link_id,
            "tenant_id": principal.claims.tenant_id,
            "mapping": body.practitioner_mapping_id,
            "service_id": body.service_id,
            "active": body.is_active,
            "now": now,
        },
    )
    await uow.commit()
    return {
        "practitioner_mapping_id": str(body.practitioner_mapping_id),
        "service_id": str(body.service_id),
        "is_active": body.is_active,
    }


class PractitionerMappingIn(BaseModel):
    staff_profile_id: UUID
    resource_id: UUID


@router.get("/practitioner-mapping-options")
async def practitioner_mapping_options(principal: Principal, uow: Uow) -> dict:
    require_object_scope(await load_scopes(principal,uow,perm.ELIGIBILITY_MANAGE))
    if not await _ops_table(uow, "staff_practitioner_resources"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    params = {"tenant": principal.claims.tenant_id}
    staff = (await uow.session.execute(text("""
        SELECT s.id, concat_ws(' ', p.first_name,p.last_name) AS label FROM staff_profiles s
        JOIN tenant_persons p ON p.tenant_id=s.tenant_id AND p.id=s.person_id
        WHERE s.tenant_id=:tenant AND s.is_active
          AND s.staff_kind IN ('DOCTOR','SPECIALIST','PRACTITIONER','MULTI_PRACTITIONER')
          AND NOT EXISTS (SELECT 1 FROM staff_practitioner_resources m WHERE m.tenant_id=s.tenant_id AND m.staff_profile_id=s.id)
        ORDER BY label,s.id
    """), params)).mappings().all()
    resources = (await uow.session.execute(text("""
        SELECT r.id,r.resource_name AS label FROM bookable_resources r
        WHERE r.tenant_id=:tenant AND r.is_active AND r.resource_type='PRACTITIONER'
          AND NOT EXISTS (SELECT 1 FROM staff_practitioner_resources m WHERE m.tenant_id=r.tenant_id AND m.bookable_resource_id=r.id)
        ORDER BY label,r.id
    """), params)).mappings().all()
    return {"staff": [dict(row) for row in staff], "resources": [dict(row) for row in resources]}


@router.post("/practitioner-mappings")
async def connect_practitioner_resource(principal: Principal, uow: Uow, body: PractitionerMappingIn) -> dict:
    require_object_scope(await load_scopes(principal,uow,perm.ELIGIBILITY_MANAGE))
    if not await _ops_table(uow, "staff_practitioner_resources"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    tenant = principal.claims.tenant_id
    link_id = await uow.session.scalar(text("""
        INSERT INTO staff_practitioner_resources (id,tenant_id,staff_profile_id,bookable_resource_id,
            is_active,created_at_utc,updated_at_utc)
        SELECT :id,s.tenant_id,s.id,r.id,true,now(),now()
        FROM staff_profiles s JOIN bookable_resources r ON r.tenant_id=s.tenant_id
        WHERE s.tenant_id=:tenant AND s.id=:staff AND r.id=:resource AND s.is_active AND r.is_active
          AND s.staff_kind IN ('DOCTOR','SPECIALIST','PRACTITIONER','MULTI_PRACTITIONER')
          AND r.resource_type='PRACTITIONER'
        ON CONFLICT DO NOTHING RETURNING id
    """), {"id":new_uuid7(),"tenant":tenant,"staff":body.staff_profile_id,"resource":body.resource_id})
    if link_id is None:
        raise Conflict("An eligible staff profile or unused practitioner resource is required",code="practitioner_mapping_conflict")
    await SqlAuditStore(uow.session).append(
        tenant_id=tenant,actor_type="USER_ACCOUNT",actor_id=principal.account.id,
        operation="ops.practitioner_mapped",target_type="staff_profile",target_id=body.staff_profile_id,
        details={"resource_id":str(body.resource_id),"mapping_id":str(link_id)},
    )
    await uow.commit()
    return {"id":link_id}


async def _inventory_access(principal: Principal, uow: Uow, *, write: bool = False) -> None:
    granted = await load_granted(principal, uow)
    if write:
        require(granted, perm.INVENTORY_ADJUST)
        codes = (perm.INVENTORY_ADJUST,)
    else:
        require_any(granted, perm.INVENTORY_VIEW, perm.INVENTORY_ADJUST)
        codes = (perm.INVENTORY_VIEW, perm.INVENTORY_ADJUST)
    scopes = []
    for code in codes:
        if code in granted:
            scopes.extend(await load_scopes(principal, uow, code))
    # No stock department/service/provider attribution exists in the candidate schema.
    if not SqlPermissionService(uow.session).is_unrestricted(scopes):
        raise Forbidden("Inventory requires unrestricted inventory scope", code="permission_denied")


@router.get("/inventory/items")
async def list_inventory(principal: Principal, uow: Uow) -> dict:
    await _inventory_access(principal, uow)
    if not await _ops_table(uow, "inventory_items"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    result = await uow.session.execute(
        text(
            """
            SELECT i.id, i.item_code, i.item_name, i.unit_code, i.quantity_scale, i.is_active,
                   i.is_lot_tracked, i.requires_expiry, i.low_stock_threshold_scaled, i.aggregate_version,
                   COALESCE((
                     SELECT SUM(m.quantity_delta)
                     FROM stock_movements m
                     JOIN inventory_lots l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
                     WHERE m.tenant_id = i.tenant_id AND m.item_id = i.id
                       AND l.lot_status = 'AVAILABLE'
                       AND (l.expires_on IS NULL OR l.expires_on >= (transaction_timestamp() AT TIME ZONE 'Asia/Tehran')::date)
                   ), 0) AS on_hand
            FROM inventory_items i
            WHERE i.tenant_id = :tenant_id
            ORDER BY i.item_code
            """
        ),
        {"tenant_id": principal.claims.tenant_id},
    )
    return {
        "items": [
            {
                "id": str(r["id"]),
                "item_code": r["item_code"],
                "item_name": r["item_name"],
                "unit_code": r["unit_code"],
                "quantity_scale": r["quantity_scale"],
                "is_active": r["is_active"],
                "quantity_on_hand": int(r["on_hand"]),
                "quantity_on_hand_scaled": str(int(r["on_hand"])),
                "aggregate_version": r["aggregate_version"],
                "is_lot_tracked": r["is_lot_tracked"],
                "requires_expiry": r["requires_expiry"],
                "low_stock_threshold_scaled": str(r["low_stock_threshold_scaled"]) if r["low_stock_threshold_scaled"] is not None else None,
                "low_stock": r["is_active"] and r["on_hand"] <= (r["low_stock_threshold_scaled"] or 0),
            }
            for r in result.mappings().all()
        ]
    }


@router.post("/online-closures")
async def create_online_closure(principal: Principal, uow: Uow, body: OnlineClosureIn) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.ONLINE_CLOSURE_MANAGE)
    if not await _ops_table(uow, "online_availability_closures"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    if body.ends_at_utc <= body.starts_at_utc:
        raise ValidationFailed("Invalid closure window", code="invalid_time_range")
    now = datetime.now(timezone.utc)
    closure_id = new_uuid7()
    await uow.session.execute(
        text(
            """
            INSERT INTO online_availability_closures (
              id, tenant_id, service_id, closure_date, starts_at_utc, ends_at_utc,
              reason, created_by_user_id, aggregate_version, created_at_utc
            ) VALUES (
              :id, :tenant_id, :service_id, CAST(:closure_date AS date),
              :starts_at, :ends_at, :reason, :user_id, 1, :now
            )
            """
        ),
        {
            "id": closure_id,
            "tenant_id": principal.claims.tenant_id,
            "service_id": body.service_id,
            "closure_date": body.closure_date,
            "starts_at": body.starts_at_utc.astimezone(timezone.utc),
            "ends_at": body.ends_at_utc.astimezone(timezone.utc),
            "reason": body.reason,
            "user_id": principal.account.id,
            "now": now,
        },
    )
    await uow.commit()
    return {"id": str(closure_id)}


StockQuantity = Annotated[int, Field(ge=1, le=9_007_199_254_740_991, strict=True)]
StockThreshold = Annotated[int, Field(ge=0, le=9_007_199_254_740_991, strict=True)]
InventoryIdempotencyHeader = Annotated[str | None, Header(alias="Idempotency-Key")]


class InventoryThresholdIn(BaseModel):
    low_stock_threshold_scaled: StockThreshold | None = None


class InventoryItemIn(InventoryThresholdIn):
    item_code: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
    item_name: str = Field(min_length=1, max_length=200, pattern=r"\S")
    unit_code: str = Field(min_length=1, max_length=16, pattern=r"^[A-Z][A-Z0-9_]*$")
    quantity_scale: int = Field(ge=0, le=6, strict=True)
    is_lot_tracked: bool
    requires_expiry: bool


class InventoryReceiptIn(BaseModel):
    item_id: UUID
    lot_code: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"\S")
    expires_on: date | None = None
    quantity: StockQuantity
    reason_code: str = Field(min_length=1, max_length=64, pattern=r"\S")


async def _inventory_command(principal: Principal, uow: Uow, key, *, scope: str, payload, action):
    await _inventory_access(principal, uow, write=True)
    if not await _ops_table(uow, "stock_movements"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    try:
        result, replayed = await run_idempotent(
            uow, tenant_id=principal.claims.tenant_id, principal_id=principal.claims.principal_id,
            scope=scope, key=validate_key(key), request_payload=payload, action=action,
        )
        return {**result, "replayed": replayed}
    except IntegrityError as exc:
        await uow.rollback()
        raise Conflict("Inventory ledger rejected the operation", code="inventory_operation_rejected") from exc


@router.post("/inventory/items")
async def create_inventory_item(
    principal: Principal, uow: Uow, body: InventoryItemIn, idempotency_key: InventoryIdempotencyHeader = None,
) -> dict:
    async def action() -> dict:
        if body.requires_expiry and not body.is_lot_tracked:
            raise ValidationFailed("Expiry requires lot tracking", code="inventory_expiry_requires_lot")
        now, item_id = datetime.now(timezone.utc), new_uuid7()
        item = await uow.session.execute(text("""
            INSERT INTO inventory_items (
                id, tenant_id, item_code, item_name, unit_code, quantity_scale, is_lot_tracked,
                requires_expiry, low_stock_threshold_scaled, is_active, aggregate_version,
                created_at_utc, updated_at_utc
            ) VALUES (:id,:tenant,:item_code,:item_name,:unit_code,:quantity_scale,:is_lot_tracked,
                      :requires_expiry,:low_stock_threshold_scaled,TRUE,1,:now,:now)
            ON CONFLICT (tenant_id, item_code) DO NOTHING RETURNING id
        """), {**body.model_dump(), "id": item_id, "tenant": principal.claims.tenant_id,
               "item_code": body.item_code.upper(), "item_name": body.item_name.strip(), "now": now})
        if item.scalar_one_or_none() is None:
            raise Conflict("Inventory item code already exists", code="inventory_item_code_exists")
        await _audit_inventory(principal, uow, "inventory.item_created", item_id, {})
        return {"id": str(item_id)}

    return await _inventory_command(principal, uow, idempotency_key, scope="inventory.item_create",
                                    payload=body.model_dump(mode="json"), action=action)


class InventoryItemUpdateIn(BaseModel):
    item_name: str = Field(min_length=1, max_length=200)
    is_active: bool
    expected_version: int = Field(ge=1)
    reason_code: str = Field(min_length=1, max_length=64)


@router.post("/inventory/items/{item_id}/update")
async def update_inventory_item(
    principal: Principal, uow: Uow, item_id: UUID, body: InventoryItemUpdateIn,
    idempotency_key: InventoryIdempotencyHeader = None,
) -> dict:
    async def action() -> dict:
        params = {"tenant": principal.claims.tenant_id, "item": item_id}
        row = (await uow.session.execute(text("""
            SELECT item_name, is_active, aggregate_version FROM inventory_items
            WHERE tenant_id=:tenant AND id=:item FOR UPDATE
        """), params)).mappings().one_or_none()
        if row is None:
            raise NotFound("Inventory item not found", code="inventory_item_not_found")
        if row["aggregate_version"] != body.expected_version:
            raise Conflict("Inventory item changed", code="version_conflict")
        name, reason = body.item_name.strip(), body.reason_code.strip()
        if not name or not reason:
            raise ValidationFailed("Name and reason are required", code="inventory_reason_required")
        if row["is_active"] and not body.is_active:
            remaining = await uow.session.scalar(text("""
                SELECT EXISTS (SELECT 1 FROM stock_movements
                WHERE tenant_id=:tenant AND item_id=:item GROUP BY lot_id HAVING SUM(quantity_delta) <> 0)
                OR EXISTS (SELECT 1 FROM service_item_suggestions
                WHERE tenant_id=:tenant AND inventory_item_id=:item AND is_active)
            """), params)
            if remaining:
                raise Conflict("Resolve remaining stock and active service recipes first",
                               code="inventory_item_in_use")
        if name == row["item_name"] and body.is_active == row["is_active"]:
            return {"id": str(item_id), "aggregate_version": row["aggregate_version"]}
        version = await uow.session.scalar(text("""
            UPDATE inventory_items SET item_name=:name, is_active=:active,
                aggregate_version=aggregate_version+1, updated_at_utc=now()
            WHERE tenant_id=:tenant AND id=:item RETURNING aggregate_version
        """), {**params, "name": name, "active": body.is_active})
        await _audit_inventory(principal, uow, "inventory.item_updated", item_id, {
            "previous_name": row["item_name"], "name": name,
            "previous_active": row["is_active"], "active": body.is_active, "reason": reason,
        })
        return {"id": str(item_id), "aggregate_version": version}
    return await _inventory_command(principal, uow, idempotency_key, scope="inventory.item_update",
        payload={"item_id": str(item_id), **body.model_dump(mode="json")}, action=action)


@router.post("/inventory/items/{item_id}/threshold")
async def set_inventory_threshold(
    item_id: UUID, principal: Principal, uow: Uow, body: InventoryThresholdIn,
    idempotency_key: InventoryIdempotencyHeader = None,
) -> dict:
    async def action() -> dict:
        result = await uow.session.execute(text("""
            UPDATE inventory_items SET low_stock_threshold_scaled=:threshold,
                aggregate_version=aggregate_version+1, updated_at_utc=:now
            WHERE tenant_id=:tenant AND id=:id AND is_active RETURNING id
        """), {"tenant": principal.claims.tenant_id, "id": item_id, "now": datetime.now(timezone.utc),
               "threshold": body.low_stock_threshold_scaled})
        if result.scalar_one_or_none() is None:
            raise NotFound("Active inventory item not found", code="inventory_item_not_found")
        await _audit_inventory(principal, uow, "inventory.threshold_set", item_id, body.model_dump())
        return {"id": str(item_id)}

    return await _inventory_command(principal, uow, idempotency_key, scope="inventory.threshold",
                                    payload={"item_id": str(item_id), **body.model_dump()}, action=action)


@router.post("/inventory/receipts")
async def receive_inventory(
    principal: Principal, uow: Uow, body: InventoryReceiptIn, idempotency_key: InventoryIdempotencyHeader = None,
) -> dict:
    async def action() -> dict:
        params = {"tenant": principal.claims.tenant_id, "item": body.item_id}
        item = (await uow.session.execute(text("""
            SELECT quantity_scale, is_lot_tracked, requires_expiry, is_active,
                   (transaction_timestamp() AT TIME ZONE 'Asia/Tehran')::date AS today
            FROM inventory_items WHERE tenant_id=:tenant AND id=:item FOR UPDATE
        """), params)).mappings().one_or_none()
        if item is None:
            raise NotFound("Inventory item not found", code="inventory_item_not_found")
        if not item["is_active"]:
            raise Conflict("Inventory item is inactive", code="inventory_item_inactive")
        tracked = item["is_lot_tracked"]
        if tracked and not body.lot_code:
            raise ValidationFailed("Lot code required", code="inventory_lot_code_required")
        if (item["requires_expiry"] and body.expires_on is None) or (not tracked and body.expires_on is not None):
            raise ValidationFailed("Expiry does not match the item settings", code="inventory_expiry_invalid")
        if body.expires_on is not None and body.expires_on < item["today"]:
            raise ValidationFailed("Cannot receive expired stock into available inventory", code="inventory_expiry_invalid")

        code = body.lot_code.strip() if tracked else "DEFAULT"
        lot = (await uow.session.execute(text("""
            SELECT id, expires_on, lot_status FROM inventory_lots
            WHERE tenant_id=:tenant AND item_id=:item AND source_lot_id IS NULL
              AND (NOT is_lot_tracked OR lot_code=:code) FOR UPDATE
        """), {**params, "code": code})).mappings().one_or_none()
        now = datetime.now(timezone.utc)
        if lot is not None:
            if lot["lot_status"] != "AVAILABLE" or lot["expires_on"] != body.expires_on:
                raise Conflict("Receipt does not match the available lot", code="inventory_receipt_lot_mismatch")
            lot_id = lot["id"]
        else:
            lot_id = new_uuid7()
            await uow.session.execute(text("""
                INSERT INTO inventory_lots (
                    id,tenant_id,item_id,lot_code,is_lot_tracked,requires_expiry,expires_on,
                    lot_status,received_at_utc,created_at_utc,updated_at_utc,aggregate_version
                ) VALUES (:lot,:tenant,:item,:code,:tracked,:requires_expiry,:expires,'AVAILABLE',:now,:now,:now,1)
            """), {**params, "lot": lot_id, "code": code, "tracked": tracked, "now": now,
                   "requires_expiry": item["requires_expiry"], "expires": body.expires_on})
        movement_id = new_uuid7()
        await uow.session.execute(text("""
            INSERT INTO stock_movements (
                id,tenant_id,item_id,lot_id,movement_kind,quantity_delta,quantity_scale,reason_code,
                operator_user_id,actor_type,actor_id,correlation_id,occurred_at_utc,created_at_utc
            ) VALUES (:id,:tenant,:item,:lot,'PURCHASE_RECEIPT',:quantity,:scale,:reason,
                      :user,'STAFF_USER',:user,:correlation,:now,:now)
        """), {**params, "id": movement_id, "lot": lot_id, "quantity": body.quantity,
               "scale": item["quantity_scale"], "reason": body.reason_code.strip(),
               "user": principal.account.id, "correlation": new_uuid7(), "now": now})
        await _audit_inventory(principal, uow, "inventory.purchase_received", body.item_id,
                               {"movement_id": str(movement_id), "lot_id": str(lot_id), "quantity": body.quantity})
        return {"id": str(movement_id), "lot_id": str(lot_id)}

    return await _inventory_command(principal, uow, idempotency_key, scope="inventory.receive",
                                    payload=body.model_dump(mode="json"), action=action)


async def _audit_inventory(principal: Principal, uow: Uow, operation: str, item_id: UUID, details: dict) -> None:
    await SqlAuditStore(uow.session).append(
        tenant_id=principal.claims.tenant_id, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
        operation=operation, target_type="inventory_item", target_id=item_id, details=details,
    )


class ServiceStockLineIn(BaseModel):
    item_id: UUID
    quantity: StockQuantity


class ServiceStockIn(BaseModel):
    items: list[ServiceStockLineIn] = Field(max_length=40)
    expected_bom_version: str | None = Field(default=None, max_length=64)


async def _require_service_stock_access(principal: Principal, uow: Uow, service_id: UUID) -> None:
    granted = await load_granted(principal, uow)
    require(granted, perm.CATALOG_SERVICES_MANAGE)
    require_object_scope(await load_scopes(principal, uow, perm.CATALOG_SERVICES_MANAGE), service_id=service_id)
    if not await _ops_table(uow, "service_item_suggestions"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    service = await uow.session.execute(text("""
        SELECT id FROM services WHERE tenant_id=:tenant AND id=:service AND is_active
    """), {"tenant": principal.claims.tenant_id, "service": service_id})
    if service.scalar_one_or_none() is None:
        raise NotFound("Active service not found", code="service_not_found")


@router.get("/inventory/services/{service_id}/bom")
async def get_service_stock(principal: Principal, uow: Uow, service_id: UUID) -> dict:
    await _inventory_access(principal, uow, write=True)
    await _require_service_stock_access(principal, uow, service_id)
    rows = (await uow.session.execute(text("""
        SELECT inventory_item_id AS item_id, default_quantity_scaled::text AS quantity, bom_version
        FROM service_item_suggestions
        WHERE tenant_id=:tenant AND service_id=:service AND is_active AND inventory_item_id IS NOT NULL
        ORDER BY inventory_item_id
    """), {"tenant": principal.claims.tenant_id, "service": service_id})).mappings().all()
    return {"items": [dict(row) for row in rows]}


@router.post("/inventory/services/{service_id}/bom")
async def replace_service_stock(
    principal: Principal, uow: Uow, service_id: UUID, body: ServiceStockIn,
    idempotency_key: InventoryIdempotencyHeader = None,
) -> dict:
    await _require_service_stock_access(principal, uow, service_id)

    async def action() -> dict:
        requested = {line.item_id: line.quantity for line in body.items}
        if len(requested) != len(body.items):
            raise ValidationFailed("An item may be assigned only once", code="inventory_bom_duplicate_item")
        params = {"tenant": principal.claims.tenant_id, "service": service_id}
        await uow.session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {
            "key": f"inventory.bom:{params['tenant']}:{service_id}",
        })
        active_versions = (await uow.session.execute(text("""
            SELECT DISTINCT bom_version FROM service_item_suggestions
            WHERE tenant_id=:tenant AND service_id=:service AND is_active AND inventory_item_id IS NOT NULL
        """), params)).scalars().all()
        expected = [] if body.expected_bom_version is None else [body.expected_bom_version]
        if active_versions != expected:
            raise Conflict("Service stock recipe changed; reload before saving", code="inventory_bom_stale")
        items = (await uow.session.execute(text("""
            SELECT id, quantity_scale FROM inventory_items
            WHERE tenant_id=:tenant AND id=ANY(CAST(:items AS uuid[])) AND is_active
            ORDER BY id FOR UPDATE
        """), {**params, "items": list(requested)})).mappings().all()
        if len(items) != len(requested):
            raise NotFound("Active inventory item not found", code="inventory_item_not_found")
        await uow.session.execute(text("""
            UPDATE service_item_suggestions SET is_active=FALSE
            WHERE tenant_id=:tenant AND service_id=:service AND is_active AND inventory_item_id IS NOT NULL
        """), params)
        version, now = str(new_uuid7()), datetime.now(timezone.utc)
        for item in items:
            await uow.session.execute(text("""
                INSERT INTO service_item_suggestions (
                    id,tenant_id,service_id,inventory_item_id,default_quantity_scaled,quantity_scale,
                    bom_version,is_active,created_at_utc
                ) VALUES (:id,:tenant,:service,:item,:quantity,:scale,:version,TRUE,:now)
            """), {**params, "id": new_uuid7(), "item": item["id"], "quantity": requested[item["id"]],
                   "scale": item["quantity_scale"], "version": version, "now": now})
        await SqlAuditStore(uow.session).append(
            tenant_id=principal.claims.tenant_id, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
            operation="inventory.service_bom_replaced", target_type="service", target_id=service_id,
            details={"bom_version": version, "item_count": len(items)},
        )
        return {"bom_version": version, "item_count": len(items)}

    return await _inventory_command(principal, uow, idempotency_key, scope="inventory.service_bom",
                                    payload={"service_id": str(service_id), **body.model_dump(mode="json")}, action=action)


class InventoryWriteOffIn(BaseModel):
    item_id: UUID
    lot_id: UUID
    quantity: StockQuantity
    reason_code: str = Field(min_length=1, max_length=64)


class InventoryReturnIn(InventoryWriteOffIn):
    original_movement_id: UUID
    disposition: str = Field(pattern="^(REUSABLE|QUARANTINE|WRITE_OFF)$")


class InventoryQuarantineIn(BaseModel):
    item_id: UUID
    lot_id: UUID
    reason_code: str = Field(min_length=1, max_length=64)


async def _inventory_locked_lot(principal: Principal, uow: Uow, *, item_id: UUID, lot_id: UUID):
    params = {"tenant": principal.claims.tenant_id, "item": item_id, "lot": lot_id}
    # Rank 8: item first, lot second.
    item = (await uow.session.execute(text("""
        SELECT quantity_scale, is_active FROM inventory_items
        WHERE tenant_id=:tenant AND id=:item FOR UPDATE
    """), params)).mappings().one_or_none()
    if item is None:
        raise NotFound("Inventory item not found", code="inventory_item_not_found")
    lot = (await uow.session.execute(text("""
        SELECT lot_status, source_lot_id,
               (expires_on IS NOT NULL AND expires_on < (transaction_timestamp() AT TIME ZONE 'Asia/Tehran')::date) AS expired
        FROM inventory_lots WHERE tenant_id=:tenant AND item_id=:item AND id=:lot FOR UPDATE
    """), params)).mappings().one_or_none()
    if lot is None:
        raise NotFound("Inventory lot not found", code="inventory_lot_not_found")
    if not item["is_active"]:
        raise Conflict("Inventory item is inactive", code="inventory_item_inactive")
    return item, lot, params


async def _inventory_mutation(principal: Principal, uow: Uow, body, key, *, scope: str, action):
    if not body.reason_code.strip():
        raise ValidationFailed("Inventory reason required", code="inventory_reason_required")
    return await _inventory_command(principal, uow, key, scope=scope,
                                    payload=body.model_dump(mode="json"), action=action)


@router.post("/inventory/write-off")
async def inventory_write_off(principal: Principal, uow: Uow, body: InventoryWriteOffIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    async def action():
        item, lot, params = await _inventory_locked_lot(principal, uow, item_id=body.item_id, lot_id=body.lot_id)
        if lot["lot_status"] != "AVAILABLE":
            raise Conflict("Lot is not available", code="inventory_lot_unavailable")
        balance = (await uow.session.execute(text("""
            SELECT COALESCE(SUM(quantity_delta),0) FROM stock_movements
            WHERE tenant_id=:tenant AND item_id=:item AND lot_id=:lot
        """), params)).scalar_one()
        if body.quantity > balance:
            raise Conflict("Insufficient stock for write-off", code="inventory_insufficient_stock")
        now, movement_id = datetime.now(timezone.utc), new_uuid7()
        await uow.session.execute(text("""
            INSERT INTO stock_movements (
              id, tenant_id, item_id, lot_id, movement_kind, quantity_delta, quantity_scale,
              reason_code, operator_user_id, actor_type, actor_id, correlation_id,
              occurred_at_utc, created_at_utc
            ) VALUES (:id,:tenant,:item,:lot,'WRITE_OFF',:qty,:scale,:reason,
                      :user,'STAFF_USER',:user,:corr,:now,:now)
        """), {**params, "id": movement_id, "qty": -body.quantity, "scale": item["quantity_scale"],
                 "reason": body.reason_code.strip(), "user": principal.account.id, "corr": new_uuid7(), "now": now})
        return {"id": str(movement_id), "movement_kind": "WRITE_OFF"}
    return await _inventory_mutation(principal, uow, body, idempotency_key, scope="inventory.write_off", action=action)


@router.post("/inventory/return")
async def inventory_return(principal: Principal, uow: Uow, body: InventoryReturnIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    async def action():
        item, lot, params = await _inventory_locked_lot(principal, uow, item_id=body.item_id, lot_id=body.lot_id)
        original = (await uow.session.execute(text("""
            SELECT movement_kind, lot_id, quantity_delta FROM stock_movements
            WHERE tenant_id=:tenant AND item_id=:item AND id=:original
        """), {**params, "original": body.original_movement_id})).mappings().one_or_none()
        if original is None:
            raise NotFound("Original stock movement not found", code="inventory_origin_not_found")
        if original["movement_kind"] not in {"SALE", "SERVICE_CONSUMPTION"}:
            raise Conflict("Original movement is not returnable", code="inventory_origin_not_returnable")
        if body.disposition == "REUSABLE":
            if original["lot_id"] != body.lot_id or lot["lot_status"] != "AVAILABLE" or lot["expired"]:
                raise Conflict("Return requires the original usable lot", code="inventory_lot_unavailable")
        elif body.disposition == "WRITE_OFF":
            if original["lot_id"] != body.lot_id:
                raise Conflict("Write-off requires the original lot", code="inventory_lot_unavailable")
        elif body.lot_id == original["lot_id"]:
            quarantine = (await uow.session.execute(text("""
                SELECT id FROM inventory_lots
                WHERE tenant_id=:tenant AND item_id=:item AND source_lot_id=:lot AND lot_status='QUARANTINE'
                ORDER BY received_at_utc, id LIMIT 1 FOR UPDATE
            """), params)).scalar_one_or_none()
            if quarantine is None:
                quarantine = new_uuid7()
                await uow.session.execute(text("""
                    INSERT INTO inventory_lots (
                        id,tenant_id,item_id,lot_code,is_lot_tracked,requires_expiry,expires_on,
                        lot_status,source_lot_id,received_at_utc,created_at_utc,updated_at_utc,aggregate_version
                    ) SELECT :id,tenant_id,item_id,:code,is_lot_tracked,requires_expiry,expires_on,
                             'QUARANTINE',id,:now,:now,:now,1
                    FROM inventory_lots WHERE tenant_id=:tenant AND item_id=:item AND id=:lot
                """), {**params, "id": quarantine, "code": f"Q-{quarantine}", "now": datetime.now(timezone.utc)})
            params["lot"] = quarantine
        elif lot["lot_status"] != "QUARANTINE" or lot["source_lot_id"] != original["lot_id"]:
            raise Conflict("Return requires a linked quarantine lot", code="inventory_lot_unavailable")
        returned = (await uow.session.execute(text("""
            SELECT COALESCE(SUM(quantity_delta),0) FROM stock_movements
            WHERE tenant_id=:tenant AND item_id=:item AND movement_kind='RETURN'
              AND original_movement_id=:original
        """), {**params, "original": body.original_movement_id})).scalar_one()
        if body.quantity > -original["quantity_delta"] - returned:
            raise Conflict("Return exceeds unreturned quantity", code="inventory_return_exceeds_origin")
        now, movement_id, correlation = datetime.now(timezone.utc), new_uuid7(), new_uuid7()
        await uow.session.execute(text("""
            INSERT INTO stock_movements (
              id, tenant_id, item_id, lot_id, movement_kind, quantity_delta, quantity_scale,
              original_movement_id, return_disposition, reason_code, operator_user_id,
              actor_type, actor_id, correlation_id, occurred_at_utc, created_at_utc
            ) VALUES (:id,:tenant,:item,:lot,'RETURN',:qty,:scale,:orig,:disp,:reason,
                      :user,'STAFF_USER',:user,:corr,:now,:now)
        """), {**params, "id": movement_id, "qty": body.quantity, "scale": item["quantity_scale"],
                 "orig": body.original_movement_id, "disp": body.disposition,
                 "reason": body.reason_code.strip(), "user": principal.account.id, "corr": correlation, "now": now})
        if body.disposition == "WRITE_OFF":
            await uow.session.execute(text("""
                INSERT INTO stock_movements (
                    id,tenant_id,item_id,lot_id,movement_kind,quantity_delta,quantity_scale,
                    original_movement_id,reason_code,operator_user_id,actor_type,actor_id,
                    correlation_id,occurred_at_utc,created_at_utc
                ) VALUES (:id,:tenant,:item,:lot,'WRITE_OFF',:quantity,:scale,:original,:reason,
                          :user,'STAFF_USER',:user,:correlation,:now,:now)
            """), {**params, "id": new_uuid7(), "quantity": -body.quantity, "scale": item["quantity_scale"],
                   "original": movement_id, "reason": body.reason_code.strip(), "user": principal.account.id,
                   "correlation": correlation, "now": now})
        await _audit_inventory(principal, uow, "inventory.stock_returned", body.item_id,
                               {"movement_id": str(movement_id), "disposition": body.disposition})
        return {"id": str(movement_id), "movement_kind": "RETURN"}
    return await _inventory_mutation(principal, uow, body, idempotency_key, scope="inventory.return", action=action)


@router.post("/inventory/quarantine")
async def inventory_quarantine(principal: Principal, uow: Uow, body: InventoryQuarantineIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    async def action():
        _, lot, params = await _inventory_locked_lot(principal, uow, item_id=body.item_id, lot_id=body.lot_id)
        if lot["lot_status"] != "AVAILABLE":
            raise Conflict("Lot is not available", code="inventory_lot_unavailable")
        now, event_id = datetime.now(timezone.utc), new_uuid7()
        await uow.session.execute(text("""
            INSERT INTO inventory_lot_state_events (
              id, tenant_id, item_id, lot_id, old_status, new_status, reason_code,
              operator_user_id, occurred_at_utc, created_at_utc
            ) VALUES (:id,:tenant,:item,:lot,'AVAILABLE','QUARANTINE',:reason,:user,:now,:now)
        """), {**params, "id": event_id, "reason": body.reason_code.strip(), "user": principal.account.id, "now": now})
        await uow.session.execute(text("""
            UPDATE inventory_lots SET lot_status='QUARANTINE', aggregate_version=aggregate_version+1, updated_at_utc=:now
            WHERE tenant_id=:tenant AND id=:lot AND item_id=:item AND lot_status='AVAILABLE'
        """), {**params, "now": now})
        return {"id": str(event_id), "lot_status": "QUARANTINE"}
    return await _inventory_mutation(principal, uow, body, idempotency_key, scope="inventory.quarantine", action=action)


class InventoryInspectionIn(InventoryQuarantineIn):
    disposition: Literal["RELEASE", "DISCARD"]


@router.post("/inventory/inspect")
async def inspect_inventory_lot(
    principal: Principal, uow: Uow, body: InventoryInspectionIn,
    idempotency_key: InventoryIdempotencyHeader = None,
) -> dict:
    async def action():
        item, lot, params = await _inventory_locked_lot(
            principal, uow, item_id=body.item_id, lot_id=body.lot_id)
        if lot["lot_status"] != "QUARANTINE":
            raise Conflict("Lot is not quarantined", code="inventory_lot_unavailable")
        balance = await uow.session.scalar(text("""
            SELECT COALESCE(SUM(quantity_delta),0) FROM stock_movements
            WHERE tenant_id=:tenant AND item_id=:item AND lot_id=:lot
        """), params)
        if not balance:
            raise Conflict("No stock remains for inspection", code="inventory_insufficient_stock")
        if body.disposition == "RELEASE" and lot["expired"]:
            raise Conflict("Expired stock cannot be released", code="inventory_expiry_invalid")
        action_id = new_uuid7()
        values = {**params, "user": principal.account.id, "reason": body.reason_code.strip(),
                  "corr": action_id, "scale": item["quantity_scale"]}
        if body.disposition == "RELEASE" and lot["source_lot_id"] is None:
            await uow.session.execute(text("""
                INSERT INTO inventory_lot_state_events (
                  id, tenant_id, item_id, lot_id, old_status, new_status, reason_code,
                  operator_user_id, occurred_at_utc, created_at_utc
                ) VALUES (:corr,:tenant,:item,:lot,'QUARANTINE','AVAILABLE',:reason,:user,now(),now())
            """), values)
            await uow.session.execute(text("""
                UPDATE inventory_lots SET lot_status='AVAILABLE', aggregate_version=aggregate_version+1,
                    updated_at_utc=now() WHERE tenant_id=:tenant AND id=:lot
            """), params)
        else:
            movements = [(body.lot_id, "WRITE_OFF", -int(balance), None)]
            if body.disposition == "RELEASE":
                parent = lot["source_lot_id"]
                _, source, _ = await _inventory_locked_lot(
                    principal, uow, item_id=body.item_id, lot_id=parent)
                if source["lot_status"] != "AVAILABLE" or source["expired"]:
                    raise Conflict("Original lot is unavailable", code="inventory_lot_unavailable")
                movements = [(body.lot_id, "TRANSFER_OUT", -int(balance), action_id),
                             (parent, "TRANSFER_IN", int(balance), action_id)]
            await uow.session.execute(text("""
                INSERT INTO stock_movements (
                  id,tenant_id,item_id,lot_id,movement_kind,quantity_delta,quantity_scale,
                  reason_code,operator_user_id,actor_type,actor_id,correlation_id,
                  transfer_operation_id,occurred_at_utc,created_at_utc
                ) VALUES (:id,:tenant,:item,:lot,:kind,:qty,:scale,:reason,
                  :user,'STAFF_USER',:user,:corr,:transfer,now(),now())
            """), [{**values, "id": new_uuid7(), "lot": lid, "kind": kind, "qty": qty,
                    "transfer": transfer} for lid,kind,qty,transfer in movements])
        await _audit_inventory(principal, uow, "inventory.lot_inspected", body.item_id,
            {"lot_id": str(body.lot_id), "disposition": body.disposition,
             "quantity_scaled": str(balance), "reason": values["reason"]})
        return {"id": str(action_id), "disposition": body.disposition}
    return await _inventory_mutation(principal, uow, body, idempotency_key,
        scope="inventory.inspect", action=action)


@router.get("/inventory/items/{item_id}/movements")
async def inventory_movements(
    principal: Principal, uow: Uow, item_id: UUID,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    await _inventory_access(principal, uow)
    if not await _ops_table(uow, "stock_movements"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    rows = (await uow.session.execute(text("""
        SELECT m.id, l.lot_code, m.movement_kind, m.quantity_delta::text AS quantity_delta,
               m.quantity_scale, m.reason_code, m.occurred_at_utc
        FROM stock_movements m JOIN inventory_lots l ON l.tenant_id=m.tenant_id AND l.id=m.lot_id
        WHERE m.tenant_id=:tenant AND m.item_id=:item
        ORDER BY m.occurred_at_utc DESC, m.id DESC LIMIT 26 OFFSET :offset
    """), {"tenant": principal.claims.tenant_id, "item": item_id, "offset": offset})).mappings().all()
    return {"items": [dict(row) for row in rows[:25]], "has_more": len(rows) > 25}


@router.get("/inventory/lots")
async def list_lots(
    principal: Principal,
    uow: Uow,
    item_id: Annotated[UUID | None, Query()] = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    status: Literal["AVAILABLE", "QUARANTINE", "EXPIRED", "RECALLED"] | None = None,
    limit: Annotated[int | None, Query(ge=1, le=100)] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    expiry_alert: Literal["soon", "expired"] | None = None,
    expiry_days: Annotated[int, Query(ge=1, le=90)] = 30,
) -> dict:
    await _inventory_access(principal, uow)
    if not await _ops_table(uow, "inventory_lots"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    clauses = ["l.tenant_id = :tenant_id"]
    params: dict[str, Any] = {"tenant_id": principal.claims.tenant_id, "expiry_days": expiry_days}
    if item_id:
        clauses.append("l.item_id = :item_id")
        params["item_id"] = item_id
    today = "(transaction_timestamp() AT TIME ZONE 'Asia/Tehran')::date"
    expired = f"(l.lot_status='EXPIRED' OR l.expires_on < {today})"
    soon = f"""(l.lot_status='AVAILABLE' AND l.expires_on >= {today}
        AND l.expires_on <= {today} + CAST(:expiry_days AS integer))"""
    effective_status = f"""CASE WHEN l.lot_status='AVAILABLE' AND l.expires_on < {today}
        THEN 'EXPIRED' ELSE l.lot_status END"""
    on_hand = """COALESCE((
        SELECT SUM(m.quantity_delta) FROM stock_movements m
        WHERE m.tenant_id=l.tenant_id AND m.lot_id=l.id
    ), 0)"""
    if status:
        clauses.append(f"({effective_status})=:status")
        params["status"] = status
    if q and q.strip():
        clauses.append("""(
            strpos(lower(i.item_name), lower(:query)) > 0
            OR strpos(lower(i.item_code), lower(:query)) > 0
            OR strpos(lower(l.lot_code), lower(:query)) > 0
        )""")
        params["query"] = q.strip()
    if expiry_alert:
        clauses.append("i.is_active")
        clauses.append(soon if expiry_alert == "soon" else expired)
        clauses.append(f"{on_hand} > 0")
    where = " AND ".join(clauses)
    joins = """FROM inventory_lots l JOIN inventory_items i
        ON i.tenant_id=l.tenant_id AND i.id=l.item_id"""
    total = await uow.session.execute(text(f"SELECT COUNT(*) {joins} WHERE {where}"), params)
    totals = (await uow.session.execute(text(f"""
        SELECT ({effective_status}) AS status, COUNT(*) AS count
        FROM inventory_lots l WHERE l.tenant_id=:tenant_id GROUP BY 1
    """), {"tenant_id": principal.claims.tenant_id})).mappings().all()
    alerts = (await uow.session.execute(text(f"""
        SELECT COUNT(*) FILTER (WHERE {soon}) AS soon,
               COUNT(*) FILTER (WHERE {expired}) AS expired
        {joins}
        WHERE l.tenant_id=:tenant_id AND i.is_active AND ({soon} OR {expired})
          AND {on_hand} > 0
    """), params)).mappings().one()
    params.update({"limit": limit, "offset": offset})
    result = await uow.session.execute(
        text(
            f"""
            SELECT l.id, l.item_id, l.lot_code, l.lot_status, l.expires_on,
                   i.item_code, i.item_name, i.unit_code, i.quantity_scale, i.is_active,
                   (l.expires_on < {today}) AS expired_by_date,
                   {on_hand} AS on_hand,
                   origin.id AS return_origin_id, origin.remaining AS returnable_quantity
            {joins}
            LEFT JOIN LATERAL (
                SELECT m.id, -m.quantity_delta - COALESCE((
                    SELECT SUM(r.quantity_delta) FROM stock_movements r
                    WHERE r.tenant_id=m.tenant_id AND r.item_id=m.item_id
                      AND r.original_movement_id=m.id AND r.movement_kind='RETURN'
                ),0) AS remaining
                FROM stock_movements m
                WHERE m.tenant_id=l.tenant_id AND m.item_id=l.item_id AND m.lot_id=l.id
                  AND m.movement_kind IN ('SALE','SERVICE_CONSUMPTION')
                  AND -m.quantity_delta > COALESCE((
                    SELECT SUM(r.quantity_delta) FROM stock_movements r
                    WHERE r.tenant_id=m.tenant_id AND r.item_id=m.item_id
                      AND r.original_movement_id=m.id AND r.movement_kind='RETURN'
                  ),0)
                ORDER BY m.occurred_at_utc DESC, m.id DESC LIMIT 1
            ) origin ON i.is_active
            WHERE {where}
            ORDER BY l.expires_on NULLS LAST, l.received_at_utc, l.id
            LIMIT :limit OFFSET :offset
            """
        ),
        params,
    )
    return {
        "total": total.scalar_one(),
        "totals_by_status": {row["status"]: row["count"] for row in totals},
        "expiry_alerts": dict(alerts),
        "items": [
            {
                "id": str(r["id"]),
                "item_id": str(r["item_id"]),
                "item_code": r["item_code"],
                "item_name": r["item_name"],
                "lot_code": r["lot_code"],
                "lot_status": r["lot_status"],
                "expires_on": r["expires_on"].isoformat() if r["expires_on"] else None,
                "quantity_on_hand": int(r["on_hand"]),
                "quantity_on_hand_scaled": str(int(r["on_hand"])),
                "unit_code": r["unit_code"],
                "quantity_scale": r["quantity_scale"],
                "is_active": r["is_active"],
                "expired_by_date": bool(r["expired_by_date"]),
                "return_origin_id": str(r["return_origin_id"]) if r["return_origin_id"] else None,
                "returnable_quantity_scaled": str(int(r["returnable_quantity"] or 0)),
                "last_write_off_movement_id": None,  # legacy key; write-off cannot be returned
            }
            for r in result.mappings().all()
        ]
    }


@router.get("/billable-items")
async def list_billable_items(principal: Principal, uow: Uow) -> dict:
    granted = await load_granted(principal, uow)
    if perm.FINANCE_INVOICE_VIEW not in granted and perm.INVENTORY_VIEW not in granted:
        require(granted, perm.FINANCE_INVOICE_VIEW)
    if not await _ops_table(uow, "billable_items"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    result = await uow.session.execute(
        text(
            """
            SELECT id, item_code, item_name, unit_code, default_price_irr, is_active
            FROM billable_items
            WHERE tenant_id = :tenant_id
            ORDER BY item_code
            """
        ),
        {"tenant_id": principal.claims.tenant_id},
    )
    return {
        "items": [
            {
                "id": str(r["id"]),
                "item_code": r["item_code"],
                "item_name": r["item_name"],
                "unit_code": r["unit_code"],
                "default_price_irr": r["default_price_irr"],
                "is_active": r["is_active"],
            }
            for r in result.mappings().all()
        ]
    }
