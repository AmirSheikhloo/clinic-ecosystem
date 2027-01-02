"""Exercise synthetic scheduling on disposable PG15 under the application role."""

import asyncio
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.ext.asyncio import create_async_engine

from clinic_ecosystem.application.treatment_courses.reminder_worker import (
    SyntheticReminderWorker,
)
from clinic_ecosystem.infrastructure.persistence.uow import uow_factory_from_engine
from tests.integration.beta02_support import _app_url, make_ops_stack
from tests.integration.test_beta02_appointment_lifecycle import _create, _post, _version
from tests.integration.test_beta02_appointments import _resched

pytestmark = pytest.mark.integration
ZONE = ZoneInfo("Asia/Tehran")


@pytest.fixture(scope="module")
def visits(isolated_plane_topology):
    yield from make_ops_stack(isolated_plane_topology, disposable_ops=True)


def _tick(ops, now):
    async def run():
        engine = create_async_engine(_app_url(ops.topology))
        try:
            async with uow_factory_from_engine(engine)() as uow:
                tenant = ops.seed.base.tenant_a_id
                await uow.bind_tenant(tenant)
                result = await SyntheticReminderWorker(uow.session).run_once(
                    tenant_id=tenant, now_utc=now
                )
                await uow.commit()
                return result
        finally:
            await engine.dispose()

    return asyncio.run(run())


def _configure(ops, **terms):
    h = ops.owner()
    url = "/api/v1/desk-policy/" + str(ops.seed.base.service_a_id)
    version = ops.client.get(url, headers=h).json()["version"]
    res = ops.client.put(
        url,
        json={"course_defaults": terms, "version": version},
        headers={**h, "Idempotency-Key": str(uuid4())},
    )
    assert res.status_code == 200, res.text


def test_schedule_refresh_and_replay(visits):
    h = visits.owner()
    _configure(visits, appointment_reminder=True, appointment_lead=1, send_minute=780)
    start = datetime.now(ZONE).replace(
        hour=16, minute=0, second=0, microsecond=0
    ) + timedelta(days=4)
    appt = _create(visits, h, start, start + timedelta(minutes=30))
    due = start - timedelta(days=1, hours=3)
    assert _tick(visits, due - timedelta(minutes=1)).delivered == 0
    changed = start + timedelta(days=2)
    result = _resched(
        visits,
        h,
        appt,
        _version(visits, h, appt),
        changed,
        changed + timedelta(minutes=30),
    )
    assert result.status_code == 200, result.text
    stale = _tick(visits, due)
    assert stale.invalidated == 1 and stale.delivered == 0
    with ThreadPoolExecutor(max_workers=2) as pool:
        runs = list(
            pool.map(lambda _: _tick(visits, due + timedelta(days=2)), range(2))
        )
    assert sum(run.delivered for run in runs) == 1
    assert _tick(visits, due + timedelta(days=2)).claimed == 0
    rows = visits.admin_query(
        "SELECT payload_json::text FROM synthetic_notification_deliveries WHERE message_type='desk.appointment'"
    )

    assert [json.loads(r[0]) for r in rows] == [{"appointment_id": appt}]
    assert (
        _post(visits, h, appt, "cancel", _version(visits, h, appt)).status_code == 200
    )


def test_absence_uses_bounded_attempts(visits):
    _configure(visits, absence_followup=True, absence_spacing=2, absence_attempts=2)
    h = visits.owner()
    clock = datetime.now(ZONE).replace(hour=13, minute=0, second=0, microsecond=0)
    start = clock - timedelta(days=4)
    appt = _create(visits, h, start, start + timedelta(minutes=30))
    result = _post(visits, h, appt, "no-show", _version(visits, h, appt))
    assert result.status_code == 200, result.text
    for day in (1, 2, 3, 4, 6):
        now = clock + timedelta(days=day)
        assert _tick(visits, now).delivered == int(day in (2, 4))
        assert _tick(visits, now).claimed == 0


def test_repeat_without_course_requires_performance(visits):
    _configure(visits, recurring_followup=True, interval_value=14, lead=2)
    h = visits.owner()
    clock = datetime.now(ZONE).replace(hour=13, minute=0, second=0, microsecond=0)
    start = clock - timedelta(days=2)
    appt = _create(visits, h, start, start + timedelta(minutes=30))
    assert _tick(visits, clock + timedelta(days=12)).delivered == 0
    result = _post(visits, h, appt, "complete", _version(visits, h, appt))
    assert result.status_code == 200, result.text
    actual = visits.admin_query(
        "SELECT occurred_at_utc FROM service_records WHERE appointment_id=$1", appt
    )[0][0]
    due = actual.astimezone(ZONE).replace(hour=13, minute=0) + timedelta(days=12)
    assert _tick(visits, due).delivered == 1
    assert _tick(visits, due).claimed == 0


def test_opt_out_after_queuing_prevents_delivery(visits):
    import asyncpg

    _configure(visits, appointment_reminder=True, appointment_lead=1, send_minute=750)
    h = visits.owner()
    start = datetime.now(ZONE).replace(
        hour=14, minute=0, second=0, microsecond=0
    ) + timedelta(days=8)
    appt = _create(visits, h, start, start + timedelta(minutes=30))
    due = start - timedelta(days=1, minutes=90)
    assert _tick(visits, due - timedelta(minutes=1)).claimed == 0

    async def opt_out(value):
        conn = await asyncpg.connect(visits.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute(
                """
                INSERT INTO patient_notification_preferences(id,tenant_id,patient_id,recalls_opted_out,updated_at_utc)
                VALUES ($1,$2,$3,$4,now())
                ON CONFLICT (tenant_id,patient_id) DO UPDATE SET recalls_opted_out=$4
            """,
                uuid4(),
                visits.seed.base.tenant_a_id,
                visits.seed.base.patient_a_id,
                value,
            )
        finally:
            await conn.close()

    try:
        asyncio.run(opt_out(True))
        result = _tick(visits, due)
        assert result.invalidated == 1 and result.delivered == 0
        assert (
            visits.admin_query("""SELECT count(*) FROM audit_entries WHERE actor_type='SYSTEM'
                AND operation='synthetic_reminder.processed' AND details_json->>'result'='INVALIDATED'""")[
                0
            ][0]
            >= 1
        )
    finally:
        asyncio.run(opt_out(False))
        assert (
            _post(visits, h, appt, "cancel", _version(visits, h, appt)).status_code
            == 200
        )


def test_late_absence_reminder_moves_to_next_morning(visits):
    h = visits.owner()
    _configure(
        visits,
        absence_followup=True,
        absence_spacing=1,
        absence_attempts=1,
        send_minute=1380,
    )
    clock = datetime.now(ZONE).replace(hour=8, minute=0, second=0, microsecond=0)
    start = clock - timedelta(days=1)
    appt = _create(visits, h, start, start + timedelta(minutes=30))
    assert (
        _post(visits, h, appt, "no-show", _version(visits, h, appt)).status_code == 200
    )
    morning = clock + timedelta(days=2)
    assert _tick(visits, morning - timedelta(minutes=1)).delivered == 0
    assert _tick(visits, morning).delivered == 1
    assert _tick(visits, morning).claimed == 0
