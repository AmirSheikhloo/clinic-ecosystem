"""Verify the actual demo invoice planner, not a copy of its logic."""
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from clinic_ecosystem.infrastructure.demo.builders_appointments import AppointmentRow
from clinic_ecosystem.infrastructure.demo.persist_ops import demo_invoice_appointments
from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo


def appointment(status, start):
    return AppointmentRow(
        id=uuid4(), patient_id=uuid4(), booker_person_id=None, service_id=uuid4(),
        status=status, booking_channel="MANUAL_STAFF", capacity_pool="MANUAL",
        start_utc=start, end_utc=start + timedelta(minutes=30), note=None,
        resource_id=None, allocation_status=status, created_at=start - timedelta(days=1),
    )


def test_today_all_eligible_appointments_precede_other_invoice_fixtures():
    now = datetime(2026, 11, 30, 8, tzinfo=timezone.utc)
    today = now.astimezone(require_tehran_zoneinfo()).date()
    completed = appointment("COMPLETED", now)
    waiting = appointment("CHECKED_IN", now + timedelta(minutes=15))
    booked = appointment("CONFIRMED", now + timedelta(hours=1))
    cancelled = appointment("CANCELLED", now)
    absent = appointment("NO_SHOW", now)
    past = appointment("COMPLETED", now - timedelta(days=1))
    rows = [past, booked, cancelled, completed, absent, waiting, completed]
    plan = demo_invoice_appointments(rows, today=today, invoice_budget=2)
    assert [a.id for a in plan] == [completed.id, waiting.id, booked.id]
    assert len({a.id for a in plan}) == len(plan)
    extended = demo_invoice_appointments(rows, today=today, invoice_budget=10)
    assert extended == [completed, waiting, booked, past]
    assert demo_invoice_appointments(rows, today=today, invoice_budget=0) == []
