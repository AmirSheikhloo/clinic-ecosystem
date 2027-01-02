"""Finance workspace APIs against disposable ACR-D0.11 ledger tables."""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, Query
from pydantic import BaseModel, Field
from sqlalchemy import text as sql_text

from clinic_ecosystem.application.shared.errors import (
    Conflict,
    Forbidden,
    NotFound,
    ValidationFailed,
)
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.finance_credit import (
    apply_existing_credit, invoice_credit_sources, require_credit_source_scope,
)
from clinic_ecosystem.infrastructure.persistence.desk_sales import sale_catalog, sale_lines, sell_products
from clinic_ecosystem.infrastructure.persistence.finance_ops import SqlFinanceOps
from clinic_ecosystem.infrastructure.persistence.line_settlement import SqlLineSettlement
from clinic_ecosystem.infrastructure.persistence.patients import SqlPatientRepository
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService, department_aggregate_scope
from clinic_ecosystem.infrastructure.persistence.services_catalog import (
    SqlServicesCatalogRepository,
)
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.presentation.http.common import load_granted, require
from clinic_ecosystem.presentation.http.dependencies import (
    AuthenticatedPrincipal,
    get_authenticated_principal,
    get_uow,
)
from clinic_ecosystem.presentation.http.scope_access import (
    filter_rows_by_scope,
    load_scopes,
    require_object_scope,
)
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7
from clinic_ecosystem.presentation.http.appointments import GroupScheduleRequest, schedule_group_in_transaction

router = APIRouter(prefix="/api/v1/finance", tags=["finance"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]

FINANCIAL_STATUS_FA: dict[str, str] = {
    "UNPAID": "پرداخت‌نشده",
    "PARTIAL": "پرداخت ناقص",
    "PAID": "پرداخت‌شده",
    "ZERO_PAYABLE": "بدون هزینه",
    "FULL_REFUND": "بازپرداخت کامل",
    "PARTIAL_REFUND": "بازپرداخت جزئی",
    "REFUND_PENDING": "نیازمند بازپرداخت",
    "UNKNOWN": "وضعیت مالی نامشخص",
    "NONE": "وضعیت مالی نامشخص",
}


class DraftLineIn(BaseModel):
    line_kind: Literal["SERVICE", "ITEM"]
    description: str = Field(min_length=1, max_length=200)
    code: str = Field(min_length=1, max_length=64)
    unit_price_irr: int = Field(ge=0)
    quantity_scaled: int = Field(default=1, ge=1)
    quantity_scale: int = Field(default=0, ge=0, le=6)
    unit_code: str = "EA"
    discount_amount: int = Field(default=0, ge=0)
    service_id: UUID | None = None
    billable_item_id: UUID | None = None
    appointment_id: UUID | None = None
    charge_without_service_reason: str | None = Field(default=None, max_length=200)


class DraftInvoiceIn(BaseModel):
    patient_id: UUID
    department_id: UUID | None = None
    reception_group_id: UUID | None = None
    lines: list[DraftLineIn] = Field(min_length=1, max_length=40)


class PostInvoiceIn(BaseModel):
    expected_version: int = Field(ge=1)


class AllocationIn(BaseModel):
    invoice_line_id: UUID
    amount_irr: int = Field(gt=0)


class ReceiptIn(BaseModel):
    invoice_id: UUID
    amount_irr: int = Field(gt=0)
    payment_method: Literal["CASH", "POS", "MANUAL_CARD_TRANSFER"]
    allocations: list[AllocationIn] = Field(min_length=1, max_length=40)
    idempotency_key: str | None = Field(default=None, max_length=64)


class CreditApplicationIn(AllocationIn):
    receipt_id: UUID
    amount_irr: int = Field(gt=0, le=9_223_372_036_854_775_807)


class RefundIn(BaseModel):
    original_receipt_id: UUID
    invoice_id: UUID
    invoice_line_id: UUID
    original_allocation_id: UUID
    amount_irr: int = Field(gt=0)
    refund_method: Literal["CASH", "POS", "MANUAL_CARD_TRANSFER"]
    reason_code: str = Field(min_length=1, max_length=64)
    reason_text: str | None = Field(default=None, max_length=500)
    idempotency_key: str | None = Field(default=None, max_length=64)


class RefundBatchItemIn(AllocationIn):
    original_receipt_id: UUID
    original_allocation_id: UUID
    amount_irr: int = Field(gt=0, le=9_223_372_036_854_775_807)


class RefundBatchIn(BaseModel):
    refund_method: Literal["CASH", "MANUAL_CARD_TRANSFER"]
    reason_code: str = Field(min_length=1,max_length=64)
    reason_text: str | None = Field(default=None,max_length=500)
    items: list[RefundBatchItemIn] = Field(min_length=2,max_length=40)


class LineSettlementStateIn(BaseModel):
    payable_irr: int = Field(ge=0)
    paid_irr: int = Field(ge=0)
    refundable_irr: int = Field(ge=0)
    pending_irr: int = Field(ge=0)


class LineSettlementIn(BaseModel):
    invoice_id: UUID
    invoice_line_id: UUID
    operation: Literal["DISCOUNT", "REFUND"]
    amount_irr: int = Field(gt=0)
    refund_method: Literal["CASH", "POS", "MANUAL_CARD_TRANSFER"] | None = None
    reason_code: str = Field(min_length=1, max_length=64)
    reason_text: str = Field(default="", max_length=500)
    expected: LineSettlementStateIn
    confirm_money_out: bool = False


class ReceiptMethodCorrectionIn(BaseModel):
    payment_method: Literal["CASH", "POS", "MANUAL_CARD_TRANSFER"]
    expected_revision: int = Field(ge=0)
    reason: str = Field(min_length=1, max_length=500)


async def _require_ops(finance: SqlFinanceOps) -> None:
    if not await finance.schema_ready():
        raise Conflict(
            "Ops finance schema is not installed in this database",
            code="ops_schema_unavailable",
        )


@router.get("/invoices")
async def list_invoices(
    principal: Principal,
    uow: Uow,
    patient_id: Annotated[UUID | None, Query()] = None,
    appointment_id: Annotated[UUID | None, Query()] = None,
    status: Annotated[str | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
    reference: Annotated[str | None, Query(max_length=160)] = None,
) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_INVOICE_VIEW)
    scopes = await load_scopes(principal, uow, perm.FINANCE_INVOICE_VIEW)
    if not scopes:
        return {"items": [], "limit": limit, "offset": offset, "total": 0}
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    list_kwargs = dict(
        tenant_id=principal.claims.tenant_id,
        patient_id=patient_id,
        appointment_id=appointment_id,
        status=status,
        reference=reference.strip() if reference else None,
    )
    # Unrestricted ALL scopes: authoritative SQL count + true OFFSET pagination.
    if SqlPermissionService(session=None).is_unrestricted(scopes):  # type: ignore[arg-type]
        total = await finance.count_invoices(**list_kwargs)
        page = [
            dict(r)
            for r in await finance.list_invoices(**list_kwargs, limit=limit, offset=offset)
        ]
    else:
        # Restricted FILTER scopes: fetch bounded window, filter, then slice.
        fetch_limit = min(500, max(limit + offset, limit) * 4)
        rows = await finance.list_invoices(**list_kwargs, limit=fetch_limit, offset=0)
        scoped = filter_rows_by_scope(
            scopes,
            [dict(r) for r in rows],
            department_key="department_id",
            service_key="service_id",
            provider_key="provider_resource_id",
        )
        if reference and reference.strip():
            visibility = SqlPermissionService(uow.session)
            scoped = [
                row for row in scoped
                if all(visibility.allows(
                    scopes, department_id=line.get("department_id") or row.get("department_id"),
                    service_id=line.get("service_id"), provider_resource_id=line.get("provider_resource_id"),
                ) for line in await finance.list_lines(tenant_id=principal.claims.tenant_id, invoice_id=row["id"]))
            ]
        total = len(scoped)
        page = scoped[offset : offset + limit]
    balances = await finance.balances_for_invoices(
        tenant_id=principal.claims.tenant_id,
        invoice_ids=[row["id"] for row in page],
    )
    items = []
    for row in page:
        bal = balances.get(row["id"]) or {
            "patient_payable_total": 0,
            "allocated_total": 0,
            "outstanding": 0,
            "financial_status": "UNPAID",
        }
        items.append(
            {
                "id": str(row["id"]),
                "invoice_number": row["invoice_number"],
                "status": row["status"],
                "patient_id": str(row["beneficiary_patient_id"]),
                "department_id": str(row["department_id"]) if row["department_id"] else None,
                "aggregate_version": row["aggregate_version"],
                "issued_at_utc": row["issued_at_utc"].isoformat() if row["issued_at_utc"] else None,
                "posted_at_utc": row["posted_at_utc"].isoformat() if row["posted_at_utc"] else None,
                **bal,
            }
        )
    return {"items": items, "limit": limit, "offset": offset, "total": total}


@router.get("/invoices/{invoice_id}")
async def get_invoice(
    principal: Principal, uow: Uow, invoice_id: UUID,
    appointment_actions_for: Annotated[UUID | None, Query()] = None,
) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_INVOICE_VIEW)
    scopes = await load_scopes(principal, uow, perm.FINANCE_INVOICE_VIEW)
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    row = await finance.get_invoice(
        tenant_id=principal.claims.tenant_id, invoice_id=invoice_id
    )
    if row is None:
        raise NotFound("Invoice not found", code="invoice_not_found")
    require_object_scope(
        scopes,
        department_id=row.get("department_id"),
        service_id=row.get("service_id"),
        provider_resource_id=row.get("provider_resource_id"),
    )
    lines = await finance.list_lines(
        tenant_id=principal.claims.tenant_id, invoice_id=invoice_id
    )
    # Every line must independently pass scope (OR across lines is not enough to expose extras).
    for ln in lines:
        require_object_scope(
            scopes,
            department_id=ln.get("department_id") or row.get("department_id"),
            service_id=ln.get("service_id"),
            provider_resource_id=ln.get("provider_resource_id"),
        )
    bal = await finance.invoice_balance(
        tenant_id=principal.claims.tenant_id, invoice_id=invoice_id
    )
    from sqlalchemy import text

    receipt_source, method_expr, revision_expr = await finance.receipt_method_projection()
    alloc_rows = await uow.session.execute(
        text(
            f"""
            SELECT ra.id, ra.receipt_id, ra.invoice_line_id, ra.allocation_kind, ra.reason_code,
                   ra.amount_irr, {method_expr} AS payment_method, pr.payment_method AS original_payment_method,
                   {revision_expr} AS method_revision, pr.receipt_number, ra.occurred_at_utc,
                   pr.actor_type,
                   COALESCE((SELECT SUM(rev.amount_irr) FROM receipt_allocations rev
                     WHERE rev.tenant_id=ra.tenant_id AND rev.reverses_allocation_id=ra.id
                     AND rev.allocation_kind='REVERSE'),0) AS reversed_irr,
                   COALESCE((SELECT SUM(r.amount_irr) FROM clinic_payment_refunds r
                     WHERE r.tenant_id=ra.tenant_id AND r.original_allocation_id=ra.id),0) AS refunded_irr,
                   CASE WHEN ra.allocation_kind = 'APPLY' THEN GREATEST(0,
                       ra.amount_irr
                       - COALESCE((SELECT SUM(r.amount_irr) FROM clinic_payment_refunds r
                                   WHERE r.tenant_id = ra.tenant_id AND r.original_allocation_id = ra.id), 0)
                   ) ELSE 0 END AS refundable_irr
            FROM receipt_allocations ra
            JOIN {receipt_source} pr
              ON pr.tenant_id = ra.tenant_id AND pr.id = ra.receipt_id
            WHERE ra.tenant_id = :tenant_id AND ra.invoice_id = :invoice_id
            ORDER BY ra.created_at_utc
            """
        ),
        {"tenant_id": principal.claims.tenant_id, "invoice_id": invoice_id},
    )
    allocations = [
        {
            "id": str(a["id"]),
            "receipt_id": str(a["receipt_id"]),
            "invoice_line_id": str(a["invoice_line_id"]),
            "allocation_kind": a["allocation_kind"],
            "is_patient_credit": a["allocation_kind"] == "APPLY" and a["reason_code"] == "PATIENT_CREDIT",
            "amount_irr": int(a["amount_irr"]),
            "payment_method": a["payment_method"],
            "original_payment_method": a["original_payment_method"],
            "method_revision": int(a["method_revision"]),
            "method_correction_enabled": receipt_source == "public.ops_effective_payment_receipts" and a["original_payment_method"] in {"CASH", "POS", "MANUAL_CARD_TRANSFER"},
            "receipt_number": a["receipt_number"],
            "occurred_at_utc": a["occurred_at_utc"].isoformat(),
            "refundable_irr": int(a["refundable_irr"]) if a["actor_type"] == "STAFF_USER" and a["original_payment_method"] in {"CASH","POS","MANUAL_CARD_TRANSFER"} else 0,
            "reversed_irr": int(a["reversed_irr"]),
            "refunded_irr": int(a["refunded_irr"]),
        }
        for a in alloc_rows.mappings().all()
    ]
    refund_rows = await uow.session.execute(
        text(
            """
            SELECT r.id, r.invoice_line_id, r.refund_number, r.amount_irr,
                   r.refund_method, r.reason_code, r.occurred_at_utc
            FROM clinic_payment_refunds r
            JOIN invoice_lines il
              ON il.tenant_id = r.tenant_id AND il.id = r.invoice_line_id
              AND il.invoice_id = r.invoice_id
            WHERE r.tenant_id = :tenant_id AND r.invoice_id = :invoice_id
            ORDER BY r.occurred_at_utc DESC, r.id DESC
            """
        ),
        {"tenant_id": principal.claims.tenant_id, "invoice_id": invoice_id},
    )
    refunds = [
        {
            "id": str(r["id"]),
            "invoice_line_id": str(r["invoice_line_id"]),
            "refund_number": r["refund_number"],
            "amount_irr": int(r["amount_irr"]),
            "refund_method": r["refund_method"],
            "reason_code": r["reason_code"],
            "occurred_at_utc": r["occurred_at_utc"].isoformat(),
        }
        for r in refund_rows.mappings().all()
    ]
    adj_rows = await uow.session.execute(
        text(
            """
            SELECT invoice_line_id, COALESCE(SUM(patient_delta_irr), 0) AS delta
            FROM financial_adjustments
            WHERE tenant_id = :tenant_id AND invoice_id = :invoice_id
            GROUP BY invoice_line_id
            """
        ),
        {"tenant_id": principal.claims.tenant_id, "invoice_id": invoice_id},
    )
    adj_by_line = {
        row["invoice_line_id"]: int(row["delta"]) for row in adj_rows.mappings().all()
    }
    adjustment_history = (await uow.session.execute(text("""
        SELECT id,invoice_line_id,adjustment_kind,patient_delta_irr,reason_code,occurred_at_utc
        FROM financial_adjustments WHERE tenant_id=:tenant_id AND invoice_id=:invoice_id
        ORDER BY occurred_at_utc DESC,id DESC
    """), {"tenant_id":principal.claims.tenant_id,"invoice_id":invoice_id})).mappings().all()
    historical_evidence = None
    if await uow.session.scalar(sql_text("SELECT to_regclass('public.appointment_charge_evidence') IS NOT NULL")):
        historical_evidence = (await uow.session.execute(sql_text("""
            SELECT e.source_kind,e.source_reference,e.source_sha256,e.agreed_date_tehran,e.agreed_amount_irr,
                   e.reason,e.reviewed_at_utc,concat_ws(' ',p.first_name,p.last_name) AS reviewer
            FROM appointment_charge_evidence e
            JOIN user_accounts u ON u.tenant_id=e.tenant_id AND u.id=e.reviewed_by_user_id
            LEFT JOIN tenant_persons p ON p.tenant_id=u.tenant_id AND p.id=u.person_id
            WHERE e.tenant_id=:tenant AND e.invoice_id=:invoice
        """), {"tenant": principal.claims.tenant_id, "invoice": invoice_id})).mappings().one_or_none()
    appointment_actions = {}
    if appointment_actions_for is not None and row["status"] == "POSTED":
        appointment_lines = [ln for ln in lines
                             if ln["appointment_id"] == appointment_actions_for and ln["line_status"] == "ACTIVE"]
        if appointment_lines:
            receipt_scopes = await load_scopes(principal, uow, perm.FINANCE_RECEIPT_RECORD)
            refund_scopes = await load_scopes(principal, uow, perm.FINANCE_REFUND)
            access = SqlPermissionService(uow.session)
            authorized_refunds = [
                str(ln["id"]) for ln in appointment_lines
                if access.allows(refund_scopes, department_id=ln.get("department_id") or row.get("department_id"),
                                 service_id=ln.get("service_id"), provider_resource_id=ln.get("provider_resource_id"))
            ]
            shift_open = False
            quick_receipt = access.is_unrestricted(receipt_scopes)
            if quick_receipt or authorized_refunds:
                shift_open = bool(await uow.session.scalar(text("""
                    SELECT EXISTS (SELECT 1 FROM cashier_shifts WHERE tenant_id=:tenant
                      AND department_id IS NOT DISTINCT FROM :department AND closed_at_utc IS NULL)
                """), {"tenant": principal.claims.tenant_id, "department": row["department_id"]}))
            card_ready = quick_receipt and shift_open and bool(await uow.session.scalar(text(
                "SELECT to_regclass('public.ops_manual_card_candidate_marker') IS NOT NULL"
            )))
            appointment_actions = {"appointment_actions": {
                "quick_receipt": quick_receipt and shift_open,
                "manual_card_receipt": card_ready,
                "refund_line_ids": authorized_refunds if shift_open and await finance.receipt_correction_ready() else [],
                "shift_closed": (quick_receipt or bool(authorized_refunds)) and not shift_open,
            }}
    return {
        "id": str(row["id"]),
        "invoice_number": row["invoice_number"],
        "status": row["status"],
        "patient_id": str(row["beneficiary_patient_id"]),
        "department_id": str(row["department_id"]) if row["department_id"] else None,
        "reception_group_id": str(row["reception_group_id"])
        if row["reception_group_id"]
        else None,
        "aggregate_version": row["aggregate_version"],
        "lines": [
            {
                "id": str(ln["id"]),
                "line_no": ln["line_no"],
                "line_status": ln["line_status"],
                "line_kind": ln["line_kind"],
                "description": ln["description_snapshot"],
                "code": ln["code_snapshot"],
                "unit_price_irr": ln["unit_price_irr"],
                "gross_service_amount": ln["gross_service_amount"],
                "discount_amount": ln["discount_amount"],
                "patient_payable_amount": ln["patient_payable_amount"],
                "adjustment_delta_irr": adj_by_line.get(ln["id"], 0),
                "service_id": str(ln["service_id"]) if ln["service_id"] else None,
                "appointment_id": str(ln["appointment_id"]) if ln["appointment_id"] else None,
            }
            for ln in lines
        ],
        "allocations": allocations,
        "refunds": refunds,
        **({"historical_evidence": dict(historical_evidence)} if historical_evidence else {}),
        "adjustments": [{"id":str(a["id"]),"invoice_line_id":str(a["invoice_line_id"]),
            "adjustment_kind":a["adjustment_kind"],"patient_delta_irr":int(a["patient_delta_irr"]),
            "reason_code":a["reason_code"],"occurred_at_utc":a["occurred_at_utc"].isoformat()} for a in adjustment_history],
        **appointment_actions,
        **bal,
    }


def _gregorian_to_jalali(gy: int, gm: int, gd: int) -> tuple[int, int, int]:
    """Compact civil Jalali conversion for receipt labels (presentation only)."""
    g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
    gy2 = gy + 1 if gm > 2 else gy
    days = (
        355666
        + (365 * gy)
        + ((gy2 + 3) // 4)
        - ((gy2 + 99) // 100)
        + ((gy2 + 399) // 400)
        + gd
        + g_d_m[gm - 1]
    )
    jy = -1595 + 33 * (days // 12053)
    days %= 12053
    jy += 4 * (days // 1461)
    days %= 1461
    if days > 365:
        jy += (days - 1) // 365
        days = (days - 1) % 365
    if days < 186:
        jm = 1 + days // 31
        jd = 1 + (days % 31)
    else:
        jm = 7 + (days - 186) // 30
        jd = 1 + ((days - 186) % 30)
    return jy, jm, jd


def _jalali_label_from_civil_date(value: date) -> str:
    jy, jm, jd = _gregorian_to_jalali(value.year, value.month, value.day)
    return f"{jy:04d}/{jm:02d}/{jd:02d}"


def _jalali_label_from_utc(dt: datetime | None) -> str:
    from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo

    if dt is None:
        return "—"
    return _jalali_label_from_civil_date(dt.astimezone(require_tehran_zoneinfo()).date())


@router.get("/invoices/{invoice_id}/print-snapshot")
async def invoice_print_snapshot(
    principal: Principal, uow: Uow, invoice_id: UUID
) -> dict:
    """Immutable authorized thermal receipt fields from posted invoice snapshots."""
    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_INVOICE_VIEW)
    scopes = await load_scopes(principal, uow, perm.FINANCE_INVOICE_VIEW)
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    row = await finance.get_invoice(
        tenant_id=principal.claims.tenant_id, invoice_id=invoice_id
    )
    if row is None:
        raise NotFound("Invoice not found", code="invoice_not_found")
    require_object_scope(
        scopes,
        department_id=row.get("department_id"),
        service_id=row.get("service_id"),
        provider_resource_id=row.get("provider_resource_id"),
    )
    if row["status"] not in {"POSTED", "VOIDED"}:
        raise Conflict(
            "Print snapshot requires a posted (or voided historical) invoice",
            code="invoice_not_posted",
        )
    lines = await finance.list_lines(
        tenant_id=principal.claims.tenant_id, invoice_id=invoice_id
    )
    for ln in lines:
        require_object_scope(
            scopes,
            department_id=ln.get("department_id") or row.get("department_id"),
            service_id=ln.get("service_id"),
            provider_resource_id=ln.get("provider_resource_id"),
        )
    from sqlalchemy import text as sa_text

    adj_rows = await uow.session.execute(
        sa_text(
            """
            SELECT invoice_line_id, COALESCE(SUM(patient_delta_irr), 0) AS delta
            FROM financial_adjustments
            WHERE tenant_id = :tenant_id AND invoice_id = :invoice_id
            GROUP BY invoice_line_id
            """
        ),
        {"tenant_id": principal.claims.tenant_id, "invoice_id": invoice_id},
    )
    adj_by_line = {
        row_adj["invoice_line_id"]: int(row_adj["delta"])
        for row_adj in adj_rows.mappings().all()
    }
    bal = await finance.invoice_balance(
        tenant_id=principal.claims.tenant_id, invoice_id=invoice_id
    )
    from clinic_ecosystem.infrastructure.persistence.patient_display import (
        SqlPatientDisplayDirectory,
    )

    names = await SqlPatientDisplayDirectory(uow.session).display_safe_names(
        tenant_id=principal.claims.tenant_id,
        patient_ids=[row["beneficiary_patient_id"]],
    )
    patient_display = names.get(row["beneficiary_patient_id"]) or "بیمار"
    # Privacy: never include national ID, phone, bank, or clinical notes.
    discount_irr = sum(int(ln["discount_amount"] or 0) for ln in lines if ln.get("line_status", "ACTIVE") == "ACTIVE")
    paid_irr = int(bal.get("allocated_total") or 0)
    from sqlalchemy import text

    printable_note = None
    if await uow.session.scalar(text("""
        SELECT EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public'
            AND table_name='appointment_operational_notes' AND column_name='receipt_invoice_id')
            AND to_regclass('public.appointment_note_revisions') IS NOT NULL
    """)):
        printable_note = await uow.session.scalar(text("""
            SELECT n.body FROM appointment_operational_notes n
            JOIN invoice_lines l ON l.tenant_id=n.tenant_id AND l.appointment_id=n.appointment_id
              AND l.invoice_id=n.receipt_invoice_id AND l.line_status='ACTIVE'
            WHERE n.tenant_id=:t AND n.receipt_invoice_id=:i AND n.retracts_note_id IS NULL
              AND NOT EXISTS (
                SELECT FROM appointment_operational_notes original
                WHERE original.tenant_id=n.tenant_id AND original.receipt_invoice_id=n.receipt_invoice_id
                  AND (EXISTS (SELECT FROM appointment_operational_notes r WHERE r.tenant_id=n.tenant_id
                               AND r.retracts_note_id=original.id)
                    OR EXISTS (SELECT FROM appointment_note_revisions v WHERE v.tenant_id=n.tenant_id
                               AND v.appointment_id=original.appointment_id AND v.note_id=original.id)))
            ORDER BY n.id LIMIT 1
        """), {"t": principal.claims.tenant_id, "i": invoice_id})
    receipt_source, method_expr, _ = await finance.receipt_method_projection()
    method_row = await uow.session.execute(
        text(
            f"""
            SELECT {method_expr} AS payment_method
            FROM receipt_allocations ra
            JOIN {receipt_source} pr
              ON pr.tenant_id = ra.tenant_id AND pr.id = ra.receipt_id
            WHERE ra.tenant_id = :tenant_id AND ra.invoice_id = :invoice_id
            ORDER BY ra.created_at_utc
            LIMIT 1
            """
        ),
        {"tenant_id": principal.claims.tenant_id, "invoice_id": invoice_id},
    )
    method = method_row.mappings().one_or_none()
    method_label = None
    if method:
        method_label = {"CASH": "نقدی", "POS": "کارتخوان", "MANUAL_CARD_TRANSFER": "کارت‌به‌کارت (ثبت دستی)", "CARD_TO_CARD": "کارت‌به‌کارت", "ONLINE": "آنلاین"}.get(method["payment_method"], "نامشخص")

    # Optional course data requires independent course access, and must not
    # refer to an unrelated service or an ambiguous choice of active course.
    course_hint = None
    next_hint = None
    active_services = {
        ln["service_id"]
        for ln in lines
        if ln.get("line_status", "ACTIVE") == "ACTIVE" and ln.get("service_id")
    }
    course_scopes = []
    for permission in (perm.COURSES_VIEW, perm.COURSES_MANAGE):
        if permission in granted:
            course_scopes.extend(await load_scopes(principal, uow, permission))
    if len(active_services) == 1:
        service_id = next(iter(active_services))
        if SqlPermissionService(session=None).allows(course_scopes, service_id=service_id):
            course_tbl = await uow.session.execute(
                text("SELECT to_regclass('public.treatment_courses') IS NOT NULL AS ok")
            )
            if course_tbl.mappings().one()["ok"]:
                course = await uow.session.execute(
                    text(
                        """
                        SELECT completed_session_count, planned_sessions, next_suggested_date_tehran
                        FROM treatment_courses
                        WHERE tenant_id = :tenant_id
                          AND patient_id = :patient_id
                          AND service_id = :service_id
                          AND status = 'ACTIVE'
                        LIMIT 2
                        """
                    ),
                    {
                        "tenant_id": principal.claims.tenant_id,
                        "patient_id": row["beneficiary_patient_id"],
                        "service_id": service_id,
                    },
                )
                candidates = course.mappings().all()
                if len(candidates) == 1:
                    crow = candidates[0]
                    course_hint = (
                        f"جلسات تکمیل‌شده: {int(crow['completed_session_count'])}"
                        f" از {int(crow['planned_sessions'])}"
                    )
                    if crow["next_suggested_date_tehran"]:
                        label = _jalali_label_from_civil_date(crow["next_suggested_date_tehran"])
                        next_hint = f"پیشنهاد مراجعه بعدی: {label}"

    from clinic_ecosystem.infrastructure.persistence.receipt_settings import receipt_brand
    from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo

    tenant = principal.claims.tenant_id
    brand = await receipt_brand(uow.session, tenant)
    dossier = await uow.session.scalar(text("""
        SELECT dossier_number FROM patient_profiles WHERE tenant_id=:t AND id=:p
    """), {"t": tenant, "p": row["beneficiary_patient_id"]})
    received = (await uow.session.execute(text("""
        SELECT invoice_line_id, SUM(CASE WHEN allocation_kind='APPLY' THEN amount_irr
            ELSE -amount_irr END) AS paid FROM receipt_allocations
        WHERE tenant_id=:t AND invoice_id=:i GROUP BY invoice_line_id
    """), {"t": tenant, "i": invoice_id})).mappings().all()
    paid_by_line = {r["invoice_line_id"]: int(r["paid"]) for r in received}
    reception_at = None
    if row.get("reception_group_id"):
        reception_at = await uow.session.scalar(text("""
            SELECT created_at_utc FROM reception_groups WHERE tenant_id=:t AND id=:g
        """), {"t": tenant, "g": row["reception_group_id"]})
    receipt_at = reception_at or row.get("posted_at_utc")
    course_exists = await uow.session.scalar(text(
        "SELECT to_regclass('public.treatment_course_sessions') IS NOT NULL"
    ))
    print_lines = []
    for ln in lines:
        if ln.get("line_status", "ACTIVE") != "ACTIVE":
            continue
        provider = None
        if ln.get("provider_resource_id"):
            provider = await uow.session.scalar(text("""
                SELECT resource_name FROM bookable_resources WHERE tenant_id=:t AND id=:r
            """), {"t": tenant, "r": ln["provider_resource_id"]})
        elif ln.get("appointment_id"):
            provider = await uow.session.scalar(text("""
                SELECT string_agg(DISTINCT r.resource_name, '، ' ORDER BY r.resource_name)
                FROM appointment_resource_allocations a JOIN bookable_resources r
                ON r.tenant_id=a.tenant_id AND r.id=a.resource_id
                WHERE a.tenant_id=:t AND a.appointment_id=:a AND r.resource_type='PRACTITIONER'
            """), {"t": tenant, "a": ln["appointment_id"]})
        session_hint = None
        if course_exists and ln.get("appointment_id") and SqlPermissionService(session=None).allows(
            course_scopes, service_id=ln.get("service_id"), department_id=ln.get("department_id"),
            provider_resource_id=ln.get("provider_resource_id"),
        ):
            sessions = (await uow.session.execute(text("""
                SELECT s.session_no,c.planned_sessions FROM treatment_course_sessions s
                JOIN treatment_courses c ON c.tenant_id=s.tenant_id AND c.id=s.course_id
                WHERE s.tenant_id=:t AND s.appointment_id=:a AND s.patient_id=:p
                  AND s.service_id=:s AND s.status IN ('BOOKED','COMPLETED') LIMIT 2
            """), {"t": tenant, "a": ln["appointment_id"], "p": row["beneficiary_patient_id"],
                   "s": ln["service_id"]})).mappings().all()
            if len(sessions) == 1:
                session_hint = f"{sessions[0]['session_no']} از {sessions[0]['planned_sessions']}"
        adjustment = int(adj_by_line.get(ln["id"], 0))
        amount = int(ln["patient_payable_amount"]) + adjustment
        allocated = paid_by_line.get(ln["id"], 0)
        print_lines.append({
            "description": ln["description_snapshot"], "provider_name": provider,
            "gross_irr": int(ln["gross_service_amount"]), "discount_irr": int(ln["discount_amount"] or 0),
            "adjustment_irr": adjustment, "amount_irr": amount, "paid_irr": allocated,
            "outstanding_irr": max(0, amount - allocated),
            "quantity_scaled": int(ln["quantity_scaled"]), "quantity_scale": int(ln["quantity_scale"]),
            "course_session_hint": session_hint,
        })
    return {
        "invoice_id": str(row["id"]),
        "invoice_number": row["invoice_number"] or str(row["id"]),
        "clinic_name": brand["clinic_name"],
        "receipt_note": printable_note,
        "dossier_number": dossier,
        "jalali_date": _jalali_label_from_utc(receipt_at),
        "time": receipt_at.astimezone(require_tehran_zoneinfo()).strftime("%H:%M") if receipt_at else None,
        "date_label": "تاریخ پذیرش" if reception_at else "تاریخ ثبت",
        "patient_display": patient_display,
        "lines": print_lines,
        "outstanding_irr": int(bal.get("outstanding") or 0),
        "discount_irr": discount_irr,
        "total_payable_irr": int(bal.get("patient_payable_total") or 0),
        "paid_irr": paid_irr,
        "method_label": method_label,
        "financial_status": FINANCIAL_STATUS_FA.get(
            str(bal.get("financial_status") or ""),
            "وضعیت مالی نامشخص",
        ),
        "course_session_hint": course_hint,
        "next_suggested_hint": next_hint,
        "synthetic": True,
        "snapshot_immutable": True,
    }


class PrintJobIn(BaseModel):
    invoice_id: UUID
    workstation_id: str = Field(min_length=1, max_length=64)
    width_mm: Literal[58, 80] = 80
    job_kind: Literal["RECEIPT", "TEST", "BATCH_ITEM", "REPRINT"] = "RECEIPT"
    rendered_text: str = Field(min_length=1, max_length=8000)
    snapshot: dict[str, Any]
    status: Literal["QUEUED", "SPOOLED", "FAILED", "UNKNOWN", "CANCELLED"] = "SPOOLED"
    adapter_mode: Literal["simulated", "browser_fallback", "qz_blocked"] = "simulated"
    hardware_claim: Literal["none", "browser_dialog", "blocked_pending_approval"] = "none"
    adapter_detail: str = Field(default="", max_length=400)
    parent_job_id: UUID | None = None
    batch_id: UUID | None = None
    auto_intent_key: str | None = Field(default=None, max_length=200)
    attempt: int = Field(default=1, ge=1, le=20)


@router.post("/print-jobs")
async def record_print_job(principal: Principal, uow: Uow, body: PrintJobIn) -> dict:
    """Persist print-job identity separate from checkout; never mutates finance."""
    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_INVOICE_VIEW)
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    from clinic_ecosystem.infrastructure.persistence.print_jobs import SqlPrintJobs

    jobs = SqlPrintJobs(uow.session)
    await jobs.ensure_schema()
    scopes = await load_scopes(principal, uow, perm.FINANCE_INVOICE_VIEW)
    inv = None
    if body.job_kind == "TEST":
        require_object_scope(scopes)
        if body.parent_job_id is not None:
            raise ValidationFailed("Test print cannot reference a parent", code="print_parent_invalid")
    else:
        inv = await finance.get_invoice(
            tenant_id=principal.claims.tenant_id, invoice_id=body.invoice_id
        )
        if inv is None:
            raise NotFound("Invoice not found", code="invoice_not_found")
        require_object_scope(scopes, department_id=inv.get("department_id"),
                             service_id=inv.get("service_id"),
                             provider_resource_id=inv.get("provider_resource_id"))
        if inv["status"] not in {"POSTED", "VOIDED"}:
            raise Conflict("Print job requires posted invoice", code="invoice_not_posted")
        for line in await finance.list_lines(tenant_id=principal.claims.tenant_id, invoice_id=body.invoice_id):
            require_object_scope(scopes, department_id=line.get("department_id") or inv.get("department_id"),
                                 service_id=line.get("service_id"), provider_resource_id=line.get("provider_resource_id"))
        if body.parent_job_id is not None:
            parent = await jobs.get_job(tenant_id=principal.claims.tenant_id, job_id=body.parent_job_id)
            if parent is None or parent["invoice_id"] != body.invoice_id:
                raise ValidationFailed("Print parent is unrelated to invoice", code="print_parent_invalid")
    # Reject privacy-sensitive keys if a client tries to stash them in snapshot.
    banned = ("national_id", "nationalId", "phone", "iban", "card", "cvv", "کد ملی")
    snap_blob = json.dumps(body.snapshot, ensure_ascii=False)
    if any(b in snap_blob for b in banned):
        raise ValidationFailed(
            "Print snapshot contains disallowed privacy fields",
            code="print_privacy_blocked",
        )
    if body.adapter_mode == "simulated" and body.hardware_claim != "none":
        raise ValidationFailed(
            "Simulated adapter cannot claim hardware success",
            code="false_hardware_claim",
        )
    now = datetime.now(timezone.utc)
    try:
        job_id = await jobs.insert_job(
            tenant_id=principal.claims.tenant_id,
            job_kind=body.job_kind,
            status=body.status,
            invoice_id=None if body.job_kind == "TEST" else body.invoice_id,
            invoice_number=inv["invoice_number"] if inv else "TEST",
            beneficiary_patient_id=inv["beneficiary_patient_id"] if inv else None,
            workstation_id=body.workstation_id,
            width_mm=body.width_mm,
            batch_id=body.batch_id,
            parent_job_id=body.parent_job_id,
            attempt=body.attempt,
            adapter_mode=body.adapter_mode,
            hardware_claim=body.hardware_claim,
            snapshot=body.snapshot,
            rendered_text=body.rendered_text,
            adapter_detail=body.adapter_detail
            or "simulated — no physical hardware claim",
            user_id=principal.account.id,
            now=now,
            auto_intent_key=body.auto_intent_key,
        )
    except ValueError as exc:
        if str(exc) == "auto_print_duplicate":
            raise Conflict(
                "Automatic reprint on refresh blocked; use explicit reprint",
                code="auto_print_duplicate",
            ) from exc
        raise
    await SqlAuditStore(uow.session).append(
        tenant_id=principal.claims.tenant_id,
        actor_type="USER_ACCOUNT",
        actor_id=principal.account.id,
        operation="finance.print_job_recorded",
        target_type="thermal_print_job",
        target_id=job_id,
        details={
            "invoice_id": str(body.invoice_id),
            "status": body.status,
            "job_kind": body.job_kind,
            "adapter_mode": body.adapter_mode,
            "hardware_claim": body.hardware_claim,
        },
    )
    await uow.commit()
    return {
        "id": str(job_id),
        "status": body.status,
        "finance_mutated": False,
        "hardware_claim": body.hardware_claim,
    }


@router.get("/invoices/{invoice_id}/print-jobs")
async def list_print_jobs(
    principal: Principal, uow: Uow, invoice_id: UUID
) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_INVOICE_VIEW)
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    from clinic_ecosystem.infrastructure.persistence.print_jobs import SqlPrintJobs

    jobs = SqlPrintJobs(uow.session)
    await jobs.ensure_schema()
    scopes = await load_scopes(principal, uow, perm.FINANCE_INVOICE_VIEW)
    inv = await finance.get_invoice(tenant_id=principal.claims.tenant_id, invoice_id=invoice_id)
    if inv is None:
        raise NotFound("Invoice not found", code="invoice_not_found")
    require_object_scope(scopes, department_id=inv.get("department_id"),
                         service_id=inv.get("service_id"), provider_resource_id=inv.get("provider_resource_id"))
    for line in await finance.list_lines(tenant_id=principal.claims.tenant_id, invoice_id=invoice_id):
        require_object_scope(scopes, department_id=line.get("department_id") or inv.get("department_id"),
                             service_id=line.get("service_id"), provider_resource_id=line.get("provider_resource_id"))
    rows = await jobs.list_for_invoice(
        tenant_id=principal.claims.tenant_id, invoice_id=invoice_id
    )
    return {
        "items": [
            {
                "id": str(r["id"]),
                "job_kind": r["job_kind"],
                "status": r["status"],
                "invoice_number": r["invoice_number"],
                "workstation_id": r["workstation_id"],
                "width_mm": r["width_mm"],
                "batch_id": str(r["batch_id"]) if r["batch_id"] else None,
                "parent_job_id": str(r["parent_job_id"]) if r["parent_job_id"] else None,
                "attempt": r["attempt"],
                "adapter_mode": r["adapter_mode"],
                "hardware_claim": r["hardware_claim"],
                "adapter_detail": r["adapter_detail"],
                "created_at_utc": r["created_at_utc"].isoformat(),
            }
            for r in rows
        ]
    }


async def _require_invoice_mutation_scope(principal, uow, finance, permission, invoice):
    scopes = await load_scopes(principal, uow, permission)
    lines = await finance.list_lines(tenant_id=principal.claims.tenant_id, invoice_id=invoice["id"])
    active = [line for line in lines if line["line_status"] == "ACTIVE"]
    for line in active or [{}]:
        require_object_scope(scopes, department_id=line.get("department_id") or invoice["department_id"],
                             service_id=line.get("service_id"), provider_resource_id=line.get("provider_resource_id"))


async def _authorized_finance_invoice(principal, uow, invoice_id, permission, *, line_ids=None):
    require(await load_granted(principal, uow), permission)
    tenant = principal.claims.tenant_id
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    invoice = await finance.get_invoice(tenant_id=tenant, invoice_id=invoice_id)
    if invoice is None:
        raise NotFound("Invoice not found", code="invoice_not_found")
    if line_ids is None:
        await _require_invoice_mutation_scope(principal, uow, finance, permission, invoice)
    else:
        scopes = await load_scopes(principal, uow, permission)
        lines = await finance.list_lines(tenant_id=tenant, invoice_id=invoice_id)
        by_id = {line["id"]: line for line in lines if line["line_status"] == "ACTIVE"}
        for line_id in line_ids:
            if line_id not in by_id:
                raise NotFound("Invoice line not found", code="invoice_line_not_found")
            line = by_id[line_id]
            require_object_scope(
                scopes, department_id=line["department_id"] or invoice["department_id"],
                service_id=line["service_id"], provider_resource_id=line["provider_resource_id"],
            )
    return finance, invoice


class ShareFundingReversalIn(BaseModel):
    origin_id: UUID
    amount_irr: int = Field(strict=True, gt=0, le=9_223_372_036_854_775_807)
    expected_remaining_irr: int = Field(strict=True, gt=0, le=9_223_372_036_854_775_807)
    evidence_reference: str = Field(min_length=1, max_length=200)
    reason: str = Field(min_length=1, max_length=500)


async def _share_funding_invoice(principal, uow, invoice_id, *, lock=False):
    finance = SqlFinanceOps(uow.session)
    tenant = principal.claims.tenant_id
    granted = await load_granted(principal, uow)
    for permission in (perm.FINANCE_INVOICE_VIEW, perm.FINANCE_ADJUSTMENT):
        require(granted, permission)
    await _require_ops(finance)
    invoice = await finance.get_invoice(tenant_id=tenant, invoice_id=invoice_id, lock=lock)
    if invoice is None:
        raise NotFound("Invoice not found", code="invoice_not_found")
    for permission in (perm.FINANCE_INVOICE_VIEW, perm.FINANCE_ADJUSTMENT):
        await _require_invoice_mutation_scope(principal, uow, finance, permission, invoice)
    return {"tenant": tenant, "invoice": invoice_id}


async def _share_funding_origins(principal, uow, params, origin_id=None):
    found = (await uow.session.execute(sql_text("""
        SELECT o.id,o.terms_id,o.invoice_line_id,o.contractual_irr,o.occurred_at_utc,
          p.appointment_id,p.occurred_at_utc AS performed_at_utc,l.service_id,
          coalesce(l.department_id,i.department_id) AS department_id,
          provider.bookable_resource_id AS provider_resource_id,
          concat_ws(' ',person.first_name,person.last_name) AS practitioner_name,
          (o.delta_irr+coalesce((
            SELECT sum(r.delta_irr) FROM revenue_share_realization_events r
            WHERE r.tenant_id=o.tenant_id AND r.reverses_event_id=o.id
          ),0))::bigint AS remaining_irr
        FROM revenue_share_realization_events o
        JOIN invoice_lines l ON l.tenant_id=o.tenant_id AND l.id=o.invoice_line_id
        JOIN invoice_documents i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
        JOIN revenue_share_performed_terms t ON t.tenant_id=o.tenant_id AND t.id=o.terms_id
        JOIN service_records p ON p.tenant_id=t.tenant_id AND p.id=t.service_record_id
        JOIN staff_profiles s ON s.tenant_id=t.tenant_id AND s.id=t.staff_profile_id
        JOIN tenant_persons person ON person.tenant_id=s.tenant_id AND person.id=s.person_id
        LEFT JOIN LATERAL (
          SELECT m.bookable_resource_id FROM service_record_practitioners srp
          JOIN staff_practitioner_resources m ON m.tenant_id=srp.tenant_id AND m.id=srp.practitioner_mapping_id
          WHERE srp.tenant_id=p.tenant_id AND srp.service_record_id=p.id AND m.staff_profile_id=t.staff_profile_id
          ORDER BY m.id LIMIT 1
        ) provider ON true
        WHERE i.tenant_id=:tenant AND i.id=:invoice AND o.event_kind='CLINIC_ORIGIN'
          AND (CAST(:origin AS uuid) IS NULL OR o.id=:origin)
        ORDER BY o.position
    """), {**params, "origin": origin_id})).mappings().all()
    rows = [dict(row) for row in found]
    for permission in (perm.FINANCE_INVOICE_VIEW, perm.FINANCE_ADJUSTMENT):
        rows = filter_rows_by_scope(await load_scopes(principal, uow, permission), rows)
    return rows


@router.get("/invoices/{invoice_id}/share-funding")
async def list_share_funding(principal: Principal, uow: Uow, invoice_id: UUID) -> dict:
    params = await _share_funding_invoice(principal, uow, invoice_id)
    rows = await _share_funding_origins(principal, uow, params)
    return {"items": [
        {**row, "contractual_irr": str(row["contractual_irr"]), "remaining_irr": str(row["remaining_irr"])}
        for row in rows
    ]}


@router.post("/invoices/{invoice_id}/share-funding/reversals")
async def reverse_share_funding(
    principal: Principal, uow: Uow, invoice_id: UUID, body: ShareFundingReversalIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key)
    evidence, reason = body.evidence_reference.strip(), body.reason.strip()
    if not evidence or not reason:
        raise ValidationFailed("Correction reason and evidence are required", code="share_funding_evidence_required")
    # Replays are also subject to current access.
    params = await _share_funding_invoice(principal, uow, invoice_id)
    if not await _share_funding_origins(principal, uow, params, body.origin_id):
        raise NotFound("Clinic funding origin not found", code="share_funding_not_found")

    async def action():
        origins = await _share_funding_origins(principal, uow, params, body.origin_id)
        if not origins:
            raise NotFound("Clinic funding origin not found", code="share_funding_not_found")
        origin = origins[0]
        # Performance corrections take the appointment before the invoice.
        await uow.session.execute(sql_text("""
            SELECT id FROM appointments WHERE tenant_id=:tenant AND id=:appointment FOR UPDATE
        """), {**params, "appointment": origin["appointment_id"]})
        await _share_funding_invoice(principal, uow, invoice_id, lock=True)
        current_rows = await _share_funding_origins(principal, uow, params, body.origin_id)
        if not current_rows:
            raise NotFound("Clinic funding origin not found", code="share_funding_not_found")
        current = current_rows[0]
        remaining = current["remaining_irr"]
        if remaining != body.expected_remaining_irr:
            raise Conflict("Clinic funding balance changed", code="share_funding_stale")
        if remaining < body.amount_irr:
            raise Conflict("Reversal exceeds the remaining obligation", code="share_funding_amount_exceeds")
        if await uow.session.scalar(sql_text("""
            SELECT 1 FROM revenue_share_realization_events
            WHERE tenant_id=:tenant AND reverses_event_id=:origin AND evidence_reference=:evidence
        """), {**params, "origin": body.origin_id, "evidence": evidence}):
            raise Conflict("This correction evidence was already recorded", code="share_funding_evidence_duplicate")
        current_id = new_uuid7()
        next_remaining = remaining - body.amount_irr
        await uow.session.execute(sql_text("""
            INSERT INTO revenue_share_realization_events (
              id,tenant_id,terms_id,invoice_line_id,event_kind,reverses_event_id,contractual_irr,collected_irr,
              cumulative_irr,delta_irr,clinic_funded_irr,operator_user_id,correlation_id,occurred_at_utc,
              funding_reason,evidence_reference,shift_id
            ) VALUES (:id,:tenant,:terms,:line,'CLINIC_REVERSAL',:origin,:contract,0,
              :remaining,:delta,:remaining,:actor,:id,statement_timestamp(),:reason,:evidence,
              (SELECT s.id FROM cashier_shifts s
               WHERE s.tenant_id=:tenant AND s.department_id IS NOT DISTINCT FROM :department
                 AND s.opened_by_user_id=:actor AND s.opened_at_utc<=statement_timestamp()
                 AND (s.closed_at_utc IS NULL OR s.closed_at_utc>statement_timestamp())
               ORDER BY s.opened_at_utc DESC,s.id DESC LIMIT 1))
        """), {**params, "id": current_id, "terms": current["terms_id"], "line": current["invoice_line_id"],
                 "origin": body.origin_id, "contract": current["contractual_irr"], "remaining": next_remaining,
                 "delta": -body.amount_irr, "actor": principal.account.id, "reason": reason, "evidence": evidence,
                 "department": current["department_id"]})
        await SqlAuditStore(uow.session).append(
            tenant_id=params["tenant"], actor_type="USER_ACCOUNT", actor_id=principal.account.id,
            operation="finance.clinic_share_funding_reversed", target_type="invoice", target_id=invoice_id,
            details={"origin_id": str(body.origin_id), "event_id": str(current_id),
                     "amount_irr": str(body.amount_irr), "department_id": str(current["department_id"]) if current["department_id"] else None,
                     "reason": reason, "evidence_reference": evidence},
        )
        return {"id": str(current_id), "remaining_irr": str(next_remaining)}

    result, replayed = await run_idempotent(
        uow, tenant_id=params["tenant"], principal_id=principal.claims.principal_id,
        scope="finance.share_funding.reverse", key=key,
        request_payload={"invoice_id": str(invoice_id), **body.model_dump(mode="json")}, action=action,
    )
    return {**result, "replayed": replayed}


async def _booked_charge_scope(finance, tenant_id, patient_id, lines, requested_department=None, *, allow_shared=False):
    contexts = await finance.booked_charge_context(
        tenant_id=tenant_id, patient_id=patient_id,
        appointment_ids=[line.appointment_id for line in lines if line.appointment_id],
    )
    for line in lines:
        if line.appointment_id:
            context = contexts.get(line.appointment_id)
            if context is None or context["service_id"] != line.service_id:
                raise NotFound("Appointment not found for patient and service", code="appointment_not_found")
    departments = {context["department_id"] for context in contexts.values() if context["department_id"] is not None}
    if requested_department is not None:
        departments.add(requested_department)
    if len(departments) > 1:
        if not allow_shared or len(contexts) != len(lines) or any(row["department_id"] is None for row in contexts.values()):
            raise Conflict("Select all booked lines of one reception group", code="invoice_department_mismatch")
        return None, contexts, True
    department_id = next(iter(departments), None) or await finance.default_department(tenant_id=tenant_id)
    return department_id, contexts, False


def _require_charge_line_scope(scopes, department_id, line, contexts):
    context = contexts.get(line.appointment_id, {})
    practitioners = context.get("practitioners", [])
    for practitioner in practitioners or [None]:
        require_object_scope(scopes, department_id=context.get("department_id") or department_id, service_id=line.service_id,
                             provider_resource_id=practitioner)


async def _require_checkout_permissions(principal, uow, body, finance, *, posted, payment, discounts,
                                        requested_department=None, allow_shared=False):
    department, contexts, shared = await _booked_charge_scope(
        finance, principal.claims.tenant_id, body.patient_id, body.lines, requested_department, allow_shared=allow_shared,
    )
    granted = await load_granted(principal, uow)
    permissions = [perm.FINANCE_INVOICE_DRAFT]
    if posted:
        permissions.append(perm.FINANCE_INVOICE_POST)
    if payment:
        permissions.append(perm.FINANCE_RECEIPT_RECORD)
    if discounts:
        permissions.append(perm.FINANCE_DISCOUNT)
    for permission in permissions:
        require(granted, permission)
        scopes = await load_scopes(principal, uow, permission)
        if shared:
            require_object_scope(scopes)
        for line in body.lines:
            if permission == perm.FINANCE_DISCOUNT and not allow_shared and not line.discount_amount:
                continue
            _require_charge_line_scope(scopes, department, line, contexts)
    return department, contexts, shared


@router.post("/invoices/draft")
async def create_draft(
    principal: Principal,
    uow: Uow,
    body: DraftInvoiceIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key)

    async def authorize_replay(_result):
        finance = SqlFinanceOps(uow.session)
        await _require_ops(finance)
        await _require_checkout_permissions(
            principal, uow, body, finance, posted=False, payment=False,
            discounts=any(line.discount_amount for line in body.lines), requested_department=body.department_id,
        )

    async def _action() -> dict:
        granted = await load_granted(principal, uow)
        require(granted, perm.FINANCE_INVOICE_DRAFT)
        finance = SqlFinanceOps(uow.session)
        await _require_ops(finance)
        for line in body.lines:
            if line.line_kind == "SERVICE":
                if line.service_id is None:
                    raise ValidationFailed("SERVICE lines require service_id", code="missing_service")
                if (
                    line.appointment_id is None
                    and not (line.charge_without_service_reason or "").strip()
                ):
                    raise ValidationFailed(
                        "SERVICE lines need appointment_id or charge_without_service_reason",
                        code="missing_service_link",
                    )
            else:
                if line.billable_item_id is None:
                    raise ValidationFailed("ITEM lines require billable_item_id", code="missing_item")
            if line.discount_amount > line.unit_price_irr * line.quantity_scaled:
                raise ValidationFailed("Discount exceeds gross", code="discount_exceeds_gross")
            if line.discount_amount and perm.FINANCE_DISCOUNT not in granted:
                raise Forbidden("Discount not authorized", code="permission_denied")

        now = datetime.now(timezone.utc)
        dept, contexts, _ = await _require_checkout_permissions(
            principal, uow, body, finance, posted=False, payment=False,
            discounts=any(line.discount_amount for line in body.lines), requested_department=body.department_id,
        )
        agreed = await finance.agreed_booking_prices(
            tenant_id=principal.claims.tenant_id, appointment_ids=list(contexts),
        )
        for line in body.lines:
            if line.appointment_id in agreed and (line.unit_price_irr != agreed[line.appointment_id]
                    or line.quantity_scaled != 1 or line.quantity_scale != 0 or line.line_kind != "SERVICE"):
                raise Conflict("A draft must use the agreed service charge", code="price_mismatch")
        if await finance.has_shared_checkout(tenant_id=principal.claims.tenant_id, appointment_ids=list(contexts)):
            raise Conflict("A reception group line is already invoiced", code="group_checkout_already_invoiced")
        invoice_id = await finance.create_draft_invoice(
            tenant_id=principal.claims.tenant_id,
            patient_id=body.patient_id,
            department_id=dept,
            reception_group_id=body.reception_group_id,
            lines=[ln.model_dump() for ln in body.lines],
            now=now,
        )
        audit = SqlAuditStore(uow.session)
        await audit.append(
            tenant_id=principal.claims.tenant_id,
            actor_type="USER_ACCOUNT",
            actor_id=principal.account.id,
            operation="finance.invoice_drafted",
            target_type="invoice",
            target_id=invoice_id,
            details={
                "line_count": len(body.lines),
                "patient_id": str(body.patient_id),
                "idempotency_key": key,
            },
        )
        return {"id": str(invoice_id), "status": "DRAFT", "aggregate_version": 1, "replayed": False}

    result, replayed = await run_idempotent(
        uow,
        tenant_id=principal.claims.tenant_id,
        principal_id=principal.claims.principal_id,
        scope="finance.invoice_draft",
        key=key,
        request_payload=body.model_dump(mode="json"),
        action=_action,
        authorize_replay=authorize_replay,
    )
    out = dict(result)
    out["replayed"] = replayed
    return out


@router.post("/invoices/{invoice_id}/post")
async def post_invoice(
    principal: Principal, uow: Uow, invoice_id: UUID, body: PostInvoiceIn
) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_INVOICE_POST)
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    row = await finance.get_invoice(
        tenant_id=principal.claims.tenant_id, invoice_id=invoice_id
    )
    if row is None:
        raise NotFound("Invoice not found", code="invoice_not_found")
    await _require_invoice_mutation_scope(principal, uow, finance, perm.FINANCE_INVOICE_POST, row)
    if row["status"] != "DRAFT":
        raise Conflict("Only DRAFT invoices can be posted", code="invalid_invoice_status")
    if row["aggregate_version"] != body.expected_version:
        raise Conflict("Invoice version mismatch", code="version_conflict")
    now = datetime.now(timezone.utc)
    number = await finance.post_invoice(
        tenant_id=principal.claims.tenant_id,
        invoice_id=invoice_id,
        user_id=principal.account.id,
        now=now,
        expected_version=body.expected_version,
    )
    audit = SqlAuditStore(uow.session)
    await audit.append(
        tenant_id=principal.claims.tenant_id,
        actor_type="USER_ACCOUNT",
        actor_id=principal.account.id,
        operation="finance.invoice_posted",
        target_type="invoice",
        target_id=invoice_id,
        details={"invoice_number": number},
    )
    await uow.commit()
    return {"id": str(invoice_id), "status": "POSTED", "invoice_number": number}


async def _credit_invoice_context(principal, uow, invoice_id):
    finance = SqlFinanceOps(uow.session)
    tenant = principal.claims.tenant_id
    grants = await load_granted(principal,uow)
    require(grants,perm.FINANCE_INVOICE_VIEW)
    require(grants,perm.FINANCE_RECEIPT_RECORD)
    await _require_ops(finance)
    invoice = await finance.get_invoice(tenant_id=tenant, invoice_id=invoice_id)
    if invoice is None:
        raise NotFound("Invoice not found", code="invoice_not_found")
    for permission in (perm.FINANCE_INVOICE_VIEW, perm.FINANCE_RECEIPT_RECORD):
        await _require_invoice_mutation_scope(principal,uow,finance,permission,invoice)
    if invoice["status"] != "POSTED":
        raise Conflict("Credit requires a posted invoice", code="invoice_not_posted")
    read = department_aggregate_scope(await load_scopes(principal,uow,perm.FINANCE_INVOICE_VIEW))
    allocate = department_aggregate_scope(await load_scopes(principal,uow,perm.FINANCE_RECEIPT_RECORD))
    departments = allocate if read is None else read if allocate is None else read & allocate
    if departments == set():
        raise Forbidden("Credit sources require full department or tenant scope", code="permission_denied")
    return tenant,invoice["beneficiary_patient_id"],departments


@router.get("/invoices/{invoice_id}/credit")
async def list_invoice_credit(
    principal: Principal, uow: Uow, invoice_id: UUID, offset: Annotated[int, Query(ge=0)] = 0,
) -> dict:
    tenant,patient,departments = await _credit_invoice_context(principal,uow,invoice_id)
    return await invoice_credit_sources(uow.session,tenant=tenant,patient=patient,departments=departments,offset=offset)


@router.post("/invoices/{invoice_id}/credit")
async def allocate_invoice_credit(
    principal: Principal, uow: Uow, invoice_id: UUID, body: CreditApplicationIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key)
    tenant,patient,departments = await _credit_invoice_context(principal,uow,invoice_id)

    async def authorize_replay(_response):
        await require_credit_source_scope(uow.session, tenant=tenant, patient=patient,
                                          receipt=body.receipt_id, departments=departments)

    async def record() -> dict:
        allocation_id = await apply_existing_credit(
            uow.session,tenant=tenant,invoice=invoice_id,line=body.invoice_line_id,patient=patient,
            receipt=body.receipt_id,departments=departments,amount=body.amount_irr,
            actor=principal.account.id,now=datetime.now(timezone.utc),
        )
        await SqlAuditStore(uow.session).append(
            tenant_id=tenant,actor_type="USER_ACCOUNT",actor_id=principal.account.id,
            operation="finance.patient_credit_applied",target_type="invoice",target_id=invoice_id,
            details={"allocation_id":str(allocation_id),"receipt_id":str(body.receipt_id),
                     "invoice_line_id":str(body.invoice_line_id),"amount_irr":body.amount_irr},
        )
        return {"id":str(allocation_id),"invoice_id":str(invoice_id),"amount_irr":body.amount_irr}

    result,replayed = await run_idempotent(
        uow,tenant_id=tenant,principal_id=principal.claims.principal_id,scope=f"finance.credit:{invoice_id}",
        key=key,request_payload=body.model_dump(mode="json"),action=record,authorize_replay=authorize_replay,
    )
    return {**result,"replayed":replayed}


@router.post("/receipts")
async def record_receipt(
    principal: Principal,
    uow: Uow,
    body: ReceiptIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key or body.idempotency_key)
    finance, inv = await _authorized_finance_invoice(principal, uow, body.invoice_id, perm.FINANCE_RECEIPT_RECORD)

    async def _action() -> dict:
        if inv["status"] != "POSTED":
            raise Conflict("Receipts require a POSTED invoice", code="invoice_not_posted")
        await finance.lock_invoice_postings(tenant_id=principal.claims.tenant_id, invoice_id=body.invoice_id)
        lines = await finance.list_lines(tenant_id=principal.claims.tenant_id, invoice_id=body.invoice_id)
        active = {line["id"]: line for line in lines if line["line_status"] == "ACTIVE"}
        for allocation in body.allocations:
            if allocation.invoice_line_id not in active:
                raise ValidationFailed("Invalid invoice line", code="allocation_mismatch")
        alloc_sum = sum(a.amount_irr for a in body.allocations)
        if alloc_sum != body.amount_irr:
            raise ValidationFailed(
                "Allocation sum must equal receipt amount", code="allocation_mismatch"
            )
        bal = await finance.invoice_balance(
            tenant_id=principal.claims.tenant_id, invoice_id=body.invoice_id
        )
        if body.amount_irr > bal["outstanding"]:
            raise ValidationFailed(
                "Receipt exceeds outstanding balance", code="receipt_exceeds_outstanding"
            )
        now = datetime.now(timezone.utc)
        shift = await finance.current_shift(
            tenant_id=principal.claims.tenant_id, department_id=inv["department_id"],
        )
        receipt_id = await finance.record_cash_or_pos_receipt(
            tenant_id=principal.claims.tenant_id,
            patient_id=inv["beneficiary_patient_id"],
            amount_irr=body.amount_irr,
            payment_method=body.payment_method,
            department_id=inv["department_id"],
            shift_id=shift,
            user_id=principal.account.id,
            invoice_id=body.invoice_id,
            allocations=[a.model_dump() for a in body.allocations],
            now=now,
        )
        audit = SqlAuditStore(uow.session)
        await audit.append(
            tenant_id=principal.claims.tenant_id,
            actor_type="USER_ACCOUNT",
            actor_id=principal.account.id,
            operation="finance.receipt_recorded",
            target_type="payment_receipt",
            target_id=receipt_id,
            details={
                "invoice_id": str(body.invoice_id),
                "amount_irr": body.amount_irr,
                "payment_method": body.payment_method,
                "idempotency_key": key,
            },
        )
        return {
            "id": str(receipt_id),
            "invoice_id": str(body.invoice_id),
            "amount_irr": body.amount_irr,
            "payment_method": body.payment_method,
            "replayed": False,
        }

    result, replayed = await run_idempotent(
        uow,
        tenant_id=principal.claims.tenant_id,
        principal_id=principal.claims.principal_id,
        scope="finance.receipt",
        key=key,
        request_payload=body.model_dump(mode="json"),
        action=_action,
    )
    out = dict(result)
    out["replayed"] = replayed
    return out


async def _lock_refund_scope(uow: Uow, tenant: UUID, invoice: UUID, lines: list[UUID], receipts: list[UUID]) -> None:
    from sqlalchemy import text

    params = {"tenant":tenant,"invoice":invoice,"lines":lines,"receipts":receipts}
    await uow.session.execute(text("""
        SELECT a.id FROM appointments a WHERE a.tenant_id=:tenant AND a.id IN (
          SELECT COALESCE(l.appointment_id,s.appointment_id) FROM invoice_lines l
          LEFT JOIN service_records s ON s.tenant_id=l.tenant_id AND s.id=l.service_record_id
          WHERE l.tenant_id=:tenant AND l.invoice_id=:invoice AND l.id=ANY(CAST(:lines AS uuid[]))
        ) ORDER BY a.id FOR UPDATE
    """), params)
    document = (await uow.session.execute(text("""
        SELECT department_id FROM invoice_documents WHERE tenant_id=:tenant AND id=:invoice FOR UPDATE
    """),params)).mappings().one_or_none()
    if document is not None:
        await SqlFinanceOps(uow.session).current_shift(tenant_id=tenant, department_id=document["department_id"])
    await uow.session.execute(text("""
        SELECT receipt_id FROM ledger_receipt_guards
        WHERE tenant_id=:tenant AND receipt_id=ANY(CAST(:receipts AS uuid[]))
        ORDER BY receipt_id FOR UPDATE
    """),params)


async def _append_refund(principal: Principal, uow: Uow, body: RefundIn, key: str) -> dict:
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    from sqlalchemy import text

    now = datetime.now(timezone.utc)
    refund_id = new_uuid7()
    number = f"RF{str(refund_id).replace('-', '')[:30]}"
    tenant_id = principal.claims.tenant_id
    receipt = await uow.session.execute(
        text(
            """
            SELECT id, payment_method, instrument_id, verification_evidence_ref
            FROM payment_receipts
            WHERE tenant_id = :tenant_id AND id = :receipt_id
            """
        ),
        {
            "tenant_id": tenant_id,
            "receipt_id": body.original_receipt_id,
        },
    )
    receipt_row = receipt.mappings().one_or_none()
    if receipt_row is None:
        raise NotFound("Original receipt not found", code="receipt_not_found")
    if receipt_row["payment_method"] not in {"CASH", "POS", "MANUAL_CARD_TRANSFER"}:
        raise Conflict("External provider refund unsupported", code="refund_method_unsupported")
    if body.refund_method == "MANUAL_CARD_TRANSFER" and not await finance.receipt_correction_ready():
        raise Conflict("Manual refund schema unavailable", code="ops_schema_unavailable")
    apply_row = await uow.session.execute(
        text(
            """
            SELECT ra.id, ra.amount_irr, ra.receipt_id, ra.invoice_id, ra.invoice_line_id,
                   ra.allocation_kind,
                   COALESCE((
                     SELECT SUM(rev.amount_irr) FROM receipt_allocations rev
                     WHERE rev.tenant_id = ra.tenant_id AND rev.reverses_allocation_id = ra.id
                   ), 0) AS reversed_irr,
                   COALESCE((
                     SELECT SUM(r.amount_irr) FROM clinic_payment_refunds r
                     WHERE r.tenant_id = ra.tenant_id AND r.original_allocation_id = ra.id
                   ), 0) AS refunded_irr
            FROM receipt_allocations ra
            WHERE ra.tenant_id = :tenant_id AND ra.id = :alloc_id
            """
        ),
        {"tenant_id": tenant_id, "alloc_id": body.original_allocation_id},
    )
    apply = apply_row.mappings().one_or_none()
    if apply is None or apply["allocation_kind"] != "APPLY":
        raise NotFound("Original APPLY allocation not found", code="allocation_not_found")
    if (
        apply["receipt_id"] != body.original_receipt_id
        or apply["invoice_id"] != body.invoice_id
        or apply["invoice_line_id"] != body.invoice_line_id
    ):
        raise ValidationFailed(
            "Refund linkage does not match the APPLY allocation",
            code="refund_linkage_mismatch",
        )
    invoice = await finance.get_invoice(tenant_id=tenant_id, invoice_id=body.invoice_id)
    if invoice is None or invoice["status"] != "POSTED":
        raise Conflict("Refund requires a posted invoice", code="invoice_not_posted")
    line = next((ln for ln in await finance.list_lines(tenant_id=tenant_id, invoice_id=body.invoice_id) if ln["id"] == body.invoice_line_id), None)
    if line is None:
        raise NotFound("Invoice line not found")
    require_object_scope(await load_scopes(principal, uow, perm.FINANCE_REFUND), department_id=line.get("department_id") or invoice.get("department_id"), service_id=line.get("service_id"), provider_resource_id=line.get("provider_resource_id"))
    dept = invoice["department_id"]
    shift = await finance.current_shift(
        tenant_id=tenant_id, department_id=dept, required=body.refund_method != "MANUAL_CARD_TRANSFER",
    )
    remaining = int(apply["amount_irr"]) - int(apply["refunded_irr"])
    if body.amount_irr > remaining:
        raise ValidationFailed(
            "Refund exceeds remaining APPLY balance",
            code="refund_exceeds_apply",
            extra={"remaining_irr": remaining},
        )
    instrument_id = None
    evidence = None
    if body.refund_method == "POS":
        if receipt_row["payment_method"] != "POS":
            raise ValidationFailed("POS refund requires original POS receipt", code="missing_pos_instrument")
        instrument_id = receipt_row["instrument_id"]
        if instrument_id is None:
            raise ValidationFailed(
                "POS refund requires original POS instrument",
                code="missing_pos_instrument",
            )
        evidence = f"pos-refund-evidence-{refund_id}"
    # Domain errors surface as SQLSTATE from ledger guards (exact codes asserted in deep suite).
    # Ensure reverse coverage before money-out (append-only; never overwrite APPLY).
    # After this refund, cumulative reverse must be >= cumulative refunds.
    target_reversed = int(apply["refunded_irr"]) + body.amount_irr
    reverse_gap = target_reversed - int(apply["reversed_irr"])
    try:
        if reverse_gap > 0:
            await uow.session.execute(
                text(
                    """
                    INSERT INTO receipt_allocations (
                      id, tenant_id, receipt_id, invoice_id, invoice_line_id, allocation_kind,
                      reverses_allocation_id, amount_irr, operator_user_id, correlation_id,
                      reason_code, occurred_at_utc, created_at_utc
                    ) VALUES (
                      :id, :tenant_id, :receipt_id, :invoice_id, :line_id, 'REVERSE',
                      :alloc_id, :amount, :user_id, :corr, :reason, :now, :now
                    )
                    """
                ),
                {
                    "id": new_uuid7(),
                    "tenant_id": tenant_id,
                    "receipt_id": body.original_receipt_id,
                    "invoice_id": body.invoice_id,
                    "line_id": body.invoice_line_id,
                    "alloc_id": body.original_allocation_id,
                    "amount": reverse_gap,
                    "user_id": principal.account.id,
                    "corr": new_uuid7(),
                    "reason": body.reason_code[:64],
                    "now": now,
                },
            )
        await uow.session.execute(
            text(
                """
                INSERT INTO clinic_payment_refunds (
                  id, tenant_id, refund_number, original_receipt_id, invoice_id,
                  invoice_line_id, original_allocation_id, amount_irr, currency_code,
                  refund_method, instrument_id, verification_evidence_ref, reason_code, reason_text,
                  operator_user_id, actor_type, actor_id, department_id, shift_id,
                  correlation_id, occurred_at_utc, created_at_utc
                ) VALUES (
                  :id, :tenant_id, :number, :receipt_id, :invoice_id, :line_id, :alloc_id,
                  :amount, 'IRR', :method, :instrument, :evidence, :reason, :reason_text,
                  :user_id, 'STAFF_USER', :user_id, :dept, :shift,
                  :corr, :now, :now
                )
                """
            ),
            {
                "id": refund_id,
                "tenant_id": tenant_id,
                "number": number,
                "receipt_id": body.original_receipt_id,
                "invoice_id": body.invoice_id,
                "line_id": body.invoice_line_id,
                "alloc_id": body.original_allocation_id,
                "amount": body.amount_irr,
                "method": body.refund_method,
                "instrument": instrument_id,
                "evidence": evidence,
                "reason": body.reason_code,
                "reason_text": body.reason_text,
                "user_id": principal.account.id,
                "dept": dept,
                "shift": shift,
                "corr": new_uuid7(),
                "now": now,
            },
        )
    except Exception as exc:  # noqa: BLE001 — map DB guard failures
        raise Conflict(
            "Refund rejected by ledger guards",
            code="refund_rejected",
            extra={"detail": str(exc.__class__.__name__)},
        ) from exc
    await SqlAuditStore(uow.session).append(
        tenant_id=tenant_id,
        actor_type="USER_ACCOUNT",
        actor_id=principal.account.id,
        operation="finance.refund_recorded",
        target_type="payment_refund",
        target_id=refund_id,
        details={
            "amount_irr": body.amount_irr,
            "original_receipt_id": str(body.original_receipt_id),
            "original_allocation_id": str(body.original_allocation_id),
            "reverse_gap_irr": max(0, reverse_gap),
            "idempotency_key": key,
        },
    )
    return {
        "id": str(refund_id),
        "refund_number": number,
        "amount_irr": body.amount_irr,
        "replayed": False,
    }


@router.post("/refunds")
async def record_refund(
    principal: Principal,
    uow: Uow,
    body: RefundIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    """Record a money-out refund linked to a verified APPLY allocation.

    ACR-D0.11 requires cumulative refund ≤ reverse ≤ APPLY. This endpoint
    appends a REVERSE for any shortfall (never mutates the original APPLY),
    then inserts the refund row. Historical receipt facts stay immutable.
    """
    key = validate_key(idempotency_key or body.idempotency_key)
    await _authorized_finance_invoice(
        principal, uow, body.invoice_id, perm.FINANCE_REFUND, line_ids=[body.invoice_line_id],
    )

    async def action() -> dict:
        await _lock_refund_scope(uow,principal.claims.tenant_id,body.invoice_id,[body.invoice_line_id],[body.original_receipt_id])
        return await _append_refund(principal,uow,body,key)


    result, replayed = await run_idempotent(
        uow,
        tenant_id=principal.claims.tenant_id,
        principal_id=principal.claims.principal_id,
        scope="finance.refund",
        key=key,
        request_payload=body.model_dump(mode="json"),
        action=action,
    )
    out = dict(result)
    out["replayed"] = replayed
    return out


@router.post("/invoices/{invoice_id}/refund-batch")
async def refund_batch(
    principal: Principal, uow: Uow, invoice_id: UUID, body: RefundBatchIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key)
    granted = await load_granted(principal,uow)
    require(granted,perm.FINANCE_REFUND)
    require(granted,perm.FINANCE_INVOICE_VIEW)
    finance = SqlFinanceOps(uow.session)
    tenant = principal.claims.tenant_id
    await _require_ops(finance)
    invoice = await finance.get_invoice(tenant_id=tenant,invoice_id=invoice_id)
    if invoice is None or invoice["status"]!="POSTED":
        raise Conflict("Refund requires a posted invoice",code="invoice_not_posted")
    await _require_invoice_mutation_scope(principal,uow,finance,perm.FINANCE_INVOICE_VIEW,invoice)
    await _authorized_finance_invoice(
        principal, uow, invoice_id, perm.FINANCE_REFUND, line_ids=[item.invoice_line_id for item in body.items],
    )
    if not body.reason_code.strip() or (body.reason_code=="OTHER" and not (body.reason_text or "").strip()):
        raise ValidationFailed("A refund reason is required",code="refund_reason_required")
    if len({item.original_allocation_id for item in body.items}) != len(body.items):
        raise ValidationFailed("Select each original allocation once",code="duplicate_refund_allocation")

    async def action() -> dict:
        await _lock_refund_scope(uow,tenant,invoice_id,[x.invoice_line_id for x in body.items],
                                [x.original_receipt_id for x in body.items])
        items = []
        for item in body.items:
            result = await _append_refund(principal,uow,RefundIn(
                invoice_id=invoice_id,refund_method=body.refund_method,reason_code=body.reason_code,
                reason_text=body.reason_text,**item.model_dump(),
            ),key)
            items.append(result)
        return {"items":items,"amount_irr":sum(x["amount_irr"] for x in items)}

    result,replayed = await run_idempotent(
        uow,tenant_id=tenant,principal_id=principal.claims.principal_id,scope=f"finance.refund_batch:{invoice_id}",
        key=key,request_payload=body.model_dump(mode="json"),action=action,
    )
    return {**result,"replayed":replayed}


@router.post("/receipts/{receipt_id}/correct-method")
async def correct_receipt_method(
    receipt_id: UUID, body: ReceiptMethodCorrectionIn, principal: Principal, uow: Uow,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    """Correct classification, never rewrite a payment or imply settlement."""
    from sqlalchemy import text
    key = validate_key(idempotency_key)
    tenant = principal.claims.tenant_id
    reason = body.reason.strip()
    if not reason:
        raise ValidationFailed("Correction reason required", code="correction_reason_required")

    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_RECEIPT_RECORD)
    require(granted, perm.FINANCE_INVOICE_VIEW)

    async def authorize_scope(_response=None):
        lines = (await uow.session.execute(text("""
            SELECT DISTINCT COALESCE(il.department_id,inv.department_id) AS department_id, il.service_id
            FROM receipt_allocations ra JOIN invoice_lines il
              ON il.tenant_id=ra.tenant_id AND il.invoice_id=ra.invoice_id AND il.id=ra.invoice_line_id
            JOIN invoice_documents inv ON inv.tenant_id=il.tenant_id AND inv.id=il.invoice_id
            WHERE ra.tenant_id=:t AND ra.receipt_id=:r
        """), {"t":tenant,"r":receipt_id})).mappings().all()
        if not lines:
            raise Conflict("Receipt has no invoice allocation", code="receipt_allocation_required")
        for permission in (perm.FINANCE_RECEIPT_RECORD, perm.FINANCE_INVOICE_VIEW):
            scopes = await load_scopes(principal, uow, permission)
            for line in lines:
                require_object_scope(scopes, department_id=line["department_id"], service_id=line["service_id"])

    async def action():
        finance = SqlFinanceOps(uow.session)
        if not await finance.receipt_correction_ready():
            raise Conflict("Correction schema unavailable", code="ops_schema_unavailable")
        # Serialize cash reclassification with shift closing before taking the receipt lock.
        await uow.session.execute(text("""
            SELECT s.id FROM cashier_shifts s JOIN payment_receipts pr
              ON pr.tenant_id=s.tenant_id AND pr.shift_id=s.id
            WHERE pr.tenant_id=:t AND pr.id=:r FOR UPDATE OF s
        """), {"t": tenant, "r": receipt_id})
        # Serialize correction revisions with the existing receipt lock.
        lock = await uow.session.execute(text("""
            SELECT receipt_id FROM ledger_receipt_guards
            WHERE tenant_id=:t AND receipt_id=:r FOR UPDATE
        """), {"t":tenant,"r":receipt_id})
        if lock.first() is None:
            raise NotFound("Receipt not found", code="receipt_not_found")
        row = (await uow.session.execute(text("""
            SELECT payment_method, effective_payment_method, method_revision, amount_irr, actor_type
            FROM ops_effective_payment_receipts WHERE tenant_id=:t AND id=:r
        """), {"t":tenant,"r":receipt_id})).mappings().one_or_none()
        if row is None:
            raise NotFound("Receipt not found", code="receipt_not_found")
        await authorize_scope()
        if row["actor_type"] != "STAFF_USER" or row["payment_method"] not in {"CASH","POS","MANUAL_CARD_TRANSFER"}:
            raise Conflict("Externally verified receipt cannot be reclassified", code="payment_method_unsupported")
        if int(row["method_revision"]) != body.expected_revision:
            raise Conflict("Receipt method changed", code="receipt_method_conflict")
        if row["effective_payment_method"] == body.payment_method:
            raise ValidationFailed("Method unchanged", code="receipt_method_unchanged")
        revision = body.expected_revision + 1
        event_id = new_uuid7()
        now = datetime.now(timezone.utc)
        await uow.session.execute(text("""
            INSERT INTO receipt_method_corrections
              (id,tenant_id,receipt_id,revision,previous_method,new_method,reason,operator_user_id,occurred_at_utc)
            VALUES (:id,:t,:r,:v,:previous,:new,:reason,:actor,:now)
        """), {"id":event_id,"t":tenant,"r":receipt_id,"v":revision,"previous":row["effective_payment_method"],
                "new":body.payment_method,"reason":reason,"actor":principal.account.id,"now":now})
        await SqlAuditStore(uow.session).append(tenant_id=tenant, actor_type="USER_ACCOUNT",
            actor_id=principal.account.id, operation="finance.receipt_method_corrected",
            target_type="payment_receipt", target_id=receipt_id,
            details={"previous_method":row["effective_payment_method"],"new_method":body.payment_method,
                     "revision":revision,"reason":reason,"correction_id":str(event_id)})
        return {"receipt_id":str(receipt_id),"payment_method":body.payment_method,
                "original_payment_method":row["payment_method"],"method_revision":revision,
                "amount_irr":int(row["amount_irr"])}
    result, replayed = await run_idempotent(uow, tenant_id=tenant,
        principal_id=principal.claims.principal_id, scope="finance.receipt.correct_method", key=key,
        request_payload={"receipt_id":str(receipt_id),**body.model_dump(mode="json")},action=action,
        authorize_replay=authorize_scope)
    return {**result,"replayed":replayed}


class DraftSharePolicyIn(BaseModel):
    staff_profile_id: UUID
    rule_id: UUID
    policy: Literal["INHERIT", "AFFECTS_SHARE", "CLINIC_FUNDED"]
    expected_invoice_version: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=500)
    authorization_reference: str | None = Field(default=None, max_length=200)


class DiscountIn(BaseModel):
    invoice_id: UUID
    invoice_line_id: UUID | None = None
    discount_scope: Literal["INVOICE", "LINE"]
    calculation_kind: Literal["FIXED_IRR", "PERCENT_BPS"]
    requested_value: int = Field(gt=0)
    reason_code: str = Field(min_length=1, max_length=64)
    idempotency_key: str | None = Field(default=None, max_length=64)
    share_policy: DraftSharePolicyIn | None = None


async def _draft_share_options(principal, uow, invoice, line, *, lock=False, require_all=False):
    if line["line_kind"] != "SERVICE" or not line["appointment_id"] or line["line_status"] != "ACTIVE":
        return []
    params = {"tenant": principal.claims.tenant_id, "appointment": line["appointment_id"],
              "line": line["id"]}
    if lock:
        await uow.session.execute(sql_text("""
            SELECT id FROM appointments WHERE tenant_id=:tenant AND id=:appointment FOR UPDATE
        """), params)
    rows = (await uow.session.execute(sql_text("""
        SELECT a.department_id,a.service_id,m.bookable_resource_id AS provider_resource_id,
          m.staff_profile_id,concat_ws(' ',p.first_name,p.last_name) AS staff_name,
          r.id AS rule_id,r.version AS rule_version,r.rule_kind,r.rule_value::text AS rule_value,
          r.discount_policy AS default_policy,prior.selected_policy AS recorded_policy,
          prior.id AS recorded_policy_id,prior.rule_id AS recorded_rule_id,
          prior.rule_kind AS recorded_rule_kind,prior.rule_value AS recorded_rule_value
        FROM appointments a
        JOIN appointment_resource_allocations ar ON ar.tenant_id=a.tenant_id AND ar.appointment_id=a.id
        JOIN staff_practitioner_resources m ON m.tenant_id=ar.tenant_id AND m.bookable_resource_id=ar.resource_id
          AND m.is_active
        JOIN staff_profiles s ON s.tenant_id=m.tenant_id AND s.id=m.staff_profile_id AND s.is_active
        JOIN tenant_persons p ON p.tenant_id=s.tenant_id AND p.id=s.person_id
        JOIN LATERAL ops_effective_share_rule(a.tenant_id,m.staff_profile_id,a.service_id,clock_timestamp()) r
          ON r.rule_value>0
        LEFT JOIN LATERAL (
          SELECT e.id,e.selected_policy,e.rule_id,pinned.rule_kind,pinned.rule_value::text AS rule_value
          FROM invoice_line_share_policies e
          JOIN practitioner_share_rule_versions pinned ON pinned.tenant_id=e.tenant_id AND pinned.id=e.rule_id
          WHERE e.tenant_id=a.tenant_id AND e.invoice_line_id=:line AND e.staff_profile_id=m.staff_profile_id
          ORDER BY e.recorded_at_utc DESC,e.id DESC LIMIT 1
        ) prior ON true
        WHERE a.tenant_id=:tenant AND a.id=:appointment AND a.status IN ('CONFIRMED','CHECKED_IN')
          AND NOT EXISTS (SELECT 1 FROM service_records sr
            WHERE sr.tenant_id=a.tenant_id AND sr.appointment_id=a.id AND sr.record_kind='PERFORMED')
        ORDER BY p.first_name,p.last_name,m.staff_profile_id
    """), params)).mappings().all()
    options = [{**row, "department_id": row["department_id"] or invoice["department_id"]} for row in rows]
    for permission in (perm.FINANCE_INVOICE_VIEW, perm.FINANCE_DISCOUNT):
        options = filter_rows_by_scope(await load_scopes(principal,uow,permission), options)
    if require_all and len(options)!=len(rows):
        raise Forbidden("Shared plan requires scope over every beneficiary")
    return options


async def _draft_discount_invoice(principal, uow, invoice_id, *, lock=False, check_view=False):
    finance = SqlFinanceOps(uow.session)
    granted = await load_granted(principal,uow)
    require(granted,perm.FINANCE_DISCOUNT)
    if check_view:
        require(granted,perm.FINANCE_INVOICE_VIEW)
    await _require_ops(finance)
    tenant = principal.claims.tenant_id
    if lock:
        await finance.lock_invoice_postings(tenant_id=tenant, invoice_id=invoice_id)
    invoice = await finance.get_invoice(tenant_id=tenant, invoice_id=invoice_id)
    if invoice is None:
        raise NotFound("Invoice not found", code="invoice_not_found")
    await _require_invoice_mutation_scope(principal,uow,finance,perm.FINANCE_DISCOUNT,invoice)
    if check_view:
        await _require_invoice_mutation_scope(principal,uow,finance,perm.FINANCE_INVOICE_VIEW,invoice)
    return invoice, finance


@router.get("/discounts/share-terms")
async def draft_discount_share_terms(principal: Principal, uow: Uow, invoice_id: UUID, invoice_line_id: UUID) -> dict:
    invoice, finance = await _draft_discount_invoice(principal,uow,invoice_id,check_view=True)
    if invoice["status"] != "DRAFT":
        return {"items": [], "invoice_version": invoice["aggregate_version"]}
    lines = await finance.list_lines(tenant_id=principal.claims.tenant_id, invoice_id=invoice_id)
    line = next((item for item in lines if item["id"] == invoice_line_id), None)
    if line is None:
        raise NotFound("Invoice line not found", code="line_not_found")
    return {"items": await _draft_share_options(principal,uow,invoice,line),
            "invoice_version": invoice["aggregate_version"]}


class SharedBasisMemberIn(BaseModel):
    staff_profile_id: UUID
    rule_id: UUID
    weight: int = Field(strict=True, gt=0, le=9_223_372_036_854_775_807)


class SharedBasisIn(BaseModel):
    expected_version: int = Field(ge=1)
    members: list[SharedBasisMemberIn] = Field(min_length=2,max_length=16)
    reason: str = Field(min_length=1,max_length=500)


async def _shared_basis_context(principal,uow,invoice_id,line_id,*,lock=False):
    require_object_scope(await load_scopes(principal,uow,perm.PRACTITIONER_SHARE_CONFIGURE))
    invoice,finance = await _draft_discount_invoice(principal,uow,invoice_id,lock=lock,check_view=True)
    lines = await finance.list_lines(tenant_id=principal.claims.tenant_id,invoice_id=invoice_id)
    line = next((item for item in lines if item["id"]==line_id and item["line_status"]=="ACTIVE"
                 and item["line_kind"]=="SERVICE" and item["appointment_id"]), None)
    if line is None:
        raise NotFound("Appointment service line not found",code="line_not_found")
    return invoice,line


@router.get("/invoices/{invoice_id}/lines/{line_id}/shared-basis")
async def get_shared_basis(principal: Principal,uow: Uow,invoice_id: UUID,line_id: UUID) -> dict:
    invoice,line = await _shared_basis_context(principal,uow,invoice_id,line_id)
    params = {"tenant":principal.claims.tenant_id,"line":line_id}
    frozen = (await uow.session.execute(sql_text("""
      SELECT p.id,p.gross_irr::text,p.payable_irr::text,p.clinic_limit_irr::text,p.recorded_at_utc,p.reason,
        m.staff_profile_id,m.weight::text,m.gross_basis_irr::text,m.payable_basis_irr::text,m.contractual_irr::text,
        concat_ws(' ',person.first_name,person.last_name) AS staff_name
      FROM invoice_shared_share_plans p
      JOIN invoice_shared_share_members m ON m.tenant_id=p.tenant_id AND m.plan_id=p.id
      JOIN staff_profiles sp ON sp.tenant_id=m.tenant_id AND sp.id=m.staff_profile_id
      JOIN tenant_persons person ON person.tenant_id=sp.tenant_id AND person.id=sp.person_id
      WHERE p.tenant_id=:tenant AND p.invoice_line_id=:line ORDER BY m.ordinal
    """), params)).mappings().all()
    options = await _draft_share_options(principal,uow,invoice,line) if not frozen and invoice["status"]=="DRAFT" else []
    return {"items":[dict(row) for row in frozen],"options":options,"invoice_version":invoice["aggregate_version"]}


async def _calculate_shared_basis(principal,uow,invoice,line,body,*,lock=False):
    if invoice["status"]!="DRAFT":
        raise Conflict("Shared terms require a draft invoice",code="invoice_not_draft")
    if invoice["aggregate_version"]!=body.expected_version:
        raise Conflict("Invoice version changed",code="version_conflict")
    if not body.reason.strip():
        raise ValidationFailed("Shared allocation requires a reason",code="shared_basis_reason_required")
    options = await _draft_share_options(principal,uow,invoice,line,lock=lock,require_all=True)
    by_staff = {row["staff_profile_id"]:row for row in options}
    staff_ids = [member.staff_profile_id for member in body.members]
    if len(staff_ids)!=len(set(staff_ids)) or set(staff_ids)!=set(by_staff):
        raise Conflict("Select the complete eligible beneficiary set",code="shared_basis_beneficiaries_changed")
    gross,payable = line["gross_service_amount"],line["patient_payable_amount"]
    if gross<=0 or payable!=gross-line["discount_amount"]:
        raise ValidationFailed("Shared basis requires a supported positive service charge",code="shared_basis_invalid")
    weights = [member.weight for member in body.members]
    shares = (await uow.session.execute(sql_text("""
        SELECT frozen,ops_allocate_frozen_pool(:payable,frozen) AS funded
        FROM (SELECT ops_freeze_weighted_pool(:gross,CAST(:weights AS bigint[])) AS frozen) totals
    """), {"payable":payable,"gross":gross,"weights":weights})).mappings().one()
    rows=[]
    for ordinal,(member,gross_basis,net_basis) in enumerate(zip(body.members,shares["frozen"],shares["funded"],strict=True),1):
        option=by_staff[member.staff_profile_id]
        explicit=option["recorded_policy"] not in {None,"INHERIT"}
        rule=option["recorded_rule_id"] if explicit else option["rule_id"]
        kind=option["recorded_rule_kind"] if explicit else option["rule_kind"]
        value=int(option["recorded_rule_value"] if explicit else option["rule_value"])
        policy=option["recorded_policy"] if explicit else option["default_policy"]
        if rule!=member.rule_id:
            raise Conflict("Practitioner rule changed",code="shared_basis_beneficiaries_changed")
        eligible=gross_basis if policy=="CLINIC_FUNDED" else net_basis
        if kind=="FIXED_IRR" and value>gross_basis:
            raise ValidationFailed("Fixed share exceeds the frozen gross basis",code="shared_basis_ceiling")
        denominator=gross_basis if kind=="FIXED_IRR" else 10_000
        contract=(2*value*eligible+denominator)//(2*denominator) if denominator else 0
        rows.append({"ordinal":ordinal,"staff_profile_id":member.staff_profile_id,"resource_id":option["provider_resource_id"],
                     "staff_name":option["staff_name"],"rule_id":rule,"policy_id":option["recorded_policy_id"] if explicit else None,
                     "weight":member.weight,"gross_basis_irr":gross_basis,"payable_basis_irr":net_basis,"contractual_irr":contract})
    combined=sum(row["contractual_irr"] for row in rows)
    if combined>gross or (payable>0 and combined>payable):
        raise ValidationFailed("Combined shares exceed the permitted ceiling",code="shared_basis_ceiling")
    return rows,combined if payable==0 else 0


def _shared_basis_response(rows,clinic_limit):
    money=("weight","gross_basis_irr","payable_basis_irr","contractual_irr")
    return {"items":[{**row,**{key:str(row[key]) for key in money}} for row in rows],"clinic_limit_irr":str(clinic_limit)}


@router.post("/invoices/{invoice_id}/lines/{line_id}/shared-basis-preview")
async def preview_shared_basis(principal: Principal,uow: Uow,invoice_id: UUID,line_id: UUID,body: SharedBasisIn) -> dict:
    invoice,line = await _shared_basis_context(principal,uow,invoice_id,line_id)
    rows,limit = await _calculate_shared_basis(principal,uow,invoice,line,body)
    return _shared_basis_response(rows,limit)


@router.post("/invoices/{invoice_id}/lines/{line_id}/shared-basis")
async def freeze_shared_basis(
    principal: Principal,uow: Uow,invoice_id: UUID,line_id: UUID,body: SharedBasisIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key=validate_key(idempotency_key)
    tenant=principal.claims.tenant_id
    await _shared_basis_context(principal,uow,invoice_id,line_id)

    async def action():
        invoice,line=await _shared_basis_context(principal,uow,invoice_id,line_id,lock=True)
        if await uow.session.scalar(sql_text("""
            SELECT 1 FROM invoice_shared_share_plans WHERE tenant_id=:tenant AND invoice_line_id=:line
        """),{"tenant":tenant,"line":line_id}):
            raise Conflict("Share plan is already frozen",code="shared_basis_already_frozen")
        rows,limit=await _calculate_shared_basis(principal,uow,invoice,line,body,lock=True)
        plan=new_uuid7()
        resources = (await uow.session.scalars(sql_text("""
            SELECT a.resource_id FROM appointment_resource_allocations a
            JOIN bookable_resources r ON r.tenant_id=a.tenant_id AND r.id=a.resource_id
            WHERE a.tenant_id=:tenant AND a.appointment_id=:appointment AND r.resource_type='PRACTITIONER'
            ORDER BY a.resource_id
        """),{"tenant":tenant,"appointment":line["appointment_id"]})).all()
        params={"id":plan,"tenant":tenant,"line":line_id,"gross":line["gross_service_amount"],
                "payable":line["patient_payable_amount"],"clinic_limit":limit,"reason":body.reason.strip(),
                "actor":principal.account.id,"member_count":len(rows),"resources":list(resources)}
        await uow.session.execute(sql_text("""
            INSERT INTO invoice_shared_share_plans
              (id,tenant_id,invoice_line_id,gross_irr,payable_irr,clinic_limit_irr,reason,actor_id,recorded_at_utc,
               member_count,provider_resources)
            VALUES (:id,:tenant,:line,:gross,:payable,:clinic_limit,:reason,:actor,clock_timestamp(),
                    :member_count,CAST(:resources AS uuid[]))
        """),params)
        await uow.session.execute(sql_text("""
            INSERT INTO invoice_shared_share_members
              (tenant_id,plan_id,ordinal,staff_profile_id,resource_id,rule_id,policy_override_id,
               weight,gross_basis_irr,payable_basis_irr,contractual_irr)
            VALUES (:tenant,:plan,:ordinal,:staff_profile_id,:resource_id,:rule_id,:policy_id,:weight,
                    :gross_basis_irr,:payable_basis_irr,:contractual_irr)
        """),[{**row,"tenant":tenant,"plan":plan} for row in rows])
        await uow.session.execute(sql_text("""
            UPDATE invoice_documents SET aggregate_version=aggregate_version+1,updated_at_utc=clock_timestamp()
            WHERE tenant_id=:tenant AND id=:invoice
        """),{"tenant":tenant,"invoice":invoice_id})
        await SqlAuditStore(uow.session).append(tenant_id=tenant,actor_type="USER_ACCOUNT",actor_id=principal.account.id,
            operation="finance.shared_share_basis_frozen",target_type="invoice",target_id=invoice_id,
            details={"plan_id":str(plan),"line_id":str(line_id),"members":len(rows),"reason":params["reason"]})
        # Idempotency stores a JSON-compatible result rather than UUID-bearing previews.
        return {"id":str(plan),"invoice_version":invoice["aggregate_version"]+1,"clinic_limit_irr":str(limit)}

    result,replayed=await run_idempotent(uow,tenant_id=tenant,principal_id=principal.claims.principal_id,
        scope="finance.share_basis.freeze",key=key,request_payload={"invoice_id":str(invoice_id),"line_id":str(line_id),
        **body.model_dump(mode="json")},action=action)
    return {**result,"replayed":replayed}


class AdjustmentIn(BaseModel):
    invoice_id: UUID
    invoice_line_id: UUID
    adjustment_kind: Literal[
        "POST_PAYMENT_DISCOUNT",
        "CORRECTION",
        "WRITE_OFF",
        "CHARGE_CANCELLATION",
        "SUBSIDY_CORRECTION",
        "ROUNDING_CORRECTION",
    ]
    patient_delta_irr: int
    reason_code: str = Field(min_length=1, max_length=64)
    reason_text: str | None = Field(default=None, max_length=500)
    idempotency_key: str | None = Field(default=None, max_length=64)


class DeskCheckoutLineIn(BaseModel):
    service_id: UUID
    appointment_id: UUID | None = None
    description: str | None = Field(default=None, max_length=200)
    code: str | None = Field(default=None, max_length=64)
    # Client hint only — server catalog price is authoritative.
    unit_price_irr: int | None = Field(default=None, ge=0)
    discount_amount: int = Field(default=0, ge=0)
    discount_percent_bps: int | None = Field(default=None, ge=0, le=10_000)
    # Required when appointment_id is omitted — never auto-fabricated.
    charge_without_service_reason: str | None = Field(default=None, max_length=200)


class SaleItemIn(BaseModel):
    allow_shortfall: bool = False
    item_id: UUID
    quantity: int = Field(strict=True, ge=1, le=1000000)
    unit_price_irr: int = Field(strict=True, ge=0)
    discount_amount: int = Field(default=0, strict=True, ge=0)


class TenderIn(BaseModel):
    method: Literal["CASH", "POS", "MANUAL_CARD_TRANSFER"]
    amount_irr: int = Field(strict=True, gt=0, le=9007199254740991)


class DeskCreditIn(BaseModel):
    receipt_id: UUID
    amount_irr: int = Field(strict=True, gt=0, le=9007199254740991)


class DeskNoteIn(BaseModel):
    body: str = Field(min_length=1, max_length=400)
    print_on_receipt: bool = Field(default=False, strict=True)


class DeskCheckoutIn(BaseModel):
    appointment_note: DeskNoteIn | None = None
    complete_today: bool = False
    products: list[SaleItemIn] = Field(default_factory=list, max_length=40)
    payments: list[TenderIn] = Field(default_factory=list, max_length=3)
    credit: DeskCreditIn | None = None
    patient_id: UUID
    lines: list[DeskCheckoutLineIn] = Field(max_length=40)
    post: bool = True
    payment_method: Literal["CASH", "POS", "MANUAL_CARD_TRANSFER"] | None = None
    payment_amount_irr: int | None = Field(default=None, ge=0)
    accept_unapplied_credit: bool = False


@router.post("/discounts")
async def apply_discount(
    principal: Principal,
    uow: Uow,
    body: DiscountIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key or body.idempotency_key)
    await _draft_discount_invoice(principal,uow,body.invoice_id,check_view=body.share_policy is not None)

    async def _action() -> dict:
        from sqlalchemy import text

        inv, finance = await _draft_discount_invoice(principal,uow,body.invoice_id,lock=True,
                                                     check_view=body.share_policy is not None)
        if inv["status"] != "DRAFT":
            raise Conflict("Discounts only apply to DRAFT invoices", code="invoice_not_draft")
        if body.discount_scope == "LINE" and body.invoice_line_id is None:
            raise ValidationFailed("LINE discount requires invoice_line_id", code="missing_line")
        if body.discount_scope == "INVOICE" and body.invoice_line_id is not None:
            raise ValidationFailed("INVOICE discount must omit line", code="line_not_allowed")
        if body.calculation_kind == "PERCENT_BPS" and body.requested_value > 10_000:
            raise ValidationFailed("Percent bps exceeds 100%", code="discount_bps_invalid")
        election = body.share_policy
        if election and body.discount_scope != "LINE":
            raise ValidationFailed("Share policy requires a service line", code="share_policy_line_required")
        if election and election.expected_invoice_version != inv["aggregate_version"]:
            raise Conflict("Invoice version changed", code="version_conflict")
        if await uow.session.scalar(sql_text("""
            SELECT 1 FROM invoice_shared_share_plans p
            JOIN invoice_lines l ON l.tenant_id=p.tenant_id AND l.id=p.invoice_line_id
            WHERE l.tenant_id=:tenant AND l.invoice_id=:invoice
              AND (CAST(:line AS uuid) IS NULL OR l.id=:line)
        """),{"tenant":principal.claims.tenant_id,"invoice":body.invoice_id,"line":body.invoice_line_id}):
            raise Conflict("Use the frozen totals on this shared service",code="shared_basis_already_frozen")

        selected = None
        reference = (election.authorization_reference or "").strip() if election else ""
        reason = election.reason.strip() if election else ""
        now = datetime.now(timezone.utc)
        lines = await finance.list_lines(
            tenant_id=principal.claims.tenant_id, invoice_id=body.invoice_id
        )
        if body.discount_scope == "LINE":
            target = next((ln for ln in lines if ln["id"] == body.invoice_line_id), None)
            if target is None:
                raise NotFound("Invoice line not found", code="line_not_found")
            if election:
                options = await _draft_share_options(principal,uow,inv,target,lock=True)
                selected = next((row for row in options if row["staff_profile_id"]==election.staff_profile_id),None)
                if selected is None or selected["rule_id"] != election.rule_id:
                    raise Conflict("The selected beneficiary or rule is unavailable", code="share_policy_stale")
                if not reason or (election.policy=="AFFECTS_SHARE" and selected["default_policy"]=="CLINIC_FUNDED"
                                  and not reference):
                    raise ValidationFailed("Reason and applicable practitioner consent are required",
                                           code="share_policy_evidence_required")
            gross = int(target["gross_service_amount"])
            discount = (
                body.requested_value
                if body.calculation_kind == "FIXED_IRR"
                else (gross * body.requested_value) // 10_000
            )
            discount = min(discount, gross)
            payable = gross - discount
            await uow.session.execute(
                text(
                    """
                    UPDATE invoice_lines
                    SET discount_amount = :discount, patient_payable_amount = :payable
                    WHERE tenant_id = :tenant_id AND id = :line_id AND invoice_id = :invoice_id
                    """
                ),
                {
                    "discount": discount,
                    "payable": payable,
                    "tenant_id": principal.claims.tenant_id,
                    "line_id": body.invoice_line_id,
                    "invoice_id": body.invoice_id,
                },
            )
        else:
            active = [ln for ln in lines if ln["line_status"] == "ACTIVE"]
            total_gross = sum(int(ln["gross_service_amount"]) for ln in active)
            if total_gross <= 0:
                raise ValidationFailed("No gross to discount", code="empty_invoice")
            total_discount = (
                body.requested_value
                if body.calculation_kind == "FIXED_IRR"
                else (total_gross * body.requested_value) // 10_000
            )
            total_discount = min(total_discount, total_gross)
            # Exact integer largest-remainder (no floating point).
            shares: list[list[Any]] = []
            allocated = 0
            for ln in active:
                gross = int(ln["gross_service_amount"])
                base = (total_discount * gross) // total_gross
                remainder = (total_discount * gross) % total_gross
                shares.append([ln, base, remainder])
                allocated += base
            rem = total_discount - allocated
            shares.sort(
                key=lambda s: (s[2], int(s[0]["gross_service_amount"]), str(s[0]["id"])),
                reverse=True,
            )
            for i in range(rem):
                shares[i % len(shares)][1] += 1
            for ln, disc, _rem in shares:
                payable = int(ln["gross_service_amount"]) - disc
                await uow.session.execute(
                    text(
                        """
                        UPDATE invoice_lines
                        SET discount_amount = :discount, patient_payable_amount = :payable
                        WHERE tenant_id = :tenant_id AND id = :line_id
                        """
                    ),
                    {
                        "discount": disc,
                        "payable": payable,
                        "tenant_id": principal.claims.tenant_id,
                        "line_id": ln["id"],
                    },
                )

        discount_action = new_uuid7()
        await uow.session.execute(
            text(
                """
                INSERT INTO draft_discount_actions (
                  id, tenant_id, invoice_id, invoice_line_id, discount_scope,
                  calculation_kind, requested_value, reason_code, operator_user_id,
                  policy_version, occurred_at_utc, created_at_utc
                ) VALUES (
                  :id, :tenant_id, :invoice_id, :line_id, :scope, :kind, :value, :reason,
                  :user_id, 'disc-v1', :now, :now
                )
                """
            ),
            {
                "id": discount_action,
                "tenant_id": principal.claims.tenant_id,
                "invoice_id": body.invoice_id,
                "line_id": body.invoice_line_id,
                "scope": body.discount_scope,
                "kind": body.calculation_kind,
                "value": body.requested_value,
                "reason": body.reason_code,
                "user_id": principal.account.id,
                "now": now,
            },
        )
        if election and selected:
            await uow.session.execute(text("""
                INSERT INTO invoice_line_share_policies
                  (id,tenant_id,invoice_line_id,staff_profile_id,rule_id,discount_action_id,
                   selected_policy,default_policy,authorization_reference,reason,actor_id,recorded_at_utc)
                VALUES (:id,:tenant,:line,:staff,:rule,:discount,:policy,:default_policy,:reference,:reason,:actor,
                        clock_timestamp())
            """), {"id":new_uuid7(),"tenant":principal.claims.tenant_id,"line":body.invoice_line_id,
                    "staff":election.staff_profile_id,"rule":election.rule_id,"discount":discount_action,
                    "policy":election.policy,"default_policy":selected["default_policy"],"reference":reference or None,
                    "reason":reason,"actor":principal.account.id})
        await uow.session.execute(
            text(
                """
                UPDATE invoice_documents
                SET aggregate_version = aggregate_version + 1, updated_at_utc = :now
                WHERE tenant_id = :tenant_id AND id = :invoice_id AND status = 'DRAFT'
                """
            ),
            {
                "now": now,
                "tenant_id": principal.claims.tenant_id,
                "invoice_id": body.invoice_id,
            },
        )
        await SqlAuditStore(uow.session).append(
            tenant_id=principal.claims.tenant_id,
            actor_type="USER_ACCOUNT",
            actor_id=principal.account.id,
            operation="finance.discount_applied",
            target_type="invoice",
            target_id=body.invoice_id,
            details={"scope": body.discount_scope, "value": body.requested_value,
                     **({"share_policy": election.policy, "practitioner_id": str(election.staff_profile_id)}
                        if election else {})},
        )
        return {"invoice_id": str(body.invoice_id), "status": "DRAFT", "replayed": False}

    result, replayed = await run_idempotent(
        uow,
        tenant_id=principal.claims.tenant_id,
        principal_id=principal.claims.principal_id,
        scope="finance.discount",
        key=key,
        request_payload=body.model_dump(mode="json", exclude={"share_policy"} if body.share_policy is None else None),
        action=_action,
    )
    out = dict(result)
    out["replayed"] = replayed
    return out


@router.post("/line-settlement")
async def settle_invoice_line(
    principal: Principal, uow: Uow, body: LineSettlementIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key)
    tenant = principal.claims.tenant_id

    async def authorized_settlement():
        granted = await load_granted(principal, uow)
        permissions = [perm.FINANCE_INVOICE_VIEW]
        if body.operation == "DISCOUNT":
            permissions.append(perm.FINANCE_ADJUSTMENT)
        if body.operation == "REFUND" or body.refund_method is not None or (
            body.operation == "DISCOUNT" and body.expected.paid_irr > body.expected.payable_irr - body.amount_irr
        ):
            permissions.append(perm.FINANCE_REFUND)
        finance = SqlFinanceOps(uow.session)
        await _require_ops(finance)
        if not await finance.receipt_correction_ready():
            raise Conflict("Disposable settlement schema unavailable", code="ops_schema_unavailable")
        invoice = await finance.get_invoice(tenant_id=tenant, invoice_id=body.invoice_id)
        if invoice is None:
            raise NotFound("Invoice not found", code="invoice_not_found")
        lines = await finance.list_lines(tenant_id=tenant, invoice_id=body.invoice_id)
        line = next((ln for ln in lines if ln["id"] == body.invoice_line_id and ln["line_status"] == "ACTIVE"), None)
        if line is None:
            raise NotFound("Invoice line not found", code="invoice_line_not_found")
        for permission in permissions:
            require(granted, permission)
            scopes = await load_scopes(principal, uow, permission)
            targets = lines if permission == perm.FINANCE_INVOICE_VIEW else [line]
            for target in targets:
                require_object_scope(scopes, department_id=target.get("department_id") or invoice.get("department_id"),
                                     service_id=target.get("service_id"), provider_resource_id=target.get("provider_resource_id"))
        return finance, invoice

    async def authorize_replay(_result):
        await authorized_settlement()

    async def action() -> dict:
        finance, invoice = await authorized_settlement()
        await finance.lock_invoice_postings(tenant_id=tenant, invoice_id=body.invoice_id)
        reasons = {"MANAGER_APPROVED","STAFF_COURTESY","PACKAGE_ADJUST","OTHER"} if body.operation == "DISCOUNT" else {
            "SERVICE_NOT_RENDERED","DUPLICATE_PAYMENT","PATIENT_WITHDRAWAL","PATIENT_REQUEST","OTHER"}
        if body.reason_code not in reasons or (body.reason_code == "OTHER" and not body.reason_text.strip()):
            raise ValidationFailed("Valid reason required", code="settlement_reason_required")
        result = await SqlLineSettlement(uow.session).execute(
            tenant_id=tenant, invoice_id=body.invoice_id,line_id=body.invoice_line_id,
            user_id=principal.account.id,now=datetime.now(timezone.utc),
            shift_id=await finance.current_shift(tenant_id=tenant, department_id=invoice["department_id"]),
            operation=body.operation,
            amount=body.amount_irr,method=body.refund_method,reason_code=body.reason_code,
            reason_text=body.reason_text.strip() or body.reason_code,expected=body.expected.model_dump(),
            confirm_money_out=body.confirm_money_out,
        )
        await SqlAuditStore(uow.session).append(
            tenant_id=tenant,actor_type="USER_ACCOUNT",actor_id=principal.account.id,
            operation="finance.line_settlement",target_type="invoice",target_id=body.invoice_id,
            details={"line_id":str(body.invoice_line_id),"operation":body.operation,
                     "amount_irr":body.amount_irr,"reason_code":body.reason_code,**result},
        )
        return result

    result, replayed = await run_idempotent(uow,tenant_id=tenant,
        principal_id=principal.claims.principal_id,scope="finance.line_settlement",key=key,
        request_payload=body.model_dump(mode="json"),action=action,authorize_replay=authorize_replay)
    return {**result,"replayed":replayed}


@router.post("/adjustments")
async def create_adjustment(
    principal: Principal,
    uow: Uow,
    body: AdjustmentIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key or body.idempotency_key)
    finance, inv = await _authorized_finance_invoice(principal, uow, body.invoice_id, perm.FINANCE_ADJUSTMENT)

    async def _action() -> dict:
        from sqlalchemy import text

        await finance.lock_invoice_postings(tenant_id=principal.claims.tenant_id, invoice_id=body.invoice_id)
        if inv["status"] != "POSTED":
            raise Conflict("Adjustments require a POSTED invoice", code="invoice_not_posted")
        if body.patient_delta_irr == 0:
            raise ValidationFailed("patient_delta_irr must be non-zero", code="zero_adjustment")
        if body.adjustment_kind in {
            "POST_PAYMENT_DISCOUNT",
            "WRITE_OFF",
            "CHARGE_CANCELLATION",
        } and body.patient_delta_irr > 0:
            raise ValidationFailed(
                "This adjustment kind requires non-positive patient delta",
                code="invalid_adjustment_sign",
            )
        now = datetime.now(timezone.utc)
        adj_id = new_uuid7()
        shift = await finance.current_shift(
            tenant_id=principal.claims.tenant_id, department_id=inv["department_id"],
        )
        try:
            await uow.session.execute(
                text(
                    """
                    INSERT INTO financial_adjustments (
                      id, tenant_id, invoice_id, invoice_line_id, adjustment_kind,
                      patient_delta_irr, reason_code, reason_text, operator_user_id,
                      actor_type, actor_id, department_id, shift_id, correlation_id,
                      occurred_at_utc, created_at_utc
                    ) VALUES (
                      :id, :tenant_id, :invoice_id, :line_id, :kind, :delta, :reason, :text,
                      :user_id, 'STAFF_USER', :user_id, :dept, :shift, :corr, :now, :now
                    )
                    """
                ),
                {
                    "id": adj_id,
                    "tenant_id": principal.claims.tenant_id,
                    "invoice_id": body.invoice_id,
                    "line_id": body.invoice_line_id,
                    "kind": body.adjustment_kind,
                    "delta": body.patient_delta_irr,
                    "reason": body.reason_code,
                    "text": body.reason_text,
                    "user_id": principal.account.id,
                    "dept": inv["department_id"],
                    "shift": shift,
                    "corr": new_uuid7(),
                    "now": now,
                },
            )
        except Exception as exc:  # noqa: BLE001
            raise Conflict(
                "Adjustment rejected by ledger guards",
                code="adjustment_rejected",
                extra={"detail": str(exc.__class__.__name__)},
            ) from exc
        await SqlAuditStore(uow.session).append(
            tenant_id=principal.claims.tenant_id,
            actor_type="USER_ACCOUNT",
            actor_id=principal.account.id,
            operation="finance.adjustment_recorded",
            target_type="financial_adjustment",
            target_id=adj_id,
            details={
                "kind": body.adjustment_kind,
                "patient_delta_irr": body.patient_delta_irr,
                "invoice_id": str(body.invoice_id),
            },
        )
        return {"id": str(adj_id), "invoice_id": str(body.invoice_id), "replayed": False}

    result, replayed = await run_idempotent(
        uow,
        tenant_id=principal.claims.tenant_id,
        principal_id=principal.claims.principal_id,
        scope="finance.adjustment",
        key=key,
        request_payload=body.model_dump(mode="json"),
        action=_action,
    )
    out = dict(result)
    out["replayed"] = replayed
    return out


class AppointmentInvoiceDraftIn(BaseModel):
    patient_id: UUID
    expected_price_irr: int = Field(ge=0, le=9_007_199_254_740_991)


class HistoricalAppointmentChargeIn(BaseModel):
    patient_id: UUID
    service_id: UUID
    source_kind: Literal["SIGNED_QUOTE", "ORIGINAL_CHECKOUT", "DOCUMENTED_AGREEMENT"]
    source_reference: str = Field(min_length=1, max_length=160)
    source_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    agreed_date_tehran: date
    agreed_amount_irr: int = Field(strict=True, ge=0, le=9_007_199_254_740_991)
    reason: str = Field(min_length=1, max_length=500)
    verified_document: Literal[True]


async def _require_appointment_invoice_lookup(principal, uow):
    grants = await load_granted(principal, uow)
    for permission in (perm.APPOINTMENTS_VIEW_DETAILS, perm.FINANCE_INVOICE_VIEW, perm.FINANCE_INVOICE_DRAFT):
        require(grants, permission)
    scopes = await load_scopes(principal, uow, perm.FINANCE_INVOICE_VIEW)
    if not SqlPermissionService(uow.session).is_unrestricted(scopes):
        raise Forbidden("Appointment invoice cannot be resolved in this scope", code="permission_denied")
    return grants


async def _standalone_invoice_quote(
    principal: Principal, uow: Uow, appointment_id: UUID, patient_id: UUID,
) -> dict:
    grants = await load_granted(principal, uow)
    for permission in (perm.APPOINTMENTS_VIEW_DETAILS, perm.FINANCE_INVOICE_VIEW, perm.FINANCE_INVOICE_DRAFT):
        require(grants, permission)
    tenant = principal.claims.tenant_id
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    rows = await finance.booked_charge_context(
        tenant_id=tenant, patient_id=patient_id, appointment_ids=[appointment_id],
    )
    row = rows.get(appointment_id)
    if row is None:
        raise NotFound("Appointment not found", code="appointment_not_found")
    line = DeskCheckoutLineIn(service_id=row["service_id"], appointment_id=appointment_id)
    department = row["department_id"] or await finance.default_department(tenant_id=tenant)
    view_scopes = await load_scopes(principal, uow, perm.FINANCE_INVOICE_VIEW)
    _require_charge_line_scope(view_scopes, department, line, rows)
    for permission in (perm.APPOINTMENTS_VIEW_DETAILS, perm.FINANCE_INVOICE_DRAFT):
        _require_charge_line_scope(await load_scopes(principal, uow, permission), department, line, rows)
    # A restricted read cannot establish the absence of a document that spans other scopes.
    if not SqlPermissionService(uow.session).is_unrestricted(view_scopes):
        return {"state": "REFER_TO_FINANCE"}

    # Existing invoices must be resolved through the scoped invoice read. Do not return
    # their identity (or the reason for their absence from that read) from this endpoint.
    if await finance.has_active_appointment_invoice(tenant_id=tenant, appointment_ids=[appointment_id]):
        return {"state": "REFER_TO_FINANCE"}
    if await finance.packaged_appointments(tenant_id=tenant,appointment_ids=[appointment_id]):
        return {"state":"PACKAGE_COVERED"}
    if row["status"] == "CANCELLED":
        return {"state": "CANCELLED"}
    if await finance.in_reception_group(tenant_id=tenant, appointment_id=appointment_id):
        return {"state": "RECEPTION_GROUP"}
    agreed = await finance.agreed_booking_prices(tenant_id=tenant, appointment_ids=[appointment_id])
    if appointment_id in agreed and row["status"] in {"CONFIRMED", "COMPLETED", "CHECKED_IN"}:
        return {"state": "AVAILABLE", "price_irr": agreed[appointment_id], "service_id": row["service_id"],
                "price_source": "AGREEMENT"}
    if row["status"] != "CONFIRMED" or row["scheduled_start_at_utc"] <= datetime.now(timezone.utc):
        evidence_scopes = await load_scopes(principal, uow, perm.FINANCE_ADJUSTMENT)
        if perm.FINANCE_ADJUSTMENT in grants and row["status"] in {"CONFIRMED", "COMPLETED"}:
            try:
                _require_charge_line_scope(evidence_scopes, department, line, rows)
            except Forbidden:
                pass
            else:
                if await uow.session.scalar(sql_text("SELECT to_regclass('public.appointment_charge_evidence') IS NOT NULL")):
                    service = await SqlServicesCatalogRepository(uow.session).get_by_id(tenant_id=tenant, service_id=row["service_id"])
                    patient = await SqlPatientRepository(uow.session).get_by_profile_id(tenant_id=tenant, patient_profile_id=patient_id)
                    if service is None or patient is None:
                        return {"state": "HISTORICAL_PRICE_REQUIRED"}
                    return {"state": "HISTORICAL_PRICE_REQUIRED", "evidence_review": {
                        "service_id": row["service_id"],
                        "service_name": service.service_name,
                        "patient_name": f"{patient.first_name} {patient.last_name}",
                        "scheduled_at": row["scheduled_start_at_utc"],
                        "latest_agreement_date": row["scheduled_start_at_utc"].astimezone(ZoneInfo("Asia/Tehran")).date(),
                    }}
        return {"state": "HISTORICAL_PRICE_REQUIRED"}
    service = await SqlServicesCatalogRepository(uow.session).get_by_id(tenant_id=tenant, service_id=row["service_id"])
    if service is None or not service.is_active or service.default_price_irr is None:
        return {"state": "TARIFF_UNAVAILABLE"}
    return {"state": "AVAILABLE", "price_irr": int(service.default_price_irr), "service_id": row["service_id"],
            "can_freeze_tariff": await finance.booking_agreements_ready()}


@router.get("/appointments/{appointment_id}/draft-quote")
async def appointment_draft_quote(
    principal: Principal, uow: Uow, appointment_id: UUID, patient_id: UUID,
) -> dict:
    return await _standalone_invoice_quote(principal, uow, appointment_id, patient_id)


@router.post("/appointments/{appointment_id}/agree-tariff")
async def agree_appointment_tariff(
    principal: Principal, uow: Uow, appointment_id: UUID, body: AppointmentInvoiceDraftIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key)
    await _require_appointment_invoice_lookup(principal, uow)
    tenant = principal.claims.tenant_id
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    contexts = await finance.booked_charge_context(
        tenant_id=tenant, patient_id=body.patient_id, appointment_ids=[appointment_id],
    )
    row = contexts.get(appointment_id)
    if row is None:
        raise NotFound("Appointment not found", code="appointment_not_found")
    line = DeskCheckoutLineIn(service_id=row["service_id"], appointment_id=appointment_id)
    department = row["department_id"] or await finance.default_department(tenant_id=tenant)
    for permission in (perm.APPOINTMENTS_VIEW_DETAILS, perm.FINANCE_INVOICE_DRAFT):
        _require_charge_line_scope(await load_scopes(principal, uow, permission), department, line, contexts)

    async def action() -> dict:
        quote = await _standalone_invoice_quote(principal, uow, appointment_id, body.patient_id)
        if not quote.get("can_freeze_tariff"):
            raise Conflict("Cannot record an agreement for this appointment", code="appointment_agreement_unavailable")
        tariff = await uow.session.scalar(sql_text("""
            SELECT default_price_irr FROM services WHERE tenant_id=:tenant AND id=:service
              AND is_active FOR SHARE
        """), {"tenant": tenant, "service": row["service_id"]})
        if tariff is None or tariff != body.expected_price_irr:
            raise Conflict("Service tariff has changed", code="price_mismatch")
        now = datetime.now(timezone.utc)
        await uow.session.execute(sql_text("""
            INSERT INTO appointment_agreed_charges (
                tenant_id, appointment_id, service_id, patient_id, agreed_amount_irr, agreed_at_utc, recorded_by_user_id
            ) VALUES (:tenant,:appointment,:service,:patient,:amount,:now,:actor)
        """), {"tenant": tenant, "appointment": appointment_id, "service": row["service_id"],
               "patient": body.patient_id, "amount": tariff, "now": now, "actor": principal.account.id})
        await SqlAuditStore(uow.session).append(
            tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
            operation="finance.appointment_tariff_agreed", target_type="appointment", target_id=appointment_id,
            details={"service_id": str(row["service_id"]), "agreed_amount_irr": tariff},
        )
        return {"appointment_id": str(appointment_id), "agreed_amount_irr": tariff}

    result, replayed = await run_idempotent(
        uow, tenant_id=tenant, principal_id=principal.claims.principal_id,
        scope="finance.appointment_tariff_agreement", key=key,
        request_payload={"appointment_id": str(appointment_id), **body.model_dump(mode="json")}, action=action,
    )
    return {**result, "replayed": replayed}


@router.post("/appointments/{appointment_id}/draft")
async def draft_appointment_invoice(
    principal: Principal, uow: Uow, appointment_id: UUID, body: AppointmentInvoiceDraftIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key)

    async def _action() -> dict:
        quote = await _standalone_invoice_quote(principal, uow, appointment_id, body.patient_id)
        if quote["state"] != "AVAILABLE":
            raise Conflict("Appointment cannot be invoiced from this workflow", code="appointment_invoice_unavailable")
        if quote["price_irr"] != body.expected_price_irr:
            raise Conflict("Service tariff has changed", code="price_mismatch")
        # The appointment row remains locked through pricing, draft creation and audit.
        return await _create_checkout_invoice(
            principal, uow, DeskCheckoutIn(
                patient_id=body.patient_id, post=False,
                lines=[DeskCheckoutLineIn(
                    service_id=quote["service_id"], appointment_id=appointment_id,
                    unit_price_irr=body.expected_price_irr,
                )],
            ), key,
        )

    # Replays return the original invoice identifier, so require the current
    # unrestricted view grant before looking up or returning that response.
    await _require_appointment_invoice_lookup(principal, uow)
    result, replayed = await run_idempotent(
        uow, tenant_id=principal.claims.tenant_id, principal_id=principal.claims.principal_id,
        scope="finance.appointment_invoice_draft", key=key,
        request_payload={"appointment_id": str(appointment_id), **body.model_dump(mode="json")}, action=_action,
    )
    return {**result, "replayed": replayed}


@router.post("/appointments/{appointment_id}/evidence-draft")
async def reconstruct_appointment_invoice(
    principal: Principal, uow: Uow, appointment_id: UUID, body: HistoricalAppointmentChargeIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    key = validate_key(idempotency_key)
    require(await _require_appointment_invoice_lookup(principal, uow), perm.FINANCE_ADJUSTMENT)
    tenant = principal.claims.tenant_id
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    contexts = await finance.booked_charge_context(
        tenant_id=tenant, patient_id=body.patient_id, appointment_ids=[appointment_id],
    )
    row = contexts.get(appointment_id)
    if row is None or row["service_id"] != body.service_id:
        raise NotFound("Appointment not found for patient and service", code="appointment_not_found")
    department = row["department_id"] or await finance.default_department(tenant_id=tenant)
    line = DeskCheckoutLineIn(service_id=body.service_id, appointment_id=appointment_id)
    for permission in (perm.APPOINTMENTS_VIEW_DETAILS, perm.FINANCE_INVOICE_DRAFT, perm.FINANCE_ADJUSTMENT):
        _require_charge_line_scope(await load_scopes(principal, uow, permission), department, line, contexts)

    async def action() -> dict:
        quote = await _standalone_invoice_quote(principal, uow, appointment_id, body.patient_id)
        evidence = quote.get("evidence_review")
        if evidence is None:
            raise Conflict("Historical evidence review is unavailable", code="historical_review_unavailable")
        reference, reason = body.source_reference.strip(), body.reason.strip()
        if not reference or not reason or body.agreed_date_tehran > evidence["latest_agreement_date"]:
            raise ValidationFailed("Valid source, reason and agreement date required", code="historical_evidence_invalid")
        service = await SqlServicesCatalogRepository(uow.session).get_by_id(tenant_id=tenant, service_id=body.service_id)
        if service is None:
            raise NotFound("Service not found", code="service_not_found")
        now = datetime.now(timezone.utc)
        invoice_id = await finance.create_draft_invoice(
            tenant_id=tenant, patient_id=body.patient_id, department_id=department,
            reception_group_id=None, now=now,
            lines=[{
                "line_kind": "SERVICE", "service_id": body.service_id, "appointment_id": appointment_id,
                "description": service.service_name[:200], "code": (service.service_code or "SERVICE")[:64],
                "unit_price_irr": body.agreed_amount_irr,
            }],
        )
        await uow.session.execute(sql_text("""
            INSERT INTO appointment_charge_evidence (
                tenant_id, invoice_id, appointment_id, source_kind, source_reference, source_sha256,
                agreed_date_tehran, agreed_amount_irr, reason, reviewed_by_user_id, reviewed_at_utc
            ) VALUES (
                :tenant, :invoice, :appointment, :source_kind, :reference, :source_sha256,
                :agreed_date_tehran, :agreed_amount_irr, :reason, :reviewer, :now
            )
        """), {
            **body.model_dump(exclude={"reason", "verified_document", "source_reference"}),
            "tenant": tenant, "invoice": invoice_id, "appointment": appointment_id,
            "reference": reference, "reason": reason, "reviewer": principal.account.id, "now": now,
        })
        await SqlAuditStore(uow.session).append(
            tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
            operation="finance.appointment_invoice_reconstructed", target_type="invoice", target_id=invoice_id,
            details={"appointment_id": str(appointment_id), "source_kind": body.source_kind,
                     "agreed_amount_irr": body.agreed_amount_irr, "agreed_date_tehran": body.agreed_date_tehran.isoformat()},
        )
        return {"id": str(invoice_id), "status": "DRAFT", "agreed_amount_irr": body.agreed_amount_irr}

    result, replayed = await run_idempotent(
        uow, tenant_id=tenant, principal_id=principal.claims.principal_id,
        scope="finance.historical_appointment_invoice", key=key,
        request_payload={"appointment_id": str(appointment_id), **body.model_dump(mode="json")}, action=action,
    )
    return {**result, "replayed": replayed}



async def _sale_scope(principal, uow):
    scopes = await load_scopes(principal, uow, perm.INVENTORY_ADJUST)
    require(await load_granted(principal, uow), perm.INVENTORY_ADJUST)
    if not SqlPermissionService(uow.session).is_unrestricted(scopes):
        raise Forbidden("Sale requires unrestricted inventory access", code="permission_denied")


@router.get("/desk-products")
async def desk_products(principal: Principal, uow: Uow) -> dict:
    await _sale_scope(principal, uow)
    require(await load_granted(principal, uow), perm.FINANCE_INVOICE_DRAFT)
    return {"items": await sale_catalog(uow.session, principal.claims.tenant_id)}


async def _credit_scope(principal, uow, patient):
    granted = await load_granted(principal, uow)
    for permission in (perm.FINANCE_INVOICE_VIEW, perm.FINANCE_RECEIPT_RECORD):
        require(granted, permission)
        require_object_scope(await load_scopes(principal, uow, permission))
    tenant = principal.claims.tenant_id
    row = await SqlPatientRepository(uow.session).get_by_profile_id(tenant_id=tenant, patient_profile_id=patient)
    if row is None or not row.is_active:
        raise NotFound("Patient not found", code="patient_not_found")
    return tenant


@router.get("/desk-credit/{patient_id}")
async def desk_credit(patient_id: UUID, principal: Principal, uow: Uow) -> dict:
    tenant = await _credit_scope(principal, uow, patient_id)
    return await invoice_credit_sources(uow.session, tenant=tenant, patient=patient_id, departments=None, offset=0)


def _take_allocations(balances, amount):
    allocations = []
    for line_id in balances:
        used = min(amount, balances[line_id])
        if used:
            allocations.append({"invoice_line_id": line_id, "amount_irr": used})
            balances[line_id] -= used
            amount -= used
        if not amount:
            break
    if amount:
        raise ValidationFailed("Payment exceeds outstanding", code="payment_exceeds_outstanding")
    return allocations


async def _desk_extra_permissions(principal, uow, body):
    if body.products:
        await _sale_scope(principal, uow)
        patient = await SqlPatientRepository(uow.session).get_by_profile_id(
            tenant_id=principal.claims.tenant_id, patient_profile_id=body.patient_id)
        if patient is None or not patient.is_active:
            raise NotFound("Active patient required", code="patient_not_found")
        for permission, needed in (
            (perm.FINANCE_INVOICE_DRAFT, True), (perm.FINANCE_INVOICE_POST, True),
            (perm.FINANCE_DISCOUNT, any(p.discount_amount for p in body.products)),
            (perm.FINANCE_RECEIPT_RECORD, body.payments or body.payment_method or body.credit),
        ):
            if needed:
                require_object_scope(await load_scopes(principal, uow, permission))
    if body.credit:
        tenant = await _credit_scope(principal, uow, body.patient_id)
        await require_credit_source_scope(uow.session, tenant=tenant, patient=body.patient_id,
                                          receipt=body.credit.receipt_id, departments=None)


async def _create_checkout_invoice(principal, uow, body: DeskCheckoutIn, key: str) -> dict:
    if not 1 <= len(body.lines) + len(body.products) <= 40:
        raise ValidationFailed("Invalid line count", code="invalid_line_count")
    if (body.payments and (body.payment_method or body.payment_amount_irr or body.accept_unapplied_credit)
            or body.credit and (body.accept_unapplied_credit or body.payment_method)
            or len({p.method for p in body.payments}) != len(body.payments)
            or not body.post and (body.payments or body.credit or body.products or body.payment_method)):
        raise ValidationFailed("Invalid checkout combination", code="invalid_payment")
    await _desk_extra_permissions(principal, uow, body)
    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_INVOICE_DRAFT)
    if body.post:
        require(granted, perm.FINANCE_INVOICE_POST)
    if body.payment_method is not None:
        require(granted, perm.FINANCE_RECEIPT_RECORD)
        if body.payment_amount_irr is None or body.payment_amount_irr <= 0:
            raise ValidationFailed(
                "payment_amount_irr required", code="missing_payment_amount"
            )
    has_fixed = any(ln.discount_amount for ln in [*body.lines, *body.products])
    has_bps = any(ln.discount_percent_bps for ln in body.lines)
    if has_fixed or has_bps:
        require(granted, perm.FINANCE_DISCOUNT)
    if has_fixed and has_bps:
        raise ValidationFailed(
            "Cannot combine FIXED_IRR and PERCENT_BPS discounts on one checkout",
            code="discount_types_combined",
        )

    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    catalog = SqlServicesCatalogRepository(uow.session)
    now = datetime.now(timezone.utc)
    tenant = principal.claims.tenant_id
    dept, contexts, shared = await _require_checkout_permissions(
        principal, uow, body, finance, posted=body.post, payment=bool(body.payment_method or body.payments or body.credit),
        discounts=has_fixed or has_bps, allow_shared=True,
    )
    group = None
    if shared and body.products:
        raise Conflict("Products require a single department", code="invoice_department_mismatch")
    if shared:
        group = await finance.require_shared_checkout_group(
            tenant_id=tenant, patient_id=body.patient_id, appointment_ids=list(contexts),
        )
    draft_lines = []
    agreed = await finance.agreed_booking_prices(tenant_id=tenant, appointment_ids=list(contexts))
    for ln in body.lines:
        svc = await catalog.get_by_id(
            tenant_id=principal.claims.tenant_id, service_id=ln.service_id
        )
        if svc is None or (not svc.is_active and ln.appointment_id not in agreed):
            raise NotFound("Service not found", code="service_not_found")
        server_price = agreed.get(ln.appointment_id, int(svc.default_price_irr))
        if ln.unit_price_irr is not None and ln.unit_price_irr != server_price:
            raise ValidationFailed(
                "Client price does not match server tariff",
                code="price_mismatch",
                extra={
                    "service_id": str(ln.service_id),
                    "server_price_irr": server_price,
                    "client_price_irr": ln.unit_price_irr,
                },
            )
        if ln.appointment_id is None:
            reason = (ln.charge_without_service_reason or "").strip()
            if not reason:
                raise ValidationFailed(
                    "SERVICE lines need appointment_id or explicit charge_without_service_reason",
                    code="missing_charge_authority",
                    extra={"service_id": str(ln.service_id)},
                )
        else:
            reason = None
        discount = int(ln.discount_amount or 0)
        if ln.discount_percent_bps:
            discount = (server_price * int(ln.discount_percent_bps)) // 10_000
        if discount > server_price:
            raise ValidationFailed(
                "Discount exceeds line gross",
                code="discount_exceeds_gross",
                extra={
                    "service_id": str(ln.service_id),
                    "gross_irr": server_price,
                    "discount_irr": discount,
                },
            )
        draft_lines.append(
            {
                "line_kind": "SERVICE",
                "description": svc.service_name[:200],
                "code": (svc.service_code or str(svc.id)[:8])[:64],
                "unit_price_irr": server_price,
                "quantity_scaled": 1,
                "quantity_scale": 0,
                "unit_code": "EA",
                "discount_amount": discount,
                "service_id": ln.service_id,
                "appointment_id": ln.appointment_id,
                "department_id": contexts[ln.appointment_id]["department_id"] if group else dept,
                "charge_without_service_reason": reason,
            }
        )
    if not shared and await finance.has_shared_checkout(tenant_id=tenant, appointment_ids=list(contexts)):
        raise Conflict("A reception group line is already invoiced", code="group_checkout_already_invoiced")
    if not shared and await finance.has_active_appointment_invoice(tenant_id=tenant, appointment_ids=list(contexts)):
        raise Conflict("Appointment already has an active invoice", code="appointment_already_invoiced")
    if body.products:
        draft_lines.extend(await sale_lines(uow.session, tenant, body.products))
    invoice_id = await finance.create_draft_invoice(
        tenant_id=principal.claims.tenant_id,
        patient_id=body.patient_id,
        department_id=dept,
        reception_group_id=group,
        lines=draft_lines,
        now=now,
    )
    if body.appointment_note:
        from clinic_ecosystem.presentation.http.appointment_notes import _access, deny
        note = body.appointment_note
        if not body.post or not contexts or not note.body.strip():
            raise ValidationFailed("Note requires a booked service", code="appointment_note_required")
        for appointment_id in contexts:
            access = await _access(principal, uow, appointment_id)
            if not access["can_add"]:
                deny()
            note_id = new_uuid7()
            await uow.session.execute(sql_text("""
                INSERT INTO appointment_operational_notes
                  (id,tenant_id,appointment_id,note_kind,body,author_user_id,created_at_utc,receipt_invoice_id)
                VALUES (:id,:tenant,:appointment,'GENERAL',:body,:author,now(),:invoice)
            """), {**access, "id": note_id, "body": note.body.strip(),
                   "invoice": invoice_id if note.print_on_receipt else None})
            await SqlAuditStore(uow.session).append(
                tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=principal.account.id,
                operation="appointment.operational_note_added", target_type="appointment",
                target_id=appointment_id, details={"note_id": str(note_id), "print": note.print_on_receipt})
    invoice_number = None
    receipt_id = None
    receipt_ids = []
    credit_applied = 0
    received_irr = 0
    applied_irr = 0
    unapplied_credit_irr = 0
    if body.post:
        if body.complete_today:
            from clinic_ecosystem.application.appointment_admin.service import AppointmentLifecycleService
            from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo
            from clinic_ecosystem.presentation.http.common import actor_of
            from clinic_ecosystem.presentation.http.schedule_validation import require_schedule_scope

            tz = require_tehran_zoneinfo()
            # A prepaid follow-up is a reservation even if it shares today's date.
            # Keep the existing same-day checkout contract for the first visit only.
            from clinic_ecosystem.infrastructure.persistence.treatment_courses import SqlTreatmentCourseStore
            follow_ups = await SqlTreatmentCourseStore(uow.session).later_visits_in_checkout(
                tenant_id=tenant, visits=sorted(contexts, key=lambda a: contexts[a]["scheduled_start_at_utc"])
            ) if len(contexts)>1 else set()
            for appt, row in contexts.items():
                if appt in follow_ups:
                    continue
                if row["scheduled_start_at_utc"].astimezone(tz).date() != now.astimezone(tz).date():
                    continue
                if row["status"] not in ("CONFIRMED", "CHECKED_IN"):
                    continue
                require(granted, perm.APPOINTMENTS_COMPLETE)
                await require_schedule_scope(principal, uow, perm.APPOINTMENTS_COMPLETE,
                    department_id=row["department_id"], service_id=row["service_id"],
                    practitioner_ids=row["practitioners"])
                await AppointmentLifecycleService(uow).complete(actor_of(principal), appt, row["aggregate_version"])
        invoice_number = await finance.post_invoice(
            tenant_id=principal.claims.tenant_id,
            invoice_id=invoice_id,
            user_id=principal.account.id,
            now=now,
            expected_version=1,
        )
        lines = await finance.list_lines(tenant_id=tenant, invoice_id=invoice_id)
        if body.products:
            await sell_products(uow.session, tenant=tenant, invoice=invoice_id, actor=principal.account.id,
                                products=body.products, lines=lines[len(body.lines):], now=now)
        balances = {ln["id"]: int(ln["patient_payable_amount"]) for ln in lines if ln["line_status"] == "ACTIVE"}
        if body.credit:
            credit_applied = body.credit.amount_irr
            for part in _take_allocations(balances, credit_applied):
                await apply_existing_credit(uow.session, tenant=tenant, invoice=invoice_id,
                    line=part["invoice_line_id"], patient=body.patient_id, receipt=body.credit.receipt_id,
                    departments=None, amount=part["amount_irr"], actor=principal.account.id, now=now)
        tenders = [(payment.method, payment.amount_irr) for payment in body.payments]
        if body.payment_method:
            tenders.append((body.payment_method, body.payment_amount_irr))
        for method, amount in tenders:
            due = sum(balances.values())
            if amount > due and not body.accept_unapplied_credit:
                raise ValidationFailed("Payment exceeds outstanding", code="payment_exceeds_outstanding",
                                       extra={"outstanding_irr": due, "payment_amount_irr": amount})
            if not due:
                raise ValidationFailed("Nothing outstanding to pay", code="nothing_due")
            applied = min(amount, due)
            shift = await finance.current_shift(tenant_id=tenant, department_id=dept, required=True)
            receipt_id = await finance.record_cash_or_pos_receipt(
                tenant_id=tenant, patient_id=body.patient_id, amount_irr=amount, payment_method=method,
                department_id=dept, shift_id=shift, user_id=principal.account.id, invoice_id=invoice_id,
                allocations=_take_allocations(balances, applied), now=now)
            received_irr += amount
            applied_irr += applied
            unapplied_credit_irr += amount - applied
            receipt_ids.append(str(receipt_id))

    await SqlAuditStore(uow.session).append(
        tenant_id=principal.claims.tenant_id,
        actor_type="USER_ACCOUNT",
        actor_id=principal.account.id,
        operation="finance.desk_checkout",
        target_type="invoice",
        target_id=invoice_id,
        details={
            "posted": body.post,
            "payment_method": body.payment_method,
            "line_count": len(draft_lines),
            "receipts": receipt_ids,
            "discount_irr": sum(ln["discount_amount"] for ln in draft_lines),
            "items": [{"id":str(p.item_id),"quantity":p.quantity} for p in body.products],
            "credit_applied_irr": credit_applied,
            "credit_source": str(body.credit.receipt_id) if body.credit else None,
            "reception_group_id": str(group) if group else None,
            "received_irr": received_irr,
            "applied_irr": applied_irr,
            "unapplied_credit_irr": unapplied_credit_irr,
        },
    )
    bal = await finance.invoice_balance(
        tenant_id=principal.claims.tenant_id, invoice_id=invoice_id
    )
    return {
        "id": str(invoice_id),
        "invoice_number": invoice_number,
        "status": "POSTED" if body.post else "DRAFT",
        "receipt_id": str(receipt_id) if receipt_id else None,
        "receipt_ids": receipt_ids,
        "credit_applied_irr": credit_applied,
        "received_irr": received_irr,
        "applied_irr": applied_irr,
        "unapplied_credit_irr": unapplied_credit_irr,
        "replayed": False,
        **bal,
    }


class DeskBatchBooking(BaseModel):
    request: GroupScheduleRequest
    invoice_keys: list[str | None] = Field(max_length=40)


class DeskBatchIn(BaseModel):
    bookings: list[DeskBatchBooking] = Field(default_factory=list, max_length=40)
    patients: list[DeskCheckoutIn] = Field(min_length=2, max_length=40)


@router.post("/desk-batch-checkout")
async def desk_batch_checkout(
    principal: Principal, uow: Uow, body: DeskBatchIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    """Commit all financial documents together. No inter-patient transfers or credit."""
    key = validate_key(idempotency_key)
    rows = body.patients
    plans = {b.request.beneficiary_patient_id: b for b in body.bookings}
    if len(plans) != len(body.bookings) or not plans.keys() <= {r.patient_id for r in rows}:
        raise ValidationFailed("Invalid patient binding", code="invalid_payment")
    if len({r.patient_id for r in rows}) != len(rows) or any(
        not r.post or r.credit or r.accept_unapplied_credit or r.payment_method or r.payment_amount_irr
        or (r.patient_id not in plans and any(not line.appointment_id for line in r.lines)) for r in rows
    ):
        raise ValidationFailed("Invalid reception group", code="invalid_payment")

    for row in rows:
        plan = plans.get(row.patient_id)
        if not plan:
            continue
        catalog = {line.client_line_id: line.service_id for line in plan.request.lines}
        refs = [k for k in plan.invoice_keys if k is not None]
        if (not refs or len(set(refs)) != len(refs) or len(plan.invoice_keys) != len(row.lines)
                or any((k is None) != bool(line.appointment_id)
                       or (k is not None and catalog.get(k) != line.service_id)
                       for line, k in zip(row.lines, plan.invoice_keys))):
            raise ValidationFailed("Invalid appointment binding", code="invalid_payment")

    async def bind(row, bindings, *, replay=False):
        plan = plans.get(row.patient_id)
        if not plan:
            return row
        booked = await schedule_group_in_transaction(
            plan.request, principal, uow, await uow.session.connection(), str(new_uuid7()),
            authorize_only=replay,
        )
        pid = str(row.patient_id)
        if not replay:
            bindings[pid] = {b.client_line_id: b.appointment_id for b in booked.lines}
        lines = [line if k is None else line.model_copy(update={"appointment_id": UUID(bindings[pid][k])})
                 for line, k in zip(row.lines, plan.invoice_keys, strict=True)]
        return row.model_copy(update={"lines": lines})

    async def record():
        bindings = {}
        invoices = {}
        for checkout in sorted(rows, key=lambda r: r.patient_id):
            checkout = await bind(checkout, bindings)
            invoices[str(checkout.patient_id)] = await _create_checkout_invoice(principal, uow, checkout, key)
        return {"invoices": invoices, "bindings": bindings}

    async def authorize_replay(_result):
        finance = SqlFinanceOps(uow.session)
        await _require_ops(finance)
        for checkout in rows:
            checkout = await bind(checkout, _result.get("bindings", {}), replay=True)
            await _desk_extra_permissions(principal, uow, checkout)
            await _require_checkout_permissions(principal, uow, checkout, finance, posted=True,
                payment=bool(checkout.payments), allow_shared=True,
                discounts=any(l.discount_amount or l.discount_percent_bps for l in checkout.lines)
                    or any(p.discount_amount for p in checkout.products))

    result, replayed = await run_idempotent(
        uow, tenant_id=principal.claims.tenant_id, principal_id=principal.claims.principal_id,
        scope="finance.desk_batch_checkout", key=key, request_payload=body.model_dump(mode="json", exclude=set() if plans else {"bookings"}),
        action=record, authorize_replay=authorize_replay)
    return {**result, "replayed": replayed}


@router.post("/desk-checkout")
async def desk_checkout(
    principal: Principal,
    uow: Uow,
    body: DeskCheckoutIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    """Reception one-shot: draft (+ optional discounts) → post → optional CASH/POS pay."""
    key = validate_key(idempotency_key)

    async def _action() -> dict:
        return await _create_checkout_invoice(principal, uow, body, key)

    async def authorize_replay(_result):
        await _desk_extra_permissions(principal, uow, body)
        finance = SqlFinanceOps(uow.session)
        await _require_ops(finance)
        await _require_checkout_permissions(
            principal, uow, body, finance, posted=body.post, payment=bool(body.payment_method or body.payments or body.credit),
            discounts=any(line.discount_amount or line.discount_percent_bps for line in body.lines) or any(p.discount_amount for p in body.products), allow_shared=True,
        )

    result, replayed = await run_idempotent(
        uow,
        tenant_id=principal.claims.tenant_id,
        principal_id=principal.claims.principal_id,
        scope="finance.desk_checkout",
        key=key,
        request_payload=body.model_dump(mode="json", exclude={k for k in ("payments", "products", "credit", "appointment_note") if not getattr(body, k)}),
        action=_action,
        authorize_replay=authorize_replay,
    )
    result = dict(result)
    result["replayed"] = replayed
    return result


@router.get("/patients/{patient_id}/balance")
async def patient_balance(principal: Principal, uow: Uow, patient_id: UUID) -> dict:
    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_INVOICE_VIEW)
    if not SqlPermissionService(uow.session).is_unrestricted(
        await load_scopes(principal,uow,perm.FINANCE_INVOICE_VIEW)
    ):
        raise Forbidden("Patient-wide balance requires unrestricted scope", code="permission_denied")
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    from sqlalchemy import text

    outstanding = 0
    paid = 0
    offset = 0
    page_size = 200
    while True:
        rows = await finance.list_invoices(
            tenant_id=principal.claims.tenant_id,
            patient_id=patient_id,
            status="POSTED",
            limit=page_size,
            offset=offset,
        )
        if not rows:
            break
        for row in rows:
            bal = await finance.invoice_balance(
                tenant_id=principal.claims.tenant_id, invoice_id=row["id"]
            )
            outstanding += bal["outstanding"]
            paid += bal["allocated_total"]
        if len(rows) < page_size:
            break
        offset += page_size
    posted_count = await finance.count_invoices(
        tenant_id=principal.claims.tenant_id,
        patient_id=patient_id,
        status="POSTED",
    )
    # Unapplied patient credit = verified receipts minus net allocations minus refunds.
    credit = await uow.session.execute(
        text(
            """
            SELECT COALESCE(SUM(pr.amount_irr), 0) AS receipt_total,
                   COALESCE((
                     SELECT SUM(
                       CASE WHEN ra.allocation_kind = 'APPLY' THEN ra.amount_irr
                            WHEN ra.allocation_kind = 'REVERSE' THEN -ra.amount_irr
                            ELSE 0 END
                     )
                     FROM receipt_allocations ra
                     JOIN payment_receipts pr2
                       ON pr2.tenant_id = ra.tenant_id AND pr2.id = ra.receipt_id
                     WHERE pr2.tenant_id = :tenant_id
                       AND pr2.credit_beneficiary_patient_id = :patient_id
                   ), 0) AS allocated_total,
                   COALESCE((
                     SELECT SUM(rf.amount_irr)
                     FROM clinic_payment_refunds rf
                     JOIN payment_receipts pr3
                       ON pr3.tenant_id = rf.tenant_id AND pr3.id = rf.original_receipt_id
                     WHERE pr3.tenant_id = :tenant_id
                       AND pr3.credit_beneficiary_patient_id = :patient_id
                   ), 0) AS refunded_total
            FROM payment_receipts pr
            WHERE pr.tenant_id = :tenant_id
              AND pr.credit_beneficiary_patient_id = :patient_id
            """
        ),
        {"tenant_id": principal.claims.tenant_id, "patient_id": patient_id},
    )
    crow = credit.mappings().one()
    patient_credit = max(
        0,
        int(crow["receipt_total"]) - int(crow["allocated_total"]) - int(crow["refunded_total"]),
    )
    return {
        "patient_id": str(patient_id),
        "posted_invoices": posted_count,
        "outstanding_irr": outstanding,
        "allocated_irr": paid,
        "patient_credit_irr": patient_credit,
    }


@router.get("/performance")
async def performance_report(
    principal: Principal, uow: Uow, start_at_utc: datetime, end_at_utc: datetime,
    dimension: Literal["service", "department", "practitioner"] = "department",
) -> dict:
    from clinic_ecosystem.infrastructure.persistence.finance_performance import finance_performance

    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_SUMMARY)
    if not SqlPermissionService(uow.session).is_unrestricted(
        await load_scopes(principal, uow, perm.FINANCE_SUMMARY)
    ):
        raise Forbidden("Performance report requires unrestricted scope", code="permission_denied")
    if (start_at_utc.utcoffset() is None or end_at_utc.utcoffset() is None
            or not timedelta(0) < end_at_utc - start_at_utc <= timedelta(days=31)):
        raise ValidationFailed("Invalid report range", code="invalid_time_range")
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    return await finance_performance(uow.session, finance, tenant=principal.claims.tenant_id,
        start=start_at_utc, end=end_at_utc, dimension=dimension)


class ReceivableDueDateIn(BaseModel):
    due_date: date | None
    expected_revision: int = Field(ge=0, strict=True)
    reason: str = Field(min_length=1, max_length=500, pattern=r"\S")
    supporting_reference: str = Field(min_length=1, max_length=160, pattern=r"\S")


async def _receivable_invoice(principal, uow, finance, invoice_id, *, lock=False):
    invoice = await finance.get_invoice(tenant_id=principal.claims.tenant_id, invoice_id=invoice_id, lock=lock)
    if invoice is None:
        raise NotFound("Invoice not found", code="invoice_not_found")
    await _require_invoice_mutation_scope(principal, uow, finance, perm.FINANCE_INVOICE_VIEW, invoice)
    if invoice["status"] != "POSTED":
        raise Conflict("Only posted receivables can have an agreed due date", code="receivable_unavailable")
    return invoice


@router.get("/receivables/{invoice_id}/due-dates")
async def receivable_due_date_history(principal: Principal, uow: Uow, invoice_id: UUID) -> dict:
    from sqlalchemy import text

    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    await _receivable_invoice(principal, uow, finance, invoice_id)
    rows = (await uow.session.execute(text("""
        SELECT revision, due_date, reason, supporting_reference, recorded_at_utc, recorded_by_user_id,
               p.first_name, p.last_name
        FROM receivable_due_date_versions r
        JOIN user_accounts a ON a.tenant_id=r.tenant_id AND a.id=r.recorded_by_user_id
        JOIN tenant_persons p ON p.tenant_id=a.tenant_id AND p.id=a.person_id
        WHERE r.tenant_id=:tenant AND r.invoice_id=:invoice ORDER BY revision DESC
    """), {"tenant": principal.claims.tenant_id, "invoice": invoice_id})).mappings().all()
    return {"items": [dict(row) for row in rows]}


@router.post("/receivables/{invoice_id}/due-dates")
async def append_receivable_due_date(
    principal: Principal, uow: Uow, invoice_id: UUID, body: ReceivableDueDateIn,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> dict:
    from sqlalchemy import text

    require(await load_granted(principal, uow), perm.FINANCE_ADJUSTMENT)
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    invoice = await _receivable_invoice(principal, uow, finance, invoice_id)
    await _require_invoice_mutation_scope(principal, uow, finance, perm.FINANCE_ADJUSTMENT, invoice)
    tenant = principal.claims.tenant_id
    actor = principal.account.id
    params = {"tenant": tenant, "invoice": invoice_id}

    async def action() -> dict:
        invoice = await _receivable_invoice(principal, uow, finance, invoice_id, lock=True)
        await _require_invoice_mutation_scope(principal, uow, finance, perm.FINANCE_ADJUSTMENT, invoice)
        balance = await finance.invoice_balance(tenant_id=tenant, invoice_id=invoice_id)
        if balance["outstanding"] <= 0:
            raise Conflict("The invoice has no remaining receivable", code="receivable_unavailable")
        current = (await uow.session.execute(text("""
            SELECT revision, due_date FROM receivable_due_date_versions
            WHERE tenant_id=:tenant AND invoice_id=:invoice ORDER BY revision DESC LIMIT 1
        """), params)).mappings().one_or_none()
        revision = current["revision"] if current else 0
        if revision != body.expected_revision:
            raise Conflict("The agreed due date has changed", code="receivable_due_date_stale")
        if body.due_date == (current["due_date"] if current else None):
            raise Conflict("The agreed due date is unchanged", code="receivable_due_date_unchanged")
        revision += 1
        await uow.session.execute(text("""
            INSERT INTO receivable_due_date_versions (
                tenant_id, invoice_id, revision, due_date, reason, supporting_reference, recorded_by_user_id, recorded_at_utc
            ) VALUES (:tenant,:invoice,:revision,:due,:reason,:reference,:actor,:now)
        """), {**params, "revision": revision, "due": body.due_date, "reason": body.reason.strip(),
               "reference": body.supporting_reference.strip(), "actor": actor, "now": datetime.now(timezone.utc)})
        await SqlAuditStore(uow.session).append(
            tenant_id=tenant, actor_type="USER_ACCOUNT", actor_id=actor, operation="finance.receivable_due_date_recorded",
            target_type="invoice", target_id=invoice_id, details={"revision": revision},
        )
        return {"revision": revision, "due_date": body.due_date.isoformat() if body.due_date else None}

    result, replayed = await run_idempotent(
        uow, tenant_id=tenant, principal_id=actor, scope="finance.receivable_due_date",
        key=validate_key(idempotency_key),
        request_payload={"invoice_id": str(invoice_id), **body.model_dump(mode="json")}, action=action,
    )
    return {**result, "replayed": replayed}


@router.get("/receivables")
async def receivables_report(
    principal: Principal, uow: Uow, end_at_utc: datetime,
    department_id: UUID | None = None,
    min_age_days: Annotated[int, Query(ge=0, le=3650)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
    export_all: bool = False,
) -> dict:
    scopes = await load_scopes(principal,uow,perm.FINANCE_SUMMARY)
    departments = department_aggregate_scope(scopes)
    if departments == set() or (departments is not None and department_id is not None and department_id not in departments):
        raise Forbidden("Receivables require a complete department or tenant scope", code="permission_denied")
    if end_at_utc.utcoffset() is None:
        raise ValidationFailed("Invalid cutoff", code="invalid_time_range")
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    if export_all:
        limit,offset = 10_000,0
    result = await finance.posted_receivables(
        tenant_id=principal.claims.tenant_id,cutoff=end_at_utc,department_ids=departments,
        department_id=department_id,min_age_days=min_age_days,limit=limit,offset=offset,
    )
    if export_all and result["total"]>limit:
        raise ValidationFailed("Narrow the report before exporting", code="finance_export_range_too_large")
    return {**result,"has_more":offset+limit<result["total"]}


@router.get("/performed-performance")
async def performed_performance_report(
    principal: Principal, uow: Uow, start_at_utc: datetime, end_at_utc: datetime,
    staff_id: UUID | None = None, service_id: UUID | None = None, department_id: UUID | None = None,
    limit: Annotated[int, Query(ge=1,le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0, export_all: bool = False,
) -> dict:
    from clinic_ecosystem.infrastructure.persistence.performed_finance import performed_finance

    for permission in (perm.FINANCE_SUMMARY,perm.PRACTITIONER_SHARE_REPORT):
        if department_aggregate_scope(await load_scopes(principal,uow,permission)) is not None:
            raise Forbidden("Performed performance requires tenant-wide financial and share scopes",code="permission_denied")
    if (start_at_utc.utcoffset() is None or end_at_utc.utcoffset() is None
            or not timedelta(0)<end_at_utc-start_at_utc<=timedelta(days=31)):
        raise ValidationFailed("Invalid performance range",code="invalid_time_range")
    await _require_ops(SqlFinanceOps(uow.session))
    if export_all:
        limit,offset = 10_000,0
    items = await performed_finance(uow.session,tenant=principal.claims.tenant_id,start=start_at_utc,
        end=end_at_utc,staff=staff_id,service=service_id,department=department_id,limit=limit,offset=offset)
    total = items[0]["total"] if items else 0
    if export_all and total>limit:
        raise ValidationFailed("Narrow the report before exporting",code="finance_export_range_too_large")
    for item in items:
        del item["total"]
    return {"items":items,"performed_count":total,"has_more":offset+limit<total}


@router.get("/summary")
async def finance_summary(
    principal: Principal,
    uow: Uow,
    start_at_utc: Annotated[datetime, Query()],
    end_at_utc: Annotated[datetime, Query()],
) -> dict[str, Any]:
    granted = await load_granted(principal, uow)
    require(granted, perm.FINANCE_SUMMARY)
    finance = SqlFinanceOps(uow.session)
    await _require_ops(finance)
    if (start_at_utc.utcoffset() is None or end_at_utc.utcoffset() is None
            or end_at_utc <= start_at_utc or end_at_utc - start_at_utc > timedelta(days=31)):
        raise ValidationFailed("Invalid summary range", code="invalid_time_range")
    scopes = await load_scopes(principal, uow, perm.FINANCE_SUMMARY)
    departments = department_aggregate_scope(scopes)
    if departments == set():
        raise Forbidden("Finance summary requires a complete department or tenant scope", code="permission_denied")
    return await finance.financial_summary(
        include_method_breakdown=True,
        tenant_id=principal.claims.tenant_id,
        start_at_utc=start_at_utc.astimezone(timezone.utc),
        end_at_utc=end_at_utc.astimezone(timezone.utc),
        department_ids=departments,
    )
