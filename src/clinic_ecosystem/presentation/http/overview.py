"""Dashboard metrics and global search over authorized data only (Workstream F)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query
from pydantic import BaseModel, Field
from sqlalchemy import text

from clinic_ecosystem.application.shared.errors import Conflict, NotFound, ValidationFailed
from clinic_ecosystem.application.shared.idempotent import run_idempotent, validate_key
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.domain.identity.national_id import (
    is_valid_national_id_checksum,
    normalize_ascii_digits,
)
from clinic_ecosystem.infrastructure.crypto.pii_box import (
    CryptoUnavailable,
    load_pii_keys,
    normalize_phone_e164,
)
from clinic_ecosystem.infrastructure.persistence.dashboard_ops import SqlDashboardOps
from clinic_ecosystem.infrastructure.persistence.appointment_admin import SqlAppointmentAdmin
from clinic_ecosystem.infrastructure.persistence.finance_ops import SqlFinanceOps
from clinic_ecosystem.infrastructure.persistence.permissions import (
    SqlPermissionService, appointment_scope_predicate, department_aggregate_scope,
)
from clinic_ecosystem.infrastructure.persistence.overview_queries import SqlOverviewQueries
from clinic_ecosystem.infrastructure.persistence.person_identifiers import SqlPersonIdentifierStore
from clinic_ecosystem.infrastructure.persistence.person_phones import SqlPersonPhoneStore
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.infrastructure.persistence.waitlist_ops import SqlWaitlistOps
from clinic_ecosystem.presentation.http.appointment_finance_presentation import booked_agreement_status, eligible_agreed_appointments, financial_review_reason
from clinic_ecosystem.presentation.http.appointment_notes import appointments_with_notes
from clinic_ecosystem.presentation.http.common import load_granted
from clinic_ecosystem.presentation.http.scope_access import load_scopes, require_object_scope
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
    "ZERO_PAYABLE": "بدون هزینه",
    "NO_PAYMENT": "بدون پرداخت",
    "FULL_REFUND": "بازپرداخت کامل",
    "PARTIAL_REFUND": "بازپرداخت جزئی",
    "REFUND_PENDING": "نیازمند بازپرداخت",
    "UNKNOWN": "وضعیت مالی نامشخص",
    "PACKAGE_COVERED": "ثبت در بسته درمان",
    "INVOICE_REQUIRED": "مبلغ توافق‌شده",
    "DRAFT": "پیش‌نویس",
    "NONE": "وضعیت مالی نامشخص",
}

PAYMENT_METHOD_FA: dict[str, str] = {
    "CASH": "نقدی",
    "POS": "دستگاه پوز",
    "CARD_TO_CARD": "کارت‌به‌کارت",
    "MANUAL_CARD_TRANSFER": "کارت‌به‌کارت (ثبت دستی)",
    "REFUND": "بازپرداخت وجه",
    "MIXED": "پرداخت ترکیبی",
}

DAY_METRICS = frozenset({"today", "upcoming", "needs_status", "cancelled", "online"})

_ARABIC_YE_KAF = str.maketrans({"ي": "ی", "ك": "ک", "ة": "ه"})


def _aware(value: datetime, field: str) -> datetime:
    if value.tzinfo is None:
        raise ValidationFailed(f"{field} must include a timezone offset", code="invalid_datetime")
    return value.astimezone(timezone.utc)


def _normalize_name_query(value: str) -> str:
    return " ".join(normalize_ascii_digits(value).translate(_ARABIC_YE_KAF).split())


def _looks_like_complete_national_id(raw: str) -> str | None:
    digits = normalize_ascii_digits(raw).strip()
    if len(digits) == 10 and digits.isascii() and digits.isdecimal() and is_valid_national_id_checksum(digits):
        return digits
    return None


def _looks_like_complete_mobile(raw: str) -> str | None:
    if any(ch not in "0123456789 +-()." for ch in normalize_ascii_digits(raw).strip()):
        return None
    try:
        return normalize_phone_e164(raw)
    except ValueError:
        return None


async def _resolve_patient_ids_for_day(
    *,
    uow: SqlAlchemyUnitOfWork,
    tenant_id: UUID,
    q: str | None,
    national_id: str | None,
    phone: str | None,
) -> tuple[str | None, list[UUID] | None]:
    """Resolve exact NID/phone via HMAC; return (name_q, patient_ids).

    Raw identifiers are never forwarded into SQL LIKE clauses or left in
    ordinary query-path filters after resolution.
    """
    ids: list[UUID] | None = None

    def _merge(next_ids: list[UUID]) -> None:
        nonlocal ids
        if ids is None:
            ids = next_ids
        else:
            allowed = set(ids)
            ids = [x for x in next_ids if x in allowed]

    keys = None
    try:
        keys = load_pii_keys()
    except CryptoUnavailable:
        keys = None

    # Advanced filters: exact HMAC only when complete+valid.
    if national_id and national_id.strip():
        nid = _looks_like_complete_national_id(national_id)
        if nid is None or keys is None:
            return None, []
        hit = await SqlPersonIdentifierStore(uow.session).lookup_exact(
            tenant_id=tenant_id,
            id_type="IR_NATIONAL_ID",
            issuing_country_or_authority="IR",
            normalized_value=nid,
            keys=keys,
        )
        if hit is None or hit.patient_profile_id is None:
            return None, []
        _merge([hit.patient_profile_id])

    if phone and phone.strip():
        e164 = _looks_like_complete_mobile(phone)
        if e164 is None or keys is None:
            return None, []
        hits = await SqlPersonPhoneStore(uow.session).search_by_phone(
            tenant_id=tenant_id, phone=e164, keys=keys, limit=50
        )
        found = [h.patient_profile_id for h in hits if h.patient_profile_id is not None]
        if not found:
            return None, []
        _merge(found)

    name_q: str | None = None
    if q and q.strip():
        term = _normalize_name_query(q)
        nid = _looks_like_complete_national_id(term)
        e164 = None if nid else _looks_like_complete_mobile(term)
        if nid is not None:
            if keys is None:
                return None, []
            hit = await SqlPersonIdentifierStore(uow.session).lookup_exact(
                tenant_id=tenant_id,
                id_type="IR_NATIONAL_ID",
                issuing_country_or_authority="IR",
                normalized_value=nid,
                keys=keys,
            )
            if hit is None or hit.patient_profile_id is None:
                return None, []
            _merge([hit.patient_profile_id])
        elif e164 is not None:
            if keys is None:
                return None, []
            hits = await SqlPersonPhoneStore(uow.session).search_by_phone(
                tenant_id=tenant_id, phone=e164, keys=keys, limit=50
            )
            found = [h.patient_profile_id for h in hits if h.patient_profile_id is not None]
            if not found:
                return None, []
            _merge(found)
        else:
            name_q = term if len(term) >= 2 else None

    return name_q, ids


class OnlineReviewIn(BaseModel):
    note: str | None = Field(default=None, max_length=500)


@router.get("/dashboard/my-schedule")
async def dashboard_my_schedule(principal: Principal, uow: Uow, start_at_utc: datetime, end_at_utc: datetime) -> dict:
    granted = await load_granted(principal, uow)
    start, end = _aware(start_at_utc, "start_at_utc"), _aware(end_at_utc, "end_at_utc")
    if not timedelta(0) < end-start <= timedelta(hours=25):
        raise ValidationFailed("Schedule requires one calendar day", code="invalid_time_range")
    if perm.APPOINTMENTS_LIST not in granted:
        return {"items": [], "assigned": False}
    tenant = principal.claims.tenant_id
    if not (await uow.session.scalar(text("SELECT to_regclass('public.staff_practitioner_resources') IS NOT NULL"))):
        return {"items": [], "assigned": False}
    resource = await uow.session.scalar(text("""
        SELECT m.bookable_resource_id FROM staff_practitioner_resources m
        JOIN staff_profiles sp ON sp.tenant_id=m.tenant_id AND sp.id=m.staff_profile_id
        WHERE m.tenant_id=:tenant AND sp.person_id=:person AND m.is_active AND sp.is_active
    """), {"tenant":tenant,"person":principal.account.person_id})
    if resource is None:
        return {"items": [], "assigned": False}
    scopes = await load_scopes(principal,uow,perm.APPOINTMENTS_LIST)
    details_scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_VIEW_DETAILS)
    history_scopes = await load_scopes(principal, uow, perm.PATIENTS_VIEW_HISTORY)
    full_profile = SqlPermissionService(uow.session).is_unrestricted(
        await load_scopes(principal, uow, perm.PATIENTS_VIEW_PROFILE)
    )
    params = {"tenant": tenant, "start": start, "end": end, "resource": resource}
    detail_sql = appointment_scope_predicate(details_scopes, params, bind_name="detail_scope_rows")
    history_sql = appointment_scope_predicate(history_scopes, params, bind_name="history_scope_rows")
    scope_sql = appointment_scope_predicate(scopes, params)
    rows = (await uow.session.execute(text(f"""
        SELECT a.id, a.scheduled_start_at_utc, a.status, s.service_name, s.id AS service_id,
          CASE WHEN ({detail_sql}) THEN concat_ws(' ', person.first_name,person.last_name) END AS patient_name,
          CASE WHEN ({detail_sql}) THEN p.id END AS patient_id,
          ({detail_sql}) AS can_view_details, ({history_sql}) AS can_view_history
        FROM appointments a
        JOIN services s ON s.tenant_id=a.tenant_id AND s.id=a.service_id
        JOIN patient_profiles p ON p.tenant_id=a.tenant_id AND p.id=a.beneficiary_patient_id
        JOIN tenant_persons person ON person.tenant_id=p.tenant_id AND person.id=p.person_id
        WHERE a.tenant_id=:tenant AND a.scheduled_start_at_utc>=:start AND a.scheduled_start_at_utc<:end
          AND EXISTS (SELECT 1 FROM appointment_resource_allocations ra WHERE ra.tenant_id=a.tenant_id
            AND ra.appointment_id=a.id AND ra.resource_id=:resource)
          AND ({scope_sql})
        ORDER BY a.scheduled_start_at_utc,a.id
    """), params)).mappings().all()
    return {"assigned": True, "can_view_full_profile": full_profile, "items": [dict(row) for row in rows]}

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
    appt_scopes = []
    if perm.APPOINTMENTS_LIST in granted:
        appt_scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
        by_status = await queries.appointment_status_counts(
            tenant_id=tenant_id,
            start_at_utc=start,
            end_at_utc=end,
            scopes=appt_scopes,
        )
        unique_patients = await queries.unique_patient_count(
            tenant_id=tenant_id,
            start_at_utc=start,
            end_at_utc=end,
            scopes=appt_scopes,
        )
        ops_metrics = await queries.operational_metric_counts(
            tenant_id=tenant_id,
            start_at_utc=start,
            end_at_utc=end,
            now_utc=datetime.now(timezone.utc),
            scopes=appt_scopes,
        )
        appointments = {
            "total": ops_metrics["today"],
            "by_status": by_status,
            "unique_patients": unique_patients,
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
                scopes=appt_scopes,
            )
            tomorrow_appointments = {
                "total": sum(tomorrow_by.values()),
                "by_status": tomorrow_by,
                "unique_patients": await queries.unique_patient_count(
                    tenant_id=tenant_id,
                    start_at_utc=end,
                    end_at_utc=end + span,
                    scopes=appt_scopes,
                ),
            }
    future_waitlist = None
    if perm.WAITLIST_VIEW in granted:
        wait_ops = SqlWaitlistOps(uow.session)
        if await wait_ops.schema_ready():
            future_waitlist = {
                "open_count": (await wait_ops.status_counts(tenant_id=tenant_id, q=None,
                    scopes=await load_scopes(principal, uow, perm.WAITLIST_VIEW))).get("OPEN", 0)
            }
    finance = None
    finance_departments = department_aggregate_scope(await load_scopes(principal, uow, perm.FINANCE_SUMMARY)) \
        if perm.FINANCE_SUMMARY in granted else set()
    if finance_departments is None or finance_departments:
        finance_ops = SqlFinanceOps(uow.session)
        if await finance_ops.schema_ready():
            finance = await finance_ops.financial_summary(
                tenant_id=tenant_id, start_at_utc=start, end_at_utc=end, department_ids=finance_departments,
            )
            finance.update(await finance_ops.posted_receivable_totals(
                tenant_id=tenant_id, cutoff=min(end, datetime.now(timezone.utc)), department_ids=finance_departments,
            ))
            finance["department_scoped"] = finance_departments is not None
    new_patients = None
    clinic_patients = perm.PATIENTS_SEARCH in granted and SqlPermissionService(uow.session).is_unrestricted(
        await load_scopes(principal,uow,perm.PATIENTS_SEARCH))
    if clinic_patients:
        new_patients = await uow.session.scalar(text("""
            SELECT count(*) FROM patient_profiles
            WHERE tenant_id=:tenant AND created_at_utc>=:start AND created_at_utc<:end
        """), {"tenant":tenant_id,"start":start,"end":end})
    departments = None
    department_scopes = []
    if appointments is not None:
        for permission in (perm.DEPARTMENTS_VIEW, perm.DEPARTMENTS_MANAGE):
            if permission in granted:
                department_scopes.extend(await load_scopes(principal, uow, permission))
    if department_scopes and await uow.session.scalar(text("SELECT to_regclass('public.departments') IS NOT NULL")):
        departments = await queries.department_activity(
            tenant_id=tenant_id, start_at_utc=start, end_at_utc=end,
            appointment_scopes=appt_scopes, department_scopes=department_scopes,
        )
    return {
        "new_patients": new_patients,
        "departments": departments,
        "appointments": appointments,
        "tomorrow_appointments": tomorrow_appointments,
        "future_waitlist": future_waitlist,
        "finance": finance,
        "patients_active": await queries.active_patients(tenant_id)
        if clinic_patients else None,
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
    patient_id: Annotated[list[UUID] | None, Query()] = None,
) -> dict:
    """Authoritative operational day dataset with exact metric predicates + pagination."""
    granted = await load_granted(principal, uow)
    if perm.APPOINTMENTS_LIST not in granted:
        return {"items": [], "total": 0, "limit": limit, "offset": offset, "metric": metric}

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
    if national_id is not None or phone is not None:
        raise ValidationFailed(
            "Raw national_id/phone are not accepted on day GET; resolve via patient_id",
            code="raw_identifier_rejected",
        )
    if metric != "online" and online_review is not None:
        raise ValidationFailed(
            "online_review only valid for metric=online",
            code="invalid_metric_filter",
        )
    appt_scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
    queries = SqlOverviewQueries(uow.session)
    tenant_id = principal.claims.tenant_id
    # Resolve exact NID/phone via HMAC before pagination; never LIKE masked fields.
    # Prefer UUID patient_id from the client (POST lookup upstream) so raw NID/phone
    # never appear in ordinary GET query logs.
    name_q, resolved_ids = await _resolve_patient_ids_for_day(
        uow=uow,
        tenant_id=tenant_id,
        q=q,
        national_id=national_id,
        phone=phone,
    )
    patient_ids = resolved_ids
    if patient_id:
        incoming = list(patient_id)
        if patient_ids is None:
            patient_ids = incoming
        else:
            allowed = set(patient_ids)
            patient_ids = [x for x in incoming if x in allowed]
    # Absence cannot be inferred from a scope-filtered or unavailable ledger.
    finance_ops = SqlFinanceOps(uow.session)
    can_view_finance = perm.FINANCE_INVOICE_VIEW in granted and SqlPermissionService(uow.session).is_unrestricted(
        await load_scopes(principal, uow, perm.FINANCE_INVOICE_VIEW)
    )
    if financial_status and (not can_view_finance or not await finance_ops.schema_ready()):
        return {"items": [], "total": 0, "limit": limit, "offset": offset, "metric": metric}
    allow_no_payment_projection = can_view_finance and await finance_ops.no_payment_evidence_ready()
    allow_agreement_projection = can_view_finance and await finance_ops.booking_agreements_ready()
    rows, total = await queries.list_operational_day(
        tenant_id=tenant_id,
        start_at_utc=start,
        end_at_utc=end,
        now_utc=datetime.now(timezone.utc),
        metric=metric,
        q=name_q,
        limit=limit,
        offset=offset,
        scopes=appt_scopes,
        online_review=None if online_review in {None, "all"} else online_review,
        booking_channel=booking_channel,
        gender=gender,
        national_id=None,
        phone=None,
        insurance=insurance,
        time_from=time_from,
        time_to=time_to,
        service_id=service_id,
        financial_status=financial_status,
        allow_no_payment_projection=allow_no_payment_projection,
        allow_agreement_projection=allow_agreement_projection,
        ops_status=ops_status,
        patient_profile_ids=patient_ids,
    )
    patient_ids = [r["patient_profile_id"] for r in rows]
    insurance_by_patient = await queries.insurance_labels_for_patients(
        tenant_id=tenant_id, patient_ids=patient_ids
    )
    finance_by_appt: dict[UUID, dict] = {}
    # This aggregate is tenant-wide and has no invoice-scope filter.
    finance_projected = bool(can_view_finance and rows and await finance_ops.schema_ready())
    if finance_projected:
        finance_by_appt = await finance_ops.balances_for_appointments(
            tenant_id=tenant_id,
            appointment_ids=[r["appointment_id"] for r in rows],
        )
    no_payment_ids: set[UUID] = set()
    if allow_no_payment_projection:
        no_payment_ids = await finance_ops.cancelled_without_recorded_finance(
            tenant_id=tenant_id,
            appointment_ids=[r["appointment_id"] for r in rows if r["status"] == "CANCELLED"],
        )
    agreed_amounts = await finance_ops.agreed_booking_prices(
        tenant_id=tenant_id, appointment_ids=[r["appointment_id"] for r in rows if r["appointment_id"] not in finance_by_appt],
    ) if allow_agreement_projection else {}
    draft_eligible = await eligible_agreed_appointments(
        principal, uow, finance_ops, tenant_id, rows, agreed_amounts,
    ) if finance_projected else set()
    with_notes = await appointments_with_notes(principal, uow, [r["appointment_id"] for r in rows])
    items: list[dict] = []
    for r in rows:
        resources = list(r.get("resource_names") or [])
        fin = finance_by_appt.get(r["appointment_id"])
        agreement_status = booked_agreement_status(r["status"], agreed_amounts.get(r["appointment_id"]))
        item: dict = {
            "appointment_id": str(r["appointment_id"]),
            "patient_profile_id": str(r["patient_profile_id"]),
            "patient_first_name": r["patient_first_name"],
            "patient_last_name": r["patient_last_name"],
            "service_id": str(r["service_id"]),
            "service_name": r["service_name"],
            "has_operational_notes": r["appointment_id"] in with_notes,
            "status": "CONFIRMED" if r["status"] == "CHECKED_IN" else r["status"],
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
            code = "DRAFT" if fin.get("draft_only") else fin.get("financial_status")
            item["financial_status_code"] = code
            item["financial_status_label"] = FINANCIAL_STATUS_FA.get(str(code), str(code))
            item["outstanding_irr"] = None if code == "DRAFT" else fin.get("outstanding")
            item["pending_refund_irr"] = fin.get("pending_refund_irr")
            method = fin.get("payment_method")
            if method:
                item["payment_method_label"] = PAYMENT_METHOD_FA.get(
                    str(method), str(method)
                )
            reason = financial_review_reason(item["status"], code, item["outstanding_irr"])
            if reason:
                item["finance_review_required"] = True
                item["finance_review_reason"] = reason
        elif r["appointment_id"] in no_payment_ids:
            item["financial_status_code"] = "NO_PAYMENT"
            item["financial_status_label"] = FINANCIAL_STATUS_FA["NO_PAYMENT"]
            item["outstanding_irr"] = 0
        elif agreement_status:
            item["financial_status_code"] = agreement_status
            item["financial_status_label"] = FINANCIAL_STATUS_FA[agreement_status]
            item["finance_draft_eligible"] = r["appointment_id"] in draft_eligible
        elif r["status"] == "COMPLETED":
            item["finance_review_required"] = True
            item["financial_status_code"] = "UNKNOWN"
            item["financial_status_label"] = FINANCIAL_STATUS_FA["UNKNOWN"]
            if finance_projected:
                item["finance_review_reason"] = financial_review_reason(item["status"], "UNKNOWN", None)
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
    scopes = await load_scopes(principal, uow, perm.APPOINTMENTS_LIST)
    if not await SqlAppointmentAdmin(uow.session).has_appointment_scope(
        tenant_id=tenant_id, appointment_id=appointment_id, scopes=scopes,
    ):
        raise NotFound("Online confirmed appointment not found", code="appointment_not_found")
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
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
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
    if action not in {"UNPAID", "CASH", "POS", "MANUAL_CARD_TRANSFER", "REFUND"}:
        raise ValidationFailed("اقدام مالی نامعتبر", code="invalid_finance_action")
    if action in {"CASH", "POS", "MANUAL_CARD_TRANSFER"} and perm.FINANCE_RECEIPT_RECORD not in granted:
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

    permission = {"REFUND": perm.FINANCE_REFUND, "UNPAID": perm.FINANCE_INVOICE_VIEW}.get(
        action, perm.FINANCE_RECEIPT_RECORD)
    scopes = await load_scopes(principal,uow,permission)
    if not SqlPermissionService(uow.session).is_unrestricted(scopes):
        # The quick path operates on a complete appointment projection. Scoped
        # users can use the detailed invoice workflow and its line checks.
        require_object_scope(scopes)
    if action == "UNPAID":
        return {
            "appointment_id": str(appointment_id),
            "action": action,
            "financial_status_code": "UNPAID",
            "financial_status_label": FINANCIAL_STATUS_FA["UNPAID"],
            "payment_method_label": None,
        }

    key = validate_key(idempotency_key)

    async def _action() -> dict:
        now = datetime.now(timezone.utc)
        if action in {"CASH", "POS", "MANUAL_CARD_TRANSFER"}:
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
            balances = await finance.balances_for_appointments(tenant_id=tenant_id, appointment_ids=[appointment_id])
            if balances.get(appointment_id, {}).get("financial_status") not in {"UNPAID", "PARTIAL"}:
                raise Conflict("ثبت دریافت سریع برای این وضعیت مالی مجاز نیست", code="use_finance_detail")
            # Appointment-scoped outstanding only — never allocate invoice-wide balance
            # onto an unrelated line.
            line_outs = await finance.appointment_line_outstandings(
                tenant_id=tenant_id, appointment_id=appointment_id
            )
            if not line_outs:
                raise Conflict("مانده قابل دریافت برای این نوبت وجود ندارد", code="no_appointment_lines")
            if any(line["invoice_id"] != invoice_id for line in line_outs):
                raise Conflict(
                    "نوبت چند صورتحساب مرتبط دارد؛ از جزئیات مالی استفاده کنید",
                    code="use_finance_detail",
                )
            if action == "MANUAL_CARD_TRANSFER":
                scopes = await load_scopes(principal, uow, perm.FINANCE_RECEIPT_RECORD)
                selected_ids = {line["invoice_line_id"] for line in line_outs}
                for line in await finance.list_lines(tenant_id=tenant_id, invoice_id=invoice_id):
                    if line["id"] in selected_ids:
                        require_object_scope(scopes, department_id=inv.get("department_id"), service_id=line.get("service_id"))
            outstanding = sum(int(x["outstanding"]) for x in line_outs)
            allocations = [
                {"invoice_line_id": x["invoice_line_id"], "amount_irr": int(x["outstanding"])}
                for x in line_outs
                if int(x["outstanding"]) > 0
            ]
            shift = await finance.current_shift(
                tenant_id=tenant_id, department_id=inv["department_id"],
            )
            await finance.record_cash_or_pos_receipt(
                tenant_id=tenant_id,
                patient_id=body.patient_id,
                amount_irr=outstanding,
                payment_method=action,
                department_id=inv.get("department_id"),
                shift_id=shift,
                user_id=principal.account.id,
                invoice_id=invoice_id,
                allocations=allocations,
                now=now,
            )
            return {
                "appointment_id": str(appointment_id),
                "action": action,
                "financial_status_code": "PAID",
                "financial_status_label": FINANCIAL_STATUS_FA["PAID"],
                "payment_method_label": PAYMENT_METHOD_FA[action],
                "amount_irr": outstanding,
                "note": body.note,
                "replayed": False,
            }

        # REFUND — appointment-scoped remaining APPLY only; OTHER requires a note.
        reason = (body.reason_code or "").strip() or "OTHER"
        if reason == "OTHER" and not (body.note or "").strip():
            raise ValidationFailed(
                "برای دلیل «سایر» ثبت یادداشت الزامی است",
                code="refund_note_required",
            )
        refunded = await finance.quick_refund_for_appointment(
            tenant_id=tenant_id,
            appointment_id=appointment_id,
            patient_id=body.patient_id,
            user_id=principal.account.id,
            reason_code=reason,
            note=body.note,
            now=now,
        )
        return {
            "appointment_id": str(appointment_id),
            "action": action,
            "financial_status_code": refunded.get("financial_status", "PARTIAL_REFUND"),
            "financial_status_label": FINANCIAL_STATUS_FA.get(
                str(refunded.get("financial_status", "PARTIAL_REFUND")),
                "بازپرداخت وجه",
            ),
            "payment_method_label": "بازپرداخت وجه",
            "refund_id": str(refunded["refund_id"]) if refunded.get("refund_id") else None,
            "reason_code": reason,
            "note": body.note,
            "replayed": False,
        }

    result, replayed = await run_idempotent(
        uow,
        tenant_id=tenant_id,
        principal_id=principal.claims.principal_id,
        scope=f"finance.quick:{appointment_id}:{action}",
        key=key,
        request_payload=body.model_dump(mode="json"),
        action=_action,
    )
    out = dict(result)
    out["replayed"] = replayed
    return out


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
    if perm.PATIENTS_SEARCH in granted and SqlPermissionService(uow.session).is_unrestricted(
        await load_scopes(principal, uow, perm.PATIENTS_SEARCH)
    ):
        for r in await queries.search_patients(tenant_id=tenant_id, q=term, limit=5):
            results.append({
                "kind": "patient", "id": str(r["id"]),
                "title": f"{r['first_name']} {r['last_name']}",
                "subtitle": r["dossier_number"],
            })
    if perm.STAFF_VIEW in granted:
        staff_kind_fa = {
            "DOCTOR": "پزشک",
            "SPECIALIST": "متخصص",
            "PRACTITIONER": "ارائه‌دهنده",
            "NURSE": "پرستار",
            "TECHNICIAN": "تکنسین",
            "RECEPTIONIST": "منشی",
            "CASHIER": "صندوق‌دار",
            "MANAGER": "مدیر",
            "ADMIN": "اداری",
            "OTHER": "سایر",
        }
        for r in await queries.search_staff(tenant_id=tenant_id, q=term, limit=5):
            kind = str(r.get("staff_kind") or "")
            results.append({
                "kind": "staff",
                "id": str(r["id"]),
                "title": f"{r['first_name']} {r['last_name']}",
                "subtitle": staff_kind_fa.get(kind, "کارمند"),
            })
    if perm.CATALOG_SERVICES_READ in granted:
        for r in await queries.search_services(tenant_id=tenant_id, q=term, limit=5):
            results.append({
                "kind": "service", "id": str(r["id"]),
                "title": r["service_name"], "subtitle": r["service_code"],
            })
    if perm.CATALOG_RESOURCES_READ in granted:
        resource_type_fa = {
            "PRACTITIONER": "ارائه‌دهنده",
            "ROOM": "اتاق",
            "DEVICE": "دستگاه",
            "DEFAULT_ONLINE_SLOT_STREAM": "جریان نوبت آنلاین",
        }
        for r in await queries.search_resources(tenant_id=tenant_id, q=term, limit=5):
            rtype = str(r["resource_type"])
            results.append({
                "kind": "resource", "id": str(r["id"]),
                "title": r["resource_name"],
                "subtitle": resource_type_fa.get(rtype, "منبع"),
            })
    return {"items": results}
