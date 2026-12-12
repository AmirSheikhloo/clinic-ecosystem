"""Optional ROOM/DEVICE requirements — practitioners remain the baseline."""

from __future__ import annotations

from datetime import datetime, timezone

from clinic_ecosystem.infrastructure.demo.builders_catalog import build_catalog
from clinic_ecosystem.infrastructure.demo.profiles import MINIMAL, DemoTargets


def test_catalog_always_requires_practitioner_and_rooms_only_when_provisioned() -> None:
    now = datetime(2030, 1, 1, tzinfo=timezone.utc)
    with_rooms = build_catalog(MINIMAL, now=now)
    assert with_rooms.rooms
    assert all(
        any(r.resource_type == "PRACTITIONER" and r.service_id == svc.id for r in with_rooms.requirements)
        for svc in with_rooms.services
    )
    room_req_services = {
        r.service_id for r in with_rooms.requirements if r.resource_type == "ROOM"
    }
    # Half of services optionally require a room when rooms exist.
    assert 0 < len(room_req_services) < len(with_rooms.services)
    assert not any(r.resource_type == "DEVICE" for r in with_rooms.requirements)

    no_rooms = DemoTargets(**{**MINIMAL.__dict__, "resources_rooms": 0})
    practitioner_only = build_catalog(no_rooms, now=now)
    assert practitioner_only.rooms == []
    assert all(r.resource_type == "PRACTITIONER" for r in practitioner_only.requirements)
    assert len(practitioner_only.requirements) == len(practitioner_only.services)
