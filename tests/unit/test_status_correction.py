"""Unit tests for distinct appointment status correction rules."""

from __future__ import annotations

import pytest

from clinic_ecosystem.domain.scheduling.transitions import (
    CORRECTION_TRANSITIONS,
    ALLOWED_TRANSITIONS,
    InvalidStatusTransition,
    correction_eligible,
    validate_correction,
)


def test_correction_edges_are_not_ordinary_transitions() -> None:
    for edge in CORRECTION_TRANSITIONS:
        assert edge not in ALLOWED_TRANSITIONS


@pytest.mark.parametrize(
    "from_status",
    ["CHECKED_IN", "COMPLETED", "NO_SHOW", "CANCELLED"],
)
def test_correct_to_confirmed_allowed(from_status: str) -> None:
    assert correction_eligible(from_status)
    assert validate_correction(from_status=from_status, to_status="CONFIRMED") == "correct_to_confirmed"


@pytest.mark.parametrize("from_status", ["CONFIRMED", "PENDING_PAYMENT_HOLD", "EXPIRED_HOLD"])
def test_correct_to_confirmed_rejected_from_non_outcomes(from_status: str) -> None:
    assert not correction_eligible(from_status)
    with pytest.raises(InvalidStatusTransition) as exc:
        validate_correction(from_status=from_status, to_status="CONFIRMED")
    assert exc.value.code == "invalid_status_correction"


def test_correction_cannot_target_other_statuses() -> None:
    with pytest.raises(InvalidStatusTransition):
        validate_correction(from_status="COMPLETED", to_status="CHECKED_IN")


@pytest.mark.parametrize("source,target", [("COMPLETED","CANCELLED"),("CANCELLED","COMPLETED"),("NO_SHOW","COMPLETED"),("CANCELLED","NO_SHOW"),("COMPLETED","NO_SHOW"),("NO_SHOW","CANCELLED")])
def test_terminal_to_terminal_corrections(source, target):
    assert validate_correction(from_status=source,to_status=target).startswith("correct_to_")
