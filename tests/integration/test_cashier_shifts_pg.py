"""PG15 evidence for shift reconciliation through the HTTP and ledger paths."""

from datetime import datetime, timezone
from uuid import uuid4

import asyncio
import asyncpg

import pytest

from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration
FINANCE = "/api/v1/finance"


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_open_receipt_refund_close_and_retry(ops):
    owner = ops.owner()
    client = ops.client
    shifts = FINANCE + "/shifts"

    def post(path, body, key=None):
        return client.post(path, headers={**owner, "Idempotency-Key": key or str(uuid4())}, json=body)

    assert client.get(shifts, headers=ops.unauthorized()).status_code == 403
    initial = client.get(shifts, headers=owner)
    assert initial.status_code == 200, initial.text
    assert initial.json()["can_open_unassigned"]
    opened = {"label": "Synthetic reconciliation", "opening_cash_irr": 1000}
    key = str(uuid4())
    shift = post(shifts, opened, key)
    assert shift.status_code == 200, shift.text
    shift_id = shift.json()["id"]
    replay = post(shifts, opened, key)
    assert replay.status_code == 200, replay.text
    assert replay.json() == {"id": shift_id, "replayed": True}
    assert post(shifts, opened).json()["error"] == "cashier_shift_already_open"

    seed = ops.seed.base
    draft = post(FINANCE + "/invoices/draft", {
        "patient_id": str(seed.patient_a_id),
        "lines": [{
            "line_kind": "SERVICE", "description": "Synthetic shift service", "code": "SHIFT",
            "unit_price_irr": 2000, "service_id": str(seed.service_a_id),
            "charge_without_service_reason": "Isolated cashier test",
        }],
    })
    assert draft.status_code == 200, draft.text
    invoice_id = draft.json()["id"]
    invoice = FINANCE + "/invoices/" + invoice_id
    posted = post(invoice + "/post", {"expected_version": 1})
    assert posted.status_code == 200, posted.text
    detail = client.get(invoice, headers=owner)
    assert detail.status_code == 200, detail.text
    line_id = detail.json()["lines"][0]["id"]
    receipt_body = {
        "invoice_id": invoice_id, "payment_method": "CASH", "amount_irr": 1000,
        "allocations": [{"invoice_line_id": line_id, "amount_irr": 1000}],
    }
    receipt = post(FINANCE + "/receipts", receipt_body)
    assert receipt.status_code == 200, receipt.text
    detail = client.get(invoice, headers=owner).json()
    allocation = detail["allocations"][0]
    refund = post(FINANCE + "/refunds", {
        "invoice_id": invoice_id, "invoice_line_id": line_id,
        "original_receipt_id": allocation["receipt_id"], "original_allocation_id": allocation["id"],
        "amount_irr": 300, "refund_method": "CASH", "reason_code": "SYNTHETIC",
    })
    assert refund.status_code == 200, refund.text

    async def seed_terminal():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("""
                INSERT INTO clinic_payment_instruments
                    (id,tenant_id,instrument_kind,instrument_label,external_reference,is_active,created_at_utc)
                VALUES ($1,$2,'POS_TERMINAL','Synthetic POS','synthetic-shift-test',TRUE,$3)
            """, uuid4(), seed.tenant_a_id, datetime.now(timezone.utc))
        finally:
            await conn.close()

    asyncio.run(seed_terminal())
    pos_receipt = post(FINANCE + "/receipts", {
        **receipt_body, "payment_method": "POS", "amount_irr": 200,
        "allocations": [{"invoice_line_id": line_id, "amount_irr": 200}],
    })
    assert pos_receipt.status_code == 200, pos_receipt.text

    close_path = f"{shifts}/{shift_id}/close"
    key = str(uuid4())
    close = post(close_path, {"counted_cash_irr": 1600}, key)
    assert close.status_code == 200, close.text
    assert close.json() == {
        "id": shift_id, "expected_cash_irr": "1700", "counted_cash_irr": "1600",
        "variance_irr": "-100", "replayed": False,
    }
    assert post(close_path, {"counted_cash_irr": 1600}, key).json()["replayed"] is True
    assert post(close_path, {"counted_cash_irr": 1500}).json()["error"] == "cashier_shift_already_closed"
    assert post(FINANCE + "/receipts", receipt_body).json()["error"] == "cashier_shift_required"
    final = client.get(shifts, headers=owner).json()["items"][0]
    assert final["id"] == shift_id and final["closed_at_utc"] and final["variance_irr"] == "-100"
    pos = client.get(f"{shifts}/{shift_id}/pos", headers=owner)
    assert pos.status_code == 200, pos.text
    assert len(pos.json()["items"]) == 1
    assert pos.json()["items"][0]["received_irr"] == "200"
    assert pos.json()["items"][0]["refunded_irr"] == "0"


def test_finance_performance_matches_posted_ledger(ops):
    from datetime import timedelta

    owner = ops.owner()
    seed = ops.seed.base
    item_id = uuid4()
    start = datetime.now(timezone.utc)
    async def seed_billable_item():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("SELECT set_config('app.current_tenant_id', $1, false)", str(seed.tenant_a_id))
            await conn.execute("""
                INSERT INTO billable_items (id,tenant_id,item_code,item_name,unit_code,quantity_scale,
                    default_price_irr,aggregate_version,created_at_utc,updated_at_utc)
                VALUES ($1,$2,'REPORT-ITEM','Synthetic billable item','EA',0,300,1,$3,$3)
            """, item_id, seed.tenant_a_id, start)
        finally:
            await conn.close()

    asyncio.run(seed_billable_item())
    draft = ops.client.post(FINANCE + "/invoices/draft", headers={**owner, "Idempotency-Key": str(uuid4())}, json={
        "patient_id": str(seed.patient_a_id), "lines": [{"line_kind": "SERVICE", "description": "Performance evidence",
            "code": "PERF", "unit_price_irr": 4700, "discount_amount": 200, "service_id": str(seed.service_a_id),
            "charge_without_service_reason": "Synthetic evidence"},
            {"line_kind": "ITEM", "description": "Standalone charge", "code": "REPORT-ITEM",
             "unit_price_irr": 300, "billable_item_id": str(item_id)}]})
    assert draft.status_code == 200, draft.text
    posted = ops.client.post(FINANCE + "/invoices/" + draft.json()["id"] + "/post",
                             headers=owner, json={"expected_version": 1})
    assert posted.status_code == 200, posted.text
    params = {"start_at_utc": start.isoformat(), "end_at_utc": (datetime.now(timezone.utc)+timedelta(seconds=1)).isoformat()}
    for dimension in ("department", "service", "practitioner"):
        report = ops.client.get(FINANCE + "/performance", headers=owner, params={**params, "dimension": dimension})
        assert report.status_code == 200, report.text
        rows = report.json()["items"]
        assert sum(int(row["gross_irr"]) for row in rows) == 5000
        assert sum(int(row["discount_irr"]) for row in rows) == 200
        assert sum(int(row["outstanding_irr"]) for row in rows) == 4800
        if dimension == "service":
            assert next(row for row in rows if row["group_id"] is None)["gross_irr"] == "300"
    assert ops.client.get(FINANCE + "/performance", headers=ops.unauthorized(), params=params).status_code == 403


def test_performance_keeps_departments_separate(ops):
    from datetime import timedelta

    owner = ops.owner()
    client = ops.client
    start = datetime.now(timezone.utc)
    seed = ops.seed.base
    ids = []
    for amount in (1200, 3400):
        department = client.post("/api/v1/ops/departments", headers=owner,
            json={"department_name": f"Report department {amount}", "department_code": f"RPT-{uuid4().hex[:8]}"})
        assert department.status_code == 200, department.text
        dept = department.json()["id"]
        ids.append(dept)
        draft = client.post(FINANCE + "/invoices/draft", headers={**owner,"Idempotency-Key":str(uuid4())},json={
            "patient_id":str(seed.patient_a_id),"department_id":dept,
            "lines":[{"line_kind":"SERVICE","description":"Department report","code":"VD",
                "unit_price_irr":amount,"service_id":str(seed.service_a_id),
                "charge_without_service_reason":"Synthetic financial evidence"}]})
        assert draft.status_code == 200, draft.text
        result = client.post(f"{FINANCE}/invoices/{draft.json()['id']}/post",headers=owner,json={"expected_version":1})
        assert result.status_code == 200, result.text
    report = client.get(FINANCE+"/performance",headers=owner,params={
        "start_at_utc":start.isoformat(),"end_at_utc":(datetime.now(timezone.utc)+timedelta(seconds=1)).isoformat()})
    assert report.status_code == 200, report.text
    assert {row["group_id"]:row["outstanding_irr"] for row in report.json()["items"]} == dict(zip(ids,("1200","3400")))

    async def restrict_manager_to_first_department():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("SELECT set_config('app.current_tenant_id', $1, false)", str(seed.tenant_a_id))
            grant = await conn.fetchval("""
                SELECT id FROM role_permission_assignments WHERE tenant_id=$1 AND role_id=$2
                    AND permission_code='BETA02_FINANCE_SUMMARY'
            """, seed.tenant_a_id, ops.seed.role_manager_id)
            await conn.execute("DELETE FROM role_permission_scopes WHERE tenant_id=$1 AND role_permission_assignment_id=$2",
                               seed.tenant_a_id, grant)
            await conn.execute("""
                INSERT INTO role_permission_scopes (id,tenant_id,role_permission_assignment_id,scope_mode,
                    department_id,created_by_user_id,created_at_utc)
                VALUES ($1,$2,$3,'FILTER',$4,$5,now())
            """, uuid4(), seed.tenant_a_id, grant, ids[0], ops.seed.owner_account_id)
        finally:
            await conn.close()

    asyncio.run(restrict_manager_to_first_department())
    manager = ops.manager()
    period = {"start_at_utc":start.isoformat(),"end_at_utc":(datetime.now(timezone.utc)+timedelta(seconds=1)).isoformat()}
    dashboard = client.get("/api/v1/dashboard/summary",headers=manager,params=period)
    assert dashboard.status_code == 200, dashboard.text
    finance = dashboard.json()["finance"]
    assert finance["department_scoped"] is True and finance["posted_invoices"] == 1 and finance["outstanding_irr"] == "1200"
    assert client.get(FINANCE+"/performance",headers=manager,params=period).status_code == 403
