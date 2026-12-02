"""PostgreSQL 15 evidence for departmental appointment data and operations."""

import asyncio
from datetime import datetime, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import asyncpg
import pytest

from clinic_ecosystem.domain.access import permissions as perm
from tests.integration.beta02_support import make_ops_stack
from tests.integration.test_beta02_appointment_lifecycle import _post, _version

pytestmark = pytest.mark.integration


async def replace_scope(conn, *, tenant, role, permission, actor, service, department=None, provider=None):
    grant = await conn.fetchval("""
        SELECT id FROM role_permission_assignments WHERE tenant_id=$1 AND role_id=$2 AND permission_code=$3
    """, tenant, role, permission)
    assert grant is not None, permission
    await conn.execute("DELETE FROM role_permission_scopes WHERE tenant_id=$1 AND role_permission_assignment_id=$2",
                       tenant, grant)
    await conn.execute("""
        INSERT INTO role_permission_scopes (id,tenant_id,role_permission_assignment_id,
            scope_mode,department_id,service_id,provider_resource_id,created_by_user_id,created_at_utc)
        VALUES ($1,$2,$3,'FILTER',$4,$5,$6,$7,now())
    """, uuid4(), tenant, grant, department, service, provider, actor)


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_department_scope_is_applied_before_dashboard_and_appointment_paging(ops):
    client = ops.client
    owner, receptionist = ops.owner(), ops.receptionist()
    seed = ops.seed.base
    day = datetime.now(ZoneInfo("Asia/Tehran")).replace(hour=0, minute=0, second=0, microsecond=0)
    day += timedelta(days=2)
    ids = []
    for index in range(2):
        created = client.post("/api/v1/ops/departments", headers=owner, json={
            "department_name": f"Scope test {index}", "department_code": f"SCOPE-{index}",
        })
        assert created.status_code == 200, created.text
        department = created.json()["id"]
        ids.append(UUID(department))
        linked = client.put(f"/api/v1/ops/departments/{department}/links", headers=owner, json={
            "kind": "service", "target_id": str(seed.service_a_id), "is_active": True,
        })
        assert linked.status_code == 200, linked.text

    def book(headers, hour, department):
        start = day + timedelta(hours=hour)
        return client.post("/api/v1/appointments", headers={**headers, "Idempotency-Key": str(uuid4())}, json={
            "beneficiary_patient_id": str(seed.patient_a_id), "service_id": str(seed.service_a_id),
            "resource_ids": [str(seed.resource_a_id)], "department_id": str(department) if department else None,
            "start_at_utc": start.isoformat(), "end_at_utc": (start + timedelta(minutes=30)).isoformat(),
        })

    appointments = []
    for hour, department in zip((8, 9, 10), (ids[1], ids[0], ids[0]), strict=True):
        created = book(owner, hour, department)
        assert created.status_code == 200, created.text
        appointments.append(UUID(created.json()["appointment_id"]))

    async def assign_synthetic_scopes():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("SELECT set_config('app.current_tenant_id', $1, false)", str(seed.tenant_a_id))
            for permission in (perm.APPOINTMENTS_LIST, perm.APPOINTMENTS_VIEW_DETAILS,
                               perm.APPOINTMENTS_CHECK_IN, perm.APPOINTMENTS_SCHEDULE_MANUAL):
                await replace_scope(conn, tenant=seed.tenant_a_id, role=seed.role_recv_id,
                    permission=permission, actor=ops.seed.owner_account_id, department=ids[0], service=seed.service_a_id)
        finally:
            await conn.close()

    asyncio.run(assign_synthetic_scopes())
    period = {"start_at_utc": day.isoformat(), "end_at_utc": (day + timedelta(days=1)).isoformat()}
    for endpoint in ("/dashboard/day", "/appointments/management"):
        for offset, expected in enumerate(appointments[1:]):
            response = client.get("/api/v1" + endpoint, headers=receptionist,
                                  params={**period, "limit": 1, "offset": offset})
            assert response.status_code == 200, response.text
            assert response.json()["total"] == 2
            assert [row["appointment_id"] for row in response.json()["items"]] == [str(expected)]
    summary = client.get("/api/v1/dashboard/summary", headers=receptionist, params=period)
    assert summary.status_code == 200, summary.text
    assert summary.json()["appointments"]["total"] == 2
    assert summary.json()["appointments"]["unique_patients"] == 1
    base = client.get("/api/v1/appointments", headers=receptionist, params=period)
    assert [row["appointment_id"] for row in base.json()["items"]] == list(map(str, appointments[1:]))
    forbidden = str(appointments[0])
    allowed = str(appointments[1])
    assert client.get(f"/api/v1/appointments/{forbidden}", headers=receptionist).status_code == 404
    assert client.get(f"/api/v1/appointments/{allowed}", headers=receptionist).status_code == 200
    assert _post(ops, receptionist, forbidden, "check-in", _version(ops, owner, forbidden)).status_code == 403
    assert _post(ops, receptionist, allowed, "check-in", _version(ops, owner, allowed)).status_code == 200
    waiting = client.get("/api/v1/dashboard/summary", headers=receptionist, params=period).json()
    assert waiting["waiting_room"]["checked_in_count"] == waiting["appointments"]["waiting_checked_in"] == 1
    assert book(receptionist, 12, ids[1]).status_code == 403
    assert book(receptionist, 12, None).status_code == 403
    booked = book(receptionist, 12, ids[0])
    assert booked.status_code == 200, booked.text
    path = f"/api/v1/ops/departments/{ids[0]}"
    disabled = client.patch(path, headers=owner, json={"is_active": False, "expected_version": 1,
                                                      "reason": "Synthetic configuration test"})
    assert disabled.status_code == 200, disabled.text
    assert book(receptionist, 13, ids[0]).json()["error"] == "department_service_unavailable"
    assert client.get(f"/api/v1/appointments/{allowed}", headers=receptionist).status_code == 200
    enabled = client.patch(path, headers=owner, json={"is_active": True, "expected_version": 2,
                                                     "reason": "Synthetic reopening"})
    assert enabled.status_code == 200, enabled.text
    assert book(receptionist, 13, ids[0]).status_code == 200

    def group(headers, key, departments, start_hour):
        lines = []
        for index, department in enumerate(departments):
            start = day + timedelta(hours=start_hour + index)
            lines.append({"client_line_id": f"department-{index}", "department_id": str(department),
                "service_id": str(seed.service_a_id), "resource_ids": [str(seed.resource_a_id)],
                "start_at_utc": start.isoformat(), "end_at_utc": (start + timedelta(minutes=30)).isoformat()})
        return client.post("/api/v1/appointments/group", headers={**headers, "Idempotency-Key": key},
            json={"beneficiary_patient_id": str(seed.patient_a_id), "lines": lines})

    key = str(uuid4())
    def count_appointments():
        return ops.admin_query("SELECT COUNT(*) AS count FROM appointments WHERE tenant_id=$1", seed.tenant_a_id)[0]["count"]

    before = count_appointments()
    assert group(receptionist, key, ids, 15).status_code == 403
    broken = group(owner, key, [ids[0], uuid4()], 15)
    assert broken.status_code == 409, broken.text
    assert broken.json()["error"] == "department_service_unavailable"
    assert count_appointments() == before
    created = group(owner, key, ids, 15)
    assert created.status_code == 200, created.text
    actual = [UUID(line["appointment_id"]) for line in created.json()["lines"]]
    saved = ops.admin_query("""SELECT a.department_id,g.group_id,g.line_no FROM appointments a
        JOIN reception_group_appointments g ON g.tenant_id=a.tenant_id AND g.appointment_id=a.id
        WHERE a.id=ANY($1::uuid[]) ORDER BY g.line_no""", actual)
    assert [row["department_id"] for row in saved] == ids
    assert len({row["group_id"] for row in saved}) == 1
    replay = group(owner, key, ids, 15)
    assert replay.status_code == 200 and replay.json() == {**created.json(), "replayed": True}
    changed = group(owner, key, ids[::-1], 15)
    assert changed.status_code == 409, changed.text
    assert count_appointments() == before + 2
    charge_key = str(uuid4())
    charge_body = {"patient_id": str(seed.patient_a_id), "payment_method": "CASH", "payment_amount_irr": 300_000,
                   "lines": [{"appointment_id": str(appointment), "service_id": str(seed.service_a_id)} for appointment in actual]}
    finance = "/api/v1/finance"

    def checkout(headers, idempotency_key, body=charge_body):
        return client.post(finance + "/desk-checkout",
                           headers={**headers, "Idempotency-Key": idempotency_key}, json=body)

    assert checkout(ops.unauthorized(), charge_key).status_code == 403
    rejected = checkout(owner, charge_key)
    assert rejected.status_code == 409 and rejected.json()["error"] == "cashier_shift_required", rejected.text
    shift = client.post(finance + "/shifts", headers={**owner, "Idempotency-Key": str(uuid4())},
                        json={"label": "Synthetic shared checkout", "opening_cash_irr": 0})
    assert shift.status_code == 200, shift.text
    charged = checkout(owner, charge_key)
    assert charged.status_code == 200, charged.text
    invoice = UUID(charged.json()["id"])
    assert charged.json()["applied_irr"] == 300_000 and charged.json()["unapplied_credit_irr"] == 0
    receipt = ops.admin_query("SELECT shift_id,department_id FROM payment_receipts WHERE id=$1", UUID(charged.json()["receipt_id"]))
    assert receipt[0]["shift_id"] == UUID(shift.json()["id"]) and receipt[0]["department_id"] is None
    ledger = ops.admin_query("""
        SELECT l.department_id, r.amount_irr, i.reception_group_id FROM invoice_lines l
        JOIN invoice_documents i ON i.tenant_id=l.tenant_id AND i.id=l.invoice_id
        JOIN receipt_allocations r ON r.tenant_id=l.tenant_id AND r.invoice_line_id=l.id
        WHERE l.invoice_id=$1 ORDER BY l.line_no
    """, invoice)
    assert [(row["department_id"], row["amount_irr"]) for row in ledger] == [(value, 150_000) for value in ids]
    assert {row["reception_group_id"] for row in ledger} == {saved[0]["group_id"]}
    assert checkout(owner, charge_key).json() == {**charged.json(), "replayed": True}
    repeat = checkout(owner, str(uuid4()))
    assert repeat.status_code == 409 and repeat.json()["error"] == "group_checkout_already_invoiced"
    individual = checkout(owner, str(uuid4()), {**charge_body, "lines": charge_body["lines"][:1]})
    assert individual.status_code == 409 and individual.json()["error"] == "group_checkout_already_invoiced"




def test_practitioner_schedule_and_history_require_every_allocated_practitioner(ops):
    owner, practitioner = ops.owner(), ops.manager()
    seed, client = ops.seed.base, ops.client
    tenant = seed.tenant_a_id
    own, other = seed.resource_a2_id, uuid4()
    service = seed.service_no_req_id
    day = datetime.now(ZoneInfo("Asia/Tehran")).replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=2)

    async def seed_practitioner():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("SELECT set_config('app.current_tenant_id', $1, false)", str(tenant))
            staff_id = await conn.fetchval("""
                UPDATE staff_profiles SET staff_kind='PRACTITIONER' WHERE tenant_id=$1 AND person_id=$2 RETURNING id
            """, tenant, ops.seed.manager_person_id)
            await conn.execute("""
                INSERT INTO bookable_resources (id,tenant_id,resource_type,resource_name,is_active,created_at_utc)
                    VALUES ($1,$2,'PRACTITIONER','Other synthetic practitioner',true,now())
            """, other, tenant)
            return staff_id
        finally:
            await conn.close()

    staff_id = asyncio.run(seed_practitioner())
    options = client.get("/api/v1/ops/practitioner-mapping-options",headers=owner)
    assert options.status_code == 200 and str(staff_id) in {row["id"] for row in options.json()["staff"]}
    mapping = {"staff_profile_id":str(staff_id),"resource_id":str(own)}
    assert client.post("/api/v1/ops/practitioner-mappings",headers=ops.unauthorized(),json=mapping).status_code == 403
    connected = client.post("/api/v1/ops/practitioner-mappings",headers=owner,json=mapping)
    assert connected.status_code == 200, connected.text
    assert client.post("/api/v1/ops/practitioner-mappings",headers=owner,json=mapping).status_code == 409

    async def restrict_practitioner():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("SELECT set_config('app.current_tenant_id', $1, false)", str(tenant))
            for permission in (perm.APPOINTMENTS_LIST, perm.APPOINTMENTS_VIEW_DETAILS,
                               perm.PATIENTS_VIEW_PROFILE, perm.PATIENTS_VIEW_HISTORY):
                await replace_scope(conn, tenant=tenant, role=ops.seed.role_manager_id,
                    permission=permission, actor=ops.seed.owner_account_id, service=service, provider=own)
        finally:
            await conn.close()

    asyncio.run(restrict_practitioner())
    booked = []
    for hour, resources in enumerate(((own,), (other,), (own, other)), start=8):
        start = day + timedelta(hours=hour)
        res = client.post("/api/v1/appointments", headers={**owner,"Idempotency-Key":str(uuid4())}, json={
            "beneficiary_patient_id":str(seed.patient_a_id), "service_id":str(service),
            "resource_ids":list(map(str, resources)), "start_at_utc":start.isoformat(),
            "end_at_utc":(start+timedelta(minutes=30)).isoformat(),
        })
        assert res.status_code == 200, res.text
        booked.append(res.json()["appointment_id"])

    period = {"start_at_utc": day.isoformat(), "end_at_utc": (day + timedelta(days=1)).isoformat()}
    res = client.get("/api/v1/dashboard/my-schedule", headers=practitioner, params=period)
    assert res.status_code == 200, res.text
    assert res.json()["assigned"] is True and res.json()["can_view_full_profile"] is False
    rows = res.json()["items"]
    assert [row["id"] for row in rows] == booked[:1]
    assert rows[0]["patient_id"] == str(seed.patient_a_id) and rows[0]["can_view_history"] is True
    history = client.get(f"/api/v1/patients/{seed.patient_a_id}/appointments", headers=practitioner)
    assert history.status_code == 200, history.text
    assert history.json()["total"] == 1 and history.json()["items"][0]["appointment_id"] == booked[0]
    assert client.get(f"/api/v1/patients/{seed.patient_a_id}", headers=practitioner).status_code == 403
    assert client.get(f"/api/v1/appointments/{booked[-1]}", headers=practitioner).status_code == 404


