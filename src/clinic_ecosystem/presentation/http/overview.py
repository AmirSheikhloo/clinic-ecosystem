"""Dashboard metrics and global search over authorized data only (Workstream F)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, ValidationFailed
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.persistence.dashboard_ops import SqlDashboardOps
from clinic_ecosystem.infrastructure.persistence.finance_ops import SqlFinanceOps
from clinic_ecosystem.infrastructure.persistence.overview_queries import SqlOverviewQueries
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.infrastructure.persistence.waitlist_ops import SqlWaitlistOps
from clinic_ecosystem.presentation.http.common import load_granted
from clinic_ecosystem.presentation.http.dependencies import (
    AuthenticatedPrincipal,
    get_authenticated_principal,
    get_uow,
)

router = APIRouter(prefix="/api/v1", tags=["overview"])
Principal = Annotated[AuthenticatedPrincipal, Depends(get_authenticated_principal)]
Uow = Annotated[SqlAlchemyUnitOfWork, Depends(get_uow)]

FINANCIAL_STATUS_FA: dict[str, str] = {
    "UNPAID": "پرداخت‌نشده",
    "PARTIAL": "پرداخت ناقص",
    "PAID": "پرداخت‌شده",
    "ZERO_PAYABLE": "بدون مبلغ قابل پرداخت",
    "FULL_REFUND": "عودت کامل",
    "PARTIAL_REFUND": "عودت جزئی",
    "UNKNOWN": "وضعیت مالی نامشخص",
    "NONE": "وضعیت مالی نامشخص",
}

DAY_METRICS = frozenset({"today", "upcoming", "needs_status", "cancelled", "online"})


def _aware(value: datetime, field: str) -> datetime:
    if value.tzinfo is None:
        raise ValidationFailed(f"{field} must include a timezone offset", code="invalid_datetime")
    return value.astimezone(timezone.utc)


class OnlineReviewIn(BaseModel):
    note: str | None = Field(default=None, max_length=500)


@router.get("/dashboard/summary")
async def dashboard_summary(
    principal: Principal,
    uow: Uow,
    start_at_utc: Annotated[datetime, Query()],
    end_at_utc: Annotated[datetime, Query()],
) -> dict:
    """Each section is null when the caller lacks the matching permission."""
    granted = await load_granted(principal, uow)
    start, end = _aware(start_at_utc, "start_at_utc"), _aware(end_at_utc, "end_at_utc")
    if end <= start or (end - start).days > 31:
        raise ValidationFailed("Invalid summary range", code="invalid_time_range")
    queries = SqlOverviewQueries(uow.session)
    tenant_id = principal.claims.tenant_id
    appointments = None
    tomorrow_appointments = None
    allowed_services: set[UUID] | None = set()
    if perm.APPOINTMENTS_LIST in granted:
        from clinic_ecosystem.presentation.http.scope_access import (
            load_scopes,
            scope_service_ids,
        )

        appt_scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
        allowed_services = scope_service_ids(appt_scopes) if appt_scopes else set()
        by_status = await queries.appointment_status_counts(
            tenant_id=tenant_id,
            start_at_utc=start,
            end_at_utc=end,
            service_ids=allowed_services,
        )
        unique_patients = await queries.unique_patient_count(
            tenant_id=tenant_id,
            start_at_utc=start,
            end_at_utc=end,
            service_ids=allowed_services,
        )
        ops_metrics = await queries.operational_metric_counts(
            tenant_id=tenant_id,
            start_at_utc=start,
            end_at_utc=end,
            now_utc=datetime.now(timezone.utc),
            service_ids=allowed_services,
        )
        # Single scoped CHECKED_IN source — never diverge from waiting_room.
        waiting_checked_in = int(by_status.get("CHECKED_IN", 0))
        appointments = {
            "total": ops_metrics["today"],
            "by_status": by_status,
            "unique_patients": unique_patients,
            "waiting_checked_in": waiting_checked_in,
            "upcoming_count": ops_metrics["upcoming"],
            "needs_status_count": ops_metrics["needs_status"],
            "cancelled_count": ops_metrics["cancelled"],
            "online_bookings_today": ops_metrics["online_bookings_today"],
            "online_unreviewed_count": ops_metrics["online_unreviewed_count"],
        }
        # Next calendar period of equal length (for "tomorrow" when the range is one Tehran day).
        span = end - start
        if span.total_seconds() > 0 and span <= timedelta(days=31):
            tomorrow_by = await queries.appointment_status_counts(
                tenant_id=tenant_id,
                start_at_utc=end,
                end_at_utc=end + span,
                service_ids=allowed_services,
            )
            tomorrow_appointments = {
                "total": sum(tomorrow_by.values()),
                "by_status": tomorrow_by,
                "unique_patients": await queries.unique_patient_count(
                    tenant_id=tenant_id,
                    start_at_utc=end,
                    end_at_utc=end + span,
                    service_ids=allowed_services,
                ),
            }
    waiting_room = None
    future_waitlist = None
    if perm.WAITLIST_VIEW in granted or perm.APPOINTMENTS_LIST in granted:
        wait_ops = SqlWaitlistOps(uow.session)
        if await wait_ops.schema_ready():
            # Same scoped CHECKED_IN count as appointments.waiting_checked_in.
            if appointments is not None:
                wr_count = int(appointments["waiting_checked_in"])
            else:
                from clinic_ecosystem.presentation.http.scope_access import (
                    load_scopes,
                    scope_service_ids,
                )

                wr_scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
                wr_services = scope_service_ids(wr_scopes) if wr_scopes else set()
                wr_by = await queries.appointment_status_counts(
                    tenant_id=tenant_id,
                    start_at_utc=start,
                    end_at_utc=end,
                    service_ids=wr_services,
                )
                wr_count = int(wr_by.get("CHECKED_IN", 0))
            waiting_room = {"checked_in_count": wr_count}
            if perm.WAITLIST_VIEW in granted:
                future_waitlist = {
                    "open_count": await wait_ops.future_waitlist_open_count(tenant_id=tenant_id)
                }
    finance = None
    if perm.FINANCE_SUMMARY in granted:
        finance_ops = SqlFinanceOps(uow.session)
        if await finance_ops.schema_ready():
            finance = await finance_ops.financial_summary(
                tenant_id=tenant_id, start_at_utc=start, end_at_utc=end
            )
    return {
        "appointments": appointments,
        "tomorrow_appointments": tomorrow_appointments,
        "waiting_room": waiting_room,
        "future_waitlist": future_waitlist,
        "finance": finance,
        "patients_active": await queries.active_patients(tenant_id)
        if perm.PATIENTS_SEARCH in granted else None,
        "staff_active": await queries.active_staff(tenant_id)
        if perm.STAFF_VIEW in granted else None,
        "services_active": await queries.active_services(tenant_id)
        if perm.CATALOG_SERVICES_READ in granted else None,
        "resources_active": await queries.active_resources(tenant_id)
        if perm.CATALOG_RESOURCES_READ in granted else None,
    }


class FinanceQuickIn(BaseModel):
    patient_id: UUID
    action: str = Field(min_length=2, max_length=32)
    reason_code: str | None = Field(default=None, max_length=64)
    note: str | None = Field(default=None, max_length=500)


@router.get("/dashboard/day")
async def dashboard_day(
    principal: Principal,
    uow: Uow,
    start_at_utc: Annotated[datetime, Query()],
    end_at_utc: Annotated[datetime, Query()],
    metric: Annotated[str, Query()] = "today",
    q: Annotated[str | None, Query(max_length=120)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=50_000)] = 0,
    online_review: Annotated[str | None, Query()] = None,
    booking_channel: Annotated[str | None, Query()] = None,
    gender: Annotated[str | None, Query()] = None,
    national_id: Annotated[str | None, Query(max_length=10)] = None,
    phone: Annotated[str | None, Query(max_length=16)] = None,
    insurance: Annotated[str | None, Query(max_length=32)] = None,
    time_from: Annotated[str | None, Query(max_length=8)] = None,
    time_to: Annotated[str | None, Query(max_length=8)] = None,
    service_id: Annotated[UUID | None, Query()] = None,
    financial_status: Annotated[str | None, Query(max_length=32)] = None,
    ops_status: Annotated[str | None, Query(max_length=32)] = None,
) -> dict:
    """Authoritative operational day dataset with exact metric predicates + pagination."""
    granted = await load_granted(principal, uow)
    if perm.APPOINTMENTS_LIST not in granted:
        return {"items": [], "total": 0, "limit": limit, "offset": offset, "metric": metric}
    from clinic_ecosystem.presentation.http.scope_access import load_scopes, scope_service_ids

    start, end = _aware(start_at_utc, "start_at_utc"), _aware(end_at_utc, "end_at_utc")
    if end <= start or (end - start).days > 31:
        raise ValidationFailed("Invalid day range", code="invalid_time_range")
    if metric not in DAY_METRICS:
        raise ValidationFailed("Invalid metric filter", code="invalid_metric")
    if online_review is not None and online_review not in {"reviewed", "unreviewed", "all"}:
        raise ValidationFailed("Invalid online_review filter", code="invalid_online_review")
    if booking_channel is not None and booking_channel not in {
        "ONLINE_WEB",
        "ONLINE_BOT",
        "MANUAL_STAFF",
    }:
        raise ValidationFailed("Invalid booking_channel filter", code="invalid_booking_channel")
    if metric != "online" and online_review is not None:
        raise ValidationFailed(
            "online_review only valid for metric=online",
            code="invalid_metric_filter",
        )
    scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
    allowed_services = scope_service_ids(scopes) if scopes else set()
    queries = SqlOverviewQueries(uow.session)
    tenant_id = principal.claims.tenant_id
    rows, total = await queries.list_operational_day(
        tenant_id=tenant_id,
        start_at_utc=start,
        end_at_utc=end,
        now_utc=datetime.now(timezone.utc),
        metric=metric,
        q=q,
        limit=limit,
        offset=offset,
        service_ids=allowed_services,
        online_review=None if online_review in {None, "all"} else online_review,
        booking_channel=booking_channel,
        gender=gender,
        national_id=national_id,
        phone=phone,
        insurance=insurance,
        time_from=time_from,
        time_to=time_to,
        service_id=service_id,
        financial_status=financial_status,
        ops_status=ops_status,
    )
    patient_ids = [r["patient_profile_id"] for r in rows]
    insurance_by_patient = await queries.insurance_labels_for_patients(
        tenant_id=tenant_id, patient_ids=patient_ids
    )
    finance_by_appt: dict[UUID, dict] = {}
    # Fail-closed: finance enrichment only with invoice-view permission + ops schema.
    if perm.FINANCE_INVOICE_VIEW in granted and rows:
        finance_ops = SqlFinanceOps(uow.session)
        if await finance_ops.schema_ready():
            finance_by_appt = await finance_ops.balances_for_appointments(
                tenant_id=tenant_id,
                appointment_ids=[r["appointment_id"] for r in rows],
            )
    items: list[dict] = []
    for r in rows:
        resources = list(r.get("resource_names") or [])
        fin = finance_by_appt.get(r["appointment_id"])
        item: dict = {
            "appointment_id": str(r["appointment_id"]),
            "patient_profile_id": str(r["patient_profile_id"]),
            "patient_first_name": r["patient_first_name"],
            "patient_last_name": r["patient_last_name"],
            "service_id": str(r["service_id"]),
            "service_name": r["service_name"],
            "status": r["status"],
            "scheduled_start_at_utc": r["scheduled_start_at_utc"].isoformat(),
            "scheduled_end_at_utc": r["scheduled_end_at_utc"].isoformat(),
            "created_at_utc": r["created_at_utc"].isoformat() if r.get("created_at_utc") else None,
            "booking_channel": r["booking_channel"],
            "capacity_pool": r["capacity_pool"],
            "aggregate_version": r["aggregate_version"],
            "resource_names": resources,
            "national_id_masked": r.get("national_id_masked"),
            "patient_phone_masked": r.get("patient_phone_masked"),
            "insurance_label": insurance_by_patient.get(r["patient_profile_id"]),
            # First PRACTITIONER only — never fall back to room/device names.
            "practitioner_name": r.get("practitioner_name"),
            "online_reviewed": bool(r.get("online_reviewed")),
        }
        if fin is not None:
            code = fin.get("financial_status")
            item["financial_status_code"] = code
            item["financial_status_label"] = FINANCIAL_STATUS_FA.get(str(code), str(code))
            item["outstanding_irr"] = fin.get("outstanding")
            method = fin.get("payment_method")
            if method == "CASH":
                item["payment_method_label"] = "نقدی"
            elif method == "POS":
                item["payment_method_label"] = "دستگاه پوز"
            elif method:
                item["payment_method_label"] = str(method)
            # Ops done without settled finance → receptionist warning.
            if r["status"] == "COMPLETED" and code in {None, "UNPAID", "UNKNOWN", "NONE"}:
                item["finance_review_required"] = True
        elif r["status"] == "COMPLETED":
            item["finance_review_required"] = True
            item["financial_status_code"] = "UNKNOWN"
            item["financial_status_label"] = FINANCIAL_STATUS_FA["UNKNOWN"]
        items.append(item)
    return {
        "items": items,
        "total": total,
        "limit": limit,
        "offset": offset,
        "metric": metric,
    }


@router.post("/dashboard/online-bookings/{appointment_id}/review")
async def review_online_booking(
    appointment_id: UUID,
    principal: Principal,
    uow: Uow,
    body: OnlineReviewIn | None = None,
) -> dict:
    """Mark an online CONFIRMED booking as reviewed (idempotent)."""
    granted = await load_granted(principal, uow)
    if perm.APPOINTMENTS_LIST not in granted:
        from fastapi import HTTPException, status

        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"error": "permission_denied", "message": "Permission denied"},
        )
    ops = SqlDashboardOps(uow.session)
    if not await ops.reviews_schema_ready():
        raise Conflict("Online booking reviews schema unavailable", code="ops_schema_unavailable")
    tenant_id = principal.claims.tenant_id
    if not await ops.appointment_is_online_confirmed(
        tenant_id=tenant_id, appointment_id=appointment_id
    ):
        raise NotFound("Online confirmed appointment not found", code="appointment_not_found")
    note = body.note if body else None
    row, created = await ops.upsert_review(
        tenant_id=tenant_id,
        appointment_id=appointment_id,
        reviewer_user_id=principal.account.id,
        now=datetime.now(timezone.utc),
        note=note,
    )
    await uow.commit()
    return {
        "appointment_id": str(appointment_id),
        "review_id": str(row["id"]),
        "reviewed_by_user_id": str(row["reviewed_by_user_id"]),
        "reviewed_at_utc": row["reviewed_at_utc"].isoformat(),
        "note": row.get("note"),
        "created": created,
    }


@router.post("/dashboard/appointments/{appointment_id}/finance-quick")
async def finance_quick(
    appointment_id: UUID,
    principal: Principal,
    uow: Uow,
    body: FinanceQuickIn,
) -> dict:
    """Receptionist Persian quick finance actions (CASH/POS mark paid; REFUND stub path)."""
    granted = await load_granted(principal, uow)
    action = body.action.strip().upper()
    if action == "CARD_TO_CARD":
        raise ValidationFailed(
            "کارت‌به‌کارت در این محیط آزمایشی فعال نیست",
            code="card_to_card_disabled",
        )
    if action == "MORE":
        raise ValidationFailed("از مسیر جزئیات مالی استفاده کنید", code="use_finance_detail")
    if action not in {"UNPAID", "CASH", "POS", "REFUND"}:
        raise ValidationFailed("اقدام مالی نامعتبر", code="invalid_finance_action")
    if action in {"CASH", "POS"} and perm.FINANCE_RECEIPT_RECORD not in granted:
        from fastapi import HTTPException, status

        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"error": "permission_denied", "message": "Permission denied"},
        )
    if action == "REFUND" and perm.FINANCE_REFUND not in granted:
        from fastapi import HTTPException, status

        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"error": "permission_denied", "message": "Permission denied"},
        )
    if action == "UNPAID" and perm.FINANCE_INVOICE_VIEW not in granted:
        from fastapi import HTTPException, status

        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"error": "permission_denied", "message": "Permission denied"},
        )

    finance = SqlFinanceOps(uow.session)
    if not await finance.schema_ready():
        raise Conflict("طرح مالی در دسترس نیست", code="ops_schema_unavailable")
    tenant_id = principal.claims.tenant_id
    if body.patient_id is None:
        raise ValidationFailed("شناسه بیمار الزامی است", code="missing_patient")

    if action == "UNPAID":
        return {
            "appointment_id": str(appointment_id),
            "action": action,
            "financial_status_code": "UNPAID",
            "financial_status_label": FINANCIAL_STATUS_FA["UNPAID"],
            "payment_method_label": None,
        }

    now = datetime.now(timezone.utc)
    if action in {"CASH", "POS"}:
        invoice_id = await finance.invoice_id_for_appointment(
            tenant_id=tenant_id, appointment_id=appointment_id
        )
        if invoice_id is None:
            raise NotFound("صورتحساب مرتبط یافت نشد", code="invoice_not_found")
        inv = await finance.get_invoice(tenant_id=tenant_id, invoice_id=invoice_id)
        if inv is None or inv["status"] != "POSTED":
            raise Conflict("صورتحساب باید ثبت‌شده باشد", code="invoice_not_posted")
        if inv["beneficiary_patient_id"] != body.patient_id:
            raise ValidationFailed("بیمار با صورتحساب هم‌خوان نیست", code="patient_mismatch")
        bal = await finance.invoice_balance(tenant_id=tenant_id, invoice_id=invoice_id)
        outstanding = int(bal["outstanding"])
        if outstanding <= 0:
            return {
                "appointment_id": str(appointment_id),
                "action": action,
                "financial_status_code": "PAID",
                "financial_status_label": FINANCIAL_STATUS_FA["PAID"],
                "payment_method_label": "نقدی" if action == "CASH" else "دستگاه پوز",
            }
        lines = await finance.list_lines(tenant_id=tenant_id, invoice_id=invoice_id)
        active = [ln for ln in lines if ln.get("line_status") == "ACTIVE"]
        if not active:
            raise Conflict("سطر فعال صورتحساب نیست", code="no_active_lines")
        # Allocate full outstanding to the first active line (desk-quick path).
        shift = await finance.open_shift(tenant_id=tenant_id)
        await finance.record_cash_or_pos_receipt(
            tenant_id=tenant_id,
            patient_id=body.patient_id,
            amount_irr=outstanding,
            payment_method=action,
            department_id=inv.get("department_id"),
            shift_id=shift,
            user_id=principal.account.id,
            invoice_id=invoice_id,
            allocations=[{"invoice_line_id": active[0]["id"], "amount_irr": outstanding}],
            now=now,
        )
        await uow.commit()
        return {
            "appointment_id": str(appointment_id),
            "action": action,
            "financial_status_code": "PAID",
            "financial_status_label": FINANCIAL_STATUS_FA["PAID"],
            "payment_method_label": "نقدی" if action == "CASH" else "دستگاه پوز",
            "amount_irr": outstanding,
            "note": body.note,
        }

    # REFUND — require existing receipt; create reverse allocation via finance refund helper.
    refunded = await finance.quick_refund_for_appointment(
        tenant_id=tenant_id,
        appointment_id=appointment_id,
        patient_id=body.patient_id,
        user_id=principal.account.id,
        reason_code=body.reason_code or "OTHER",
        note=body.note,
        now=now,
    )
    await uow.commit()
    return {
        "appointment_id": str(appointment_id),
        "action": action,
        "financial_status_code": refunded.get("financial_status", "PARTIAL_REFUND"),
        "financial_status_label": FINANCIAL_STATUS_FA.get(
            str(refunded.get("financial_status", "PARTIAL_REFUND")),
            "عودت وجه",
        ),
        "payment_method_label": "عودت وجه",
        "refund_id": str(refunded["refund_id"]) if refunded.get("refund_id") else None,
        "reason_code": body.reason_code,
        "note": body.note,
    }


@router.get("/search")
async def global_search(
    principal: Principal,
    uow: Uow,
    q: Annotated[str, Query(min_length=2, max_length=120)],
) -> dict:
    granted = await load_granted(principal, uow)
    queries = SqlOverviewQueries(uow.session)
    tenant_id = principal.claims.tenant_id
    term = q.strip()
    if len(term) < 2:
        raise ValidationFailed("Search term is too short", code="query_too_short")
    results: list[dict] = []
    if perm.PATIENTS_SEARCH in granted:
        for r in await queries.search_patients(tenant_id=tenant_id, q=term, limit=5):
            results.append({
                "kind": "patient", "id": str(r["id"]),
                "title": f"{r['first_name']} {r['last_name']}",
                "subtitle": r["dossier_number"],
            })
    if perm.STAFF_VIEW in granted:
        for r in await queries.search_staff(tenant_id=tenant_id, q=term, limit=5):
            results.append({
                "kind": "staff", "id": str(r["id"]),
                "title": f"{r['first_name']} {r['last_name']}", "subtitle": r["staff_kind"],
            })
    if perm.CATALOG_SERVICES_READ in granted:
        for r in await queries.search_services(tenant_id=tenant_id, q=term, limit=5):
            results.append({
                "kind": "service", "id": str(r["id"]),
                "title": r["service_name"], "subtitle": r["service_code"],
            })
    return {"items": results}
