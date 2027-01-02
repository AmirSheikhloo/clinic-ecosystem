"""Real PG15 intake, threshold, FEFO service completion and return evidence."""

import asyncio
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import asyncpg
import pytest

from tests.integration.beta02_support import make_ops_stack
from tests.integration.test_beta02_appointment_lifecycle import _create, _post, _version

pytestmark = pytest.mark.integration
INVENTORY = "/api/v1/ops/inventory"


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_stock_intake_fefo_return_and_rollback(ops, monkeypatch):
    monkeypatch.setenv("CLINIC_OPS_SCHEMA_MODE", "disposable")
    owner, receptionist = ops.owner(), ops.receptionist()
    client = ops.client
    code = "P5-" + uuid4().hex[:8].upper()
    today = datetime.now(ZoneInfo("Asia/Tehran")).date()

    def post(path, body, key=None):
        return client.post(INVENTORY + path, headers={**owner, "Idempotency-Key": key or str(uuid4())}, json=body)

    def state():
        response = client.get(INVENTORY + "/items", headers=owner)
        assert response.status_code == 200, response.text
        return next(row for row in response.json()["items"] if row["item_code"] == code)

    created = post("/items", {
        "item_code": code, "item_name": "Synthetic decimal stock", "unit_code": "ML", "quantity_scale": 2,
        "is_lot_tracked": True, "requires_expiry": True, "low_stock_threshold_scaled": 200,
    })
    assert created.status_code == 200, created.text
    item_id = created.json()["id"]
    assert state()["low_stock"] is True

    def receive(lot_code, quantity, days, key=None):
        return post("/receipts", {
            "item_id": item_id, "lot_code": lot_code, "quantity": quantity,
            "expires_on": (today + timedelta(days=days)).isoformat(), "reason_code": "SYNTHETIC_INTAKE",
        }, key)

    assert receive("expired", 125, -2).json()["error"] == "inventory_expiry_invalid"
    later = receive("later", 250, 10)
    assert later.status_code == 200, later.text
    early_key = str(uuid4())
    early = receive("early", 125, 3, early_key)
    assert early.status_code == 200, early.text
    replay = receive("early", 125, 3, early_key)
    assert replay.status_code == 200, replay.text
    assert replay.json() == {**early.json(), "replayed": True}
    assert state()["quantity_on_hand_scaled"] == "375" and state()["low_stock"] is False
    assert receive("early", 125, 4).json()["error"] == "inventory_receipt_lot_mismatch"
    lots = client.get(INVENTORY + "/lots", headers=owner, params={"q": code.lower(), "limit": 1})
    assert lots.status_code == 200, lots.text
    assert lots.json()["total"] == 2 and lots.json()["items"][0]["id"] == early.json()["lot_id"]
    assert client.get(INVENTORY + "/lots", headers=owner, params={"q": code, "limit": 1, "offset": 1}).json()["items"][0]["id"] == later.json()["lot_id"]
    soon_params = {"item_id": item_id, "expiry_alert": "soon", "expiry_days": 3}
    soon = client.get(INVENTORY + "/lots", headers=owner, params=soon_params)
    assert soon.status_code == 200, soon.text
    assert soon.json()["total"] == 1
    assert soon.json()["items"][0]["id"] == early.json()["lot_id"]
    assert client.get(INVENTORY + "/lots", headers=ops.unauthorized(), params=soon_params).status_code == 403

    service = ops.seed.base.service_a_id
    recipe_path = f"/services/{service}/bom"
    recipe_body = {"items": [{"item_id": item_id, "quantity": 250}]}
    recipe = post(recipe_path, recipe_body)
    assert recipe.status_code == 200, recipe.text
    assert post(recipe_path, recipe_body).json()["error"] == "inventory_bom_stale"
    version = recipe.json()["bom_version"]

    def book(start):
        appointment = _create(ops, receptionist, start=start, end=start + timedelta(minutes=30))
        return appointment

    start = datetime.now(timezone.utc) - timedelta(hours=2)
    appointment = book(start)
    before_completion = _version(ops, receptionist, appointment)
    complete = _post(ops, receptionist, appointment, "complete", before_completion)
    assert complete.status_code == 200, complete.text

    movements = ops.admin_query("""
        SELECT id,lot_id,quantity_delta,bom_version,service_record_id FROM stock_movements
        WHERE appointment_id=$1 AND movement_kind='SERVICE_CONSUMPTION'
        ORDER BY id
    """, UUID(appointment))
    assert [(str(row["lot_id"]), row["quantity_delta"]) for row in movements] == [
        (early.json()["lot_id"], -125), (later.json()["lot_id"], -125),
    ]
    assert {row["bom_version"] for row in movements} == {version}
    assert len({row["service_record_id"] for row in movements}) == 1
    assert _post(ops, receptionist, appointment, "complete", before_completion).status_code in {409, 412}
    assert state()["quantity_on_hand_scaled"] == "125" and state()["low_stock"] is True
    assert client.get(INVENTORY + "/lots", headers=owner, params=soon_params).json()["total"] == 0

    for movement, disposition in zip(movements, ("WRITE_OFF", "QUARANTINE"), strict=True):
        returned = post("/return", {
            "item_id": item_id, "lot_id": str(movement["lot_id"]), "quantity": 25,
            "original_movement_id": str(movement["id"]), "disposition": disposition,
            "reason_code": "SYNTHETIC_RETURN",
        })
        assert returned.status_code == 200, returned.text
        assert state()["quantity_on_hand_scaled"] == "125"
    discarded = ops.admin_query("""
        SELECT m.quantity_delta FROM stock_movements m
        JOIN stock_movements r ON r.tenant_id=m.tenant_id AND r.id=m.original_movement_id
        WHERE m.item_id=$1 AND m.movement_kind='WRITE_OFF' AND r.return_disposition='WRITE_OFF'
    """, UUID(item_id))
    assert [row["quantity_delta"] for row in discarded] == [-25]
    quarantine = client.get(INVENTORY + "/lots", headers=owner,
                            params={"item_id": item_id, "status": "QUARANTINE"}).json()["items"]
    assert len(quarantine) == 1 and quarantine[0]["quantity_on_hand_scaled"] == "25"

    insufficient = book(start + timedelta(hours=1))
    failed = _post(ops, receptionist, insufficient, "complete", _version(ops, receptionist, insufficient))
    assert failed.status_code == 409, failed.text
    assert failed.json()["error"] == "inventory_insufficient_stock"
    persisted = client.get(f"/api/v1/appointments/{insufficient}", headers=receptionist)
    assert persisted.json()["status"] == "CONFIRMED"
    assert not ops.admin_query("SELECT id FROM service_records WHERE appointment_id=$1", UUID(insufficient))
    assert state()["quantity_on_hand_scaled"] == "125"

    released = post("/inspect", {"item_id": item_id, "lot_id": quarantine[0]["id"],
                                 "reason_code": "SYNTHETIC_INSPECTION", "disposition": "RELEASE"})
    assert released.status_code == 200, released.text
    assert state()["quantity_on_hand_scaled"] == "150"
    transfer = ops.admin_query("""
        SELECT movement_kind, quantity_delta, lot_id FROM stock_movements
        WHERE transfer_operation_id=$1 ORDER BY quantity_delta
    """, UUID(released.json()["id"]))
    assert [(row["movement_kind"], row["quantity_delta"], str(row["lot_id"])) for row in transfer] == [
        ("TRANSFER_OUT", -25, quarantine[0]["id"]), ("TRANSFER_IN", 25, later.json()["lot_id"]),
    ]


def test_inspection_and_versioned_catalog_changes(ops):
    owner = ops.owner()
    client = ops.client

    def post(path, body):
        result = client.post(INVENTORY + path, headers={**owner, "Idempotency-Key": str(uuid4())}, json=body)
        return result

    item = post("/items", {"item_code": "INSP-" + uuid4().hex[:8], "item_name": "Inspection stock",
        "unit_code": "EA", "quantity_scale": 0, "is_lot_tracked": True, "requires_expiry": False})
    assert item.status_code == 200, item.text
    item_id = item.json()["id"]
    received = post("/receipts", {"item_id": item_id, "lot_code": "inspect", "quantity": 3, "reason_code": "INTAKE"})
    assert received.status_code == 200, received.text
    lot = {"item_id": item_id, "lot_id": received.json()["lot_id"], "reason_code": "INSPECTION"}
    update = {"item_name": "Renamed inspection stock", "is_active": False, "reason_code": "RETIRED", "expected_version": 1}
    route = f"/items/{item_id}/update"
    assert post(route, update).json()["error"] == "inventory_item_in_use"
    assert post("/quarantine", lot).status_code == 200
    released = post("/inspect", {**lot, "disposition": "RELEASE"})
    assert released.status_code == 200, released.text
    assert post("/quarantine", lot).status_code == 200
    disposed = post("/inspect", {**lot, "disposition": "DISCARD"})
    assert disposed.status_code == 200, disposed.text
    disabled = post(route, update)
    assert disabled.status_code == 200, disabled.text
    assert post(route, {**update, "is_active": True}).json()["error"] == "version_conflict"
    assert post(route, {**update, "is_active": True, "expected_version": 2}).status_code == 200
    movements = client.get(INVENTORY + f"/items/{item_id}/movements", headers=owner)
    assert movements.status_code == 200
    assert [r["quantity_delta"] for r in movements.json()["items"]] == ["-3", "3"]


def test_previously_received_expired_lot_can_be_discarded_but_not_released(ops):
    owner = ops.owner()
    client = ops.client
    code = "EXPIRED-" + uuid4().hex[:8]
    created = client.post(INVENTORY + "/items", headers={**owner,"Idempotency-Key":str(uuid4())}, json={
        "item_code": code,"item_name":"Synthetic expired lot","unit_code":"EA","quantity_scale":0,
        "is_lot_tracked":True,"requires_expiry":True,
    })
    assert created.status_code == 200, created.text
    item, lot = UUID(created.json()["id"]), uuid4()
    tenant, actor = ops.seed.base.tenant_a_id, ops.seed.owner_account_id

    async def seed_older_stock():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("SELECT set_config('app.current_tenant_id', $1, false)", str(tenant))
            async with conn.transaction():
                await conn.execute("""
                    INSERT INTO inventory_lots (id,tenant_id,item_id,lot_code,is_lot_tracked,requires_expiry,
                        expires_on,lot_status,received_at_utc,created_at_utc,updated_at_utc,aggregate_version)
                    VALUES ($1,$2,$3,$4,true,true,(now() AT TIME ZONE 'Asia/Tehran')::date-1,
                            'AVAILABLE',now()-interval '3 days',now()-interval '3 days',now()-interval '3 days',1)
                """, lot, tenant, item, code)
                await conn.execute("""
                    INSERT INTO stock_movements (id,tenant_id,item_id,lot_id,movement_kind,quantity_delta,quantity_scale,
                        reason_code,operator_user_id,actor_type,actor_id,correlation_id,occurred_at_utc,created_at_utc)
                    VALUES ($1,$2,$3,$4,'PURCHASE_RECEIPT',2,0,'SYNTHETIC_OLDER_INTAKE',$5,'STAFF_USER',$5,$6,
                        now()-interval '3 days',now()-interval '3 days')
                """, uuid4(), tenant, item, lot, actor, uuid4())
        finally:
            await conn.close()

    asyncio.run(seed_older_stock())
    query = {"item_id": str(item), "expiry_alert": "expired"}
    alerts = client.get(INVENTORY + "/lots", headers=owner, params=query)
    assert alerts.status_code == 200, alerts.text
    assert alerts.json()["total"] == 1 and alerts.json()["expiry_alerts"]["expired"] >= 1
    assert alerts.json()["items"][0]["id"] == str(lot)
    body = {"item_id":str(item),"lot_id":str(lot),"reason_code":"EXPIRED_INSPECTION"}
    assert client.post(INVENTORY+"/quarantine",headers={**owner,"Idempotency-Key":str(uuid4())},json=body).status_code == 200
    assert client.get(INVENTORY + "/lots", headers=owner, params=query).json()["total"] == 1
    for disposition, code_expected in (("RELEASE",409),("DISCARD",200)):
        result = client.post(INVENTORY+"/inspect",headers={**owner,"Idempotency-Key":str(uuid4())},
                             json={**body,"disposition":disposition})
        assert result.status_code == code_expected, result.text
        if disposition == "RELEASE":
            assert result.json()["error"] == "inventory_expiry_invalid"
    movements = client.get(INVENTORY+f"/items/{item}/movements",headers=owner).json()["items"]
    assert sum(int(row["quantity_delta"]) for row in movements) == 0
    assert client.get(INVENTORY + "/lots", headers=owner, params=query).json()["total"] == 0


def test_reception_stock_override_is_frozen_until_service_completion(ops, monkeypatch):
    monkeypatch.setenv("CLINIC_OPS_SCHEMA_MODE", "disposable")
    client, owner, receptionist = ops.client, ops.owner(), ops.receptionist()
    seed = ops.seed.base
    def post(path, body):
        return client.post(INVENTORY + path, headers={**owner,"Idempotency-Key":str(uuid4())},json=body)
    item = post("/items", {"item_code":"DESK-"+uuid4().hex[:8],"item_name":"Reception stock",
        "unit_code":"EA","quantity_scale":0,"is_lot_tracked":True,"requires_expiry":False})
    assert item.status_code == 200, item.text
    item_id = item.json()["id"]
    received = post("/receipts",{"item_id":item_id,"lot_code":"desk-stock","quantity":20,"reason_code":"INTAKE"})
    assert received.status_code == 200, received.text
    path = f"/services/{seed.service_a_id}/bom"
    old = client.get(INVENTORY+path,headers=owner)
    assert old.status_code == 200, old.text
    version = old.json()["items"][0]["bom_version"] if old.json()["items"] else None
    recipe = post(path,{"items":[{"item_id":item_id,"quantity":3}],"expected_bom_version":version})
    assert recipe.status_code == 200, recipe.text
    version = recipe.json()["bom_version"]
    query = {"service_id":str(seed.service_a_id),"resource_ids":[str(seed.resource_a_id)]}
    catalog = client.get("/api/v1/appointments/reception-consumables",headers=receptionist,params=query)
    assert catalog.status_code == 200, catalog.text
    assert catalog.json()["bom_version"] == version
    assert next(i for i in catalog.json()["items"] if i["item_id"]==item_id)["default_quantity_scaled"] == 3
    assert client.get("/api/v1/appointments/reception-consumables",headers=ops.unauthorized(),params=query).status_code == 403
    start = datetime.now(timezone.utc)-timedelta(hours=1)
    payload = {"beneficiary_patient_id":str(seed.patient_a_id),"lines":[{
        "client_line_id":"stock-line","service_id":str(seed.service_a_id),"resource_ids":[str(seed.resource_a_id)],
        "start_at_utc":start.isoformat(),"end_at_utc":(start+timedelta(minutes=30)).isoformat(),
        "stock_plan":{"expected_bom_version":version,"items":[{"item_id":item_id,"quantity_scaled":2}]},
    }]}
    headers={**receptionist,"Idempotency-Key":str(uuid4())}
    result=client.post("/api/v1/appointments/group",headers=headers,json=payload)
    assert result.status_code==200,result.text
    appt=result.json()["lines"][0]["appointment_id"]
    replay=client.post("/api/v1/appointments/group",headers=headers,json=payload)
    assert replay.status_code==200 and replay.json()["replayed"]
    payload["lines"][0]["stock_plan"]["items"][0]["quantity_scaled"]=4
    assert client.post("/api/v1/appointments/group",headers=headers,json=payload).status_code==409
    assert not ops.admin_query("SELECT id FROM stock_movements WHERE appointment_id=$1",UUID(appt))
    changed=post(path,{"items":[{"item_id":item_id,"quantity":5}],"expected_bom_version":version})
    assert changed.status_code==200,changed.text
    done=_post(ops,receptionist,appt,"complete",_version(ops,receptionist,appt))
    assert done.status_code==200,done.text
    movements=ops.admin_query("SELECT quantity_delta FROM stock_movements WHERE appointment_id=$1",UUID(appt))
    assert [r["quantity_delta"] for r in movements]==[-2]
