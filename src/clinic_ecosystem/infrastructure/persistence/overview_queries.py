"""Read-only aggregate and global-search queries (Workstream F)."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from clinic_ecosystem.infrastructure.persistence.finance_ops import (
    BOOKING_AGREEMENT_SQL,
    APPOINTMENT_FINANCE_TOTALS_SQL,
    NO_RECORDED_APPOINTMENT_FINANCE_SQL,
)
from clinic_ecosystem.infrastructure.persistence.permissions import (
    PermissionScope, SqlPermissionService, appointment_scope_predicate,
)
from clinic_ecosystem.infrastructure.persistence.sql_helpers import like_contains


class SqlOverviewQueries:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def department_activity(
        self, *, tenant_id: UUID, start_at_utc: datetime, end_at_utc: datetime,
        appointment_scopes: list[PermissionScope], department_scopes: list[PermissionScope],
    ) -> list[dict[str, Any]]:
        params = {"tenant": tenant_id, "start": start_at_utc, "end": end_at_utc}
        if not SqlPermissionService(self._session).is_unrestricted(department_scopes):
            params["departments"] = [scope.department_id for scope in department_scopes
                if scope.department_id and scope.service_id is None and scope.provider_resource_id is None]
        department_sql = "d.id=ANY(:departments) AND" if "departments" in params else ""
        appointment_sql = appointment_scope_predicate(appointment_scopes, params)
        rows = (await self._session.execute(text(f"""
            SELECT d.id, d.department_name, d.is_active, COUNT(a.id) AS scheduled,
                   COUNT(*) FILTER (WHERE a.status IN ('CONFIRMED', 'CHECKED_IN')) AS scheduled_open,
                   COUNT(*) FILTER (WHERE a.status='COMPLETED') AS completed,
                   COUNT(*) FILTER (WHERE a.status='CANCELLED') AS cancelled,
                   COUNT(*) FILTER (WHERE a.status='NO_SHOW') AS not_performed
            FROM departments d
            LEFT JOIN appointments a ON a.tenant_id=d.tenant_id AND a.department_id=d.id
                AND a.scheduled_start_at_utc>=:start AND a.scheduled_start_at_utc<:end
                AND ({appointment_sql})
            WHERE {department_sql} d.tenant_id=:tenant
            GROUP BY d.id,d.department_name,d.is_active ORDER BY d.department_name,d.id
        """), params)).mappings().all()
        return [dict(row) for row in rows]

    async def appointment_status_counts(
        self,
        *,
        tenant_id: UUID,
        start_at_utc: datetime,
        end_at_utc: datetime,
        scopes: list[PermissionScope] | None = None,
    ) -> dict[str, int]:
        params: dict[str, Any] = {
            "t": tenant_id,
            "s": start_at_utc,
            "e": end_at_utc,
        }
        scope_predicate = appointment_scope_predicate(scopes, params)
        result = await self._session.execute(
            text(
                f"""
                SELECT CASE WHEN a.status = 'CHECKED_IN' THEN 'CONFIRMED' ELSE a.status END AS operational_status,
                       count(*) AS n FROM appointments a
                WHERE tenant_id = :t AND scheduled_start_at_utc >= :s
                  AND scheduled_start_at_utc < :e
                  AND ({scope_predicate})
                GROUP BY operational_status
                """
            ),
            params,
        )
        return {row.operational_status: int(row.n) for row in result}

    async def operational_metric_counts(
        self,
        *,
        tenant_id: UUID,
        start_at_utc: datetime,
        end_at_utc: datetime,
        now_utc: datetime,
        scopes: list[PermissionScope] | None = None,
    ) -> dict[str, int]:
        """Exact dashboard predicates (Task 34 R2).

        - today: all appointments scheduled for the Tehran day (any status)
        - upcoming: CONFIRMED with start > now and still within the day
        - needs_status: open appointments whose scheduled service has ended
        - cancelled: status CANCELLED scheduled for the day
        - online_bookings_today: ONLINE_WEB/ONLINE_BOT CONFIRMED by created_at within day
          (excludes holds / expired holds)
        - online_unreviewed_count: online CONFIRMED lacking online_booking_reviews (any date)
        """
        params: dict[str, Any] = {
            "t": tenant_id,
            "s": start_at_utc,
            "e": end_at_utc,
            "now": now_utc,
        }
        scope_predicate = appointment_scope_predicate(scopes, params)
        result = await self._session.execute(
            text(
                f"""
                SELECT
                  count(*) FILTER (WHERE TRUE) AS today,
                  count(*) FILTER (
                    WHERE status IN ('CONFIRMED', 'CHECKED_IN') AND scheduled_start_at_utc > :now
                  ) AS upcoming,
                  count(*) FILTER (
                    WHERE status IN ('CONFIRMED', 'CHECKED_IN') AND scheduled_end_at_utc <= :now
                  ) AS needs_status,
                  count(*) FILTER (WHERE status = 'CANCELLED') AS cancelled
                FROM appointments a
                WHERE tenant_id = :t
                  AND scheduled_start_at_utc >= :s
                  AND scheduled_start_at_utc < :e
                  AND ({scope_predicate})
                """
            ),
            params,
        )
        row = result.mappings().one()
        online_today_n = await self.scalar_count(
            f"""
            SELECT count(*) FROM appointments a
            WHERE a.tenant_id = :t
              AND a.booking_channel IN ('ONLINE_WEB', 'ONLINE_BOT')
              AND a.status = 'CONFIRMED'
              AND a.created_at_utc >= :s
              AND a.created_at_utc < :e
              AND ({scope_predicate})
            """,
            params,
        )
        reviews_ready = await self._session.execute(
            text(
                "SELECT to_regclass('public.online_booking_reviews') IS NOT NULL AS ok"
            )
        )
        if bool(reviews_ready.mappings().one()["ok"]):
            online_unreviewed = await self.scalar_count(
                f"""
                SELECT count(*) FROM appointments a
                WHERE a.tenant_id = :t
                  AND a.booking_channel IN ('ONLINE_WEB', 'ONLINE_BOT')
                  AND a.status = 'CONFIRMED'
                  AND NOT EXISTS (
                    SELECT 1 FROM online_booking_reviews r
                    WHERE r.tenant_id = a.tenant_id
                      AND r.appointment_id = a.id
                  )
                  AND ({scope_predicate})
                """,
                params,
            )
        else:
            # Without the reviews table every online CONFIRMED row is unreviewed.
            online_unreviewed = await self.scalar_count(
                f"""
                SELECT count(*) FROM appointments a
                WHERE a.tenant_id = :t
                  AND a.booking_channel IN ('ONLINE_WEB', 'ONLINE_BOT')
                  AND a.status = 'CONFIRMED'
                  AND ({scope_predicate})
                """,
                params,
            )
        return {
            "today": int(row["today"]),
            "upcoming": int(row["upcoming"]),
            "needs_status": int(row["needs_status"]),
            "cancelled": int(row["cancelled"]),
            "online_bookings_today": online_today_n,
            "online_unreviewed_count": online_unreviewed,
        }

    async def list_operational_day(
        self,
        *,
        tenant_id: UUID,
        start_at_utc: datetime,
        end_at_utc: datetime,
        now_utc: datetime,
        metric: str,
        q: str | None,
        limit: int,
        offset: int,
        scopes: list[PermissionScope] | None = None,
        online_review: str | None = None,
        booking_channel: str | None = None,
        gender: str | None = None,
        national_id: str | None = None,
        phone: str | None = None,
        insurance: str | None = None,
        time_from: str | None = None,
        time_to: str | None = None,
        service_id: UUID | None = None,
        financial_status: str | None = None,
        allow_no_payment_projection: bool = False,
        allow_agreement_projection: bool = False,
        ops_status: str | None = None,
        patient_profile_ids: list[UUID] | None = None,
    ) -> tuple[list[dict[str, Any]], int]:
        """Server-paginated operational day rows matching a metric predicate.

        ``q`` is name-only (first/last/full). Exact NID/phone must be resolved
        upstream via HMAC into ``patient_profile_ids`` — never LIKE on masked fields.
        ``national_id`` / ``phone`` kwargs are ignored (legacy); pass resolved ids.
        """
        del national_id, phone  # HMAC-resolved patient_profile_ids only
        is_online = metric == "online"
        metric_sql = {
            "today": "TRUE",
            "upcoming": "a.status IN ('CONFIRMED', 'CHECKED_IN') AND a.scheduled_start_at_utc > :now",
            "needs_status": (
                "a.status IN ('CONFIRMED', 'CHECKED_IN') AND a.scheduled_end_at_utc <= :now"
            ),
            "cancelled": "a.status = 'CANCELLED'",
            "online": (
                "a.status = 'CONFIRMED' "
                "AND a.booking_channel IN ('ONLINE_WEB', 'ONLINE_BOT')"
            ),
        }.get(metric, "TRUE")
        params: dict[str, Any] = {
            "t": tenant_id,
            "s": start_at_utc,
            "e": end_at_utc,
            "now": now_utc,
            "limit": limit,
            "offset": offset,
        }
        service_clause = " AND (" + appointment_scope_predicate(scopes, params) + ")"
        if service_id is not None:
            service_clause += " AND a.service_id = :service_id"
            params["service_id"] = service_id
        search_clause = ""
        if patient_profile_ids is not None:
            if not patient_profile_ids:
                return [], 0
            search_clause = " AND pp.id = ANY(:patient_ids)"
            params["patient_ids"] = list(patient_profile_ids)
        elif q and q.strip():
            # Name-only: first, last, or full name. No service-name quick search.
            term = q.strip()
            search_clause = (
                " AND ("
                "p.first_name ILIKE :pat OR p.last_name ILIKE :pat "
                "OR (p.first_name || ' ' || p.last_name) ILIKE :pat "
                "OR (p.last_name || ' ' || p.first_name) ILIKE :pat"
                ")"
            )
            params["pat"] = like_contains(term)
        channel_clause = ""
        if booking_channel in {"ONLINE_WEB", "ONLINE_BOT", "MANUAL_STAFF"}:
            channel_clause = " AND a.booking_channel = :booking_channel"
            params["booking_channel"] = booking_channel
        extra_clause = ""
        if gender in {"MALE", "FEMALE"}:
            extra_clause += " AND p.gender = :gender"
            params["gender"] = gender
        if financial_status == "NO_PAYMENT":
            if not allow_no_payment_projection:
                return [], 0
            extra_clause += f" AND ({NO_RECORDED_APPOINTMENT_FINANCE_SQL})"
        if financial_status in {"PACKAGE_COVERED", "DRAFT", "PAID", "UNPAID", "PARTIAL", "UNKNOWN", "ZERO_PAYABLE", "INVOICE_REQUIRED",
                                "REFUND_PENDING", "PARTIAL_REFUND", "FULL_REFUND"}:
            finance_totals = APPOINTMENT_FINANCE_TOTALS_SQL.replace(
                ":tenant_id", "a.tenant_id",
            ).replace(":appointment_id", "a.id")
            agreed_cases = f"""
                WHEN line_count=0 AND a.status IN ('CONFIRMED','CHECKED_IN','COMPLETED')
                    AND EXISTS ({BOOKING_AGREEMENT_SQL}) THEN 'INVOICE_REQUIRED'
                WHEN line_count=0 AND a.status='NO_SHOW'
                    AND EXISTS ({BOOKING_AGREEMENT_SQL} AND c.agreed_amount_irr=0) THEN 'ZERO_PAYABLE'
            """ if allow_agreement_projection else ""
            package_case = ""
            if await self._session.scalar(text("SELECT to_regclass('public.effective_package_uses') IS NOT NULL")):
                package_case = """WHEN line_count=0 AND EXISTS (
                    SELECT 1 FROM effective_package_uses u JOIN effective_service_records s
                      ON s.tenant_id=u.tenant_id AND s.id=u.service_record_id
                    WHERE s.tenant_id=a.tenant_id AND s.appointment_id=a.id
                ) THEN 'PACKAGE_COVERED'"""
            extra_clause += f"""
                AND EXISTS (SELECT 1 FROM ({finance_totals}) totals
                    WHERE (CASE
                        {package_case}
                        {agreed_cases}
                        WHEN line_count=0 THEN 'UNKNOWN'
                        WHEN draft_only THEN 'DRAFT'
                        WHEN pending>0 THEN 'REFUND_PENDING'
                        WHEN refunded>0 AND refunded=received THEN 'FULL_REFUND'
                        WHEN refunded>0 THEN 'PARTIAL_REFUND'
                        WHEN payable+adjustment_delta=0 AND allocated<=0 THEN 'ZERO_PAYABLE'
                        WHEN allocated<=0 THEN 'UNPAID'
                        WHEN payable+adjustment_delta<=allocated THEN 'PAID'
                        ELSE 'PARTIAL'
                    END) = :financial_status)
            """
            params["financial_status"] = financial_status
            if financial_status == "UNKNOWN" and allow_no_payment_projection:
                extra_clause += f" AND NOT ({NO_RECORDED_APPOINTMENT_FINANCE_SQL})"
        if insurance:
            coverages_ok = await self._session.execute(
                text(
                    "SELECT to_regclass('public.patient_insurance_coverages') IS NOT NULL AS ok"
                )
            )
            if bool(coverages_ok.mappings().one()["ok"]):
                if insurance == "UNINSURED":
                    extra_clause += (
                        " AND EXISTS ("
                        "SELECT 1 FROM patient_insurance_coverages pic "
                        "WHERE pic.tenant_id = pp.tenant_id AND pic.patient_profile_id = pp.id "
                        "AND pic.coverage_status = 'UNINSURED')"
                    )
                elif insurance == "UNKNOWN":
                    extra_clause += (
                        " AND EXISTS ("
                        "SELECT 1 FROM patient_insurance_coverages pic "
                        "WHERE pic.tenant_id = pp.tenant_id AND pic.patient_profile_id = pp.id "
                        "AND pic.coverage_status = 'UNKNOWN')"
                    )
                else:
                    extra_clause += (
                        " AND EXISTS ("
                        "SELECT 1 FROM patient_insurance_coverages pic "
                        "JOIN clinic_insurers ci ON ci.tenant_id = pic.tenant_id "
                        "AND ci.id = pic.insurer_id "
                        "WHERE pic.tenant_id = pp.tenant_id AND pic.patient_profile_id = pp.id "
                        "AND ci.insurer_code = :insurer_code)"
                    )
                    params["insurer_code"] = insurance
        if time_from:
            extra_clause += (
                " AND to_char(a.scheduled_start_at_utc AT TIME ZONE 'Asia/Tehran', 'HH24:MI')"
                " >= :time_from"
            )
            params["time_from"] = time_from
        if time_to:
            extra_clause += (
                " AND to_char(a.scheduled_start_at_utc AT TIME ZONE 'Asia/Tehran', 'HH24:MI')"
                " <= :time_to"
            )
            params["time_to"] = time_to
        if ops_status == "NEEDS_STATUS":
            extra_clause += (
                " AND a.status IN ('CONFIRMED', 'CHECKED_IN') AND a.scheduled_end_at_utc <= :now"
            )
        elif ops_status == "CONFIRMED":
            extra_clause += " AND a.status IN ('CONFIRMED', 'CHECKED_IN')"
        elif ops_status in {"COMPLETED", "CANCELLED", "NO_SHOW"}:
            extra_clause += " AND a.status = :ops_status"
            params["ops_status"] = ops_status
        review_clause = ""
        if is_online and online_review in {"reviewed", "unreviewed"}:
            reviews_ready = await self._session.execute(
                text(
                    "SELECT to_regclass('public.online_booking_reviews') IS NOT NULL AS ok"
                )
            )
            has_reviews = bool(reviews_ready.mappings().one()["ok"])
            if online_review == "reviewed":
                if not has_reviews:
                    return [], 0
                review_clause = (
                    " AND EXISTS ("
                    "SELECT 1 FROM online_booking_reviews obr "
                    "WHERE obr.tenant_id = a.tenant_id AND obr.appointment_id = a.id)"
                )
            else:
                if has_reviews:
                    review_clause = (
                        " AND NOT EXISTS ("
                        "SELECT 1 FROM online_booking_reviews obr "
                        "WHERE obr.tenant_id = a.tenant_id AND obr.appointment_id = a.id)"
                    )
        # Online metric: never restrict by scheduled_start; unreviewed ignores created_at day.
        if is_online:
            if online_review == "unreviewed":
                date_clause = ""
            else:
                date_clause = " AND a.created_at_utc >= :s AND a.created_at_utc < :e"
            order_clause = "ORDER BY a.created_at_utc DESC, a.id ASC"
        else:
            date_clause = (
                " AND a.scheduled_start_at_utc >= :s AND a.scheduled_start_at_utc < :e"
            )
            order_clause = "ORDER BY a.scheduled_start_at_utc ASC, a.id ASC"
        reviews_ready = await self._session.execute(
            text("SELECT to_regclass('public.online_booking_reviews') IS NOT NULL AS ok")
        )
        has_reviews_table = bool(reviews_ready.mappings().one()["ok"])
        reviewed_select = (
            "EXISTS ("
            "SELECT 1 FROM online_booking_reviews obr "
            "WHERE obr.tenant_id = a.tenant_id AND obr.appointment_id = a.id"
            ") AS online_reviewed"
            if has_reviews_table
            else "FALSE AS online_reviewed"
        )
        count_row = await self._session.execute(
            text(
                f"""
                SELECT count(*) AS n
                FROM appointments a
                JOIN patient_profiles pp
                  ON pp.tenant_id = a.tenant_id AND pp.id = a.beneficiary_patient_id
                JOIN tenant_persons p
                  ON p.tenant_id = pp.tenant_id AND p.id = pp.person_id
                JOIN services s
                  ON s.tenant_id = a.tenant_id AND s.id = a.service_id
                WHERE a.tenant_id = :t
                  {date_clause}
                  AND ({metric_sql})
                  {service_clause}
                  {search_clause}
                  {channel_clause}
                  {review_clause}
                  {extra_clause}
                """
            ),
            params,
        )
        total = int(count_row.scalar_one())
        result = await self._session.execute(
            text(
                f"""
                SELECT a.id AS appointment_id, a.status, a.scheduled_start_at_utc,
                       a.scheduled_end_at_utc, a.created_at_utc, a.service_id,
                       a.beneficiary_patient_id AS patient_profile_id,
                       pp.person_id AS person_id,
                       p.first_name AS patient_first_name, p.last_name AS patient_last_name,
                       s.service_name,
                       a.booking_channel, a.capacity_pool, a.aggregate_version,
                       (
                         SELECT pi.masked_display
                         FROM person_identifiers pi
                         WHERE pi.tenant_id = pp.tenant_id AND pi.person_id = pp.person_id
                         ORDER BY pi.created_at_utc ASC, pi.id ASC
                         LIMIT 1
                       ) AS national_id_masked,
                       (
                         SELECT ph.masked_phone
                         FROM person_phones ph
                         WHERE ph.tenant_id = pp.tenant_id AND ph.person_id = pp.person_id
                         ORDER BY ph.created_at_utc ASC, ph.id ASC
                         LIMIT 1
                       ) AS patient_phone_masked,
                       COALESCE((
                           SELECT array_agg(r.resource_name ORDER BY r.resource_name)
                           FROM appointment_resource_allocations ara
                           JOIN bookable_resources r
                             ON r.tenant_id = ara.tenant_id AND r.id = ara.resource_id
                           WHERE ara.tenant_id = a.tenant_id AND ara.appointment_id = a.id
                       ), ARRAY[]::text[]) AS resource_names,
                       (
                           SELECT r.resource_name
                           FROM appointment_resource_allocations ara
                           JOIN bookable_resources r
                             ON r.tenant_id = ara.tenant_id AND r.id = ara.resource_id
                           WHERE ara.tenant_id = a.tenant_id
                             AND ara.appointment_id = a.id
                             AND r.resource_type = 'PRACTITIONER'
                           ORDER BY r.resource_name ASC, r.id ASC
                           LIMIT 1
                       ) AS practitioner_name,
                       {reviewed_select}
                FROM appointments a
                JOIN patient_profiles pp
                  ON pp.tenant_id = a.tenant_id AND pp.id = a.beneficiary_patient_id
                JOIN tenant_persons p
                  ON p.tenant_id = pp.tenant_id AND p.id = pp.person_id
                JOIN services s
                  ON s.tenant_id = a.tenant_id AND s.id = a.service_id
                WHERE a.tenant_id = :t
                  {date_clause}
                  AND ({metric_sql})
                  {service_clause}
                  {search_clause}
                  {channel_clause}
                  {review_clause}
                  {extra_clause}
                {order_clause}
                LIMIT :limit OFFSET :offset
                """
            ),
            params,
        )
        return [dict(r) for r in result.mappings().all()], total

    async def insurance_labels_for_patients(
        self, *, tenant_id: UUID, patient_ids: list[UUID]
    ) -> dict[UUID, str]:
        """Resolve insurance from patient coverage facts, then invoice expectations."""
        if not patient_ids:
            return {}
        out: dict[UUID, str] = {}
        coverages = await self._session.execute(
            text(
                "SELECT to_regclass('public.patient_insurance_coverages') IS NOT NULL AS ok"
            )
        )
        if bool(coverages.mappings().one()["ok"]):
            result = await self._session.execute(
                text(
                    """
                    SELECT pic.patient_profile_id AS patient_id,
                           pic.coverage_status,
                           ci.insurer_name
                    FROM patient_insurance_coverages pic
                    LEFT JOIN clinic_insurers ci
                      ON ci.tenant_id = pic.tenant_id AND ci.id = pic.insurer_id
                    WHERE pic.tenant_id = :t
                      AND pic.patient_profile_id = ANY(:patients)
                    """
                ),
                {"t": tenant_id, "patients": patient_ids},
            )
            for row in result.mappings().all():
                status = str(row["coverage_status"] or "").upper()
                if status == "UNINSURED":
                    out[row["patient_id"]] = "فاقد بیمه"
                elif status == "UNKNOWN":
                    out[row["patient_id"]] = "بیمه نامشخص"
                elif row["insurer_name"]:
                    out[row["patient_id"]] = str(row["insurer_name"])
                else:
                    out[row["patient_id"]] = "بیمه نامشخص"
        missing = [pid for pid in patient_ids if pid not in out]
        if not missing:
            return out
        ready = await self._session.execute(
            text(
                "SELECT to_regclass('public.clinic_insurers') IS NOT NULL AS ok"
            )
        )
        if not bool(ready.mappings().one()["ok"]):
            return out
        # Fallback: insurer name tied to the patient's most recent invoice expectation.
        result = await self._session.execute(
            text(
                """
                SELECT DISTINCT ON (inv.beneficiary_patient_id)
                       inv.beneficiary_patient_id AS patient_id,
                       ci.insurer_name AS insurer_name
                FROM invoice_documents inv
                JOIN invoice_lines il
                  ON il.tenant_id = inv.tenant_id AND il.invoice_id = inv.id
                JOIN invoice_insurer_expectations ie
                  ON ie.tenant_id = il.tenant_id AND ie.invoice_line_id = il.id
                JOIN clinic_insurers ci
                  ON ci.tenant_id = ie.tenant_id AND ci.id = ie.insurer_id
                WHERE inv.tenant_id = :t
                  AND inv.beneficiary_patient_id = ANY(:patients)
                ORDER BY inv.beneficiary_patient_id, inv.created_at_utc DESC, ie.created_at_utc DESC
                """
            ),
            {"t": tenant_id, "patients": missing},
        )
        for row in result.mappings().all():
            if row["insurer_name"]:
                out[row["patient_id"]] = str(row["insurer_name"])
        return out

    async def unique_patient_count(
        self,
        *,
        tenant_id: UUID,
        start_at_utc: datetime,
        end_at_utc: datetime,
        scopes: list[PermissionScope] | None = None,
    ) -> int:
        """Distinct patients with ≥1 appointment in range (≠ appointment total)."""
        params: dict[str, Any] = {
            "t": tenant_id,
            "s": start_at_utc,
            "e": end_at_utc,
        }
        scope_predicate = appointment_scope_predicate(scopes, params)
        return await self.scalar_count(
            f"""
            SELECT count(DISTINCT beneficiary_patient_id) FROM appointments a
            WHERE tenant_id = :t AND scheduled_start_at_utc >= :s
              AND scheduled_start_at_utc < :e
              AND ({scope_predicate})
            """,
            params,
        )

    async def scalar_count(self, sql: str, params: dict[str, Any]) -> int:
        result = await self._session.execute(text(sql), params)
        return int(result.scalar_one())

    async def active_patients(self, tenant_id: UUID) -> int:
        return await self.scalar_count(
            "SELECT count(*) FROM patient_profiles WHERE tenant_id = :t AND is_active", {"t": tenant_id}
        )

    async def active_staff(self, tenant_id: UUID) -> int:
        return await self.scalar_count(
            "SELECT count(*) FROM staff_profiles WHERE tenant_id = :t AND is_active", {"t": tenant_id}
        )

    async def active_services(self, tenant_id: UUID) -> int:
        return await self.scalar_count(
            "SELECT count(*) FROM services WHERE tenant_id = :t AND is_active", {"t": tenant_id}
        )

    async def active_resources(self, tenant_id: UUID) -> int:
        return await self.scalar_count(
            "SELECT count(*) FROM bookable_resources WHERE tenant_id = :t AND is_active",
            {"t": tenant_id},
        )

    async def search_patients(self, *, tenant_id: UUID, q: str, limit: int) -> list[dict[str, Any]]:
        result = await self._session.execute(
            text(
                """
                SELECT pp.id AS id, p.first_name, p.last_name, pp.dossier_number
                FROM patient_profiles pp
                JOIN tenant_persons p ON p.tenant_id = pp.tenant_id AND p.id = pp.person_id
                WHERE pp.tenant_id = :t AND pp.is_active
                  AND ((p.first_name || ' ' || p.last_name) ILIKE :pat ESCAPE '\\'
                       OR pp.dossier_number ILIKE :pat ESCAPE '\\')
                ORDER BY p.last_name, p.first_name, pp.id LIMIT :limit
                """
            ),
            {"t": tenant_id, "pat": like_contains(q), "limit": limit},
        )
        return [dict(r._mapping) for r in result]

    async def search_staff(self, *, tenant_id: UUID, q: str, limit: int) -> list[dict[str, Any]]:
        result = await self._session.execute(
            text(
                """
                SELECT sp.id AS id, p.first_name, p.last_name, sp.staff_kind
                FROM staff_profiles sp
                JOIN tenant_persons p ON p.tenant_id = sp.tenant_id AND p.id = sp.person_id
                WHERE sp.tenant_id = :t
                  AND (p.first_name || ' ' || p.last_name) ILIKE :pat ESCAPE '\\'
                ORDER BY p.last_name, p.first_name, sp.id LIMIT :limit
                """
            ),
            {"t": tenant_id, "pat": like_contains(q), "limit": limit},
        )
        return [dict(r._mapping) for r in result]

    async def search_services(self, *, tenant_id: UUID, q: str, limit: int) -> list[dict[str, Any]]:
        result = await self._session.execute(
            text(
                """
                SELECT id, service_name, service_code FROM services
                WHERE tenant_id = :t AND is_active
                  AND (service_name ILIKE :pat ESCAPE '\\' OR service_code ILIKE :pat ESCAPE '\\')
                ORDER BY service_name, id LIMIT :limit
                """
            ),
            {"t": tenant_id, "pat": like_contains(q), "limit": limit},
        )
        return [dict(r._mapping) for r in result]

    async def search_resources(self, *, tenant_id: UUID, q: str, limit: int) -> list[dict[str, Any]]:
        result = await self._session.execute(
            text(
                """
                SELECT id, resource_name, resource_type FROM bookable_resources
                WHERE tenant_id = :t AND is_active
                  AND resource_name ILIKE :pat ESCAPE '\\'
                ORDER BY resource_name, id LIMIT :limit
                """
            ),
            {"t": tenant_id, "pat": like_contains(q), "limit": limit},
        )
        return [dict(r._mapping) for r in result]
