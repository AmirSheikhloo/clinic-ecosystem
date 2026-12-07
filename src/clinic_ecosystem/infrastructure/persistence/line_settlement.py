"""Disposable line-level settlement planning and persistence.

An invoice lock serializes mutations. Existing deferred ledger guards remain
authoritative. No receipt or historical allocation is rewritten.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, ValidationFailed
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

CHARGE_REDUCTIONS = {"DISCOUNT", "PACKAGE_CANCELLATION", "PERFORMANCE_CORRECTION"}
STAFF_METHODS = {"CASH", "POS", "MANUAL_CARD_TRANSFER"}


@dataclass(frozen=True)
class ApplyBalance:
    allocation_id: UUID
    receipt_id: UUID
    amount: int
    reversed: int
    refunded: int
    method: str
    actor_type: str
    instrument_id: UUID | None

    @property
    def staff(self) -> bool:
        return self.actor_type == "STAFF_USER" and self.method in STAFF_METHODS

    @property
    def net(self) -> int:
        return self.amount - self.reversed

    @property
    def pending(self) -> int:
        return self.reversed - self.refunded

    def supports(self, method: str | None) -> bool:
        return self.staff and (method != "POS" or (self.method == "POS" and self.instrument_id is not None))


@dataclass(frozen=True)
class AllocationMove:
    allocation: ApplyBalance
    reverse: int
    refund: int


def settlement_state(payable: int, balances: list[ApplyBalance]) -> dict[str, int]:
    if payable < 0 or any(not 0 <= a.refunded <= a.reversed <= a.amount for a in balances):
        raise Conflict("Inconsistent line ledger", code="settlement_ledger_invalid")
    paid = sum(a.net for a in balances)
    if paid > payable:
        raise Conflict("Line allocations exceed obligation", code="settlement_ledger_invalid")
    return {
        "payable_irr": payable,
        "paid_irr": paid,
        "refundable_irr": sum(a.amount - a.refunded for a in balances if a.staff),
        "pending_irr": sum(a.pending for a in balances if a.staff),
    }


def plan_moves(
    *, payable: int, balances: list[ApplyBalance], operation: str,
    amount: int, method: str | None,
) -> tuple[int, list[AllocationMove]]:
    state = settlement_state(payable, balances)
    if amount <= 0 or method not in STAFF_METHODS | {None}:
        raise ValidationFailed("Invalid settlement amount or method", code="settlement_invalid")
    eligible = balances if operation in CHARGE_REDUCTIONS - {"DISCOUNT"} else [a for a in balances if a.supports(method)]
    if operation in CHARGE_REDUCTIONS:
        if amount > payable:
            raise ValidationFailed("Discount exceeds current obligation", code="discount_exceeds_payable")
        new_payable = payable - amount
        remaining = max(0, state["paid_irr"] - new_payable)
        moves = []
        for a in eligible:
            take = min(remaining, a.net)
            if take:
                moves.append(AllocationMove(a, take, take if method else 0))
                remaining -= take
    elif operation == "REFUND":
        if method is None:
            raise ValidationFailed("Refund method required", code="refund_method_required")
        if state['pending_irr'] > 0 and amount > min(state['pending_irr'], sum(a.pending for a in eligible)):
            raise Conflict('Settle pending refund before additional refunds', code='settlement_receipt_limit')
        new_payable = payable
        remaining = amount
        # Consume already reversed, unsettled credit first. Only then reverse
        # additional applied funds.
        pending_taken: dict[UUID, int] = {}
        for a in eligible:
            take = min(remaining, a.pending)
            pending_taken[a.allocation_id] = take
            remaining -= take
        moves = []
        for a in eligible:
            take = min(remaining, a.net)
            pending = pending_taken[a.allocation_id]
            if take or pending:
                moves.append(AllocationMove(a, take, take + pending))
            remaining -= take
    else:
        raise ValidationFailed("Unknown settlement operation", code="settlement_invalid")
    if remaining:
        raise Conflict("Requested amount exceeds supported receipt balance", code="settlement_receipt_limit")
    return new_payable, moves


class SqlLineSettlement:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def execute(
        self, *, tenant_id: UUID, invoice_id: UUID, line_id: UUID,
        user_id: UUID, now: datetime, shift_id: UUID | None, operation: str,
        amount: int, method: str | None, reason_code: str, reason_text: str,
        expected: dict[str, int], confirm_money_out: bool,
        charge_correction_id: UUID | None = None,
    ) -> dict[str, Any]:
        params = {"t": tenant_id, "i": invoice_id, "l": line_id}
        inv = (await self.session.execute(text("""
            SELECT status, department_id FROM invoice_documents
            WHERE tenant_id=:t AND id=:i FOR UPDATE
        """), params)).mappings().one_or_none()
        if inv is None:
            raise NotFound("Invoice not found", code="invoice_not_found")
        if inv["status"] != "POSTED":
            raise Conflict("Settlement requires posted invoice", code="invoice_not_posted")
        line = (await self.session.execute(text("""
            SELECT il.line_status, il.patient_payable_amount + COALESCE((
                SELECT SUM(patient_delta_irr) FROM financial_adjustments
                WHERE tenant_id=il.tenant_id AND invoice_id=il.invoice_id AND invoice_line_id=il.id
            ),0) AS payable
            FROM invoice_lines il WHERE il.tenant_id=:t AND il.invoice_id=:i AND il.id=:l
        """), params)).mappings().one_or_none()
        if line is None or line["line_status"] != "ACTIVE":
            raise NotFound("Active invoice line not found", code="invoice_line_not_found")
        rows = (await self.session.execute(text("""
            SELECT ra.id, ra.receipt_id, ra.amount_irr, pr.payment_method,
                   pr.actor_type, pr.instrument_id,
                   COALESCE((SELECT SUM(amount_irr) FROM receipt_allocations
                      WHERE tenant_id=ra.tenant_id AND reverses_allocation_id=ra.id
                        AND allocation_kind='REVERSE'),0) AS reversed,
                   COALESCE((SELECT SUM(amount_irr) FROM clinic_payment_refunds
                      WHERE tenant_id=ra.tenant_id AND original_allocation_id=ra.id),0) AS refunded
            FROM receipt_allocations ra JOIN payment_receipts pr
              ON pr.tenant_id=ra.tenant_id AND pr.id=ra.receipt_id
            WHERE ra.tenant_id=:t AND ra.invoice_id=:i AND ra.invoice_line_id=:l
              AND ra.allocation_kind='APPLY'
            ORDER BY ra.occurred_at_utc DESC, ra.id DESC
        """), params)).mappings().all()
        balances = [ApplyBalance(r["id"], r["receipt_id"], int(r["amount_irr"]),
                    int(r["reversed"]), int(r["refunded"]), r["payment_method"],
                    r["actor_type"], r["instrument_id"]) for r in rows]
        state = settlement_state(int(line["payable"]), balances)
        if state != expected:
            raise Conflict("Financial amounts changed; reload before confirming", code="settlement_stale")
        payable, moves = plan_moves(payable=state["payable_irr"], balances=balances,
                                    operation=operation, amount=amount, method=method)
        if any(m.refund for m in moves) and not confirm_money_out:
            raise ValidationFailed("Explicit money-out confirmation required", code="money_out_confirmation_required")
        if shift_id is None:
            raise Conflict("Open cashier shift required", code="cashier_shift_required")
        for receipt_id in sorted({m.allocation.receipt_id for m in moves}):
            guard = await self.session.execute(text("""
                SELECT receipt_id FROM ledger_receipt_guards
                WHERE tenant_id=:t AND receipt_id=:r FOR UPDATE
            """), {"t": tenant_id, "r": receipt_id})
            if guard.first() is None:
                raise Conflict("Receipt guard unavailable", code="settlement_ledger_invalid")
        correlation_id = charge_correction_id or new_uuid7()
        adjustment_id = None
        refund_ids: list[str] = []
        common = {**params, "user": user_id, "now": now, "corr": correlation_id,
                  "reason": reason_code, "reason_text": reason_text,
                  "dept": inv["department_id"], "shift": shift_id}
        try:
            if operation in CHARGE_REDUCTIONS:
                adjustment_id = new_uuid7()
                await self.session.execute(text("""
                    INSERT INTO financial_adjustments (
                      id,tenant_id,invoice_id,invoice_line_id,adjustment_kind,
                      patient_delta_irr,reason_code,reason_text,operator_user_id,
                      actor_type,actor_id,department_id,shift_id,correlation_id,
                      occurred_at_utc,created_at_utc
                    ) VALUES (:id,:t,:i,:l,:kind,:delta,:reason,:reason_text,
                      :user,'STAFF_USER',:user,:dept,:shift,:corr,:now,:now)
                """), {**common, "id": adjustment_id, "delta": -amount,
                         "kind": "CHARGE_CANCELLATION" if charge_correction_id else "POST_PAYMENT_DISCOUNT"})
            for move in moves:
                a = move.allocation
                if move.reverse:
                    await self.session.execute(text("""
                        INSERT INTO receipt_allocations (
                          id,tenant_id,receipt_id,invoice_id,invoice_line_id,allocation_kind,
                          reverses_allocation_id,amount_irr,operator_user_id,correlation_id,
                          reason_code,occurred_at_utc,created_at_utc
                        ) VALUES (:id,:t,:r,:i,:l,'REVERSE',:a,:amount,:user,:corr,:reason,:now,:now)
                    """), {**common, "id": new_uuid7(), "r": a.receipt_id, "a": a.allocation_id,
                           "amount": move.reverse, "reason": "POST_PAYMENT_DISCOUNT" if operation == "DISCOUNT" else reason_code})
                if move.refund:
                    refund_id = new_uuid7()
                    # POS is a simulated preview rail, never external proof.
                    evidence = f"pos-refund-evidence-{refund_id}" if method == "POS" else None
                    await self.session.execute(text("""
                        INSERT INTO clinic_payment_refunds (
                          id,tenant_id,refund_number,original_receipt_id,invoice_id,
                          invoice_line_id,original_allocation_id,amount_irr,currency_code,
                          refund_method,instrument_id,verification_evidence_ref,reason_code,reason_text,
                          operator_user_id,actor_type,actor_id,department_id,shift_id,
                          correlation_id,occurred_at_utc,created_at_utc
                        ) VALUES (:id,:t,:number,:r,:i,:l,:a,:amount,'IRR',:method,:instrument,
                          :evidence,:reason,:reason_text,:user,'STAFF_USER',:user,:dept,:shift,:corr,:now,:now)
                    """), {**common, "id": refund_id, "number": f"RF{refund_id.hex[:30]}",
                           "r": a.receipt_id, "a": a.allocation_id, "amount": move.refund,
                           "method": method, "instrument": a.instrument_id if method == "POS" else None,
                           "evidence": evidence})
                    refund_ids.append(str(refund_id))
            await self.session.execute(text("""
                SET CONSTRAINTS financial_adjustments_reconcile_trg,
                receipt_allocations_reconcile_trg, clinic_payment_refunds_reconcile_trg IMMEDIATE
            """))
        except IntegrityError as exc:
            raise Conflict("Settlement rejected by ledger guards", code="settlement_rejected") from exc
        reversed_total = sum(m.reverse for m in moves)
        refunded_total = sum(m.refund for m in moves)
        return {
            "correlation_id": str(correlation_id), "adjustment_id": str(adjustment_id) if adjustment_id else None,
            "refund_ids": refund_ids, "payable_irr": payable,
            "paid_irr": state["paid_irr"] - reversed_total,
            "refunded_irr": refunded_total,
            "pending_irr": state["pending_irr"] + reversed_total - refunded_total,
            "outstanding_irr": payable - state["paid_irr"] + reversed_total,
        }
