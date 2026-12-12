"""PG15 evidence for Task 36 finance, dossier/course and stock workflows."""
import asyncio
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import asyncpg
import pytest

from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7
from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_finance_summary_requires_scope_and_valid_range(ops):
    owner = ops.owner()
    now = datetime.now(timezone.utc)
    url = "/api/v1/finance/summary"
    query = {"start_at_utc": (now-timedelta(days=7)).isoformat(), "end_at_utc": now.isoformat()}
    response = ops.client.get(url, headers=owner, params=query)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["net_collected_irr"] == data["receipt_total_irr"] - data["refund_total_irr"]
    for invalid in (
        {"start_at_utc": "2026-01-01T00:00:00", "end_at_utc": "2026-01-02T00:00:00"},
        {"start_at_utc": (now-timedelta(days=31,seconds=1)).isoformat(), "end_at_utc": now.isoformat()},
    ):
        result = ops.client.get(url, headers=owner, params=invalid)
        assert result.status_code == 400, result.text

    async def scoped_grant():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            tenant = ops.seed.base.tenant_a_id
            await conn.execute("SELECT set_config('app.current_tenant_id',$1,false)", str(tenant))
            grant = new_uuid7()
            async with conn.transaction():
                await conn.execute(
                    "INSERT INTO role_permission_assignments (id,tenant_id,role_id,permission_code,granted_at_utc) VALUES ($1,$2,$3,$4,$5)",
                    grant,tenant,ops.seed.role_deputy_id,perm.FINANCE_SUMMARY,now,
                )
                await conn.execute(
                    """INSERT INTO role_permission_scopes
                    (id,tenant_id,role_permission_assignment_id,scope_mode,service_id,created_by_user_id,created_at_utc)
                    VALUES ($1,$2,$3,'FILTER',$4,$5,$6)""",
                    new_uuid7(),tenant,grant,ops.seed.base.service_a_id,ops.seed.owner_account_id,now,
                )
        finally:
            await conn.close()
    asyncio.run(scoped_grant())
    assert ops.client.get(url, headers=ops.deputy(), params=query).status_code == 403


def test_course_policy_version_and_patient_validation(ops):
    owner = ops.owner()
    seed = ops.seed.base
    template = {"service_id":str(seed.service_a_id),"template_code":f"T36-{uuid4()}",
                "template_name":"Test course","planned_sessions":5,"interval_kind":"FIXED_DAYS",
                "interval_value":7,"reminder_lead_days":2}
    response = ops.client.post("/api/v1/courses/templates",headers={**owner,"Idempotency-Key":str(uuid4())},json=template)
    assert response.status_code == 200, response.text
    version = response.json()["template_version_id"]
    body = {"patient_id":str(seed.patient_a_id),"service_id":template["service_id"],
            "template_version_id":version,"planned_sessions":5,"interval_kind":"FIXED_DAYS",
            "interval_value":7,"reminder_lead_days":2}
    url="/api/v1/courses/enroll"
    for patch,code,status in (
        ({"planned_sessions":6},"course_template_policy_mismatch",400),
        ({"patient_id":str(seed.patient_inactive_id)},"patient_not_found",404),
        ({"patient_id":str(seed.patient_b_id)},"patient_not_found",404),
    ):
        bad=ops.client.post(url,headers={**owner,"Idempotency-Key":str(uuid4())},json={**body,**patch})
        assert bad.status_code == status,bad.text
        assert bad.json()["error"] == code
    good=ops.client.post(url,headers={**owner,"Idempotency-Key":str(uuid4())},json=body)
    assert good.status_code==200,good.text
    rows=ops.client.get(f"/api/v1/courses/patients/{seed.patient_a_id}",headers=owner).json()["items"]
    row=next(row for row in rows if row["id"]==good.json()["id"])
    assert row["planned_sessions"]==5 and row["template_version_id"]==version and row["can_manage"] is True


def test_patient_note_reason_and_preserved_history(ops):
    owner=ops.owner()
    patient=ops.seed.base.patient_a_id
    url=f"/api/v1/patients/{patient}/notes"
    body=f"synthetic note {uuid4()}\nsecond line"
    created=ops.client.post(url,headers=owner,json={"body":body})
    assert created.status_code==200,created.text
    note=created.json()["id"]
    action=f"{url}/{note}/actions"
    bad=ops.client.post(action,headers=owner,json={"action_kind":"RETRACT","reason":" "})
    assert bad.status_code==400,bad.text
    pinned=ops.client.post(action,headers=owner,json={"action_kind":"PIN","reason":"operator_pin"})
    assert pinned.status_code==200,pinned.text
    rows=ops.client.get(url,headers=owner).json()["items"]
    assert next(row for row in rows if row["id"]==note)["pinned"] is True
    removed=ops.client.post(action,headers=owner,json={"action_kind":"RETRACT","reason":"synthetic correction"})
    assert removed.status_code==200,removed.text
    assert all(row["id"]!=note for row in ops.client.get(url,headers=owner).json()["items"])
    blocked=ops.client.post(action,headers=owner,json={"action_kind":"PIN","reason":"repeat after retraction"})
    assert blocked.status_code==409,blocked.text
    assert blocked.json()["error"]=="note_already_retracted"
    history=ops.admin_query("SELECT body FROM patient_operational_notes WHERE id=$1::uuid",note)
    assert history[0]["body"]==body


def test_scaled_inventory_idempotency_expiry_and_quarantine(ops):
    owner=ops.owner()
    tenant=ops.seed.base.tenant_a_id
    user=ops.seed.owner_account_id
    item,lot,expired=new_uuid7(),new_uuid7(),new_uuid7()
    now=datetime.now(timezone.utc)

    async def seed_stock():
        conn=await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("SELECT set_config('app.current_tenant_id',$1,false)",str(tenant))
            async with conn.transaction():
                await conn.execute("""INSERT INTO inventory_items
                    (id,tenant_id,item_code,item_name,unit_code,quantity_scale,is_lot_tracked,requires_expiry,is_active,aggregate_version,created_at_utc,updated_at_utc)
                    VALUES ($1,$2,$3,'Synthetic scaled stock','ML',2,TRUE,TRUE,TRUE,1,$4,$4)""",
                    item,tenant,f"T36-{uuid4()}",now)
                for lot_id,code,expiry,qty in ((lot,"good",now.date()+timedelta(days=90),500),(expired,"old",now.date()-timedelta(days=2),300)):
                    await conn.execute("""INSERT INTO inventory_lots
                        (id,tenant_id,item_id,lot_code,is_lot_tracked,requires_expiry,expires_on,lot_status,received_at_utc,created_at_utc,updated_at_utc,aggregate_version)
                        VALUES ($1,$2,$3,$4,TRUE,TRUE,$5,'AVAILABLE',$6,$6,$6,1)""",
                        lot_id,tenant,item,code,expiry,now)
                    await conn.execute("""INSERT INTO stock_movements
                        (id,tenant_id,item_id,lot_id,movement_kind,quantity_delta,quantity_scale,reason_code,operator_user_id,actor_type,actor_id,correlation_id,occurred_at_utc,created_at_utc)
                        VALUES ($1,$2,$3,$4,'PURCHASE_RECEIPT',$5,2,'SYNTHETIC_SEED',$6,'STAFF_USER',$6,$7,$8,$8)""",
                        new_uuid7(),tenant,item,lot_id,qty,user,new_uuid7(),now)
        finally:
            await conn.close()
    asyncio.run(seed_stock())
    base="/api/v1/ops/inventory"
    def item_state():
        response=ops.client.get(base+"/items",headers=owner)
        assert response.status_code==200,response.text
        return next(row for row in response.json()["items"] if row["id"]==str(item))
    def lot_state():
        response=ops.client.get(base+"/lots",headers=owner,params={"item_id":str(item)})
        assert response.status_code==200,response.text
        return {row["id"]:row for row in response.json()["items"]}
    assert item_state()["quantity_on_hand_scaled"]=="500"
    assert lot_state()[str(expired)]["expired_by_date"] is True
    body={"item_id":str(item),"lot_id":str(lot),"quantity":125,"reason_code":"synthetic damage"}
    headers={**owner,"Idempotency-Key":str(uuid4())}
    write=ops.client.post(base+"/write-off",headers=headers,json=body)
    assert write.status_code==200,write.text
    replay=ops.client.post(base+"/write-off",headers=headers,json=body)
    assert replay.status_code==200,replay.text
    assert replay.json()["id"]==write.json()["id"] and replay.json()["replayed"] is True
    assert item_state()["quantity_on_hand_scaled"]=="375"
    wrong=ops.client.post(base+"/return",headers={**owner,"Idempotency-Key":str(uuid4())},json={**body,"original_movement_id":write.json()["id"],"disposition":"REUSABLE"})
    assert wrong.status_code==409,wrong.text
    assert wrong.json()["error"]=="inventory_origin_not_returnable"
    too_much=ops.client.post(base+"/write-off",headers={**owner,"Idempotency-Key":str(uuid4())},json={**body,"quantity":376})
    assert too_much.status_code==409,too_much.text
    assert item_state()["quantity_on_hand_scaled"]=="375"
    qbody={"item_id":str(item),"lot_id":str(lot),"reason_code":"synthetic inspection"}
    qheaders={**owner,"Idempotency-Key":str(uuid4())}
    quarantine=ops.client.post(base+"/quarantine",headers=qheaders,json=qbody)
    assert quarantine.status_code==200,quarantine.text
    qreplay=ops.client.post(base+"/quarantine",headers=qheaders,json=qbody)
    assert qreplay.status_code==200,qreplay.text
    assert qreplay.json()["id"]==quarantine.json()["id"]
    assert item_state()["quantity_on_hand_scaled"]=="0"
    assert lot_state()[str(lot)]["quantity_on_hand_scaled"]=="375"
    assert lot_state()[str(lot)]["lot_status"]=="QUARANTINE"
    assert ops.client.post(base+"/write-off",headers={**owner,"Idempotency-Key":str(uuid4())},json=body).status_code==409
    assert ops.client.get(base+"/items",headers=ops.unauthorized()).status_code==403
