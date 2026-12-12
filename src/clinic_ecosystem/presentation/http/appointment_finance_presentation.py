"""Presentation facts for authorized appointment read projections."""

from sqlalchemy import text

from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.permissions import appointment_scope_predicate
from clinic_ecosystem.presentation.http.scope_access import load_scopes


def financial_review_reason(status: str, code: str | None, outstanding: int | None) -> str | None:
    if code == "REFUND_PENDING" and outstanding is not None and outstanding > 0:
        return "این نوبت هم ماندهٔ صورتحساب و هم مبلغ نیازمند بازپرداخت دارد."
    if status == "COMPLETED" and code == "UNPAID":
        return "خدمت انجام شده و دریافت بابت صورتحساب آن ثبت نشده است."
    if code == "FINANCE_REVIEW":
        return "برای نوبت انجام‌شده ردیف مالی فعالی یافت نشد. سند مبلغ و سوابق دریافت را با مسئول مالی تطبیق دهید."
    return None


async def appointment_finance_projection(finance, tenant_id, rows, *, evidence_ready):
    balances = await finance.balances_for_appointments(
        tenant_id=tenant_id, appointment_ids=[row["appointment_id"] for row in rows],
    )
    missing = [row["appointment_id"] for row in rows if row["appointment_id"] not in balances]
    unbilled = await finance.appointment_no_document_statuses(
        tenant_id=tenant_id, appointment_ids=missing,
    ) if evidence_ready else {}
    return balances, unbilled


def appointment_finance_status(appointment_id, balances, unbilled):
    balance = balances.get(appointment_id)
    if balance is not None:
        return "DRAFT" if balance.get("draft_only") else balance["financial_status"]
    return unbilled.get(appointment_id, "UNKNOWN")


async def eligible_agreed_appointments(principal, uow, finance, tenant_id, rows, agreements):
    """Add a positive issuance hint only to matching in-scope standalone agreements.

    Callers must already hold unrestricted invoice view and have checked finance schema
    and ledger state. The command's draft quote still rechecks the live eligibility.
    """
    candidates = [
        row["appointment_id"] for row in rows
        if row["status"] in {"CONFIRMED", "CHECKED_IN", "COMPLETED"} and row["appointment_id"] in agreements
    ]
    if not candidates:
        return set()
    params = {"tenant": tenant_id, "appointments": candidates}
    detail_scope = await load_scopes(principal, uow, perm.APPOINTMENTS_VIEW_DETAILS)
    draft_scope = await load_scopes(principal, uow, perm.FINANCE_INVOICE_DRAFT)
    if not detail_scope or not draft_scope:
        return set()
    details = appointment_scope_predicate(detail_scope, params, bind_name="detail_scopes")
    drafts = appointment_scope_predicate(draft_scope, params, bind_name="draft_scopes")
    scoped = (await uow.session.scalars(text(f"""
        SELECT a.id FROM appointments a WHERE a.tenant_id=:tenant AND a.id=ANY(:appointments)
          AND ({details}) AND ({drafts})
    """), params)).all()
    invoiced = await finance.appointments_with_active_invoices(tenant_id=tenant_id, appointment_ids=scoped)
    grouped = await finance.appointments_in_reception_groups(tenant_id=tenant_id, appointment_ids=scoped)
    return set(scoped) - invoiced - grouped
