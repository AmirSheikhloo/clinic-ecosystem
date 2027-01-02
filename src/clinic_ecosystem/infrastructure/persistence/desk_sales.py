"""Counter sales: each debit references a posted ITEM line, never a service recipe."""

from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, ValidationFailed
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

_ITEMS = """
    SELECT i.id, b.id AS billable_item_id, b.item_name, b.unit_code, b.item_code, b.default_price_irr
    FROM inventory_items i JOIN billable_items b ON b.tenant_id=i.tenant_id AND b.id=i.billable_item_id
    WHERE i.tenant_id=:tenant AND i.is_active AND b.is_active AND i.quantity_scale=0
        AND b.quantity_scale=0 AND b.unit_code=i.unit_code
"""
_LOTS = """
    SELECT l.id, balance.quantity
    FROM inventory_lots l CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(m.quantity_delta),0) AS quantity FROM stock_movements m
        WHERE m.tenant_id=l.tenant_id AND m.item_id=l.item_id AND m.lot_id=l.id
    ) balance
    WHERE l.tenant_id=:tenant AND l.item_id=:item AND l.lot_status='AVAILABLE'
        AND (l.expires_on IS NULL OR l.expires_on >= (transaction_timestamp() AT TIME ZONE 'Asia/Tehran')::date)
        AND balance.quantity>0
    ORDER BY l.expires_on NULLS LAST, l.received_at_utc, l.id
"""


async def sale_catalog(session, tenant):
    sql = f"""
        SELECT item.*, EXISTS (SELECT 1 FROM inventory_lots WHERE tenant_id=:tenant AND item_id=item.id) AS tracked,
        COALESCE((SELECT SUM(quantity) FROM ({_LOTS.replace(":item", "item.id")}) lots),0)::text available
        FROM ({_ITEMS}) item ORDER BY item.item_name,item.id
    """
    return [
        dict(r)
        for r in (await session.execute(text(sql), {"tenant": tenant})).mappings()
    ]


async def sale_lines(session, tenant, products):
    """Price from the locked catalog. Stock is checked after posting within the same UoW."""
    ids = sorted({p.item_id for p in products})
    if len(ids) != len(products):
        raise ValidationFailed("Duplicate product", code="inventory_item_duplicate")
    catalog = {}
    for item in ids:
        row = (
            (
                await session.execute(
                    text(_ITEMS + " AND i.id=:item FOR UPDATE OF i FOR SHARE OF b"),
                    {"tenant": tenant, "item": item},
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            raise Conflict("Sale item unavailable", code="inventory_item_not_found")
        catalog[item] = row
    lines = []
    for product in products:
        row = catalog[product.item_id]
        if product.unit_price_irr != row["default_price_irr"]:
            raise Conflict("Product tariff changed", code="price_mismatch")
        gross = product.unit_price_irr * product.quantity
        if product.discount_amount > gross or gross > 9007199254740991:
            raise ValidationFailed(
                "Invalid product charge", code="discount_exceeds_gross"
            )
        lines.append(
            dict(
                line_kind="ITEM",
                billable_item_id=row["billable_item_id"],
                description=row["item_name"][:200],
                code=row["item_code"][:64],
                unit_price_irr=product.unit_price_irr,
                unit_code=row["unit_code"],
                quantity_scaled=product.quantity,
                discount_amount=product.discount_amount,
            )
        )
    return lines


async def sell_products(session, *, tenant, invoice, actor, products, lines, now):
    for product, line in zip(products, lines, strict=True):
        params = dict(tenant=tenant, item=product.item_id)
        lots = (
            (await session.execute(text(_LOTS + " FOR UPDATE OF l"), params))
            .mappings()
            .all()
        )
        remaining = product.quantity
        for lot in lots:
            debit = min(remaining, int(lot["quantity"]))
            await session.execute(
                text("""
                INSERT INTO stock_movements (id,tenant_id,item_id,lot_id,movement_kind,quantity_delta,
                    quantity_scale,invoice_id,invoice_line_id,reason_code,operator_user_id,actor_type,
                    actor_id,correlation_id,occurred_at_utc,created_at_utc)
                VALUES (:id,:tenant,:item,:lot,'SALE',:delta,0,:invoice,:line,'DESK_SALE',:actor,
                    'STAFF_USER',:actor,:invoice,:now,:now)
            """),
                dict(
                    params,
                    id=new_uuid7(),
                    lot=lot["id"],
                    delta=-debit,
                    invoice=invoice,
                    line=line["id"],
                    actor=actor,
                    now=now,
                ),
            )
            remaining -= debit
            if not remaining:
                break
        if remaining and product.allow_shortfall:
            # Never debit a fictional lot or let an available lot go negative.
            await session.execute(text("""
                INSERT INTO desk_stock_shortfalls
                    (tenant_id, invoice_id, invoice_line_id, item_id, missing_quantity)
                VALUES (:tenant,:invoice,:line,:item,:missing)
            """), dict(params, invoice=invoice, line=line["id"], missing=remaining))
        elif remaining:
            raise Conflict(
                "Insufficient available stock", code="inventory_insufficient_stock"
            )
