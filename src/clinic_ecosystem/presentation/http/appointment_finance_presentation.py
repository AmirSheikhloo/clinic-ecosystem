"""Presentation facts for authorized appointment read projections."""

from sqlalchemy import text

from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.permissions import appointment_scope_predicate
from clinic_ecosystem.presentation.http.scope_access import load_scopes


def booked_agreement_status(status: str, agreed_amount: int | None) -> str | None:
    if agreed_amount is None:
        return None
    if status in {"CONFIRMED", "CHECKED_IN", "COMPLETED"}:
        return "INVOICE_REQUIRED"
    if status == "NO_SHOW" and agreed_amount == 0:
        return "ZERO_PAYABLE"
    return None


def financial_review_reason(status: str, code: str | None, outstanding: int | None) -> str | None:
    if code == "REFUND_PENDING" and outstanding is not None and outstanding > 0:
        return "این نوبت هم ماندهٔ صورتحساب و هم مبلغ نیازمند بازپرداخت دارد."
    if status == "COMPLETED" and code == "UNPAID":
        return "خدمت انجام شده و دریافت بابت صورتحساب آن ثبت نشده است."
    if code == "UNKNOWN" or (status == "COMPLETED" and code in {None, "NONE"}):
        return "ردیف مالی فعالی برای این نوبت یافت نشد."
    return None


async def eligible_agreed_appointments(principal, uow, finance, tenant_id, rows, agreements):
    """Add a positive issuance hint only to matching in-scope standalone agreements.

    Callers must already hold unrestricted invoice view and have checked finance schema
    and ledger state. The command's draft quote still rechecks the live eligibility.
    """
    candidates = [
        row["appointment_id"] for row in rows
        if booked_agreement_status(row["status"], agreements.get(row["appointment_id"])) == "INVOICE_REQUIRED"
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
