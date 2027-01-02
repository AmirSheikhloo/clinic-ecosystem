"""Reconcile opt-in, synthetic desk reminders against current visit facts.

Only the preview worker calls this. Nothing here sends to an external provider.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from clinic_ecosystem.domain.treatment_courses.rolling import (
    compute_rolling_reminder_plan,
    defer_for_quiet_hours,
    tehran_date_to_utc_noon,
)
from clinic_ecosystem.infrastructure.timezones import require_tehran_zoneinfo
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7

# A course's booked session is independent of other courses for the same service.
# A non-course follow-up only uses the latest visit, never an invoice or booking
# as proof of performance. Scope every join, including the anti-joins, by tenant.
_VISITS = text("""
SELECT a.id, a.status, a.scheduled_start_at_utc, a.updated_at_utc,
       p.course_defaults AS rules, r.occurred_at_utc, s.course_id,
       COALESCE(n.destination_generation,1) AS generation,
       COALESCE(n.destination_ref,'synthetic:default') AS destination,
       COALESCE(n.quiet_hours_start_minute,1320) AS quiet_start,
       COALESCE(n.quiet_hours_end_minute,480) AS quiet_end
FROM appointments a
JOIN desk_service_policy p ON p.tenant_id=a.tenant_id AND p.service_id=a.service_id
JOIN services v ON v.tenant_id=a.tenant_id AND v.id=a.service_id AND v.is_active
LEFT JOIN patient_notification_preferences n
  ON n.tenant_id=a.tenant_id AND n.patient_id=a.beneficiary_patient_id
LEFT JOIN treatment_course_sessions s ON s.tenant_id=a.tenant_id AND s.appointment_id=a.id
LEFT JOIN treatment_courses c ON c.tenant_id=s.tenant_id AND c.id=s.course_id
LEFT JOIN service_records r ON r.tenant_id=a.tenant_id AND r.appointment_id=a.id
  AND r.record_kind='PERFORMED'
WHERE a.tenant_id=:t AND NOT coalesce(n.recalls_opted_out,false)
  AND (c.id IS NULL OR (c.status='ACTIVE' AND (c.valid_through IS NULL OR c.valid_through>=:today)))
  AND (
    (a.status='CONFIRMED' AND a.scheduled_start_at_utc>:now
      AND p.course_defaults->>'appointment_reminder'='true'
      AND (s.id IS NULL OR s.status='BOOKED'))
    OR (
      ((a.status='NO_SHOW' AND p.course_defaults->>'absence_followup'='true')
       OR (a.status='COMPLETED' AND r.id IS NOT NULL AND s.id IS NULL
          AND p.course_defaults->>'recurring_followup'='true'))
      AND NOT EXISTS (
        SELECT 1 FROM appointments later
        LEFT JOIN treatment_course_sessions ls
          ON ls.tenant_id=later.tenant_id AND ls.appointment_id=later.id
        WHERE later.tenant_id=a.tenant_id
          AND later.beneficiary_patient_id=a.beneficiary_patient_id
          AND later.service_id=a.service_id AND later.id<>a.id
          AND (s.course_id IS NULL OR ls.course_id=s.course_id)
          AND (later.status IN ('CONFIRMED','CHECKED_IN','PENDING_PAYMENT_HOLD')
             OR (later.status IN ('COMPLETED','NO_SHOW')
                 AND (later.scheduled_start_at_utc,later.id)>(a.scheduled_start_at_utc,a.id)))
      )
    )
  )
ORDER BY a.id
FOR SHARE OF a,p
""")


def _plan(row, now):
    zone = require_tehran_zoneinfo()
    local = now.astimezone(zone)
    rules = row["rules"]
    start = row["scheduled_start_at_utc"].astimezone(zone)
    if row["status"] == "CONFIRMED":
        kind = "desk.appointment"
        day = start.date() - timedelta(days=rules["appointment_lead"])
        # A rescheduled visit is a different reminder. A note edit is not.
        suffix = int(start.timestamp())
    elif row["status"] == "NO_SHOW":
        kind = "desk.absence"
        absence = max(start, row["updated_at_utc"].astimezone(zone))
        # A late evening attempt may have been deferred into the next morning.
        day = local.date()
        if (
            row["quiet_start"] > row["quiet_end"]
            and rules["send_minute"] >= row["quiet_start"]
        ):
            day -= timedelta(days=1)
        elapsed = (day - absence.date()).days
        gap = rules["absence_spacing"]
        if elapsed < gap or elapsed % gap or elapsed // gap > rules["absence_attempts"]:
            return None
        suffix = elapsed // gap
    else:
        kind = "desk.recurring"
        plan = compute_rolling_reminder_plan(
            completion_tehran=row["occurred_at_utc"].astimezone(zone).date(),
            interval_kind=rules["interval_kind"],
            interval_value=rules["interval_value"],
            reminder_lead_days=rules["lead"],
        )
        day = plan.reminder_tehran
        suffix = 1
    candidate = tehran_date_to_utc_noon(day) + timedelta(
        minutes=rules["send_minute"] - 720
    )
    due = defer_for_quiet_hours(
        candidate_utc=candidate,
        quiet_start_minute=row["quiet_start"],
        quiet_end_minute=row["quiet_end"],
    )
    if due.astimezone(zone).date() != local.date() or (
        kind == "desk.appointment" and due >= start
    ):
        return None
    if (
        now >= due
        and defer_for_quiet_hours(
            candidate_utc=now,
            quiet_start_minute=row["quiet_start"],
            quiet_end_minute=row["quiet_end"],
        )
        > now
    ):
        return None
    return kind, f"{kind}/{row['id']}/{suffix}", due


async def stage_current_visits(session: AsyncSession, tenant: UUID, now: datetime):
    """Stage only today's candidates. Recompute also on retry, before delivery."""
    if not await session.scalar(
        text("SELECT to_regclass('public.desk_service_policy') IS NOT NULL")
    ):
        return {}
    rows = (
        await session.execute(
            _VISITS,
            {
                "t": tenant,
                "now": now,
                "today": now.astimezone(require_tehran_zoneinfo()).date(),
            },
        )
    ).mappings()
    eligible = {}
    for row in rows:
        planned = _plan(row, now)
        if not planned or not row["destination"].startswith(
            ("synthetic:", "sink:", "log:")
        ):
            continue
        kind, key, due = planned
        eligible[key] = (row["generation"], row["destination"], due)
        await session.execute(
            text("""
            INSERT INTO notification_outbox_synthetic(
              id,tenant_id,message_type,payload_json,logical_key,course_id,destination_ref,
              destination_generation,earliest_send_at_utc,created_at_utc)
            VALUES (:id,:t,:kind,CAST(:payload AS jsonb),:key,:course,:dest,:gen,:due,:now)
            ON CONFLICT (tenant_id,logical_key) DO UPDATE
              SET earliest_send_at_utc=excluded.earliest_send_at_utc
              WHERE notification_outbox_synthetic.work_state IN ('PENDING','RETRYABLE')
              AND notification_outbox_synthetic.earliest_send_at_utc<>excluded.earliest_send_at_utc
        """),
            {
                "id": new_uuid7(),
                "t": tenant,
                "kind": kind,
                "key": key,
                "course": row["course_id"],
                "dest": row["destination"],
                "gen": row["generation"],
                "due": due,
                "now": now,
                "payload": json.dumps({"appointment_id": str(row["id"])}),
            },
        )
    return eligible
