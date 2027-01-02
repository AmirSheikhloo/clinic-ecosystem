"""Appointment calendar reads and guarded state changes (Workstream D)."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from clinic_ecosystem.infrastructure.persistence.permissions import PermissionScope, appointment_scope_predicate
from clinic_ecosystem.infrastructure.persistence.sql_helpers import like_contains

_ACTIVE_ALLOCATION_STATES = ("PENDING_PAYMENT_HOLD", "CONFIRMED", "CHECKED_IN")

_SORT_SQL = {
    "time": "a.scheduled_start_at_utc ASC, a.id ASC",
    "patient": "tp.last_name ASC, tp.first_name ASC, a.scheduled_start_at_utc ASC, a.id ASC",
    "service": "s.service_name ASC, a.scheduled_start_at_utc ASC, a.id ASC",
}

_LIST_SELECT = """
                SELECT a.id AS appointment_id,
                       a.beneficiary_patient_id AS patient_profile_id,
                       tp.first_name AS patient_first_name,
                       tp.last_name AS patient_last_name,
                       a.service_id, s.service_name, a.status, a.booking_channel,
                       a.capacity_pool, a.scheduled_start_at_utc, a.scheduled_end_at_utc,
                       a.aggregate_version,
                       COALESCE((
                           SELECT array_agg(r.resource_name ORDER BY r.resource_name)
                           FROM appointment_resource_allocations ara
                           JOIN bookable_resources r
                             ON r.tenant_id = ara.tenant_id AND r.id = ara.resource_id
                           WHERE ara.tenant_id = a.tenant_id AND ara.appointment_id = a.id
                       ), ARRAY[]::text[]) AS resource_names
                FROM appointments a
                JOIN patient_profiles p
                  ON p.tenant_id = a.tenant_id AND p.id = a.beneficiary_patient_id
                JOIN tenant_persons tp ON tp.tenant_id = p.tenant_id AND tp.id = p.person_id
                JOIN services s ON s.tenant_id = a.tenant_id AND s.id = a.service_id
"""


class SqlAppointmentAdmin:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def correction_facts(self, *, tenant_id: UUID, appointment_id: UUID) -> dict[str, bool]:
        """Return linked historical fact presence, without returning detail or amounts."""
        ready = (await self._session.execute(text("""
            SELECT to_regclass('public.appointment_arrival_facts') IS NOT NULL AS arrival,
                   to_regclass('public.service_records') IS NOT NULL AS performed,
                   to_regclass('public.effective_service_records') IS NOT NULL AS effective_view,
                   to_regclass('public.invoice_lines') IS NOT NULL AS invoice,
                   to_regclass('public.receipt_allocations') IS NOT NULL AS payment,
                   to_regclass('public.clinic_payment_refunds') IS NOT NULL AS refund,
                   to_regclass('public.financial_adjustments') IS NOT NULL AS adjustment,
                   to_regclass('public.treatment_course_sessions') IS NOT NULL AS course,
                   to_regclass('public.stock_movements') IS NOT NULL AS stock,
                   to_regclass('public.revenue_share_allocations') IS NOT NULL AS share,
                   to_regclass('public.revenue_share_realization_events') IS NOT NULL AS realized_share,
                   to_regclass('public.encounter_clinical_notes') IS NOT NULL AS clinical
        """))).mappings().one()
        tests = {
            "arrival": "SELECT 1 FROM appointment_arrival_facts WHERE tenant_id=:tenant AND appointment_id=:appt",
            "performed": "SELECT 1 FROM records WHERE record_kind='PERFORMED'",
            "invoice": "SELECT 1 FROM lines",
            "posted_charge": "SELECT 1 FROM lines WHERE status IN ('POSTED','VOIDED')",
            "payment": """SELECT 1 FROM receipt_allocations WHERE tenant_id=:tenant
                AND allocation_kind='APPLY' AND invoice_line_id IN (SELECT id FROM lines)""",
            "refund": """SELECT 1 FROM clinic_payment_refunds WHERE tenant_id=:tenant
                AND invoice_line_id IN (SELECT id FROM lines)""",
            "adjustment": """SELECT 1 FROM financial_adjustments WHERE tenant_id=:tenant
                AND invoice_line_id IN (SELECT id FROM lines)""",
            "course": """SELECT 1 FROM treatment_course_sessions WHERE tenant_id=:tenant
                AND status='COMPLETED' AND (appointment_id=:appt OR service_record_id IN (SELECT id FROM records))""",
            "stock": """SELECT 1 FROM stock_movements WHERE tenant_id=:tenant
                AND movement_kind='SERVICE_CONSUMPTION'
                AND (appointment_id=:appt OR service_record_id IN (SELECT id FROM records))""",
            "share": """SELECT 1 FROM revenue_share_allocations WHERE tenant_id=:tenant
                AND invoice_line_id IN (SELECT id FROM lines WHERE status IN ('POSTED','VOIDED'))""",
            "clinical": "SELECT 1 FROM encounter_clinical_notes WHERE tenant_id=:tenant AND appointment_id=:appt",
        }
        if ready["realized_share"]:
            tests["share"] += """ UNION ALL SELECT 1 FROM revenue_share_realization_events
                WHERE tenant_id=:tenant AND delta_irr<>0 AND invoice_line_id IN (SELECT id FROM lines)"""
        enabled = {**ready, "posted_charge": ready["invoice"], "share": ready["share"] and ready["invoice"]}
        columns = ", ".join(
            f"EXISTS ({query}) AS {name}" if enabled[name] else f"false AS {name}"
            for name, query in tests.items()
        )
        source_table = "effective_service_records" if ready["effective_view"] else "service_records"
        records = (
            f"SELECT id, record_kind FROM {source_table} WHERE tenant_id=:tenant AND appointment_id=:appt"
            if ready["performed"] else "SELECT NULL::uuid AS id, NULL::text AS record_kind WHERE false"
        )
        lines = """
            SELECT l.id, d.status FROM invoice_lines l JOIN invoice_documents d
              ON d.tenant_id=l.tenant_id AND d.id=l.invoice_id
            WHERE l.tenant_id=:tenant
              AND (l.appointment_id=:appt OR l.service_record_id IN (SELECT id FROM records))
        """ if ready["invoice"] else "SELECT NULL::uuid AS id, NULL::text AS status WHERE false"
        result = await self._session.execute(text(f"""
            WITH records AS ({records}), lines AS ({lines})
            SELECT {columns}
        """), {"tenant": tenant_id, "appt": appointment_id})
        return dict(result.mappings().one())

    @staticmethod
    def _range_filters(
        *,
        tenant_id: UUID,
        start_at_utc: datetime,
        end_at_utc: datetime,
        service_id: UUID | None,
        resource_id: UUID | None,
        status: str | None,
        patient_profile_id: UUID | None,
        q: str | None,
        booking_channel: str | None = None,
        capacity_pool: str | None = None,
        scopes: list[PermissionScope] | None = None,
    ) -> tuple[list[str], dict[str, Any]]:
        where = [
            "a.tenant_id = :tenant_id",
            "a.scheduled_start_at_utc >= :start_at",
            "a.scheduled_start_at_utc < :end_at",
        ]
        params: dict[str, Any] = {
            "tenant_id": tenant_id,
            "start_at": start_at_utc,
            "end_at": end_at_utc,
        }
        where.append(appointment_scope_predicate(scopes, params))
        if service_id:
            where.append("a.service_id = :service_id")
            params["service_id"] = service_id
        if status:
            where.append("a.status IN ('CONFIRMED', 'CHECKED_IN')" if status == "CONFIRMED" else "a.status = :status")
            params["status"] = status
        if patient_profile_id:
            where.append("a.beneficiary_patient_id = :patient_id")
            params["patient_id"] = patient_profile_id
        if resource_id:
            where.append(
                "EXISTS (SELECT 1 FROM appointment_resource_allocations f "
                "WHERE f.tenant_id = a.tenant_id AND f.appointment_id = a.id "
                "AND f.resource_id = :resource_id)"
            )
            params["resource_id"] = resource_id
        if booking_channel:
            where.append("a.booking_channel = :booking_channel")
            params["booking_channel"] = booking_channel
        if capacity_pool:
            where.append("a.capacity_pool = :capacity_pool")
            params["capacity_pool"] = capacity_pool
        if q:
            where.append(
                "(tp.first_name || ' ' || tp.last_name) ILIKE :pat ESCAPE '\\'"
            )
            params["pat"] = like_contains(q)
        return where, params

    async def list_calendar(
        self,
        *,
        tenant_id: UUID,
        start_at_utc: datetime,
        end_at_utc: datetime,
        service_id: UUID | None,
        resource_id: UUID | None,
        status: str | None,
        patient_profile_id: UUID | None,
        limit: int,
        offset: int = 0,
        sort: str = "time",
        q: str | None = None,
        booking_channel: str | None = None,
        capacity_pool: str | None = None,
        scopes: list[PermissionScope] | None = None,
    ) -> list[dict[str, Any]]:
        where, params = self._range_filters(
            tenant_id=tenant_id,
            start_at_utc=start_at_utc,
            end_at_utc=end_at_utc,
            service_id=service_id,
            resource_id=resource_id,
            status=status,
            patient_profile_id=patient_profile_id,
            q=q,
            booking_channel=booking_channel,
            capacity_pool=capacity_pool,
            scopes=scopes,
        )
        order = _SORT_SQL.get(sort, _SORT_SQL["time"])
        params["limit"] = limit
        params["offset"] = offset
        result = await self._session.execute(
            text(
                f"{_LIST_SELECT} WHERE {' AND '.join(where)} "
                f"ORDER BY {order} LIMIT :limit OFFSET :offset"
            ),
            params,
        )
        return [dict(r._mapping) for r in result]

    async def count_calendar(
        self,
        *,
        tenant_id: UUID,
        start_at_utc: datetime,
        end_at_utc: datetime,
        service_id: UUID | None = None,
        resource_id: UUID | None = None,
        status: str | None = None,
        patient_profile_id: UUID | None = None,
        q: str | None = None,
        booking_channel: str | None = None,
        capacity_pool: str | None = None,
        scopes: list[PermissionScope] | None = None,
    ) -> int:
        where, params = self._range_filters(
            tenant_id=tenant_id,
            start_at_utc=start_at_utc,
            end_at_utc=end_at_utc,
            service_id=service_id,
            resource_id=resource_id,
            status=status,
            patient_profile_id=patient_profile_id,
            q=q,
            booking_channel=booking_channel,
            capacity_pool=capacity_pool,
            scopes=scopes,
        )
        # Joins needed when q filters on person name; always join for a single path.
        result = await self._session.execute(
            text(
                """
                SELECT count(*)
                FROM appointments a
                JOIN patient_profiles p
                  ON p.tenant_id = a.tenant_id AND p.id = a.beneficiary_patient_id
                JOIN tenant_persons tp ON tp.tenant_id = p.tenant_id AND tp.id = p.person_id
                WHERE """
                + " AND ".join(where)
            ),
            params,
        )
        return int(result.scalar_one())

    async def list_upcoming(
        self,
        *,
        tenant_id: UUID,
        now: datetime,
        limit: int,
        day_start_at_utc: datetime | None = None,
        day_end_at_utc: datetime | None = None,
        scopes: list[PermissionScope] | None = None,
    ) -> list[dict[str, Any]]:
        where = [
            "a.tenant_id = :tenant_id",
            "a.status = ANY(:statuses)",
            "a.scheduled_end_at_utc > :now",
        ]
        params: dict[str, Any] = {
            "tenant_id": tenant_id,
            "now": now,
            "statuses": ["CONFIRMED", "CHECKED_IN"],
            "limit": limit,
        }
        where.append(appointment_scope_predicate(scopes, params))
        if day_start_at_utc is not None:
            where.append("a.scheduled_start_at_utc >= :day_start")
            params["day_start"] = day_start_at_utc
        if day_end_at_utc is not None:
            where.append("a.scheduled_start_at_utc < :day_end")
            params["day_end"] = day_end_at_utc
        result = await self._session.execute(
            text(
                f"{_LIST_SELECT} WHERE {' AND '.join(where)} "
                "ORDER BY a.scheduled_start_at_utc ASC, a.id ASC LIMIT :limit"
            ),
            params,
        )
        return [dict(r._mapping) for r in result]

    async def get_appointment(
        self, *, tenant_id: UUID, appointment_id: UUID, scopes: list[PermissionScope] | None = None
    ) -> dict[str, Any] | None:
        params = {"tenant_id": tenant_id, "id": appointment_id}
        scope_sql = appointment_scope_predicate(scopes, params)
        result = await self._session.execute(
            text(
                f"""
                SELECT a.id AS appointment_id, a.beneficiary_patient_id AS patient_profile_id,
                       tp.first_name AS patient_first_name, tp.last_name AS patient_last_name,
                       a.service_id, s.service_name, a.status, a.booking_channel,
                       a.capacity_pool, a.scheduled_start_at_utc, a.scheduled_end_at_utc,
                       a.hold_expires_at_utc, a.aggregate_version,
                       a.created_at_utc, a.updated_at_utc
                FROM appointments a
                JOIN patient_profiles p
                  ON p.tenant_id = a.tenant_id AND p.id = a.beneficiary_patient_id
                JOIN tenant_persons tp ON tp.tenant_id = p.tenant_id AND tp.id = p.person_id
                JOIN services s ON s.tenant_id = a.tenant_id AND s.id = a.service_id
                WHERE a.tenant_id = :tenant_id AND a.id = :id AND ({scope_sql})
                """
            ),
            params,
        )
        row = result.first()
        return dict(row._mapping) if row else None

    async def has_appointment_scope(
        self, *, tenant_id: UUID, appointment_id: UUID, scopes: list[PermissionScope]
    ) -> bool:
        if any(scope.scope_mode == "ALL" for scope in scopes):
            return True
        params = {"tenant": tenant_id, "appointment": appointment_id}
        scope_sql = appointment_scope_predicate(scopes, params)
        return bool(await self._session.scalar(text(f"""
            SELECT EXISTS (SELECT 1 FROM appointments a
                WHERE a.tenant_id=:tenant AND a.id=:appointment AND ({scope_sql}))
        """), params))

    async def get_allocations(
        self, *, tenant_id: UUID, appointment_id: UUID
    ) -> list[dict[str, Any]]:
        result = await self._session.execute(
            text(
                """
                SELECT ara.resource_id, r.resource_name, r.resource_type, ara.allocation_status
                FROM appointment_resource_allocations ara
                JOIN bookable_resources r
                  ON r.tenant_id = ara.tenant_id AND r.id = ara.resource_id
                WHERE ara.tenant_id = :tenant_id AND ara.appointment_id = :id
                ORDER BY r.resource_name, ara.resource_id
                """
            ),
            {"tenant_id": tenant_id, "id": appointment_id},
        )
        return [dict(r._mapping) for r in result]

    async def transition_appointment(
        self,
        *,
        tenant_id: UUID,
        appointment_id: UUID,
        expected_version: int,
        new_status: str | None,
        start_at_utc: datetime | None,
        end_at_utc: datetime | None,
        now: datetime,
    ) -> int | None:
        sets = ["aggregate_version = aggregate_version + 1", "updated_at_utc = :now"]
        params: dict[str, Any] = {
            "tenant_id": tenant_id,
            "id": appointment_id,
            "expected": expected_version,
            "now": now,
        }
        if new_status:
            sets.append("status = :status")
            params["status"] = new_status
        if start_at_utc and end_at_utc:
            sets.append("scheduled_start_at_utc = :start_at")
            sets.append("scheduled_end_at_utc = :end_at")
            params["start_at"] = start_at_utc
            params["end_at"] = end_at_utc
        result = await self._session.execute(
            text(
                f"UPDATE appointments SET {', '.join(sets)} "
                "WHERE tenant_id = :tenant_id AND id = :id AND aggregate_version = :expected "
                "RETURNING aggregate_version"
            ),
            params,
        )
        row = result.first()
        return int(row.aggregate_version) if row else None

    async def cancel_allocations(self, *, tenant_id: UUID, appointment_id: UUID) -> None:
        await self._session.execute(
            text(
                """
                UPDATE appointment_resource_allocations
                SET allocation_status = 'CANCELLED'
                WHERE tenant_id = :tenant_id AND appointment_id = :id
                  AND allocation_status = ANY(:states)
                """
            ),
            {
                "tenant_id": tenant_id,
                "id": appointment_id,
                "states": list(_ACTIVE_ALLOCATION_STATES),
            },
        )

    async def reactivate_allocations(
        self,
        *,
        tenant_id: UUID,
        appointment_id: UUID,
        to_status: str = "CONFIRMED",
    ) -> None:
        """Restore released allocations when correcting back to an occupying status."""
        await self._session.execute(
            text(
                """
                UPDATE appointment_resource_allocations
                SET allocation_status = :to_status
                WHERE tenant_id = :tenant_id AND appointment_id = :id
                  AND allocation_status = ANY(:from_states)
                """
            ),
            {
                "tenant_id": tenant_id,
                "id": appointment_id,
                "to_status": to_status,
                "from_states": ["CANCELLED", "COMPLETED", "NO_SHOW", "CHECKED_IN"],
            },
        )

    async def set_allocation_status(
        self,
        *,
        tenant_id: UUID,
        appointment_id: UUID,
        new_status: str,
        from_states: tuple[str, ...] | None = None,
    ) -> None:
        states = list(from_states) if from_states is not None else list(_ACTIVE_ALLOCATION_STATES)
        await self._session.execute(
            text(
                """
                UPDATE appointment_resource_allocations
                SET allocation_status = :new_status
                WHERE tenant_id = :tenant_id AND appointment_id = :id
                  AND allocation_status = ANY(:states)
                """
            ),
            {
                "tenant_id": tenant_id,
                "id": appointment_id,
                "new_status": new_status,
                "states": states,
            },
        )

    async def move_allocations(
        self,
        *,
        tenant_id: UUID,
        appointment_id: UUID,
        start_at_utc: datetime,
        end_at_utc: datetime,
    ) -> None:
        await self._session.execute(
            text(
                """
                UPDATE appointment_resource_allocations
                SET time_slot = tstzrange(:start_at, :end_at, '[)')
                WHERE tenant_id = :tenant_id AND appointment_id = :id
                  AND allocation_status = ANY(:states)
                """
            ),
            {
                "tenant_id": tenant_id,
                "id": appointment_id,
                "start_at": start_at_utc,
                "end_at": end_at_utc,
                "states": list(_ACTIVE_ALLOCATION_STATES),
            },
        )
