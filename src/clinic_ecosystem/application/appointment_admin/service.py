"""Approved lifecycle operations for staff-booked appointments (Workstream D).

Exposed operations for MANUAL pool appointments:
* cancel (CONFIRMED|CHECKED_IN -> CANCELLED),
* reschedule of CONFIRMED appointments with overlap acknowledgement (clause 779)
  and lock order (clause 783),
* check_in (CONFIRMED -> CHECKED_IN),
* complete (CHECKED_IN -> COMPLETED),
* mark_no_show (CONFIRMED -> NO_SHOW) only after scheduled_start_at_utc,
* correct_status (CHECKED_IN|COMPLETED|NO_SHOW|CANCELLED -> CONFIRMED) —
  distinct from ordinary cancel/complete/no-show; requires reason + permission;
  preserves append-only arrival/service facts (ACR D09-10).
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from clinic_ecosystem.application.shared.actor import Actor
from clinic_ecosystem.application.shared.errors import (
    Conflict,
    Forbidden,
    NotFound,
    PreconditionFailed,
    ValidationFailed,
)
from clinic_ecosystem.domain.access.permissions import ALLOW_MANUAL_OVERBOOKING, APPOINTMENTS_LIST
from clinic_ecosystem.domain.scheduling.transitions import (
    InvalidStatusTransition,
    validate_correction,
    validate_transition,
)
from clinic_ecosystem.infrastructure.persistence.appointment_admin import SqlAppointmentAdmin
from clinic_ecosystem.infrastructure.persistence.appointment_repository import (
    SqlAppointmentRepository,
)
from clinic_ecosystem.infrastructure.persistence.arrival_ops import SqlArrivalOps
from clinic_ecosystem.infrastructure.persistence.audit import SqlAuditStore
from clinic_ecosystem.infrastructure.persistence.outbox import SqlOutboxStore
from clinic_ecosystem.infrastructure.persistence.patient_display import SqlPatientDisplayDirectory
from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
from clinic_ecosystem.infrastructure.persistence.uow import SqlAlchemyUnitOfWork
from clinic_ecosystem.infrastructure.persistence.working_hours import require_open_hours

MANUAL_POOL = "MANUAL"
MUTABLE_STATUS = "CONFIRMED"
MAX_REASON = 200


class AppointmentLifecycleService:
    def __init__(self, uow: SqlAlchemyUnitOfWork) -> None:
        self._uow = uow
        self._admin = SqlAppointmentAdmin(uow.session)
        self._repo = SqlAppointmentRepository(uow.session)
        self._audit = SqlAuditStore(uow.session)
        self._outbox = SqlOutboxStore(uow.session)
        self._display = SqlPatientDisplayDirectory(uow.session)

    async def _lock_and_load(
        self, actor: Actor, appointment_id: UUID, expected_version: int,
        extra_appointment_ids: list[UUID] | None = None,
    ) -> dict[str, Any]:
        """Clause 783 order: resources ASC, appointments ASC, allocations ASC."""
        appt = await self._admin.get_appointment(
            tenant_id=actor.tenant_id, appointment_id=appointment_id
        )
        if appt is None:
            raise NotFound("Appointment not found", code="appointment_not_found")
        allocations = await self._admin.get_allocations(
            tenant_id=actor.tenant_id, appointment_id=appointment_id
        )
        resource_ids = sorted({a["resource_id"] for a in allocations})
        await self._repo.lock_resources(actor.tenant_id, resource_ids)
        ids = sorted({appointment_id, *(extra_appointment_ids or [])})
        await self._repo.lock_appointments(actor.tenant_id, ids)
        await self._repo.lock_allocations_for_appointments(actor.tenant_id, ids)
        appt = await self._admin.get_appointment(
            tenant_id=actor.tenant_id, appointment_id=appointment_id
        )
        if appt is None:
            raise NotFound("Appointment not found", code="appointment_not_found")
        if appt["aggregate_version"] != expected_version:
            raise PreconditionFailed(
                "Appointment was modified by someone else",
                extra={"current_version": appt["aggregate_version"]},
            )
        appt["resource_ids"] = resource_ids
        return appt

    @staticmethod
    def _require_manual_pool(appt: dict[str, Any]) -> None:
        if appt["capacity_pool"] != MANUAL_POOL:
            raise Conflict(
                "Only staff-booked (manual pool) appointments can be changed here",
                code="operation_not_supported_for_pool",
            )

    @staticmethod
    def _require_mutable(appt: dict[str, Any]) -> None:
        AppointmentLifecycleService._require_manual_pool(appt)
        if appt["status"] != MUTABLE_STATUS:
            raise Conflict(
                "Appointment status does not allow this operation",
                code="invalid_status_transition",
                extra={"current_status": appt["status"]},
            )

    async def _apply_status(
        self,
        actor: Actor,
        appointment_id: UUID,
        expected_version: int,
        *,
        to_status: str,
        event_type: str,
        reason: str | None = None,
        release_capacity: bool = False,
    ) -> dict[str, Any]:
        appt = await self._lock_and_load(actor, appointment_id, expected_version)
        self._require_manual_pool(appt)
        now = datetime.now(timezone.utc)
        try:
            validate_transition(
                from_status=appt["status"],
                to_status=to_status,
                now=now,
                scheduled_start_at_utc=appt["scheduled_start_at_utc"],
            )
        except InvalidStatusTransition as exc:
            raise Conflict(str(exc), code=exc.code, extra=exc.extra) from exc
        version = await self._admin.transition_appointment(
            tenant_id=actor.tenant_id, appointment_id=appointment_id,
            expected_version=expected_version, new_status=to_status,
            start_at_utc=None, end_at_utc=None, now=now,
        )
        if version is None:
            raise PreconditionFailed("Appointment was modified by someone else")
        if release_capacity:
            await self._admin.cancel_allocations(
                tenant_id=actor.tenant_id, appointment_id=appointment_id
            )
        else:
            await self._admin.set_allocation_status(
                tenant_id=actor.tenant_id, appointment_id=appointment_id,
                new_status=to_status,
            )
        details: dict[str, Any] = {
            "from_status": appt["status"], "to_status": to_status,
            "from_version": expected_version, "to_version": version,
        }
        if reason is not None:
            details["reason"] = reason
        await self._audit.append(
            tenant_id=actor.tenant_id, actor_type="USER_ACCOUNT", actor_id=actor.account_id,
            operation=event_type, target_type="appointment", target_id=appointment_id,
            details=details,
        )
        await self._outbox.stage(
            tenant_id=actor.tenant_id, message_type=event_type,
            payload={"event_type": event_type, "appointment_id": str(appointment_id),
                     "aggregate_version": version},
        )
        return {"appointment_id": str(appointment_id), "status": to_status,
                "aggregate_version": version}

    async def cancel(
        self, actor: Actor, appointment_id: UUID, expected_version: int, reason: str | None
    ) -> dict[str, Any]:
        reason = (reason or "").strip() or None
        if reason and len(reason) > MAX_REASON:
            raise ValidationFailed("Reason is too long", code="reason_too_long")
        return await self._apply_status(
            actor, appointment_id, expected_version,
            to_status="CANCELLED", event_type="appointment.cancelled",
            reason=reason, release_capacity=True,
        )

    async def check_in(
        self, actor: Actor, appointment_id: UUID, expected_version: int
    ) -> dict[str, Any]:
        result = await self._apply_status(
            actor, appointment_id, expected_version,
            to_status="CHECKED_IN", event_type="appointment.checked_in",
        )
        # When disposable ops schema is present, persist physical arrival facts
        # in the same unit of work as the status transition.
        appt = await self._admin.get_appointment(
            tenant_id=actor.tenant_id, appointment_id=appointment_id
        )
        if appt is not None:
            patient_id = appt.get("patient_profile_id")
            if patient_id is not None:
                await SqlArrivalOps(self._uow.session).record_check_in_arrival(
                    tenant_id=actor.tenant_id,
                    patient_id=patient_id,
                    appointment_id=appointment_id,
                    operator_user_id=actor.account_id,
                    now=datetime.now(timezone.utc),
                )
        return result

    async def complete(
        self, actor: Actor, appointment_id: UUID, expected_version: int
    ) -> dict[str, Any]:
        # ACR-D0.11: PERFORMED service_record must exist before COMPLETED transition.
        appt = await self._admin.get_appointment(
            tenant_id=actor.tenant_id, appointment_id=appointment_id
        )
        if appt is not None:
            patient_id = appt.get("patient_profile_id")
            service_id = appt.get("service_id")
            if patient_id is not None and service_id is not None:
                await SqlArrivalOps(self._uow.session).record_completion_service(
                    tenant_id=actor.tenant_id,
                    patient_id=patient_id,
                    appointment_id=appointment_id,
                    service_id=service_id,
                    operator_user_id=actor.account_id,
                    now=datetime.now(timezone.utc),
                )
        return await self._apply_status(
            actor, appointment_id, expected_version,
            to_status="COMPLETED", event_type="appointment.completed",
        )

    async def mark_no_show(
        self, actor: Actor, appointment_id: UUID, expected_version: int
    ) -> dict[str, Any]:
        return await self._apply_status(
            actor, appointment_id, expected_version,
            to_status="NO_SHOW", event_type="appointment.no_show",
        )

    @staticmethod
    def _correction_blocker(
        appointment: dict[str, Any], target_status: str, facts: dict[str, bool], now: datetime
    ) -> str | None:
        if target_status == "CONFIRMED" and now >= appointment["scheduled_start_at_utc"]:
            return "correction_waiting_past"
        if target_status == "NO_SHOW" and now < appointment["scheduled_start_at_utc"]:
            return "no_show_before_start"
        if target_status != "COMPLETED" and (
            facts["course"] or facts["stock"] or facts["share"] or facts["clinical"]
            or (facts["performed"] and facts["posted_charge"])
        ):
            return "correction_linked_facts_require_review"
        return None

    async def correction_impact(
        self, actor: Actor, appointment_id: UUID, target_status: str, *, allow_manual_overbooking: bool,
    ) -> dict[str, Any]:
        current = await self._admin.get_appointment(tenant_id=actor.tenant_id, appointment_id=appointment_id)
        if current is None:
            raise NotFound("Appointment not found", code="appointment_not_found")
        self._require_manual_pool(current)
        try:
            validate_correction(from_status=current["status"], to_status=target_status)
        except InvalidStatusTransition as exc:
            raise Conflict(str(exc), code=exc.code, extra=exc.extra) from exc
        facts = await self._admin.correction_facts(tenant_id=actor.tenant_id, appointment_id=appointment_id)
        blocker = self._correction_blocker(current, target_status, facts, datetime.now(timezone.utc))
        restores_capacity = target_status == "CONFIRMED" and current["status"] in {"COMPLETED","NO_SHOW","CANCELLED"}
        has_resource_conflicts = False
        if blocker is None and target_status == "CONFIRMED":
            allocations = await self._admin.get_allocations(tenant_id=actor.tenant_id, appointment_id=appointment_id)
            resources = sorted({row["resource_id"] for row in allocations})
            try:
                await require_open_hours(self._uow.session, actor.tenant_id, None,resources,current["scheduled_start_at_utc"],
                    current["scheduled_end_at_utc"], appointment_id=appointment_id)
            except Conflict as exc:
                if exc.code != "working_hours_closed":
                    raise
                blocker = exc.code
            if blocker is None and restores_capacity and resources:
                overlaps = await self._repo.find_overlap_facts(
                    tenant_id=actor.tenant_id,resource_ids=resources,start_at_utc=current["scheduled_start_at_utc"],
                    end_at_utc=current["scheduled_end_at_utc"],
                )
                has_resource_conflicts = any(fact.appointment_id!=appointment_id for fact in overlaps)
                if has_resource_conflicts and not allow_manual_overbooking:
                    blocker = "capacity_conflict"
        return {
            "aggregate_version": current["aggregate_version"],
            "target_status": target_status,
            "facts": facts,
            "blocker": blocker,
            "restores_capacity": restores_capacity,
            "has_resource_conflicts": has_resource_conflicts,
            "records_service": target_status == "COMPLETED" and not facts["performed"],
        }

    async def correct_status(
        self,
        actor: Actor,
        granted: set[str],
        appointment_id: UUID,
        expected_version: int,
        reason: str,
        *,
        target_status: str = "CONFIRMED",
        acknowledge_overlap: bool = False,
        acknowledged_conflict_ids: list[UUID] | None = None,
    ) -> dict[str, Any]:
        """Correct a mistaken outcome directly (disposable PO candidate).

        Distinct from cancel / complete / no-show. Restores occupying
        allocations when capacity was released. Prior arrival/service facts
        remain append-only historical evidence (never deleted).
        """
        reason = (reason or "").strip()
        if not reason:
            raise ValidationFailed("Correction reason is required", code="reason_required")
        if len(reason) > MAX_REASON:
            raise ValidationFailed("Reason is too long", code="reason_too_long")

        current = await self._admin.get_appointment(
            tenant_id=actor.tenant_id, appointment_id=appointment_id
        )
        if current is None:
            raise NotFound("Appointment not found", code="appointment_not_found")
        self._require_manual_pool(current)
        from_status = current["status"]
        try:
            action = validate_correction(from_status=from_status, to_status=target_status)
        except InvalidStatusTransition as exc:
            raise Conflict(str(exc), code=exc.code, extra=exc.extra) from exc

        allocations = await self._admin.get_allocations(
            tenant_id=actor.tenant_id, appointment_id=appointment_id
        )
        resource_ids = sorted({a["resource_id"] for a in allocations})
        await self._repo.lock_resources(actor.tenant_id, resource_ids)

        # Capacity reclaim for statuses that released allocations.
        needs_reclaim = target_status == "CONFIRMED" and from_status in {"COMPLETED", "NO_SHOW", "CANCELLED"}
        snapshot: list[dict[str, Any]] | None = None
        candidates: list[UUID] = []
        if needs_reclaim and resource_ids:
            candidates = [
                c
                for c in await self._repo.discover_overlapping_appointment_ids(
                    tenant_id=actor.tenant_id,
                    resource_ids=resource_ids,
                    start_at_utc=current["scheduled_start_at_utc"],
                    end_at_utc=current["scheduled_end_at_utc"],
                )
                if c != appointment_id
            ]

        appt = await self._lock_and_load(
            actor, appointment_id, expected_version, candidates or None
        )
        self._require_manual_pool(appt)
        if appt["status"] != from_status:
            raise PreconditionFailed(
                "Appointment was modified by someone else",
                extra={"current_version": appt["aggregate_version"]},
            )

        now = datetime.now(timezone.utc)
        facts_on_file = await self._admin.correction_facts(tenant_id=actor.tenant_id, appointment_id=appointment_id)
        blocker = self._correction_blocker(appt, target_status, facts_on_file, now)
        if blocker:
            raise Conflict({
                "correction_waiting_past": "Waiting is only available before scheduled start",
                "no_show_before_start": "No-show cannot be recorded before scheduled start",
                "correction_linked_facts_require_review": "Linked operational facts require an approved reconciliation",
            }[blocker], code=blocker)
        if target_status == "CONFIRMED":
            await require_open_hours(self._uow.session, actor.tenant_id, None, resource_ids,
                appt["scheduled_start_at_utc"], appt["scheduled_end_at_utc"], appointment_id=appointment_id)

        if needs_reclaim and resource_ids:
            facts = [
                f
                for f in await self._repo.find_overlap_facts(
                    tenant_id=actor.tenant_id,
                    resource_ids=resource_ids,
                    start_at_utc=appt["scheduled_start_at_utc"],
                    end_at_utc=appt["scheduled_end_at_utc"],
                )
                if f.appointment_id != appointment_id
            ]
            if facts:
                if ALLOW_MANUAL_OVERBOOKING not in granted:
                    raise Conflict(
                        "Cannot reclaim capacity: overlapping appointments occupy resources",
                        code="capacity_conflict",
                        extra={"conflicts": await self._display_conflicts(actor, facts)},
                    )
                current_ids = {f.appointment_id for f in facts}
                ack_ids = set(acknowledged_conflict_ids or [])
                if not acknowledge_overlap or ack_ids != current_ids:
                    raise Conflict(
                        "Overlap acknowledgement is required to reclaim capacity",
                        code="manual_overlap_acknowledgement_required",
                        extra={"conflicts": await self._display_conflicts(actor, facts)},
                    )
                snapshot = [
                    {
                        "appointment_id": str(f.appointment_id),
                        "booking_channel": f.booking_channel,
                        "capacity_pool": f.capacity_pool,
                        "scheduled_start_at_utc": f.scheduled_start_at_utc.isoformat(),
                        "scheduled_end_at_utc": f.scheduled_end_at_utc.isoformat(),
                    }
                    for f in {f.appointment_id: f for f in facts}.values()
                ]

        # A staff correction to COMPLETED explicitly attests actual service.
        # Missing facts carry the recording time, not an invented past time.
        if target_status == "COMPLETED":
            arrival = SqlArrivalOps(self._uow.session)
            if not await arrival.schema_ready():
                raise Conflict("Arrival schema unavailable", code="ops_schema_unavailable")
            await arrival.record_check_in_arrival(
                tenant_id=actor.tenant_id, patient_id=appt["patient_profile_id"],
                appointment_id=appointment_id, operator_user_id=actor.account_id, now=now,
            )
            await arrival.record_completion_service(
                tenant_id=actor.tenant_id, patient_id=appt["patient_profile_id"],
                appointment_id=appointment_id, service_id=appt["service_id"],
                operator_user_id=actor.account_id, now=now,
            )
        version = await self._admin.transition_appointment(
            tenant_id=actor.tenant_id,
            appointment_id=appointment_id,
            expected_version=expected_version,
            new_status=target_status,
            start_at_utc=None,
            end_at_utc=None,
            now=now,
        )
        if version is None:
            raise PreconditionFailed("Appointment was modified by someone else")

        if needs_reclaim:
            await self._admin.reactivate_allocations(
                tenant_id=actor.tenant_id,
                appointment_id=appointment_id,
                to_status=target_status,
            )
        else:
            # Direct terminal corrections retain released capacity; no temporary booking.
            await self._admin.set_allocation_status(
                tenant_id=actor.tenant_id,
                appointment_id=appointment_id,
                new_status=target_status,
                from_states=("CHECKED_IN", "COMPLETED", "NO_SHOW", "CANCELLED"),
            )

        await self._audit.append(
            tenant_id=actor.tenant_id,
            actor_type="USER_ACCOUNT",
            actor_id=actor.account_id,
            operation="appointment.status_corrected",
            target_type="appointment",
            target_id=appointment_id,
            details={
                "action": action,
                "from_status": from_status,
                "to_status": target_status,
                "from_version": expected_version,
                "to_version": version,
                "reason": reason,
                "capacity_reclaimed": needs_reclaim,
                "overlap_acknowledged": snapshot is not None,
                "facts_preserved": True,
                "linked_fact_types": [name for name, exists in facts_on_file.items() if exists],
            },
        )
        if snapshot is not None:
            await self._audit.append(
                tenant_id=actor.tenant_id,
                actor_type="USER_ACCOUNT",
                actor_id=actor.account_id,
                operation=ALLOW_MANUAL_OVERBOOKING,
                target_type="appointment",
                target_id=appointment_id,
                details={
                    "conflict_appointment_ids": [s["appointment_id"] for s in snapshot],
                    "conflict_snapshot": snapshot,
                    "context": "status_correction_capacity_reclaim",
                },
            )
        await self._outbox.stage(
            tenant_id=actor.tenant_id,
            message_type="appointment.status_corrected",
            payload={
                "event_type": "appointment.status_corrected",
                "appointment_id": str(appointment_id),
                "from_status": from_status,
                "to_status": target_status,
                "aggregate_version": version,
            },
        )
        return {
            "appointment_id": str(appointment_id),
            "status": target_status,
            "aggregate_version": version,
            "from_status": from_status,
            "correction": True,
        }

    async def reschedule(
        self,
        actor: Actor,
        granted: set[str],
        appointment_id: UUID,
        expected_version: int,
        start_at_utc: datetime,
        end_at_utc: datetime,
        acknowledge_overlap: bool,
        acknowledged_conflict_ids: list[UUID],
    ) -> dict[str, Any]:
        if end_at_utc <= start_at_utc:
            raise ValidationFailed("end must be after start", code="invalid_time_range")
        current = await self._admin.get_appointment(
            tenant_id=actor.tenant_id, appointment_id=appointment_id
        )
        if current is None:
            raise NotFound("Appointment not found", code="appointment_not_found")
        allocations = await self._admin.get_allocations(
            tenant_id=actor.tenant_id, appointment_id=appointment_id
        )
        resource_ids = sorted({a["resource_id"] for a in allocations})
        await self._repo.lock_resources(actor.tenant_id, resource_ids)
        candidates = [
            c
            for c in await self._repo.discover_overlapping_appointment_ids(
                tenant_id=actor.tenant_id, resource_ids=resource_ids,
                start_at_utc=start_at_utc, end_at_utc=end_at_utc,
            )
            if c != appointment_id
        ]
        appt = await self._lock_and_load(actor, appointment_id, expected_version, candidates)
        self._require_mutable(appt)
        if (appt["scheduled_start_at_utc"], appt["scheduled_end_at_utc"]) == (
            start_at_utc, end_at_utc,
        ):
            raise ValidationFailed("New time equals the current time", code="no_change")
        await require_open_hours(self._uow.session, actor.tenant_id, None, resource_ids,
                                 start_at_utc, end_at_utc, appointment_id=appointment_id)

        facts = [
            f
            for f in await self._repo.find_overlap_facts(
                tenant_id=actor.tenant_id, resource_ids=resource_ids,
                start_at_utc=start_at_utc, end_at_utc=end_at_utc,
            )
            if f.appointment_id != appointment_id
        ]
        snapshot: list[dict[str, Any]] | None = None
        if facts:
            if ALLOW_MANUAL_OVERBOOKING not in granted:
                raise Forbidden("Manual overlap is not authorized", code="permission_denied")
            current_ids = {f.appointment_id for f in facts}
            if not acknowledge_overlap or set(acknowledged_conflict_ids) != current_ids:
                raise Conflict(
                    "Overlap acknowledgement is required",
                    code="manual_overlap_acknowledgement_required",
                    extra={"conflicts": await self._display_conflicts(actor, facts)},
                )
            snapshot = [
                {
                    "appointment_id": str(f.appointment_id),
                    "booking_channel": f.booking_channel,
                    "capacity_pool": f.capacity_pool,
                    "scheduled_start_at_utc": f.scheduled_start_at_utc.isoformat(),
                    "scheduled_end_at_utc": f.scheduled_end_at_utc.isoformat(),
                }
                for f in {f.appointment_id: f for f in facts}.values()
            ]

        now = datetime.now(timezone.utc)
        version = await self._admin.transition_appointment(
            tenant_id=actor.tenant_id, appointment_id=appointment_id,
            expected_version=expected_version, new_status=None,
            start_at_utc=start_at_utc, end_at_utc=end_at_utc, now=now,
        )
        if version is None:
            raise PreconditionFailed("Appointment was modified by someone else")
        await self._admin.move_allocations(
            tenant_id=actor.tenant_id, appointment_id=appointment_id,
            start_at_utc=start_at_utc, end_at_utc=end_at_utc,
        )
        await self._audit.append(
            tenant_id=actor.tenant_id, actor_type="USER_ACCOUNT", actor_id=actor.account_id,
            operation="appointment.rescheduled", target_type="appointment",
            target_id=appointment_id,
            details={
                "from_start_utc": appt["scheduled_start_at_utc"].isoformat(),
                "from_end_utc": appt["scheduled_end_at_utc"].isoformat(),
                "to_start_utc": start_at_utc.isoformat(),
                "to_end_utc": end_at_utc.isoformat(),
                "from_version": expected_version, "to_version": version,
                "overlap_acknowledged": snapshot is not None,
            },
        )
        if snapshot is not None:
            await self._audit.append(
                tenant_id=actor.tenant_id, actor_type="USER_ACCOUNT", actor_id=actor.account_id,
                operation=ALLOW_MANUAL_OVERBOOKING, target_type="appointment",
                target_id=appointment_id,
                details={"conflict_appointment_ids": [s["appointment_id"] for s in snapshot],
                         "conflict_snapshot": snapshot},
            )
        await self._outbox.stage(
            tenant_id=actor.tenant_id, message_type="appointment.rescheduled",
            payload={"event_type": "appointment.rescheduled",
                     "appointment_id": str(appointment_id),
                     "scheduled_start_at_utc": start_at_utc.isoformat(),
                     "scheduled_end_at_utc": end_at_utc.isoformat(),
                     "aggregate_version": version},
        )
        return {"appointment_id": str(appointment_id), "status": appt["status"],
                "aggregate_version": version}

    async def _display_conflicts(self, actor: Actor, facts) -> list[dict[str, Any]]:
        scopes = await SqlPermissionService(self._uow.session).permission_scopes(
            tenant_id=actor.tenant_id, principal_id=actor.account_id, permission_code=APPOINTMENTS_LIST,
        )
        for appointment_id in {fact.appointment_id for fact in facts}:
            if not await self._admin.has_appointment_scope(
                tenant_id=actor.tenant_id, appointment_id=appointment_id, scopes=scopes,
            ):
                raise Conflict("An overlapping appointment is outside your access", code="overlap_outside_scope")
        names = await self._display.display_safe_names(
            tenant_id=actor.tenant_id,
            patient_ids=sorted({f.beneficiary_patient_id for f in facts}),
        )
        first: dict[UUID, Any] = {}
        for fact in facts:
            first.setdefault(fact.appointment_id, fact)
        return [
            {
                "appointment_id": str(appt_id),
                "display_safe_patient_name": names.get(f.beneficiary_patient_id, ""),
                "booking_channel": f.booking_channel,
                "scheduled_start_at_utc": f.scheduled_start_at_utc.isoformat(),
                "scheduled_end_at_utc": f.scheduled_end_at_utc.isoformat(),
            }
            for appt_id, f in sorted(first.items(), key=lambda kv: str(kv[0]))
        ]
