"""Appointment + allocation fixture builders anchored to Tehran calendar days."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from uuid import UUID
from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo

from clinic_ecosystem.infrastructure.demo.builders_catalog import CatalogBundle, ResourceRow
from clinic_ecosystem.infrastructure.demo.builders_people import PatientRow, StaffRow
from clinic_ecosystem.infrastructure.demo.ids import demo_uuid
from clinic_ecosystem.infrastructure.demo.profiles import DemoTargets

TEHRAN = require_tehran_zoneinfo()

# Final statuses we insert directly (valid CHECK / enum values).
STATUS_WEIGHTS = (
    ("CONFIRMED", 45),
    ("CHECKED_IN", 10),
    ("COMPLETED", 25),
    ("CANCELLED", 12),
    ("NO_SHOW", 8),
)


@dataclass
class AppointmentRow:
    id: UUID
    patient_id: UUID
    booker_person_id: UUID | None
    service_id: UUID
    status: str
    booking_channel: str
    capacity_pool: str
    start_utc: datetime
    end_utc: datetime
    note: str | None
    resource_id: UUID | None  # ROOM when required; else None (practitioner-only)
    allocation_status: str
    created_at: datetime
    practitioner_resource_id: UUID | None = None
    device_resource_id: UUID | None = None
    department_id: UUID | None = None
    case_key: str | None = None


@dataclass
class AppointmentBundle:
    appointments: list[AppointmentRow] = field(default_factory=list)
    multi_service_group_count: int = 0
    manual_overlap_pairs: int = 0
    checked_in_waiting_today: int = 0


def tehran_today(now_utc: datetime | None = None) -> date:
    clock = now_utc or datetime.now(timezone.utc)
    return clock.astimezone(TEHRAN).date()


def tehran_day_window(day: date, hour: int, minute: int, duration_min: int) -> tuple[datetime, datetime]:
    start_local = datetime(day.year, day.month, day.day, hour, minute, tzinfo=TEHRAN)
    start = start_local.astimezone(timezone.utc)
    end = start + timedelta(minutes=duration_min)
    return start, end


def _pick_status(index: int, *, day: date, today: date, hour: int = 12) -> str:
    # Past days lean COMPLETED/NO_SHOW/CANCELLED; future lean CONFIRMED.
    if day > today:
        return "CONFIRMED"
    if day == today:
        # Mixed operational outcomes for the default receptionist dashboard.
        # Past wall-clock slots lean settled (COMPLETED/CANCELLED/NO_SHOW) so the
        # evening default view is not dominated by "needs status" overdue CONFIRMED.
        past_bucket = (
            "COMPLETED",
            "CANCELLED",
            "COMPLETED",
            "NO_SHOW",
            "COMPLETED",
            "CONFIRMED",
            "CANCELLED",
            "COMPLETED",
        )
        future_bucket = (
            "CONFIRMED",
            "COMPLETED",
            "CONFIRMED",
            "CANCELLED",
            "COMPLETED",
            "CONFIRMED",
            "NO_SHOW",
            "COMPLETED",
        )
        bucket = past_bucket if hour < 18 else future_bucket
        return bucket[index % len(bucket)]
    # Historical
    total = sum(w for _, w in STATUS_WEIGHTS)
    cursor = index % total
    for status, weight in STATUS_WEIGHTS:
        cursor -= weight
        if cursor < 0:
            # NO_SHOW only valid conceptually after start — historical days OK.
            return status
    return "COMPLETED"


def build_appointments(
    targets: DemoTargets,
    *,
    patients: list[PatientRow],
    catalog: CatalogBundle,
    staff: list[StaffRow],
    receptionist_person_id: UUID,
    now_utc: datetime | None = None,
) -> AppointmentBundle:
    now = now_utc or datetime.now(timezone.utc)
    today = tehran_today(now)
    tomorrow = today + timedelta(days=1)
    rooms = catalog.rooms
    services = catalog.services
    pract_resources = [s.resource_id for s in staff if s.resource_id]
    active_patients = [p for p in patients if p.is_active] or patients
    room_required_services = {
        r.service_id
        for r in catalog.requirements
        if r.resource_type == "ROOM"
    }
    bundle = AppointmentBundle()

    def pick_room(service_idx: int, salt: int = 0) -> ResourceRow | None:
        """Allocate a room only when the service contract requires one and rooms exist."""
        if not rooms:
            return None
        svc = services[service_idx % len(services)]
        if svc.id not in room_required_services:
            return None
        return rooms[(service_idx + salt) % len(rooms)]

    def add(
        *,
        seq: int,
        patient: PatientRow,
        service_idx: int,
        room: ResourceRow | None,
        day: date,
        hour: int,
        minute: int,
        status: str,
        note: str | None,
        manual: bool,
        duration: int | None = None,
        channel: str | None = None,
        created_at: datetime | None = None,
    ) -> AppointmentRow:
        svc = services[service_idx % len(services)]
        dur = duration or svc.duration_minutes
        start, end = tehran_day_window(day, hour, minute, dur)
        # Do not generate outcome evidence in the future merely from a fixture bucket.
        if (start > now and status in {"CHECKED_IN", "NO_SHOW"}) or (end > now and status == "COMPLETED"):
            status = "CONFIRMED"
        if channel is None:
            channel = "MANUAL_STAFF" if manual else "ONLINE_WEB"
        pool = "MANUAL" if channel == "MANUAL_STAFF" else "ONLINE"
        # Occupying vs released allocation status mirrors appointment status.
        alloc = status
        pract_id = (
            pract_resources[seq % len(pract_resources)] if pract_resources else None
        )
        # Never fabricate a room when the service does not require one.
        room_id = room.id if room is not None else None
        row = AppointmentRow(
            id=demo_uuid(targets.seed, "appointment", seq),
            patient_id=patient.id,
            booker_person_id=receptionist_person_id,
            service_id=svc.id,
            status=status,
            booking_channel=channel,
            capacity_pool=pool,
            start_utc=start,
            end_utc=end,
            note=note,
            resource_id=room_id,
            allocation_status=alloc,
            created_at=created_at or (start - timedelta(days=1)),
            practitioner_resource_id=pract_id,
        )
        bundle.appointments.append(row)
        return row

    seq = 0

    # Today: mixed operational outcomes + a few online bookings scheduled today.
    for i in range(targets.appointments_today):
        patient = active_patients[i % len(active_patients)]
        hour = 8 + (i % 10)
        minute = (i * 7) % 60
        status = (
            "CHECKED_IN"
            if i < targets.checked_in_waiting_today
            else _pick_status(i, day=today, today=today, hour=hour)
        )
        # The dedicated waiting-room fixtures must be reachable at any preview
        # start time. Clamp only these synthetic slots to the current local minute,
        # never manufacture an arrival for a future slot.
        if i < targets.checked_in_waiting_today:
            local_now = now.astimezone(TEHRAN)
            if (hour, minute) > (local_now.hour, local_now.minute):
                hour, minute = local_now.hour, local_now.minute
        row = add(
            seq=seq,
            patient=patient,
            service_idx=i,
            room=pick_room(i),
            day=today,
            hour=hour,
            minute=minute,
            status=status,
            note=None,
            manual=True,
        )
        if row.status == "CHECKED_IN":
            bundle.checked_in_waiting_today += 1
        seq += 1

    # Dedicated online bookings created today (CONFIRMED) for the online metric card
    # and visible channel mix without flooding needs-status.
    room_service_indices = [
        i for i, svc in enumerate(services) if svc.id in room_required_services
    ] or list(range(len(services)))
    online_today_n = max(2, min(8, targets.appointments_today // 6))
    for j in range(online_today_n):
        patient = active_patients[(j + 3) % len(active_patients)]
        # Unique 30-minute evening slots across rooms (or practitioners).
        span = max(1, len(rooms) if rooms else len(pract_resources) or 1)
        slot = j // span
        hour = 19 + (slot // 2)
        minute = 0 if slot % 2 == 0 else 30
        channel = "ONLINE_BOT" if j % 2 == 0 else "ONLINE_WEB"
        created = tehran_day_window(today, 8 + (j % 4), (j * 13) % 60, 1)[0]
        online_svc = room_service_indices[j % len(room_service_indices)]
        # Unique room+slot when rooms exist so ONLINE GiST never collides.
        online_room = rooms[j % len(rooms)] if rooms else None
        add(
            seq=seq,
            patient=patient,
            service_idx=online_svc,
            room=online_room,
            day=today,
            hour=hour,
            minute=minute,
            status="CONFIRMED",
            note="ONLINE today",
            manual=False,
            channel=channel,
            created_at=created,
        )
        seq += 1

    # Tomorrow.
    for i in range(targets.appointments_tomorrow):
        patient = active_patients[(i + 17) % len(active_patients)]
        add(
            seq=seq,
            patient=patient,
            service_idx=i + 3,
            room=pick_room(i + 3),
            day=tomorrow,
            hour=9 + (i % 8),
            minute=(i * 11) % 60,
            status="CONFIRMED",
            note=None,
            manual=True,
        )
        seq += 1

    # Multi-service groups: same patient, same reception day, GROUP: prefix.
    for g in range(targets.multi_service_groups):
        patient = active_patients[(g * 3) % len(active_patients)]
        day = today if g % 2 == 0 else today - timedelta(days=(g % 14) + 1)
        group_token = f"GROUP:G{g:04d}"
        lines = 2 + (g % 2)
        for line in range(lines):
            add(
                seq=seq,
                patient=patient,
                service_idx=g + line,
                room=pick_room(g + line),
                day=day,
                hour=10 + line,
                minute=15 * line,
                status="CONFIRMED" if day >= today else "COMPLETED",
                note=f"{group_token} line={line + 1}/{lines}",
                manual=True,
            )
            seq += 1
        bundle.multi_service_group_count += 1

    # Manual overlap pairs: share the same occupying resource (room or practitioner).
    overlap_room = rooms[0] if rooms else None
    for o in range(targets.manual_overlap_pairs):
        day = today - timedelta(days=(o % 5))
        hour = 14
        minute = 0
        for side in (0, 1):
            patient = active_patients[(o * 2 + side) % len(active_patients)]
            add(
                seq=seq,
                patient=patient,
                service_idx=o if rooms else (o | 1),  # odd idx → practitioner-only when no rooms
                room=overlap_room if rooms else None,
                day=day,
                hour=hour,
                minute=minute,
                status="CONFIRMED",
                note=f"OVERLAP pair={o} side={side}",
                manual=True,
                duration=30,
            )
            seq += 1
        bundle.manual_overlap_pairs += 1

    # Non-overlapping ONLINE sample (EXCLUDE applies only to occupying ONLINE rows).
    # Mix ONLINE_WEB / ONLINE_BOT; some created "today" for dashboard online metrics.
    online_count = min(200, max(20, targets.appointments // 100))
    room_span = max(1, len(rooms))
    pract_span = max(1, len(pract_resources))
    for i in range(online_count):
        # Prefer room-required services when rooms exist so ONLINE GiST stays on rooms.
        service_idx = room_service_indices[i % len(room_service_indices)] if rooms else i
        day = today + timedelta(days=3 + (i // (12 * room_span)))
        # 30-minute slots unique per occupying resource (room or practitioner).
        span = room_span if rooms else pract_span
        slot_index = i // span
        hour = 8 + (slot_index // 2) % 8
        minute = 0 if slot_index % 2 == 0 else 30
        patient = active_patients[(i + 41) % len(active_patients)]
        channel = "ONLINE_BOT" if i % 3 == 0 else "ONLINE_WEB"
        created = (
            tehran_day_window(today, 9 + (i % 6), (i * 5) % 60, 1)[0]
            if i % 4 == 0
            else None
        )
        online_room = rooms[i % len(rooms)] if rooms else None
        add(
            seq=seq,
            patient=patient,
            service_idx=service_idx,
            room=online_room,
            day=day,
            hour=hour,
            minute=minute,
            status="CONFIRMED",
            note="ONLINE sample",
            manual=False,
            duration=30,
            channel=channel,
            created_at=created,
        )
        seq += 1

    # Fill remaining volume as MANUAL across past/future (overlap-safe).
    past_days = 45
    future_days = 21
    while len(bundle.appointments) < targets.appointments:
        i = seq
        slot = i % 10
        if slot < 7:
            day = today - timedelta(days=1 + (i % past_days))
        else:
            day = today + timedelta(days=2 + (i % future_days))
        patient = active_patients[i % len(active_patients)]
        status = _pick_status(i, day=day, today=today)
        add(
            seq=seq,
            patient=patient,
            service_idx=i,
            room=pick_room(i),
            day=day,
            hour=8 + (i % 10),
            minute=(i * 13) % 60,
            status=status,
            note=None,
            manual=True,
        )
        seq += 1

    return bundle
