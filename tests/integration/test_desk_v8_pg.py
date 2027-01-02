"""Disposable PG15 desk contracts. Exercise the HTTP endpoints and the real ledger."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration
FIN = "/api/v1/finance"


@pytest.fixture(scope="module")
def desk(isolated_plane_topology):
    yield from make_ops_stack(isolated_plane_topology, disposable_ops=True)


def post(desk, path, body, headers, key=None):
    return desk.client.post(
        path, json=body, headers={**headers, "Idempotency-Key": key or str(uuid4())}
    )


def test_split_receipt_is_conserved_and_replay_safe(desk):
    owner, seed = desk.owner(), desk.seed.base
    assert (
        post(
            desk, FIN + "/shifts", {"label": "Desk test", "opening_cash_irr": 0}, owner
        ).status_code
        == 200
    )
    base = {
        "patient_id": str(seed.patient_a_id),
        "lines": [
            {
                "service_id": str(seed.service_a_id),
                "charge_without_service_reason": "Synthetic charge",
                "discount_amount": 100,
            }
        ],
    }
    key = str(uuid4())
    path = FIN + "/desk-checkout"
    body = dict(
        base,
        payments=[
            {"method": "CASH", "amount_irr": 1000},
            {"method": "MANUAL_CARD_TRANSFER", "amount_irr": 2000},
        ],
    )
    r = post(desk, path, body, owner, key)
    assert r.status_code == 200, r.text
    result = r.json()
    assert len(result["receipt_ids"]) == 2 and result["received_irr"] == 3000
    assert result["patient_payable_total"] == result["outstanding"] + 3000
    brand_path = "/api/v1/desk-policy/receipt-brand"
    default_brand = desk.client.get(brand_path, headers=owner).json()
    brand = {"clinic_name": "درمانگاه نمونه", "version": default_brand["version"]}
    assert desk.client.put(brand_path, json=brand, headers=desk.unauthorized()).status_code == 403
    saved = desk.client.put(brand_path, json=brand, headers=owner)
    assert saved.status_code == 200, saved.text
    assert desk.client.put(brand_path, json=brand, headers=owner).status_code == 409
    slip = desk.client.get(FIN + "/invoices/" + result["id"] + "/print-snapshot", headers=owner)
    assert slip.status_code == 200, slip.text
    receipt = slip.json()
    assert receipt["clinic_name"] == "درمانگاه نمونه"
    assert "show_software_name" not in receipt
    assert receipt["invoice_number"].startswith("F-")
    assert receipt["time"] and receipt["date_label"] == "تاریخ ثبت"
    assert receipt["lines"][0]["paid_irr"] == 3000
    assert receipt["lines"][0]["outstanding_irr"] == result["outstanding"]
    assert receipt["paid_irr"] == 3000
    assert receipt["lines"][0]["discount_irr"] == receipt["discount_irr"] == 100
    assert receipt["total_payable_irr"] == result["patient_payable_total"]
    assert "national_id" not in receipt and "phone" not in receipt
    retry = post(desk, path, body, owner, key).json()
    assert retry["replayed"] and retry["receipt_ids"] == result["receipt_ids"]
    before = desk.admin_query("SELECT count(*) FROM payment_receipts")
    body["payments"][1]["amount_irr"] = result["patient_payable_total"]
    assert post(desk, path, body, owner).status_code == 400
    assert desk.admin_query("SELECT count(*) FROM payment_receipts") == before
    items = desk.client.get(FIN + "/desk-products", headers=owner)
    assert items.status_code == 200, items.text
    assert (
        desk.client.get(FIN + "/desk-products", headers=desk.unauthorized()).status_code
        == 403
    )


def test_course_group_capacity_and_status(desk):
    from tests.integration.test_beta02_appointment_lifecycle import _version, _post
    from zoneinfo import ZoneInfo
    from concurrent.futures import ThreadPoolExecutor

    h, seed = desk.owner(), desk.seed.base
    sid, pid, rid = map(str, (seed.service_a_id, seed.patient_a_id, seed.resource_a_id))
    url = "/api/v1/desk-policy/" + sid
    settings = {
        "mode": "SHARED",
        "capacity": 1,
        "first_minute": 480,
        "last_minute": 1200,
        "course_defaults": {
            "sessions": 5,
            "validity_days": 60,
            "allow_count": True,
            "reminders": True,
        },
    }
    r = desk.client.put(
        url, json=settings, headers={**h, "Idempotency-Key": str(uuid4())}
    )
    assert r.status_code == 200, r.text
    assert (
        desk.client.put(
            url, json=settings, headers={**h, "Idempotency-Key": str(uuid4())}
        ).status_code
        == 409
    )
    zone = ZoneInfo("Asia/Tehran")
    at = datetime.now(zone).replace(hour=8, minute=0, second=0, microsecond=0)
    duration = desk.admin_query(
        "SELECT default_duration_minutes FROM services WHERE id=$1", seed.service_a_id
    )[0][0]

    def line(at, choice=None, confirm=False):
        return dict(
            client_line_id=str(uuid4()),
            service_id=sid,
            resource_ids=[rid],
            start_at_utc=at.isoformat(),
            end_at_utc=(at + timedelta(minutes=duration)).isoformat(),
            course=choice,
            confirm_visit=confirm,
        )

    def book(lines, key=None):
        return post(
            desk,
            "/api/v1/appointments/group",
            {"beneficiary_patient_id": pid, "lines": lines},
            h,
            key,
        )

    new = {"sessions": 7, "policy_version": 1, "new_group": str(uuid4())}
    rows = [line(at, new, True), line(at + timedelta(days=14), new)]
    key = str(uuid4())
    r = book(rows, key)
    assert r.status_code == 200, r.text
    assert book(rows, key).json()["replayed"]
    lookup = lambda: desk.client.get(
        "/api/v1/courses/patients/" + pid, headers=h
    ).json()["items"][0]
    c = lookup()
    assert (
        c["planned_sessions"] == 7
        and c["completed_session_count"] == 1
        and c["booked"] == 1
    )
    assert (
        c["next_suggested_date_tehran"] == (at.date() + timedelta(days=7)).isoformat()
    )
    assert c["number"] == "0001"

    # Confirming the first line may stage a recall before the next line is booked.
    # On delivery the worker must re-evaluate the newly committed appointment.
    async def suppress_obsolete():
        from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
        from sqlalchemy import text
        from clinic_ecosystem.application.treatment_courses.reminder_worker import (
            SyntheticReminderWorker,
        )

        engine = create_async_engine(desk.topology.cloud_tenant.sqlalchemy_async_url())
        try:
            async with AsyncSession(engine) as session, session.begin():
                await session.execute(
                    text("SELECT set_config('app.current_tenant_id',:t,true)"),
                    dict(t=str(seed.tenant_a_id)),
                )
                worker = SyntheticReminderWorker(session)
                result = await worker.run_once(
                    tenant_id=seed.tenant_a_id, now_utc=at + timedelta(days=13)
                )
                assert result.delivered == 0
                assert (
                    await worker.run_once(
                        tenant_id=seed.tenant_a_id, now_utc=at + timedelta(days=13)
                    )
                ).claimed == 0
        finally:
            await engine.dispose()

    import asyncio

    asyncio.run(suppress_obsolete())
    b = r.json()["lines"][1]["appointment_id"]
    label = {"number": "0001", "session": 2, "total": 7}
    assert (
        desk.client.get("/api/v1/appointments/" + b, headers=h).json()["course_session"]
        == label
    )
    history = desk.client.get(
        "/api/v1/patients/" + pid + "/appointments", headers=h
    ).json()["items"]
    assert (
        next(x for x in history if x["appointment_id"] == b)["course_session"] == label
    )
    retry = book([line(at + timedelta(days=7)), line(at + timedelta(days=14))])
    assert retry.status_code == 409, retry.text
    assert _post(desk, h, b, "cancel", _version(desk, h, b)).status_code == 200
    assert lookup()["booked"] == 0

    def attempt(_):
        return book([line(at + timedelta(days=7), {"course_id": c["id"]})]).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(attempt, range(2))) == [200, 409]
    assert lookup()["booked"] == 1
    course = lookup()

    def change(n, key):
        return desk.client.put(
            "/api/v1/courses/" + c["id"] + "/agreement",
            json={
                "planned_sessions": n,
                "extension_days": 10,
                "reason": "PROVIDER_REVIEW",
            },
            headers={
                **h,
                "If-Match": str(course["aggregate_version"]),
                "Idempotency-Key": key,
            },
        )

    assert change(1, str(uuid4())).status_code == 409
    key = str(uuid4())
    updated = change(8, key)
    assert updated.status_code == 200, updated.text
    assert change(8, key).json() == updated.json()
    assert change(9, str(uuid4())).status_code == 412
    assert lookup()["valid_through"] == (at.date() + timedelta(days=69)).isoformat()
    assert lookup()["planned_sessions"] == 8


def test_counter_sale_atomic_stock_and_credit(desk):
    from concurrent.futures import ThreadPoolExecutor
    from asyncio import run
    import asyncpg

    h, seed = desk.owner(), desk.seed.base
    t, b, i, lot = seed.tenant_a_id, uuid4(), uuid4(), uuid4()

    async def prepare():
        conn = await asyncpg.connect(desk.topology.cloud_tenant.asyncpg_dsn())
        try:
            async with conn.transaction():
                await conn.execute(
                    "SELECT set_config('app.current_tenant_id',$1,true)", str(t)
                )
                await conn.execute(
                    """
                 INSERT INTO billable_items(id,tenant_id,item_code,item_name,unit_code,quantity_scale,
                  default_price_irr,is_active,aggregate_version,created_at_utc,updated_at_utc)
                 VALUES ($1,$2,'SD1','Synthetic sale','EA',0,10000,true,1,now(),now())""",
                    b,
                    t,
                )
                await conn.execute(
                    """
                 INSERT INTO inventory_items(id,tenant_id,billable_item_id,item_code,item_name,unit_code,
                  quantity_scale,is_lot_tracked,requires_expiry,is_active,aggregate_version,created_at_utc,updated_at_utc)
                 VALUES ($1,$2,$3,'SD1','Test','EA',0,true,true,true,1,now(),now())""",
                    i,
                    t,
                    b,
                )
                await conn.execute(
                    """
                 INSERT INTO inventory_lots(id,tenant_id,item_id,lot_code,is_lot_tracked,requires_expiry,
                   expires_on,lot_status,received_at_utc,created_at_utc,updated_at_utc,aggregate_version)
                 VALUES ($1,$2,$3,'LOT1',true,true,current_date+10,'AVAILABLE',now(),now(),now(),1)""",
                    lot,
                    t,
                    i,
                )
                await conn.execute(
                    """
                 INSERT INTO stock_movements(id,tenant_id,item_id,lot_id,movement_kind,quantity_delta,quantity_scale,
                   reason_code,operator_user_id,actor_type,actor_id,correlation_id,occurred_at_utc,created_at_utc)
                 VALUES ($1,$2,$3,$4,'PURCHASE_RECEIPT',8,0,'RECV',$5,'STAFF_USER',$5,$6,now(),now())
                """,
                    uuid4(),
                    t,
                    i,
                    lot,
                    desk.seed.owner_account_id,
                    uuid4(),
                )
        finally:
            await conn.close()

    run(prepare())
    if not desk.admin_query("SELECT id FROM cashier_shifts WHERE tenant_id=$1", t):
        assert (
            post(
                desk, FIN + "/shifts", {"label": "Sale", "opening_cash_irr": 0}, h
            ).status_code
            == 200
        )
    line = dict(item_id=str(i), quantity=2, unit_price_irr=10000, discount_amount=1000)
    sale = dict(patient_id=str(seed.patient_a_id), lines=[], products=[line])
    path = FIN + "/desk-checkout"

    def stock():
        return int(
            next(
                x
                for x in desk.client.get(FIN + "/desk-products", headers=h).json()[
                    "items"
                ]
                if x["id"] == str(i)
            )["available"]
        )

    assert stock() == 8
    assert (
        post(desk, path, dict(sale, products=[dict(line, quantity=9)]), h).status_code
        == 409
    )
    assert stock() == 8
    prepaid = dict(
        sale,
        payment_amount_irr=38000,
        payment_method="CASH",
        accept_unapplied_credit=True,
    )
    key = str(uuid4())
    bought = post(desk, path, prepaid, h, key)
    assert bought.status_code == 200, bought.text
    assert bought.json()["unapplied_credit_irr"] == 19000
    assert post(desk, path, prepaid, h, key).json()["replayed"]
    assert stock() == 6

    def use(_):
        return post(
            desk,
            path,
            dict(
                sale,
                credit=dict(receipt_id=bought.json()["receipt_id"], amount_irr=19000),
            ),
            h,
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(use, range(2)))
    assert sum(r.status_code == 200 for r in results) == 1, [
        (x.status_code, x.text[:200]) for x in results
    ]
    assert next(x for x in results if x.status_code == 200).json()["outstanding"] == 0
    assert stock() == 4
    over = dict(sale, products=[dict(line,quantity=9,allow_shortfall=True)])
    response=post(desk,path,over,h)
    assert response.status_code==200,response.text
    assert stock()==0
    assert desk.admin_query("SELECT missing_quantity FROM desk_stock_shortfalls WHERE item_id=$1",i)[0][0]==5


@pytest.mark.asyncio
async def test_postgres_channel_limits(desk):
    """Exercise the database guard with the three channel codes, independent of the HTTP role."""
    from zoneinfo import ZoneInfo
    import asyncpg

    seed = desk.seed.base
    t, s, p = seed.tenant_a_id, seed.service_a_id, seed.patient_a_id
    conn = await asyncpg.connect(desk.topology.cloud_tenant.asyncpg_dsn())
    try:
        async with conn.transaction():
            await conn.execute(
                "SELECT set_config('app.current_tenant_id',$1,true)", str(t)
            )
            length = await conn.fetchval(
                "SELECT default_duration_minutes FROM services WHERE tenant_id=$1 AND id=$2",
                t,
                s,
            )
            slot = datetime.now(ZoneInfo("Asia/Tehran")).replace(
                hour=8, minute=0, second=0, microsecond=0
            ) + timedelta(days=90)
            await conn.execute(
                """
                INSERT INTO desk_service_policy(tenant_id,service_id,mode,capacity,online_capacity,
                                                first_minute,last_minute,version,course_defaults)
                VALUES($1,$2,'SHARED',1,1,480,1200,1,'{}')
                ON CONFLICT (tenant_id,service_id) DO UPDATE SET mode='SHARED',capacity=1,online_capacity=1
            """,
                t,
                s,
            )

            async def schedule(channel):
                async with conn.transaction():
                    await conn.execute(
                        """
                        INSERT INTO appointments(id,tenant_id,beneficiary_patient_id,service_id,status,
                            booking_channel,capacity_pool,scheduled_start_at_utc,scheduled_end_at_utc,
                            aggregate_version,created_at_utc,updated_at_utc)
                        VALUES ($1,$2,$3,$4,'CONFIRMED',$5,$6,$7,$8,1,now(),now())
                    """,
                        uuid4(),
                        t,
                        p,
                        s,
                        channel,
                        "MANUAL" if channel == "MANUAL_STAFF" else "ONLINE",
                        slot,
                        slot + timedelta(minutes=length),
                    )

            await schedule("MANUAL_STAFF")
            for channel in ("ONLINE_WEB", "ONLINE_BOT"):
                with pytest.raises(asyncpg.PostgresError) as ex:
                    await schedule(channel)
                assert ex.value.sqlstate == "CE401"
            await conn.execute(
                "UPDATE desk_service_policy SET mode='SEPARATE' WHERE tenant_id=$1 AND service_id=$2",
                t,
                s,
            )
            await schedule("ONLINE_WEB")
            with pytest.raises(asyncpg.PostgresError) as ex:
                await schedule("ONLINE_BOT")
            assert ex.value.sqlstate == "CE401"
    finally:
        await conn.close()


def test_governance_idle_policy(desk):
    path="/api/v1/desk-policy/session/idle"
    assert desk.client.get(path,headers=desk.unauthorized()).status_code==403
    owner=desk.owner()
    for v,m in enumerate([10,0,15]):
        r=desk.client.put(path,headers=owner,json={"minutes":m,"version":v})
        assert r.status_code==200,r.text
        assert desk.client.get(path,headers=owner).json()=={"minutes":m,"version":v+1}
    assert desk.client.put(path,headers=owner,json={"minutes":0,"version":1}).status_code==409


def test_post_finalizes_only_todays_visits(desk):
    from zoneinfo import ZoneInfo
    h,seed=desk.owner(),desk.seed.base
    sid,pid,rid=map(str,(seed.service_a_id,seed.patient_a_id,seed.resource_a_id))
    at=datetime.now(ZoneInfo("Asia/Tehran")).replace(hour=15,minute=0,second=0,microsecond=0)
    duration=desk.admin_query("SELECT default_duration_minutes FROM services WHERE id=$1",seed.service_a_id)[0][0]
    group=post(desk,"/api/v1/appointments/group",{
        "beneficiary_patient_id":pid,
        "lines":[dict(client_line_id=str(uuid4()),service_id=sid,resource_ids=[rid],
            start_at_utc=start.isoformat(),end_at_utc=(start+timedelta(minutes=duration)).isoformat())
            for start in [at,at+timedelta(days=3)]]},h)
    assert group.status_code==200,group.text
    lines=[dict(service_id=sid,appointment_id=x["appointment_id"]) for x in group.json()["lines"]]
    def states():
        return [desk.admin_query("SELECT status FROM appointments WHERE id=$1",x["appointment_id"])[0][0] for x in lines]
    assert states()==["CONFIRMED","CONFIRMED"]
    path=FIN+"/desk-checkout"
    body=dict(patient_id=pid,complete_today=True,lines=lines)
    failed=post(desk,path,dict(body,payments=[dict(method="CASH",amount_irr=9007199254740991)]),h)
    assert failed.status_code>=400
    assert states()==["CONFIRMED","CONFIRMED"]
    key=str(uuid4())
    paid=post(desk,path,body,h,key)
    assert paid.status_code==200,paid.text
    assert states()==["COMPLETED","CONFIRMED"]
    assert post(desk,path,body,h,key).json()["replayed"]


def test_receptionist_starts_custom_course_without_service_defaults(isolated_plane_topology):
    from contextlib import contextmanager

    with contextmanager(make_ops_stack)(isolated_plane_topology, disposable_ops=True) as ops:
        seed, headers = ops.seed.base, ops.receptionist()
        start = (datetime.now(timezone.utc) + timedelta(days=4)).replace(
            hour=9, minute=0, second=0, microsecond=0
        )
        patient = str(seed.patient_a_id)
        line = {
            "client_line_id": str(uuid4()),
            "service_id": str(seed.service_a_id),
            "resource_ids": [str(seed.resource_a_id)],
            "start_at_utc": start.isoformat(),
            "end_at_utc": (start + timedelta(minutes=30)).isoformat(),
            "course": {"sessions": 3, "policy_version": 0, "new_group": str(uuid4())},
        }
        res = post(ops, "/api/v1/appointments/group",
                   {"beneficiary_patient_id":patient,"lines":[line]}, headers)
        assert res.status_code == 200, res.text
        courses = ops.client.get("/api/v1/courses/patients/" + patient, headers=headers)
        assert courses.json()["items"][0]["planned_sessions"] == 3


def test_desk_batch_atomic_replay_and_private_notes(desk):
    owner, seed = desk.owner(), desk.seed.base
    other = desk.client.post("/api/v1/patients", headers=owner,
        json={"first_name":"Desk","last_name":"Group"}).json()["patient_profile_id"]
    patients = [str(seed.patient_a_id), other]
    rows = []
    for i, pid in enumerate(patients):
        at = datetime.now(timezone.utc).replace(hour=4,minute=30,second=0, microsecond=0) + timedelta(days=65+i)
        duration = desk.admin_query("SELECT default_duration_minutes FROM services WHERE id=$1", seed.service_a_id)[0][0]
        group = post(desk, "/api/v1/appointments/group", {
            "beneficiary_patient_id":pid,
            "lines":[dict(client_line_id=str(uuid4()),service_id=str(seed.service_a_id),
                resource_ids=[str(seed.resource_a_id)],start_at_utc=at.isoformat(),
                end_at_utc=(at+timedelta(minutes=duration)).isoformat())]}, owner)
        assert group.status_code == 200, group.text
        appt = group.json()["lines"][0]["appointment_id"]
        rows.append(dict(patient_id=pid, lines=[dict(service_id=str(seed.service_a_id), appointment_id=appt)],
            appointment_note=dict(body="Desk message "+str(i), print_on_receipt=bool(i)),
            payments=[dict(method="CASH",amount_irr=1000)]))
    path = FIN+"/desk-batch-checkout"
    ordered = sorted(rows, key=lambda r:r["patient_id"])
    invalid = [ordered[0], dict(ordered[1], payments=[dict(method="CASH",amount_irr=9007199254740991)])]
    assert post(desk, path, {"patients":invalid}, owner).status_code >= 400
    key = str(uuid4())
    response = post(desk, path, {"patients":rows}, owner, key)
    assert response.status_code == 200, response.text
    assert post(desk, path, {"patients":rows}, owner, key).json()["replayed"]
    for i, pid in enumerate(patients):
        invoice = response.json()["invoices"][pid]
        assert invoice["allocated_total"] == 1000
        snap = desk.client.get(FIN+"/invoices/"+invoice["id"]+"/print-snapshot",headers=owner)
        assert snap.json()["receipt_note"] == ("Desk message 1" if i else None)
        notes = desk.client.get("/api/v1/appointments/"+rows[i]["lines"][0]["appointment_id"]+"/operational-notes",headers=owner)
        assert [item["body"] for item in notes.json()["items"]] == ["Desk message "+str(i)]


def test_group_checkout_rolls_back_new_appointments_and_replays_bindings(desk):
    owner, seed = desk.owner(), desk.seed.base
    patients = [desk.client.post("/api/v1/patients", headers=owner,
        json={"first_name":name,"last_name":"Atomic"}).json()["patient_profile_id"]
        for name in ("One", "Two")]
    payload = {"patients": [], "bookings": []}
    duration = desk.admin_query("SELECT default_duration_minutes FROM services WHERE id=$1", seed.service_a_id)[0][0]
    for i, pid in enumerate(sorted(patients)):
        at = datetime.now(timezone.utc).replace(hour=5,minute=30,second=0, microsecond=0) + timedelta(days=75+i)
        ref = str(uuid4())
        line = dict(client_line_id=ref, service_id=str(seed.service_a_id), resource_ids=[str(seed.resource_a_id)],
                    start_at_utc=at.isoformat(), end_at_utc=(at+timedelta(minutes=duration)).isoformat())
        payload["bookings"].append(dict(request=dict(beneficiary_patient_id=pid, lines=[line]), invoice_keys=[ref]))
        payload["patients"].append(dict(patient_id=pid, lines=[dict(service_id=str(seed.service_a_id))]))
    path = FIN+"/desk-batch-checkout"
    before = desk.admin_query("SELECT count(*) FROM appointments")
    payload["patients"][1]["lines"][0]["unit_price_irr"] = 123456789
    failed = post(desk, path, payload, owner)
    assert 400 <= failed.status_code < 500, failed.text
    assert desk.admin_query("SELECT count(*) FROM appointments") == before
    del payload["patients"][1]["lines"][0]["unit_price_irr"]
    key = str(uuid4())
    saved = post(desk, path, payload, owner, key)
    assert saved.status_code == 200, saved.text
    retry = post(desk, path, payload, owner, key).json()
    assert retry["replayed"] and retry["bindings"] == saved.json()["bindings"]
    assert desk.admin_query("SELECT count(*) FROM appointments")[0][0] == before[0][0]+2


def test_same_day_course_prepayment_keeps_second_visit_reserved(desk):
    from zoneinfo import ZoneInfo
    h, seed = desk.owner(), desk.seed.base
    pid = desk.client.post("/api/v1/patients", headers=h,
        json={"first_name":"Same","last_name":"Day"}).json()["patient_profile_id"]
    sid = str(seed.service_a_id)
    version = desk.admin_query("SELECT version FROM desk_service_policy WHERE service_id=$1",seed.service_a_id)
    choice = {"sessions":5,"policy_version":version[0][0] if version else 0,"new_group":str(uuid4())}
    duration = desk.admin_query("SELECT default_duration_minutes FROM services WHERE id=$1", seed.service_a_id)[0][0]
    at = datetime.now(ZoneInfo("Asia/Tehran")).replace(hour=11,minute=0,second=0,microsecond=0)
    group = post(desk,"/api/v1/appointments/group",{
        "beneficiary_patient_id":pid,
        "lines":[dict(client_line_id=str(uuid4()),service_id=sid,resource_ids=[str(seed.resource_a_id)],
            start_at_utc=start.isoformat(),end_at_utc=(start+timedelta(minutes=duration)).isoformat(),course=choice)
            for start in (at,at+timedelta(hours=2))]},h)
    assert group.status_code==200,group.text
    visits=[line["appointment_id"] for line in group.json()["lines"]]
    result=post(desk,FIN+"/desk-checkout",dict(patient_id=pid,complete_today=True,
        lines=[dict(service_id=sid,appointment_id=visit) for visit in reversed(visits)]),h)
    assert result.status_code==200,result.text
    assert [desk.admin_query("SELECT status FROM appointments WHERE id=$1",visit)[0][0]
            for visit in visits]==["COMPLETED","CONFIRMED"]
    courses=desk.client.get("/api/v1/courses/patients/"+pid,headers=h)
    assert courses.json()["items"][0]["next_slot"]==3


def test_receipt_note_upgrade_replays_without_exposing_private_notes(desk):
    import asyncio
    import asyncpg
    from clinic_ecosystem.infrastructure.ops_schema.apply import REPO_ROOT, _exec_script

    async def verify():
        conn = await asyncpg.connect(desk.topology.cloud_tenant.asyncpg_dsn())
        try:
            async with conn.transaction():
                await conn.execute("SET LOCAL ROLE db_migrator")
                sql = (REPO_ROOT / "migrations/ops_preview/001_receipt_note_link.sql").read_text(encoding="utf-8")
                await _exec_script(conn, sql)
                assert await conn.fetchval("""
                    SELECT convalidated FROM pg_constraint
                    WHERE conrelid='public.appointment_operational_notes'::regclass
                    AND conname='appointment_note_invoice_tenant_fk'
                """)
                assert await conn.fetchval("""
                    SELECT count(*) FROM appointment_operational_notes
                    WHERE body='Desk message 0' AND receipt_invoice_id IS NOT NULL
                """) == 0
        finally:
            await conn.close()
    asyncio.run(verify())
