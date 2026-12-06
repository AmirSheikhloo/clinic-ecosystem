"""Shared financial warning copy for authorized appointment read projections."""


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
