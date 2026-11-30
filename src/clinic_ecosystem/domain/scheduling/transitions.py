"""Allowed appointment lifecycle transitions (clause 781 statuses).

Occupying allocation statuses remain PENDING_PAYMENT_HOLD, CONFIRMED and
CHECKED_IN. COMPLETED / NO_SHOW / CANCELLED release capacity.

Ordinary reception transitions stay forward-only. Outcome *corrections*
(returning an accidentally recorded terminal/checked-in state to
CONFIRMED) are a distinct command path — see CORRECTION_TRANSITIONS —
and must not be confused with cancel / complete / no-show.

Architectural note (ACR-D0.9/D0.10 D09-10): the deferred lifecycle facts
guard only validates forward entry into CHECKED_IN/COMPLETED. Reverse
corrections intentionally leave prior arrival_events / service_records
append-only as historical evidence of the mistaken path; they are never
deleted or rewritten.
"""

from __future__ import annotations

from datetime import datetime

from clinic_ecosystem.domain.scheduling.exceptions import DomainError

# (from_status, to_status) -> action name
ALLOWED_TRANSITIONS: dict[tuple[str, str], str] = {
    ("CONFIRMED", "CHECKED_IN"): "check_in",
    ("CONFIRMED", "NO_SHOW"): "no_show",
    ("CONFIRMED", "CANCELLED"): "cancel",
    ("CHECKED_IN", "COMPLETED"): "complete",
    ("CHECKED_IN", "CANCELLED"): "cancel",
}

# Distinct from ordinary transitions: authorized correction of mistaken outcomes.
# Disposable PO correction candidate: direct terminal-to-terminal corrections.
# Timing and capacity rules are enforced under lock in the application service.
CORRECTION_TRANSITIONS: dict[tuple[str, str], str] = {
    ("CHECKED_IN", "CONFIRMED"): "correct_to_confirmed",
    ("COMPLETED", "CONFIRMED"): "correct_to_confirmed",
    ("NO_SHOW", "CONFIRMED"): "correct_to_confirmed",
    ("CANCELLED", "CONFIRMED"): "correct_to_confirmed",
    ("COMPLETED", "CANCELLED"): "correct_to_cancelled",
    ("COMPLETED", "NO_SHOW"): "correct_to_no_show",
    ("CANCELLED", "COMPLETED"): "correct_to_completed",
    ("CANCELLED", "NO_SHOW"): "correct_to_no_show",
    ("NO_SHOW", "COMPLETED"): "correct_to_completed",
    ("NO_SHOW", "CANCELLED"): "correct_to_cancelled",
    ("CHECKED_IN", "NO_SHOW"): "correct_to_no_show",
}


class InvalidStatusTransition(DomainError):
    """Transition is not permitted for the current appointment state."""

    def __init__(
        self,
        message: str,
        *,
        code: str,
        current_status: str | None = None,
        target_status: str | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.current_status = current_status
        self.target_status = target_status

    @property
    def extra(self) -> dict:
        out: dict = {}
        if self.current_status is not None:
            out["current_status"] = self.current_status
        if self.target_status is not None:
            out["target_status"] = self.target_status
        return out


def validate_transition(
    *,
    from_status: str,
    to_status: str,
    now: datetime,
    scheduled_start_at_utc: datetime,
) -> str:
    """Return the action name if allowed; otherwise raise InvalidStatusTransition."""
    action = ALLOWED_TRANSITIONS.get((from_status, to_status))
    if action is None:
        raise InvalidStatusTransition(
            "Appointment status does not allow this operation",
            code="invalid_status_transition",
            current_status=from_status,
            target_status=to_status,
        )
    if to_status == "NO_SHOW" and now < scheduled_start_at_utc:
        raise InvalidStatusTransition(
            "NO_SHOW cannot be applied before the scheduled start",
            code="no_show_before_start",
            current_status=from_status,
            target_status=to_status,
        )
    return action


def validate_correction(
    *,
    from_status: str,
    to_status: str,
) -> str:
    """Return the correction action name, or raise InvalidStatusTransition.

    The service checks the scheduled-start boundary under the appointment lock:
    CONFIRMED is future-only, NO_SHOW is not allowed before the scheduled start.
    """
    action = CORRECTION_TRANSITIONS.get((from_status, to_status))
    if action is None:
        raise InvalidStatusTransition(
            "Appointment status does not allow this correction",
            code="invalid_status_correction",
            current_status=from_status,
            target_status=to_status,
        )
    return action


def correction_eligible(status: str) -> bool:
    """True when a correct_to_confirmed command may be offered for this status."""
    return (status, "CONFIRMED") in CORRECTION_TRANSITIONS
