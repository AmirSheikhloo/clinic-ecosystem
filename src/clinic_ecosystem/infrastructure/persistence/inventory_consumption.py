"""Consume configured service stock in the service-completion transaction."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from clinic_ecosystem.application.shared.errors import Conflict
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7


async def consume_service_stock(
    session: AsyncSession, *, tenant_id: UUID, service_id: UUID, appointment_id: UUID,
    service_record_id: UUID, operator_user_id: UUID, now: datetime,
) -> None:
    params = {"tenant": tenant_id, "service": service_id}
    snapshot = await session.scalar(text("""
        SELECT to_jsonb(a)->\'reception_stock_plan\' FROM appointments a
        WHERE tenant_id=:tenant AND id=:appointment
    """), {"tenant": tenant_id, "appointment": appointment_id})
    if snapshot is not None:
        suggestions = [{"item_id": UUID(row["item_id"]), "quantity": row["quantity"],
                        "bom_version": snapshot["bom_version"], "quantity_scale": row["quantity_scale"]}
                       for row in snapshot["items"]]
    else:
        suggestions = (await session.execute(text("""
        SELECT inventory_item_id AS item_id, default_quantity_scaled AS quantity, bom_version
        FROM service_item_suggestions
        WHERE tenant_id=:tenant AND service_id=:service AND is_active AND inventory_item_id IS NOT NULL
        ORDER BY inventory_item_id
        """), params)).mappings().all()
    if not suggestions:
        return
    if len({row["bom_version"] for row in suggestions}) != 1:
        raise Conflict("Multiple active stock recipes", code="inventory_bom_ambiguous")

    correlation_id = new_uuid7()
    for suggestion in suggestions:
        item_params = {**params, "item": suggestion["item_id"]}
        item = (await session.execute(text("""
            SELECT quantity_scale, is_active FROM inventory_items
            WHERE tenant_id=:tenant AND id=:item FOR UPDATE
        """), item_params)).mappings().one()
        if snapshot is not None and item["quantity_scale"] != suggestion["quantity_scale"]:
            raise Conflict("Stock unit changed", code="inventory_item_scale_changed")
        if not item["is_active"]:
            raise Conflict("Service recipe contains an inactive stock item", code="inventory_item_inactive")

        # The item lock serializes all lot balance changes and state transitions.
        # Read the ledger after taking that lock so a waiter sees committed stock.
        lots = (await session.execute(text("""
            SELECT l.id, balance.quantity
            FROM inventory_lots l CROSS JOIN LATERAL (
                SELECT COALESCE(SUM(m.quantity_delta),0) AS quantity
                FROM stock_movements m
                WHERE m.tenant_id=l.tenant_id AND m.item_id=l.item_id AND m.lot_id=l.id
            ) balance
            WHERE l.tenant_id=:tenant AND l.item_id=:item AND l.lot_status='AVAILABLE'
                AND (l.expires_on IS NULL OR l.expires_on >= (transaction_timestamp() AT TIME ZONE 'Asia/Tehran')::date)
                AND balance.quantity > 0
            ORDER BY l.expires_on NULLS LAST, l.received_at_utc, l.id
            FOR UPDATE OF l
        """), item_params)).mappings().all()
        remaining = suggestion["quantity"]
        if sum(lot["quantity"] for lot in lots) < remaining:
            raise Conflict("Stock is insufficient for this service", code="inventory_insufficient_stock")

        for lot in lots:
            quantity = min(remaining, int(lot["quantity"]))
            await session.execute(text("""
                INSERT INTO stock_movements (
                    id,tenant_id,item_id,lot_id,movement_kind,quantity_delta,quantity_scale,
                    appointment_id,service_record_id,bom_version,reason_code,operator_user_id,
                    actor_type,actor_id,correlation_id,occurred_at_utc,created_at_utc
                ) VALUES (:id,:tenant,:item,:lot,'SERVICE_CONSUMPTION',:quantity,:scale,
                          :appointment,:record,:bom,'SERVICE_COMPLETION',:user,
                          'STAFF_USER',:user,:correlation,:now,:now)
            """), {**item_params, "id": new_uuid7(), "lot": lot["id"], "quantity": -quantity,
                   "scale": item["quantity_scale"], "appointment": appointment_id,
                   "record": service_record_id, "bom": suggestion["bom_version"], "user": operator_user_id,
                   "correlation": correlation_id, "now": now})
            remaining -= quantity
            if remaining == 0:
                break
