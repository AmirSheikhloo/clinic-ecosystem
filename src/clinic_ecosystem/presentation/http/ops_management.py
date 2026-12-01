"""Supporting ops management: departments, eligibility, online closures, inventory view."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from clinic_ecosystem.application.shared.errors import Conflict, Forbidden, NotFound, ValidationFailed
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.presentation.http.scope_access import load_scopes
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
    return {
        "items": [
            {
                "id": str(r["id"]),
                "department_code": r["department_code"],
                "department_name": r["department_name"],
                "is_active": r["is_active"],
                "aggregate_version": r["aggregate_version"],
            }
            for r in result.mappings().all()
        ]
    }


@router.post("/departments")
async def create_department(principal: Principal, uow: Uow, body: DepartmentIn) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.DEPARTMENTS_MANAGE)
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


@router.get("/eligibility")
async def list_eligibility(
    principal: Principal,
    uow: Uow,
    service_id: Annotated[UUID | None, Query()] = None,
) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.ELIGIBILITY_MANAGE)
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
        for r in result.mappings().all()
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
        for r in mappings.mappings().all()
    ]
    return {"items": items, "available_mappings": available_mappings}


@router.post("/eligibility")
async def upsert_eligibility(principal: Principal, uow: Uow, body: EligibilityIn) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.ELIGIBILITY_MANAGE)
    if not await _ops_table(uow, "staff_service_links"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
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


class InventoryWriteOffIn(BaseModel):
    item_id: UUID
    lot_id: UUID
    quantity: int = Field(ge=1, le=9007199254740991, strict=True)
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
    await _inventory_access(principal, uow, write=True)
    if not await _ops_table(uow, "stock_movements"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    if not body.reason_code.strip():
        raise ValidationFailed("Inventory reason required", code="inventory_reason_required")
    try:
        if key is None:
            result = await action()
            await uow.commit()
            return result
        result, replayed = await run_idempotent(
            uow, tenant_id=principal.claims.tenant_id, principal_id=principal.claims.principal_id,
            scope=scope, key=validate_key(key), request_payload=body.model_dump(mode="json"), action=action,
        )
        return {**result, "replayed": replayed}
    except IntegrityError as exc:
        await uow.rollback()
        raise Conflict("Inventory ledger rejected the operation", code="inventory_operation_rejected") from exc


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
        if body.disposition == "WRITE_OFF":
            raise Conflict("Paired return write-off is not implemented", code="inventory_disposition_unavailable")
        if body.disposition == "REUSABLE":
            if original["lot_id"] != body.lot_id or lot["lot_status"] != "AVAILABLE" or lot["expired"]:
                raise Conflict("Return requires the original usable lot", code="inventory_lot_unavailable")
        elif lot["lot_status"] != "QUARANTINE" or lot["source_lot_id"] != original["lot_id"]:
            raise Conflict("Return requires a linked quarantine lot", code="inventory_lot_unavailable")
        returned = (await uow.session.execute(text("""
            SELECT COALESCE(SUM(quantity_delta),0) FROM stock_movements
            WHERE tenant_id=:tenant AND item_id=:item AND movement_kind='RETURN'
              AND original_movement_id=:original
        """), {**params, "original": body.original_movement_id})).scalar_one()
        if body.quantity > -original["quantity_delta"] - returned:
            raise Conflict("Return exceeds unreturned quantity", code="inventory_return_exceeds_origin")
        now, movement_id = datetime.now(timezone.utc), new_uuid7()
        await uow.session.execute(text("""
            INSERT INTO stock_movements (
              id, tenant_id, item_id, lot_id, movement_kind, quantity_delta, quantity_scale,
              original_movement_id, return_disposition, reason_code, operator_user_id,
              actor_type, actor_id, correlation_id, occurred_at_utc, created_at_utc
            ) VALUES (:id,:tenant,:item,:lot,'RETURN',:qty,:scale,:orig,:disp,:reason,
                      :user,'STAFF_USER',:user,:corr,:now,:now)
        """), {**params, "id": movement_id, "qty": body.quantity, "scale": item["quantity_scale"],
                 "orig": body.original_movement_id, "disp": body.disposition,
                 "reason": body.reason_code.strip(), "user": principal.account.id, "corr": new_uuid7(), "now": now})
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


@router.get("/inventory/lots")
async def list_lots(
    principal: Principal,
    uow: Uow,
    item_id: Annotated[UUID | None, Query()] = None,
) -> dict:
    await _inventory_access(principal, uow)
    if not await _ops_table(uow, "inventory_lots"):
        raise Conflict("Ops schema unavailable", code="ops_schema_unavailable")
    clauses = ["l.tenant_id = :tenant_id"]
    params: dict[str, Any] = {"tenant_id": principal.claims.tenant_id}
    if item_id:
        clauses.append("l.item_id = :item_id")
        params["item_id"] = item_id
    where = " AND ".join(clauses)
    result = await uow.session.execute(
        text(
            f"""
            SELECT l.id, l.item_id, l.lot_code, l.lot_status, l.expires_on,
                   i.item_code, i.item_name, i.unit_code, i.quantity_scale, i.is_active,
                   (l.expires_on IS NOT NULL AND l.expires_on < (transaction_timestamp() AT TIME ZONE 'Asia/Tehran')::date) AS expired_by_date,
                   COALESCE((
                     SELECT SUM(m.quantity_delta) FROM stock_movements m
                     WHERE m.tenant_id = l.tenant_id AND m.lot_id = l.id
                   ), 0) AS on_hand,
                   origin.id AS return_origin_id, origin.remaining AS returnable_quantity
            FROM inventory_lots l
            JOIN inventory_items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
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
            ) origin ON l.lot_status='AVAILABLE' AND i.is_active
                AND (l.expires_on IS NULL OR l.expires_on >= (transaction_timestamp() AT TIME ZONE 'Asia/Tehran')::date)
            WHERE {where}
            ORDER BY l.expires_on NULLS LAST, l.received_at_utc, l.id
            """
        ),
        params,
    )
    return {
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
