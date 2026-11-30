"""Waiting-room demo floors must hold without generating future arrivals."""
from datetime import datetime
from uuid import uuid4

import pytest

from clinic_ecosystem.infrastructure.demo.builders_appointments import build_appointments
from clinic_ecosystem.infrastructure.demo.builders_catalog import build_catalog
from clinic_ecosystem.infrastructure.demo.builders_people import build_patients, build_staff
from clinic_ecosystem.infrastructure.demo.profiles import DEMO, MINIMAL
from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo


@pytest.mark.parametrize("hour,minute", [(0, 0), (7, 30), (17, 9), (23, 59)])
@pytest.mark.parametrize("targets", [MINIMAL, DEMO], ids=["minimal", "demo"])
def test_waiting_room_fixtures_are_not_future_dated(targets, hour, minute):
    tz = require_tehran_zoneinfo()
    now = datetime(2026, 11, 30, hour, minute, tzinfo=tz)
    bundle = build_appointments(
        targets,
        patients=build_patients(targets).patients,
        catalog=build_catalog(targets, now=now),
        staff=build_staff(targets).staff,
        receptionist_person_id=uuid4(),
        now_utc=now,
    )
    waiting = [
        a for a in bundle.appointments
        if a.status == "CHECKED_IN" and a.start_utc.astimezone(tz).date() == now.date()
    ]
    assert len(waiting) >= targets.checked_in_waiting_today
    assert len(waiting) == bundle.checked_in_waiting_today
    assert all(a.start_utc <= now for a in waiting)
    assert all(a.end_utc <= now for a in bundle.appointments if a.status == "COMPLETED")
