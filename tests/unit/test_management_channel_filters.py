"""Management list booking_channel / capacity_pool filter contract."""

from __future__ import annotations

from datetime import datetime, timezone
from uuid import uuid4

import pytest

from clinic_ecosystem.application.shared.errors import ValidationFailed
from clinic_ecosystem.infrastructure.persistence.appointment_admin import SqlAppointmentAdmin
from clinic_ecosystem.presentation.http.appointment_admin import (
    BOOKING_CHANNEL_FILTERS,
    CAPACITY_POOL_FILTERS,
    apply_management_channel_filters,
    validate_management_channel_filters,
)


def test_management_channel_filter_constants() -> None:
    assert "MANUAL_STAFF" in BOOKING_CHANNEL_FILTERS
    assert "ONLINE_WEB" in BOOKING_CHANNEL_FILTERS
    assert "ONLINE_BOT" in BOOKING_CHANNEL_FILTERS
    assert "MANUAL" in CAPACITY_POOL_FILTERS
    assert "ONLINE" in CAPACITY_POOL_FILTERS


def test_validate_management_channel_filters_rejects_unknown() -> None:
    with pytest.raises(ValidationFailed) as channel_exc:
        validate_management_channel_filters("NOT_A_CHANNEL", None)
    assert channel_exc.value.code == "invalid_booking_channel"

    with pytest.raises(ValidationFailed) as pool_exc:
        validate_management_channel_filters(None, "HYBRID")
    assert pool_exc.value.code == "invalid_capacity_pool"

    validate_management_channel_filters(None, None)
    validate_management_channel_filters("MANUAL_STAFF", "MANUAL")
    validate_management_channel_filters("ONLINE_WEB", "ONLINE")


def test_range_filters_include_channel_and_pool_sql() -> None:
    patient_id = uuid4()
    where, params = SqlAppointmentAdmin._range_filters(
        tenant_id=uuid4(),
        start_at_utc=datetime.now(timezone.utc),
        end_at_utc=datetime.now(timezone.utc),
        service_id=None,
        resource_id=None,
        status=None,
        patient_profile_id=patient_id,
        q=None,
        booking_channel="ONLINE_WEB",
        capacity_pool="ONLINE",
    )
    assert any("a.booking_channel = :booking_channel" in clause for clause in where)
    assert any("a.capacity_pool = :capacity_pool" in clause for clause in where)
    assert any("a.beneficiary_patient_id = :patient_id" in clause for clause in where)
    assert params["booking_channel"] == "ONLINE_WEB"
    assert params["capacity_pool"] == "ONLINE"
    assert params["patient_id"] == patient_id


def test_apply_management_channel_filters() -> None:
    rows = [
        {"appointment_id": "1", "booking_channel": "MANUAL_STAFF", "capacity_pool": "MANUAL"},
        {"appointment_id": "2", "booking_channel": "ONLINE_WEB", "capacity_pool": "ONLINE"},
        {"appointment_id": "3", "booking_channel": "ONLINE_BOT", "capacity_pool": "ONLINE"},
    ]
    by_channel = apply_management_channel_filters(
        rows, booking_channel="ONLINE_WEB", capacity_pool=None
    )
    assert [r["appointment_id"] for r in by_channel] == ["2"]
    by_pool = apply_management_channel_filters(rows, booking_channel=None, capacity_pool="ONLINE")
    assert [r["appointment_id"] for r in by_pool] == ["2", "3"]
    both = apply_management_channel_filters(
        rows, booking_channel="ONLINE_BOT", capacity_pool="ONLINE"
    )
    assert [r["appointment_id"] for r in both] == ["3"]
    assert apply_management_channel_filters(rows, booking_channel=None, capacity_pool=None) == rows
