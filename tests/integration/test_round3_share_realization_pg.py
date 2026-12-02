"""PostgreSQL 15 evidence for commission realization against actual clinic ledger operations."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import asyncpg
import pytest

from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration
FINANCE = "/api/v1/finance"
SHARES = FINANCE + "/practitioner-shares"


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


@pytest.fixture(scope="module")
def clinic(ops):
    owner = ops.owner()
    options = ops.client.get("/api/v1/ops/practitioner-mapping-options", headers=owner)
    assert options.status_code == 200, options.text
    resource = options.json()["resources"][0]["id"]
    staff = ops.client.post("/api/v1/staff", headers={**owner, "Idempotency-Key": str(uuid4())}, json={
        "first_name": "Synthetic", "last_name": "Round3", "staff_kind": "DOCTOR",
    })
    assert staff.status_code == 201, staff.text
    staff_id = staff.json()["staff_profile_id"]
    mapping = ops.client.post("/api/v1/ops/practitioner-mappings", headers=owner,
                              json={"staff_profile_id": staff_id, "resource_id": resource})
    assert mapping.status_code == 200, mapping.text
    shift = ops.client.post(FINANCE+"/shifts", headers={**owner, "Idempotency-Key": str(uuid4())},
                            json={"label": "Synthetic Round 3", "opening_cash_irr": 0})
    assert shift.status_code == 200, shift.text
    return resource, staff_id


@pytest.mark.parametrize(("kind", "value", "policy", "contract"), [
    ("PERCENT_BPS", 3000, "AFFECTS_SHARE", 2_400_000),
    ("PERCENT_BPS", 3000, "CLINIC_FUNDED", 3_000_000),
    ("FIXED_IRR", 3_000_000, "AFFECTS_SHARE", 2_400_000),
    ("FIXED_IRR", 3_000_000, "CLINIC_FUNDED", 3_000_000),
])
def test_prepayment_completion_installments_refunds_and_frozen_policy(ops, clinic, kind, value, policy, contract):
    resource, staff_id = clinic
    owner, client = ops.owner(), ops.client
    seed = ops.seed.base
    service = str(seed.service_no_req_id)
    rule_url = f"{SHARES}/staff/{staff_id}/rules"
    latest = client.get(rule_url, headers=owner).json()["items"]
    version = latest[0]["version"] if latest else 0
    rule = {"rule_kind": kind, "rule_value": value, "discount_policy": policy}
    rule_result = client.put(rule_url, headers=owner, json={**rule, "expected_version": version})
    assert rule_result.status_code == 200, rule_result.text
    rule_version = rule_result.json()["version"]
    start = datetime.now(timezone.utc)

    def post(path, body=None, *, key=None, version=None, expected=200):
        headers = {**owner, "Idempotency-Key": key or str(uuid4())}
        if version is not None:
            headers["If-Match"] = str(version)
        response = client.post(path, headers=headers, json=body)
        assert response.status_code == expected, response.text
        return response.json()

    slot = start + timedelta(days=3, hours=version)
    booking = post("/api/v1/appointments", {
        "beneficiary_patient_id": str(seed.patient_a_id), "service_id": service, "resource_ids": [resource],
        "start_at_utc": slot.isoformat(), "end_at_utc": (slot + timedelta(minutes=30)).isoformat(),
    })
    appointment_id = booking["appointment_id"]
    appointment = f"/api/v1/appointments/{appointment_id}"
    draft = post(FINANCE+"/invoices/draft", {
        "patient_id": str(seed.patient_a_id), "lines": [{
            "line_kind": "SERVICE", "description": "Synthetic performed service", "code": "COMM-ROUND3",
            "unit_price_irr": 10_000_000, "discount_amount": 2_000_000, "service_id": service,
            "appointment_id": appointment_id,
        }],
    })
    invoice = f"{FINANCE}/invoices/{draft['id']}"
    post(invoice+"/post", {"expected_version": 1})
    line = client.get(invoice, headers=owner).json()["lines"][0]["id"]

    def events():
        return ops.admin_query("""
            SELECT e.collected_irr,e.contractual_irr,e.cumulative_irr,e.delta_irr,r.version,r.discount_policy
            FROM revenue_share_realization_events e
            JOIN revenue_share_performed_terms t ON t.tenant_id=e.tenant_id AND t.id=e.terms_id
            JOIN practitioner_share_rule_versions r ON r.tenant_id=t.tenant_id AND r.id=t.rule_id
            WHERE e.invoice_line_id=$1 ORDER BY e.position
        """, UUID(line))

    def receive(amount, key=None):
        return post(FINANCE+"/receipts", {
            "invoice_id": draft["id"], "amount_irr": amount, "payment_method": "CASH",
            "allocations": [{"invoice_line_id": line, "amount_irr": amount}],
        }, key=key)

    before_service = receive(4_000_000)
    assert events() == []
    version_at_booking = client.get(appointment, headers=owner).json()["aggregate_version"]
    checked_in = post(appointment+"/check-in", version=version_at_booking)
    completion_key = str(uuid4())
    post(appointment+"/complete", version=checked_in["aggregate_version"], key=completion_key)
    post(appointment+"/complete", version=checked_in["aggregate_version"], key=completion_key)
    assert [row["cumulative_irr"] for row in events()] == [contract // 2]

    changed = client.put(rule_url, headers=owner, json={**rule, "rule_value": 1,
        "discount_policy": "AFFECTS_SHARE" if policy == "CLINIC_FUNDED" else "CLINIC_FUNDED",
        "expected_version": rule_version})
    assert changed.status_code == 200, changed.text
    key = str(uuid4())
    second = receive(4_000_000, key)
    assert receive(4_000_000, key)["replayed"] is True
    assert [row["cumulative_irr"] for row in events()] == [contract // 2, contract]

    detail = client.get(invoice, headers=owner).json()
    allocations = {a["receipt_id"]: a["id"] for a in detail["allocations"]}

    def refund(receipt, amount, key=None):
        post(FINANCE+"/refunds", {
            "invoice_id": draft["id"], "invoice_line_id": line, "original_receipt_id": receipt["id"],
            "original_allocation_id": allocations[receipt["id"]], "amount_irr": amount,
            "refund_method": "CASH", "reason_code": "SYNTHETIC",
        }, key=key)

    refund_key = str(uuid4())
    refund(second, 2_000_000, refund_key)
    refund(second, 2_000_000, refund_key)
    assert events()[-1]["cumulative_irr"] == contract * 3 // 4
    assert len(events()) == 3
    report = client.get(SHARES+"/recorded", headers=owner, params={
        "staff_id": staff_id, "start_at_utc": start.isoformat(),
        "end_at_utc": (start + timedelta(minutes=10)).isoformat(),
    })
    assert report.status_code == 200, report.text
    assert report.json()["range_net_irr"] == str(contract * 3 // 4)
    movements = client.get(SHARES+"/realizations", headers=owner, params={
        "staff_id":staff_id,"start_at_utc":start.isoformat(),
        "end_at_utc":(start+timedelta(minutes=10)).isoformat(),"limit":1,"export_all":"true",
    })
    assert movements.status_code==200,movements.text
    assert len(movements.json()["items"]) == 3 and not movements.json()["has_more"]
    latest = movements.json()["items"][0]
    assert latest["source_kind"]=="REVERSE"
    assert latest["rule_version"]==rule_version and latest["discount_policy"]==policy
    assert (latest["tariff_irr"],latest["discount_irr"],latest["collected_irr"])==("10000000","2000000","6000000")
    assert (latest["realized_irr"],latest["delta_irr"],latest["clinic_remainder_irr"])==(
        str(contract*3//4),str(-(contract//4)),str(6_000_000-contract*3//4),
    )
    refund(second, 2_000_000)
    refund(before_service, 4_000_000)
    rows = events()
    assert [row["cumulative_irr"] for row in rows] == [contract // 2, contract, contract * 3 // 4, contract // 2, 0]
    assert sum(row["delta_irr"] for row in rows) == 0
    assert {(row["contractual_irr"],row["version"],row["discount_policy"]) for row in rows} == {
        (contract, rule_version, policy)
    }


@pytest.mark.parametrize(("payable", "expected"), [(3,200),(0,409)])
def test_concurrent_allocations_round_cumulatively_and_zero_payable_rolls_back(ops,clinic,payable,expected):
    resource,staff=clinic
    owner,client=ops.owner(),ops.client
    seed=ops.seed.base
    rule_url=f"{SHARES}/staff/{staff}/rules"
    versions=client.get(rule_url,headers=owner).json()["items"]
    version=versions[0]["version"] if versions else 0
    rule=client.put(rule_url,headers=owner,json={
        "rule_kind":"FIXED_IRR","rule_value":1,"discount_policy":"CLINIC_FUNDED","expected_version":version,
    })
    assert rule.status_code==200,rule.text

    def post(path,body=None,*,version=None,code=200):
        headers={**owner,"Idempotency-Key":str(uuid4())}
        if version is not None:
            headers["If-Match"]=str(version)
        response=client.post(path,headers=headers,json=body)
        assert response.status_code==code,response.text
        return response.json()

    slot=datetime.now(timezone.utc)+timedelta(days=5,hours=payable)
    appointment=post("/api/v1/appointments",{
        "beneficiary_patient_id":str(seed.patient_a_id),"service_id":str(seed.service_no_req_id),
        "resource_ids":[resource],"start_at_utc":slot.isoformat(),"end_at_utc":(slot+timedelta(minutes=30)).isoformat(),
    })["appointment_id"]
    draft=post(FINANCE+"/invoices/draft",{
        "patient_id":str(seed.patient_a_id),"lines":[{
            "line_kind":"SERVICE","description":"Synthetic rounding","code":"ROUND-IRR",
            "unit_price_irr":3,"discount_amount":3-payable,"service_id":str(seed.service_no_req_id),
            "appointment_id":appointment,
        }],
    })["id"]
    invoice=f"{FINANCE}/invoices/{draft}"
    post(invoice+"/post",{"expected_version":1})
    route=f"/api/v1/appointments/{appointment}"
    original=client.get(route,headers=owner).json()
    checked=post(route+"/check-in",version=original["aggregate_version"])
    result=post(route+"/complete",version=checked["aggregate_version"],code=expected)
    if not payable:
        assert result["error"]=="share_financial_review_required"
        assert client.get(route,headers=owner).json()["status"]=="CHECKED_IN"
        assert not ops.admin_query(
            "SELECT id FROM service_records WHERE appointment_id=$1",UUID(appointment),
        )
        return
    line=client.get(invoice,headers=owner).json()["lines"][0]["id"]

    def receipt(_):
        return post(FINANCE+"/receipts",{
            "invoice_id":draft,"amount_irr":1,"payment_method":"CASH",
            "allocations":[{"invoice_line_id":line,"amount_irr":1}],
        })

    with ThreadPoolExecutor(max_workers=3) as pool:
        ids={result["id"] for result in pool.map(receipt,range(3))}
    assert len(ids)==3
    events=ops.admin_query("""
        SELECT collected_irr,cumulative_irr,delta_irr FROM revenue_share_realization_events
        WHERE invoice_line_id=$1 ORDER BY position
    """, UUID(line))
    assert [tuple(row) for row in events]==[(0,0,0),(1,0,0),(2,1,1),(3,1,0)]


@pytest.mark.parametrize("with_second", [True,False])
def test_combined_ceiling_and_separate_clinic_funding(ops,clinic,with_second):
    first_resource,first_staff=clinic
    owner,client=ops.owner(),ops.client
    seed=ops.seed.base

    def post(path,body=None,*,version=None,code=200):
        headers={**owner,"Idempotency-Key":str(uuid4())}
        if version is not None:
            headers["If-Match"]=str(version)
        result=client.post(path,headers=headers,json=body)
        assert result.status_code==code,result.text
        return result.json()

    def save_rule(staff_id,kind,value,policy):
        path=f"{SHARES}/staff/{staff_id}/rules"
        existing=client.get(path,headers=owner).json()["items"]
        response=client.put(path,headers=owner,json={"rule_kind":kind,"rule_value":value,
            "discount_policy":policy,"expected_version":existing[0]["version"] if existing else 0})
        assert response.status_code==200,response.text

    resources=[first_resource]
    if with_second:
        second_resource=uuid4()

        async def seed_resource():
            conn=await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
            try:
                await conn.execute("SET ROLE db_migrator")
                await conn.execute("""
                    INSERT INTO bookable_resources(id,tenant_id,resource_type,resource_name,is_active,created_at_utc)
                    VALUES ($1,$2,'PRACTITIONER','Synthetic share partner',true,now())
                """,second_resource,seed.tenant_a_id)
            finally:
                await conn.close()

        asyncio.run(seed_resource())
        second=post("/api/v1/staff",{"first_name":"Synthetic","last_name":"Share partner","staff_kind":"DOCTOR"},code=201)
        post("/api/v1/ops/practitioner-mappings",{"staff_profile_id":second["staff_profile_id"],
             "resource_id":str(second_resource)})
        save_rule(first_staff,"PERCENT_BPS",1000,"CLINIC_FUNDED")
        save_rule(second["staff_profile_id"],"FIXED_IRR",20,"AFFECTS_SHARE")
        resources.append(str(second_resource))
    else:
        save_rule(first_staff,"FIXED_IRR",90,"CLINIC_FUNDED")
    slot=datetime.now(timezone.utc)+timedelta(days=7,hours=int(with_second))
    appointment=post("/api/v1/appointments",{"beneficiary_patient_id":str(seed.patient_a_id),
        "service_id":str(seed.service_no_req_id),"resource_ids":resources,"start_at_utc":slot.isoformat(),
        "end_at_utc":(slot+timedelta(minutes=30)).isoformat()})["appointment_id"]
    route=f"/api/v1/appointments/{appointment}"
    checked=post(route+"/check-in",version=client.get(route,headers=owner).json()["aggregate_version"])
    post(route+"/complete",version=checked["aggregate_version"])
    invoice_id=post(FINANCE+"/invoices/draft",{"patient_id":str(seed.patient_a_id),"lines":[{
        "line_kind":"SERVICE","description":"Synthetic clinic funding","code":"FUND",
        "unit_price_irr":100,"discount_amount":20,"service_id":str(seed.service_no_req_id),
        "appointment_id":appointment,
    }]})["id"]
    path=f"{FINANCE}/invoices/{invoice_id}"
    post(path+"/post",{"expected_version":1})
    line=client.get(path,headers=owner).json()["lines"][0]["id"]
    post(FINANCE+"/receipts",{"invoice_id":invoice_id,"amount_irr":80,"payment_method":"CASH",
        "allocations":[{"invoice_line_id":line,"amount_irr":80}]})
    rows=ops.admin_query("""
        SELECT contractual_irr,collected_irr,cumulative_irr,clinic_funded_irr
        FROM revenue_share_realization_events WHERE invoice_line_id=$1 AND source_allocation_id IS NOT NULL
        ORDER BY contractual_irr
    """, UUID(line))
    assert [tuple(row) for row in rows] == ([(10,80,10,0),(16,80,16,0)] if with_second else [(90,80,90,10)])
