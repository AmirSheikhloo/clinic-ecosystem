"""Scoped shift opening, cash reconciliation and shift history."""

from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Header
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, NotFound
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.finance_ops import SqlFinanceOps
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.presentation.http.common import load_granted, require
from clinic_ecosystem.presentation.http.finance import Principal, Uow, _require_ops
from clinic_ecosystem.presentation.http.scope_access import (
    deny,
    filter_rows_by_scope,
    load_scopes,
    require_object_scope,
)
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

router = APIRouter(prefix="/api/v1/finance/shifts", tags=["finance"])
RialInput = Annotated[int, Field(ge=0, le=9_007_199_254_740_991, strict=True)]
IdempotencyHeader = Annotated[str | None, Header(alias="Idempotency-Key")]


class OpenShiftIn(BaseModel):
    department_id: UUID | None = None
    label: str = Field(min_length=1, max_length=100, pattern=r"\S")
    opening_cash_irr: RialInput


class CloseShiftIn(BaseModel):
    counted_cash_irr: RialInput


class ShiftReviewIn(BaseModel):
    status: Literal["REVIEWED", "RESOLVED"]
    expected_revision: Literal[0, 1]
    explanation: str = Field(min_length=1, max_length=1000, pattern=r"\S")
    supporting_reference: str | None = Field(default=None, max_length=160)


async def _review_scopes(principal: Principal, uow: Uow):
    governance = await SqlPermissionService(uow.session).governance_roles(
        tenant_id=principal.claims.tenant_id, person_id=principal.account.person_id,
    )
    if not governance.intersection({"CLINIC_OWNER", "CLINIC_MANAGER"}):
        return []
    return await load_scopes(principal, uow, perm.FINANCE_ADJUSTMENT)


async def _shift_scopes(principal: Principal, uow: Uow):
    granted = await load_granted(principal, uow)
    require(granted, perm.CASHIER_SHIFT_MANAGE)
    await _require_ops(SqlFinanceOps(uow.session))
    return await load_scopes(principal, uow, perm.CASHIER_SHIFT_MANAGE)


@router.get("")
async def list_shifts(principal: Principal, uow: Uow) -> dict:
    scopes = await _shift_scopes(principal, uow)
    tenant = principal.claims.tenant_id
    departments = (await uow.session.execute(text("""
        SELECT id, id AS department_id, department_name AS name, is_active
        FROM departments WHERE tenant_id=:tenant ORDER BY department_code
    """), {"tenant": tenant})).mappings().all()
    visible_departments = filter_rows_by_scope(scopes, [dict(row) for row in departments])
    allow_unassigned = bool(filter_rows_by_scope(scopes, [{"department_id": None}]))
    params = {"tenant": tenant, "departments": [row["id"] for row in visible_departments],
              "unassigned": allow_unassigned}
    reviewer_scopes = await _review_scopes(principal, uow)
    shifts = (await uow.session.execute(text("""
        SELECT s.id, s.department_id, d.department_name, s.shift_label,
               s.opened_at_utc, s.closed_at_utc, s.opening_cash_irr::text,
               s.expected_cash_irr::text, s.counted_cash_irr::text, s.variance_irr::text,
               CASE WHEN s.variance_irr<>0 THEN COALESCE(r.review_status,'PENDING') END AS review_status
        FROM cashier_shifts s LEFT JOIN departments d
          ON d.tenant_id=s.tenant_id AND d.id=s.department_id
        LEFT JOIN LATERAL (
          SELECT review_status FROM cashier_shift_reviews
          WHERE tenant_id=s.tenant_id AND shift_id=s.id ORDER BY revision DESC LIMIT 1
        ) r ON s.variance_irr<>0
        WHERE s.tenant_id=:tenant AND
          (s.department_id=ANY(CAST(:departments AS uuid[]))
           OR (:unassigned AND s.department_id IS NULL))
        ORDER BY s.closed_at_utc IS NOT NULL, s.opened_at_utc DESC, s.id DESC
        LIMIT 50
    """), params)).mappings().all()
    unresolved = (await uow.session.execute(text("""
        SELECT count(*) FROM cashier_shifts s
        WHERE s.tenant_id=:tenant AND s.variance_irr<>0
          AND (s.department_id=ANY(CAST(:departments AS uuid[]))
               OR (:unassigned AND s.department_id IS NULL))
          AND NOT EXISTS (
            SELECT 1 FROM cashier_shift_reviews r
            WHERE r.tenant_id=s.tenant_id AND r.shift_id=s.id AND r.revision=2
          )
    """), params)).scalar_one()
    reviewable = {row["id"] for row in filter_rows_by_scope(reviewer_scopes, [dict(row) for row in shifts])}
    return {
        "items": [{**row, "can_review": row["id"] in reviewable} for row in shifts],
        "unresolved_discrepancies": unresolved,
        "departments": [
            {"id": row["id"], "name": row["name"]}
            for row in visible_departments if row["is_active"]
        ],
        "can_open_unassigned": allow_unassigned,
    }


async def _closed_discrepancy(shift_id: UUID, principal: Principal, uow: Uow, scopes, *, lock=False):
    locking = "FOR UPDATE" if lock else ""
    params = {"tenant": principal.claims.tenant_id, "shift": shift_id}
    shift = (await uow.session.execute(text(f"""
        SELECT department_id, variance_irr FROM cashier_shifts
        WHERE tenant_id=:tenant AND id=:shift {locking}
    """), params)).mappings().one_or_none()
    if shift is None:
        raise NotFound("Shift not found", code="cashier_shift_not_found")
    require_object_scope(scopes, department_id=shift["department_id"])
    if not shift["variance_irr"]:
        raise Conflict("The shift has no closed discrepancy", code="cashier_discrepancy_not_found")
    return shift


@router.get("/{shift_id}/reviews")
async def shift_reviews(shift_id: UUID, principal: Principal, uow: Uow) -> dict:
    scopes = await _shift_scopes(principal, uow)
    await _closed_discrepancy(shift_id, principal, uow, scopes)
    rows = (await uow.session.execute(text("""
        SELECT r.revision, r.review_status, r.explanation, r.supporting_reference, r.reviewed_at_utc,
               r.reviewer_user_id, p.first_name, p.last_name
        FROM cashier_shift_reviews r
        JOIN user_accounts a ON a.tenant_id=r.tenant_id AND a.id=r.reviewer_user_id
        JOIN tenant_persons p ON p.tenant_id=a.tenant_id AND p.id=a.person_id
        WHERE r.tenant_id=:tenant AND r.shift_id=:shift ORDER BY r.revision
    """), {"tenant": principal.claims.tenant_id, "shift": shift_id})).mappings().all()
    return {"items": [dict(row) for row in rows]}


@router.post("/{shift_id}/reviews")
async def append_shift_review(
    shift_id: UUID, principal: Principal, uow: Uow, body: ShiftReviewIn,
    idempotency_key: IdempotencyHeader = None,
) -> dict:
    scopes = await _shift_scopes(principal, uow)
    review_scopes = await _review_scopes(principal, uow)
    if not review_scopes:
        deny()
    shift = await _closed_discrepancy(shift_id, principal, uow, scopes)
    require_object_scope(review_scopes, department_id=shift["department_id"])
    tenant = principal.claims.tenant_id
    actor = principal.account.id
    params = {"tenant": tenant, "shift": shift_id}

    async def action() -> dict:
        await _closed_discrepancy(shift_id, principal, uow, scopes, lock=True)
        revision = (await uow.session.execute(text("""
            SELECT COALESCE(max(revision),0) FROM cashier_shift_reviews
            WHERE tenant_id=:tenant AND shift_id=:shift
        """), params)).scalar_one()
        wanted = "REVIEWED" if revision == 0 else "RESOLVED"
        if revision != body.expected_revision or body.status != wanted or revision >= 2:
            raise Conflict("The review state has changed", code="cashier_discrepancy_stale")
        revision += 1
        await uow.session.execute(text("""
            INSERT INTO cashier_shift_reviews (
                tenant_id, shift_id, revision, review_status, reviewer_user_id, reviewed_at_utc,
                explanation, supporting_reference
            ) VALUES (:tenant,:shift,:revision,:status,:actor,:now,:explanation,:reference)
        """), {**params, "revision": revision, "status": body.status, "actor": actor,
               "now": datetime.now(timezone.utc), "explanation": body.explanation.strip(),
               "reference": (body.supporting_reference or "").strip() or None})
        await SqlAuditStore(uow.session).append(
            tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=actor,
            operation="finance.shift_discrepancy_reviewed", target_type="cashier_shift", target_id=shift_id,
            details={"revision": revision, "status": body.status},
        )
        return {"revision": revision, "status": body.status}

    result, replayed = await run_idempotent(
        uow, tenant_id=tenant, principal_id=actor, scope="finance.shift_review",
        key=validate_key(idempotency_key),
        request_payload={"shift_id": str(shift_id), **body.model_dump(mode="json")}, action=action,
    )
    return {**result, "replayed": replayed}


@router.get("/{shift_id}/pos")
async def shift_pos_totals(shift_id: UUID, principal: Principal, uow: Uow) -> dict:
    scopes = await _shift_scopes(principal, uow)
    params = {"tenant": principal.claims.tenant_id, "shift": shift_id}
    shift = (await uow.session.execute(text("""
        SELECT department_id FROM cashier_shifts WHERE tenant_id=:tenant AND id=:shift
    """), params)).mappings().one_or_none()
    if shift is None:
        raise NotFound("Shift not found", code="cashier_shift_not_found")
    require_object_scope(scopes, department_id=shift["department_id"])
    totals = (await uow.session.execute(text("""
        WITH amounts AS (
            SELECT instrument_id, amount_irr, FALSE AS refund FROM payment_receipts
            WHERE tenant_id=:tenant AND shift_id=:shift AND payment_method='POS'
            UNION ALL
            SELECT instrument_id, amount_irr, TRUE AS refund FROM clinic_payment_refunds
            WHERE tenant_id=:tenant AND shift_id=:shift AND refund_method='POS'
        )
        SELECT c.id, c.instrument_label AS label,
               COALESCE(SUM(a.amount_irr) FILTER (WHERE NOT a.refund),0)::text AS received_irr,
               COALESCE(SUM(a.amount_irr) FILTER (WHERE a.refund),0)::text AS refunded_irr
        FROM amounts a JOIN clinic_payment_instruments c ON c.tenant_id=:tenant AND c.id=a.instrument_id
        GROUP BY c.id, c.instrument_label ORDER BY c.instrument_label, c.id
    """), params)).mappings().all()
    return {"items": [dict(row) for row in totals]}


@router.post("")
async def open_shift(
    principal: Principal, uow: Uow, body: OpenShiftIn, idempotency_key: IdempotencyHeader = None,
) -> dict:
    scopes = await _shift_scopes(principal, uow)
    require_object_scope(scopes, department_id=body.department_id)
    tenant = principal.claims.tenant_id
    params = {"tenant": tenant, "department": body.department_id}

    async def action() -> dict:
        if body.department_id is not None:
            department = await uow.session.execute(text("""
                SELECT id FROM departments
                WHERE tenant_id=:tenant AND id=:department AND is_active
            """), params)
            if department.scalar_one_or_none() is None:
                raise NotFound("Active department not found", code="department_not_found")
        await uow.session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"), {
            "key": f"cashier.shift:{tenant}:{body.department_id}",
        })
        if await SqlFinanceOps(uow.session).current_shift(tenant_id=tenant, department_id=body.department_id):
            raise Conflict("An open shift already exists for this department", code="cashier_shift_already_open")
        shift_id = new_uuid7()
        await uow.session.execute(text("""
            INSERT INTO cashier_shifts (
              id, tenant_id, department_id, shift_label, opened_by_user_id, opened_at_utc, opening_cash_irr
            ) VALUES (:id,:tenant,:department,:label,:actor,:now,:opening)
        """), {**params, "id": shift_id, "label": body.label.strip(), "actor": principal.account.id,
               "now": datetime.now(timezone.utc), "opening": body.opening_cash_irr})
        await SqlAuditStore(uow.session).append(
            tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
            operation="finance.shift_opened", target_type="cashier_shift", target_id=shift_id,
            details={"opening_cash_irr": body.opening_cash_irr},
        )
        return {"id": str(shift_id)}

    result, replayed = await run_idempotent(
        uow, tenant_id=tenant, principal_id=principal.claims.principal_id, scope="finance.shift_open",
        key=validate_key(idempotency_key), request_payload=body.model_dump(mode="json"), action=action,
    )
    return {**result, "replayed": replayed}


@router.post("/{shift_id}/close")
async def close_shift(
    shift_id: UUID, principal: Principal, uow: Uow, body: CloseShiftIn,
    idempotency_key: IdempotencyHeader = None,
) -> dict:
    scopes = await _shift_scopes(principal, uow)
    tenant = principal.claims.tenant_id
    params = {"tenant": tenant, "id": shift_id}

    async def action() -> dict:
        shift = (await uow.session.execute(text("""
            SELECT department_id, opening_cash_irr, closed_at_utc
            FROM cashier_shifts WHERE tenant_id=:tenant AND id=:id FOR UPDATE
        """), params)).mappings().one_or_none()
        if shift is None:
            raise NotFound("Shift not found", code="cashier_shift_not_found")
        require_object_scope(scopes, department_id=shift["department_id"])
        if shift["closed_at_utc"] is not None:
            raise Conflict("Shift is already closed", code="cashier_shift_already_closed")

        source, method, _ = await SqlFinanceOps(uow.session).receipt_method_projection()
        expected = (await uow.session.execute(text(f"""
            SELECT :opening + COALESCE((
                SELECT SUM(pr.amount_irr) FROM {source} pr
                WHERE pr.tenant_id=:tenant AND pr.shift_id=:id AND {method}='CASH'
              ),0) - COALESCE((
                SELECT SUM(amount_irr) FROM clinic_payment_refunds
                WHERE tenant_id=:tenant AND shift_id=:id AND refund_method='CASH'
              ),0)
        """), {**params, "opening": shift["opening_cash_irr"]})).scalar_one()
        expected_cash = int(expected)
        variance = body.counted_cash_irr - expected_cash
        await uow.session.execute(text("""
            UPDATE cashier_shifts
            SET closed_by_user_id=:actor, closed_at_utc=:now, expected_cash_irr=:expected,
                counted_cash_irr=:counted, variance_irr=:variance
            WHERE tenant_id=:tenant AND id=:id
        """), {**params, "actor": principal.account.id, "now": datetime.now(timezone.utc),
               "expected": expected_cash, "counted": body.counted_cash_irr, "variance": variance})
        await SqlAuditStore(uow.session).append(
            tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
            operation="finance.shift_closed", target_type="cashier_shift", target_id=shift_id,
            details={"expected_cash_irr": expected_cash, "counted_cash_irr": body.counted_cash_irr,
                     "variance_irr": variance},
        )
        return {"id": str(shift_id), "expected_cash_irr": str(expected_cash),
                "counted_cash_irr": str(body.counted_cash_irr), "variance_irr": str(variance)}

    result, replayed = await run_idempotent(
        uow, tenant_id=tenant, principal_id=principal.claims.principal_id, scope="finance.shift_close",
        key=validate_key(idempotency_key), request_payload={"shift_id": str(shift_id), **body.model_dump()},
        action=action,
    )
    return {**result, "replayed": replayed}
