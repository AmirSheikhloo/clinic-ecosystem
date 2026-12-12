"""Verify direct outcome correction with real disposable PG15 immutable service facts and absence of fabricated arrivals."""
from concurrent.futures import ThreadPoolExecutor
import asyncio

import asyncpg
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest

from tests.integration.beta02_support import make_ops_stack
from tests.integration.test_beta02_appointment_lifecycle import _create, _correct, _post, _version

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def preview_ops(plane_topology):
    # The legacy ops fixture only installs official migrations. Explicitly install
    # the proposed schema here; never weaken the application evidence requirement.
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_completion_is_idempotent_and_retired_routes_cannot_create_arrivals(preview_ops):
    ops = preview_ops
    rec = ops.receptionist()
    start = datetime.now(timezone.utc) - timedelta(hours=6)
    appt = _create(ops, rec, start=start, end=start + timedelta(minutes=30))
    version = _version(ops, rec, appt)
    assert ops.client.get("/api/v1/appointments/waiting-room", headers=rec).status_code == 410
    assert _post(ops, rec, appt, "check-in", version).status_code == 410
    key = str(uuid4())
    for _ in range(2):
        completed = _post(ops, rec, appt, "complete", version, key=key)
        assert completed.status_code == 200, completed.text
        assert completed.json()["aggregate_version"] == version + 1
        assert completed.json()["status"] == "COMPLETED"
    services = ops.admin_query(
        "SELECT visit_id, record_kind FROM service_records WHERE appointment_id=$1", UUID(appt)
    )
    assert [tuple(row) for row in services] == [(None, "PERFORMED")]
    assert not ops.admin_query(
        "SELECT id FROM appointment_arrival_facts WHERE appointment_id=$1", UUID(appt)
    )
    assert not ops.admin_query(
        "SELECT id FROM visit_appointments WHERE appointment_id=$1", UUID(appt)
    )


def test_historical_arrival_preserves_evidence_and_still_allows_outcome(preview_ops):
    ops = preview_ops
    rec = ops.receptionist()
    seed = ops.seed.base
    start = datetime.now(timezone.utc) - timedelta(days=1, hours=1)
    appointment = UUID(_create(ops, rec, start=start, end=start + timedelta(minutes=30)))
    visit, arrival = uuid4(), uuid4()

    async def install_historical_fact():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("SELECT set_config('app.current_tenant_id', $1, false)", str(seed.tenant_a_id))
            async with conn.transaction():
                await conn.execute("""
                    INSERT INTO clinic_visits
                    (id, tenant_id, patient_id, admission_at_utc, arrived_at_utc, registered_by_user_id,
                     created_at_utc, updated_at_utc, aggregate_version)
                    VALUES ($1, $2, $3, $4, $4, $5, $4, $4, 1)
                """, visit, seed.tenant_a_id, seed.patient_a_id, start, ops.seed.owner_account_id)
                await conn.execute("""
                    INSERT INTO visit_appointments (id, tenant_id, visit_id, appointment_id, patient_id, created_at_utc)
                    VALUES ($1, $2, $3, $4, $5, $6)
                """, uuid4(), seed.tenant_a_id, visit, appointment, seed.patient_a_id, start)
                await conn.execute("""
                    INSERT INTO appointment_arrival_facts
                    (id, tenant_id, visit_id, appointment_id, checked_in_at_utc, operator_user_id, created_at_utc)
                    VALUES ($1, $2, $3, $4, $5, $6, $5)
                """, arrival, seed.tenant_a_id, visit, appointment, start, ops.seed.owner_account_id)
                await conn.execute("UPDATE appointments SET status='CHECKED_IN' WHERE id=$1", appointment)
                await conn.execute("""
                    UPDATE appointment_resource_allocations SET allocation_status='CHECKED_IN' WHERE appointment_id=$1
                """, appointment)
        finally:
            await conn.close()

    asyncio.run(install_historical_fact())
    url = f"/api/v1/appointments/{appointment}"
    detail = ops.client.get(url, headers=rec).json()
    assert detail["status"] == "CONFIRMED" and detail["can_complete"]
    assert "can_check_in" not in detail
    result = _post(ops, rec, str(appointment), "complete", detail["aggregate_version"])
    assert result.status_code == 200, result.text
    historical = ops.admin_query(
        "SELECT id, visit_id, checked_in_at_utc FROM appointment_arrival_facts WHERE appointment_id=$1", appointment
    )
    assert [tuple(row) for row in historical] == [(arrival, visit, start)]
    performed = ops.admin_query("SELECT visit_id FROM service_records WHERE appointment_id=$1", appointment)
    assert [tuple(row) for row in performed] == [(visit,)]


def test_direct_terminal_corrections_preserve_actual_service_facts(preview_ops):
    ops = preview_ops
    rec = ops.receptionist()
    start = datetime.now(timezone.utc) - timedelta(hours=2)
    appt = _create(ops, rec, start=start, end=start + timedelta(minutes=30))
    assert _post(ops, rec, appt, "no-show", _version(ops, rec, appt)).status_code == 200
    version = _version(ops, rec, appt)
    impact = ops.client.get(f"/api/v1/appointments/{appt}/correction-impact", headers=rec,
                            params={"target_status": "COMPLETED"})
    assert impact.status_code == 200, impact.text
    assert impact.json()["aggregate_version"] == version
    assert impact.json()["records_service"] is True
    assert impact.json()["blocker"] is None
    key = str(uuid4())
    completed = _correct(ops, rec, appt, version, key=key, target_status="COMPLETED")
    assert completed.status_code == 200, completed.text
    assert completed.json()["status"] == "COMPLETED"
    replay = _correct(ops, rec, appt, version, key=key, target_status="COMPLETED")
    assert replay.status_code == 200, replay.text
    assert replay.json()["aggregate_version"] == completed.json()["aggregate_version"]
    original = ops.admin_query(
        "SELECT id, occurred_at_utc FROM service_records WHERE appointment_id=$1 AND record_kind='PERFORMED'",
        UUID(appt),
    )
    assert len(original) == 1
    arrivals = ops.admin_query(
        "SELECT id FROM appointment_arrival_facts WHERE appointment_id=$1", UUID(appt)
    )
    assert not arrivals
    for target in ("CANCELLED", "NO_SHOW", "COMPLETED"):
        corrected = _correct(ops, rec, appt, _version(ops, rec, appt), target_status=target)
        assert corrected.status_code == 200, corrected.text
        assert corrected.json()["status"] == target
        detail = ops.client.get(f"/api/v1/appointments/{appt}", headers=rec).json()
        assert {a["allocation_status"] for a in detail["allocations"]} == {target}
    after = ops.admin_query(
        "SELECT id, occurred_at_utc FROM service_records WHERE appointment_id=$1 AND record_kind='PERFORMED'",
        UUID(appt),
    )
    assert [dict(row) for row in after] == [dict(row) for row in original]
    assert len(ops.admin_query("SELECT id FROM appointment_arrival_facts WHERE appointment_id=$1", UUID(appt))) == 0
    rejected = _correct(ops, rec, appt, _version(ops, rec, appt), target_status="CONFIRMED")
    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"] == "correction_waiting_past"


def test_posted_service_charge_requires_review_before_changing_outcome(preview_ops):
    ops = preview_ops
    owner, rec = ops.owner(), ops.receptionist()
    start = datetime.now(timezone.utc) - timedelta(hours=4)
    appt = _create(ops, rec, start=start, end=start + timedelta(minutes=30))
    assert _post(ops, rec, appt, "complete", _version(ops, rec, appt)).status_code == 200
    version = _version(ops, rec, appt)
    charge = ops.client.post("/api/v1/finance/desk-checkout",
        headers={**owner, "Idempotency-Key": str(uuid4())}, json={
            "patient_id": str(ops.seed.base.patient_a_id),
            "lines": [{"appointment_id": appt, "service_id": str(ops.seed.base.service_a_id)}],
            "post": True,
        })
    assert charge.status_code == 200, charge.text
    assert charge.json()["status"] == "POSTED"
    invoice_id = charge.json()["id"]
    finance = "/api/v1/finance"

    def post(path, body):
        response = ops.client.post(finance+path,headers={**owner,"Idempotency-Key":str(uuid4())},json=body)
        assert response.status_code==200,response.text
        return response.json()

    post("/shifts",{"label":"Synthetic correction scope","opening_cash_irr":0})
    invoice = f"/invoices/{invoice_id}"
    line = ops.client.get(finance+invoice,headers=owner).json()["lines"][0]["id"]
    receipt = post("/receipts",{"invoice_id":invoice_id,"amount_irr":10_000,"payment_method":"CASH",
                               "allocations":[{"invoice_line_id":line,"amount_irr":10_000}]})
    original = ops.client.get(finance+invoice,headers=owner).json()["allocations"][0]
    post("/refunds",{"invoice_id":invoice_id,"invoice_line_id":line,"original_receipt_id":receipt["id"],
          "original_allocation_id":original["id"],"amount_irr":2_000,"refund_method":"CASH",
          "reason_code":"SYNTHETIC"})
    url = f"/api/v1/appointments/{appt}/correction-impact"
    params = {"target_status": "CANCELLED"}
    assert ops.client.get(url, headers=ops.unauthorized(), params=params).status_code == 403
    result = ops.client.get(url, headers=owner, params=params)
    assert result.status_code == 200, result.text
    assert result.json()["facts"]["performed"] and result.json()["facts"]["invoice"]
    assert result.json()["facts"]["payment"] and result.json()["facts"]["refund"]
    assert not result.json()["facts"]["adjustment"]
    assert result.json()["blocker"] == "correction_linked_facts_require_review"
    rejected = _correct(ops, rec, appt, version, target_status="CANCELLED")
    assert rejected.status_code == 409, rejected.text
    assert rejected.json()["error"] == result.json()["blocker"]
    assert _version(ops, rec, appt) == version
    rows = ops.admin_query("SELECT status FROM invoice_documents WHERE id=$1", UUID(charge.json()["id"]))
    assert rows[0]["status"] == "POSTED"
    assert len(ops.admin_query("SELECT id FROM service_records WHERE appointment_id=$1", UUID(appt))) == 1


def test_two_receptionist_sessions_can_share_time_and_restore_manual_allocation(preview_ops):
    ops = preview_ops
    owner,first = ops.owner(),ops.receptionist()
    account = "synthetic-second-reception@test.local"
    password = "Synthetic-Second-Reception!"
    staff = ops.client.post("/api/v1/staff",headers={**owner,"Idempotency-Key":str(uuid4())},json={
        "first_name":"Synthetic","last_name":"Reception","staff_kind":"RECEPTIONIST",
        "create_login_account":True,"login":{"login_identifier":account,"password":password},
    })
    assert staff.status_code==201,staff.text
    seed = ops.seed.base
    assigned = ops.client.put(f"/api/v1/access/accounts/{staff.json()['account_id']}/roles",headers=owner,
                              json={"role_ids":[str(seed.role_recv_id)]})
    assert assigned.status_code==200,assigned.text
    second = ops.login(account,password)
    start = datetime.now(timezone.utc)+timedelta(days=2,hours=2)
    end = start+timedelta(minutes=30)
    previous = _create(ops,first,start=start,end=end)
    cancelled = ops.client.post(f"/api/v1/appointments/{previous}/cancel",
        headers={**first,"If-Match":str(_version(ops,first,previous)),"Idempotency-Key":str(uuid4())},
        json={"reason":"Synthetic capacity release"})
    assert cancelled.status_code==200,cancelled.text
    body = {"beneficiary_patient_id":str(seed.patient_a_id),"service_id":str(seed.service_a_id),
            "resource_ids":[str(seed.resource_a_id)],"start_at_utc":start.isoformat(),"end_at_utc":end.isoformat()}

    def book(headers,key):
        return ops.client.post("/api/v1/appointments",headers={**headers,"Idempotency-Key":key},json=body)

    inputs = [(first,str(uuid4())),(second,str(uuid4()))]
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [job.result() for job in [pool.submit(book,*entry) for entry in inputs]]
    assert sorted(result.status_code for result in results)==[200,200]
    assert len({response.json()["appointment_id"] for response in results}) == 2
    idx = next(i for i,response in enumerate(results) if response.status_code==200)
    assert book(*inputs[idx]).json()["appointment_id"] == results[idx].json()["appointment_id"]
    occupied = ops.client.get(f"/api/v1/appointments/{previous}/correction-impact",headers=owner,
                              params={"target_status":"CONFIRMED"})
    assert occupied.status_code==200,occupied.text
    assert occupied.json()["restores_capacity"] and not occupied.json()["has_resource_conflicts"]
    assert occupied.json()["blocker"] is None


def test_correction_disclosure_batch_matches_legacy_and_measures_queries(preview_ops, record_property):
    """Compare the replaced scope read with the batched read on real PostgreSQL."""
    from statistics import median
    from time import perf_counter

    from sqlalchemy import event, text
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from clinic_ecosystem.domain.access import permissions as perm
    from clinic_ecosystem.infrastructure.persistence.permissions import SqlPermissionService
    from tests.integration.beta02_support import _app_url

    ops = preview_ops
    codes = {perm.FINANCE_INVOICE_VIEW, perm.COURSES_VIEW, perm.INVENTORY_VIEW,
             perm.PRACTITIONER_SHARE_REPORT}
    tenant = ops.seed.base.tenant_a_id

    async def measure():
        engine = create_async_engine(_app_url(ops.topology))
        queries = 0

        @event.listens_for(engine.sync_engine, "before_cursor_execute")
        def count_queries(*args):
            nonlocal queries
            queries += 1

        old_ms, new_ms = [], []
        try:
            async with AsyncSession(engine) as session:
                await session.execute(text("SELECT set_config('app.current_tenant_id', :tid, true)"),
                                      {"tid": str(tenant)})
                service = SqlPermissionService(session)

                async def legacy(account):
                    return {code for code in codes if any(
                        scope.scope_mode == "ALL" for scope in await service.permission_scopes(
                            tenant_id=tenant, principal_id=account, permission_code=code))}

                async def batched(account):
                    return await service.unrestricted_permission_codes(
                        tenant_id=tenant, principal_id=account, permission_codes=codes)

                async def timed(call, account, expected_queries):
                    before = queries
                    start = perf_counter()
                    result = await call(account)
                    elapsed = (perf_counter() - start) * 1000
                    assert queries - before == expected_queries
                    return result, elapsed

                for account in (ops.seed.owner_account_id, ops.seed.manager_account_id,
                                ops.seed.deputy_account_id, ops.seed.target_account_id):
                    assert await legacy(account) == await batched(account)  # warm up both paths
                    for repeat in range(5):
                        if repeat % 2 == 0:
                            previous, before = await timed(legacy, account, 8)
                            current, after = await timed(batched, account, 2)
                        else:
                            current, after = await timed(batched, account, 2)
                            previous, before = await timed(legacy, account, 8)
                        assert previous == current
                        old_ms.append(before)
                        new_ms.append(after)
        finally:
            await engine.dispose()
        return median(old_ms), median(new_ms)

    before_ms, after_ms = asyncio.run(measure())
    record_property("correction_disclosure_queries_before", 8)
    record_property("correction_disclosure_queries_after", 2)
    record_property("correction_disclosure_median_ms_before", round(before_ms, 3))
    record_property("correction_disclosure_median_ms_after", round(after_ms, 3))
