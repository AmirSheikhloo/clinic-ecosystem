"""PostgreSQL 15 evidence for commission realization against actual clinic ledger operations."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import asyncpg
import pytest

from clinic_ecosystem.domain.access import permissions as perm
from tests.integration.beta02_seed import TARGET_PASSWORD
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
    completion_key = str(uuid4())
    post(appointment+"/complete", version=version_at_booking, key=completion_key)
    post(appointment+"/complete", version=version_at_booking, key=completion_key)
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
    if (kind, policy) == ("PERCENT_BPS", "AFFECTS_SHARE"):
        assert_share_note_replay_permissions(ops, owner, invoice, latest["id"])
    refund(second, 2_000_000)
    refund(before_service, 4_000_000)
    rows = events()
    assert [row["cumulative_irr"] for row in rows] == [contract // 2, contract, contract * 3 // 4, contract // 2, 0]
    assert sum(row["delta_irr"] for row in rows) == 0
    assert {(row["contractual_irr"],row["version"],row["discount_policy"]) for row in rows} == {
        (contract, rule_version, policy)
    }


def assert_share_note_replay_permissions(ops, owner, invoice, source):
    def request(method, path, body=None, *, headers=None, key=None, status=200):
        reply = ops.client.request(method, path, json=body,
                                   headers={**(headers or owner), "Idempotency-Key": key or str(uuid4())})
        assert reply.status_code == status, reply.text
        return reply.json()

    roles = []
    for code, permissions in (("NOTES", [perm.FINANCE_INVOICE_VIEW, perm.FINANCE_ADJUSTMENT]),
                              ("REPORT", [perm.PRACTITIONER_SHARE_REPORT])):
        role = request("POST", "/api/v1/access/roles", {"role_code": f"H06_SHARE_{code}",
                       "role_name": f"Synthetic share {code}", "permissions": permissions}, status=201)["role_id"]
        roles.append(role)
        scope_path = f"/api/v1/access/roles/{role}/permission-scopes"
        for grant in request("GET", scope_path)["permissions"]:
            request("PUT", f"{scope_path}/{grant['code']}", {"expected_revision": grant["revision"],
                    "scopes": [{"scope_mode": "ALL"}]})

    assignment = f"/api/v1/access/accounts/{ops.seed.target_account_id}/roles"
    request("PUT", assignment, {"role_ids": roles})
    session = ops.login(ops.seed.target_login, TARGET_PASSWORD)
    notes = invoice + "/operational-notes"
    body = {"source_kind": "SHARE", "source_id": source, "body": "Synthetic share review"}
    add_key, retract_key = str(uuid4()), str(uuid4())
    added = request("POST", notes, body, headers=session, key=add_key)
    retract, reason = f"{notes}/{added['id']}/retract", {"reason": "Synthetic share note retraction"}
    retracted = request("POST", retract, reason, headers=session, key=retract_key)
    request("PUT", assignment, {"role_ids": roles[:1]})
    request("GET", invoice, headers=session)
    assert request("GET", notes, headers=session)["items"] == []
    request("POST", notes, body, headers=session, key=add_key, status=403)
    request("POST", retract, reason, headers=session, key=retract_key, status=404)
    request("PUT", assignment, {"role_ids": roles})
    assert request("POST", notes, body, headers=session, key=add_key) == {**added, "replayed": True}
    assert request("POST", retract, reason, headers=session, key=retract_key) == {**retracted, "replayed": True}


def test_existing_patient_credit_realizes_only_once_and_is_not_new_cash(ops, clinic):
    resource, staff = clinic
    owner, client, seed = ops.owner(), ops.client, ops.seed.base
    service = str(seed.service_no_req_id)
    rules = f"{SHARES}/staff/{staff}/rules"
    previous = client.get(rules, headers=owner).json()["items"]
    replacement = client.put(rules, headers=owner, json={
        "rule_kind":"PERCENT_BPS","rule_value":2500,
        "expected_version":previous[0]["version"] if previous else 0,
    })
    assert replacement.status_code == 200, replacement.text
    start = datetime.now(timezone.utc)

    def post(path, body=None, *, key=None, version=None):
        headers = {**owner,"Idempotency-Key":key or str(uuid4())}
        if version is not None:
            headers["If-Match"] = str(version)
        result = client.post(path,headers=headers,json=body)
        assert result.status_code == 200, result.text
        return result.json()

    def book(days):
        slot = start+timedelta(days=days)
        return post("/api/v1/appointments",{
            "beneficiary_patient_id":str(seed.patient_a_id),"service_id":service,"resource_ids":[resource],
            "start_at_utc":slot.isoformat(),"end_at_utc":(slot+timedelta(minutes=30)).isoformat(),
        })["appointment_id"]

    first_appointment = book(12)
    deposit = post(FINANCE+"/desk-checkout",{
        "patient_id":str(seed.patient_a_id),"payment_method":"CASH","payment_amount_irr":15_000,
        "accept_unapplied_credit":True,"lines":[{"appointment_id":first_appointment,"service_id":service}],
    })
    assert deposit["unapplied_credit_irr"] == 10_000
    receipt = deposit["receipt_id"]
    volume = "SELECT count(*) AS count FROM payment_receipts WHERE tenant_id=$1"
    cash_count = ops.admin_query(volume,seed.tenant_a_id)[0]["count"]

    def charge(days):
        appointment_id = book(days)
        draft = post(FINANCE+"/invoices/draft",{
            "patient_id":str(seed.patient_a_id),"lines":[{
                "line_kind":"SERVICE","description":"Synthetic credit target","code":"CREDIT",
                "unit_price_irr":8_000,"service_id":service,"appointment_id":appointment_id,
            }],
        })
        invoice = f"{FINANCE}/invoices/{draft['id']}"
        post(invoice+"/post",{"expected_version":1})
        line = client.get(invoice,headers=owner).json()["lines"][0]["id"]
        return invoice,line,appointment_id

    invoice,line,appointment_id = charge(13)
    other_invoice,other_line,_ = charge(14)
    route = invoice+"/credit"
    assert client.get(route,headers=ops.unauthorized()).status_code == 403
    sources = client.get(route,headers=owner)
    assert sources.status_code == 200,sources.text
    assert [row["available_irr"] for row in sources.json()["items"] if row["id"]==receipt] == ["10000"]
    payload = {"receipt_id":receipt,"invoice_line_id":line,"amount_irr":4_000}
    key = str(uuid4())
    credited = post(route,payload,key=key)
    assert post(route,payload,key=key) == {**credited,"replayed":True}
    events = """SELECT source_allocation_id,cumulative_irr FROM revenue_share_realization_events
                WHERE invoice_line_id=$1 ORDER BY position"""
    assert ops.admin_query(events,UUID(line)) == []
    appointment = f"/api/v1/appointments/{appointment_id}"
    version = client.get(appointment,headers=owner).json()["aggregate_version"]
    post(appointment+"/complete",version=version)
    assert [row["cumulative_irr"] for row in ops.admin_query(events,UUID(line))] == [1_000]

    def apply(path, target):
        return client.post(path+"/credit",headers={**owner,"Idempotency-Key":str(uuid4())},
                           json={"receipt_id":receipt,"invoice_line_id":target,"amount_irr":4_000})

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [pool.submit(apply,path,target) for path,target in ((invoice,line),(other_invoice,other_line))]
        statuses = sorted(result.result().status_code for result in results)
    assert statuses == [200,409]
    assert ops.admin_query(volume,seed.tenant_a_id)[0]["count"] == cash_count
    assert [row["available_irr"] for row in client.get(route,headers=owner).json()["items"]
            if row["id"]==receipt] == ["2000"]
    assert client.get(invoice,headers=owner).json()["allocations"][0]["is_patient_credit"]


@pytest.mark.parametrize(("gross", "payable", "kind", "value", "policy", "expected", "slot_hour"), [
    (3,3,"FIXED_IRR",1,"CLINIC_FUNDED",200,3),
    (3,0,"FIXED_IRR",1,"CLINIC_FUNDED",200,0),
    (3,0,"FIXED_IRR",1,"AFFECTS_SHARE",200,1),
    (3,0,"PERCENT_BPS",3000,"AFFECTS_SHARE",200,2),
    (0,0,"FIXED_IRR",0,"AFFECTS_SHARE",200,4),
])
def test_concurrent_allocations_and_zero_payable_basis(ops,clinic,gross,payable,kind,value,policy,expected,slot_hour):
    resource,staff=clinic
    owner,client=ops.owner(),ops.client
    seed=ops.seed.base
    rule_url=f"{SHARES}/staff/{staff}/rules"
    versions=client.get(rule_url,headers=owner).json()["items"]
    version=versions[0]["version"] if versions else 0
    rule=client.put(rule_url,headers=owner,json={
        "rule_kind":kind,"rule_value":value,"discount_policy":policy,"expected_version":version,
    })
    assert rule.status_code==200,rule.text

    def post(path,body=None,*,version=None,code=200):
        headers={**owner,"Idempotency-Key":str(uuid4())}
        if version is not None:
            headers["If-Match"]=str(version)
        response=client.post(path,headers=headers,json=body)
        assert response.status_code==code,response.text
        return response.json()

    slot=datetime.now(timezone.utc)+timedelta(days=5,hours=slot_hour)
    appointment=post("/api/v1/appointments",{
        "beneficiary_patient_id":str(seed.patient_a_id),"service_id":str(seed.service_no_req_id),
        "resource_ids":[resource],"start_at_utc":slot.isoformat(),"end_at_utc":(slot+timedelta(minutes=30)).isoformat(),
    })["appointment_id"]
    draft=post(FINANCE+"/invoices/draft",{
        "patient_id":str(seed.patient_a_id),"lines":[{
            "line_kind":"SERVICE","description":"Synthetic rounding","code":"ROUND-IRR",
            "unit_price_irr":gross,"discount_amount":gross-payable,"service_id":str(seed.service_no_req_id),
            "appointment_id":appointment,
        }],
    })["id"]
    invoice=f"{FINANCE}/invoices/{draft}"
    post(invoice+"/post",{"expected_version":1})
    route=f"/api/v1/appointments/{appointment}"
    original=client.get(route,headers=owner).json()
    result=post(route+"/complete",version=original["aggregate_version"],code=expected)
    if expected == 409:
        assert result["error"]=="share_financial_review_required"
        assert client.get(route,headers=owner).json()["status"]=="CONFIRMED"
        assert not ops.admin_query(
            "SELECT id FROM service_records WHERE appointment_id=$1",UUID(appointment),
        )
        return
    line=client.get(invoice,headers=owner).json()["lines"][0]["id"]
    if not payable:
        assert client.get(route,headers=owner).json()["status"] == "COMPLETED"
        assert len(ops.admin_query("SELECT id FROM service_records WHERE appointment_id=$1",UUID(appointment))) == 1
        amounts = ops.admin_query("""
            SELECT contractual_irr,cumulative_irr,clinic_funded_irr FROM revenue_share_realization_events
            WHERE invoice_line_id=$1
        """,UUID(line))
        expected_funding = 1 if policy == "CLINIC_FUNDED" else 0
        assert [tuple(row) for row in amounts] == ([(expected_funding,)*3] if value else [])
        return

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


def test_clinic_funding_uses_later_period_and_reverses_without_moving_patient_money(ops, clinic):
    resource, staff = clinic
    client, owner, seed = ops.client, ops.owner(), ops.seed.base
    rules = f"{SHARES}/staff/{staff}/rules"
    versions = client.get(rules, headers=owner).json()["items"]
    new_rule = client.put(rules, headers=owner, json={
        "rule_kind": "PERCENT_BPS", "rule_value": 1000, "discount_policy": "CLINIC_FUNDED",
        "expected_version": versions[0]["version"] if versions else 0,
    })
    assert new_rule.status_code == 200, new_rule.text

    def post(path, json=None, **headers):
        return client.post(path, json=json, headers={**owner, "Idempotency-Key": str(uuid4()), **headers})

    date = datetime.now(timezone.utc) + timedelta(days=22)
    booked = post("/api/v1/appointments", {
        "beneficiary_patient_id": str(seed.patient_a_id), "service_id": str(seed.service_no_req_id),
        "resource_ids": [resource], "start_at_utc": date.isoformat(),
        "end_at_utc": (date + timedelta(minutes=30)).isoformat(),
    })
    assert booked.status_code == 200, booked.text
    appointment = booked.json()["appointment_id"]
    route = f"/api/v1/appointments/{appointment}"
    status = client.get(route, headers=owner).json()
    completed = post(route + "/complete", **{"If-Match": str(status["aggregate_version"])})
    assert completed.status_code == 200, completed.text
    assert not ops.admin_query("""
        SELECT e.id FROM revenue_share_realization_events e JOIN revenue_share_performed_terms t ON t.id=e.terms_id
        JOIN service_records p ON p.id=t.service_record_id WHERE p.appointment_id=$1
    """, UUID(appointment))

    draft = post(FINANCE + "/invoices/draft", {
        "patient_id": str(seed.patient_a_id), "lines": [{
            "line_kind": "SERVICE", "description": "Synthetic fully discounted service", "code": "FUNDED",
            "unit_price_irr": 10_000_000, "discount_amount": 10_000_000,
            "service_id": str(seed.service_no_req_id), "appointment_id": appointment,
        }],
    })
    assert draft.status_code == 200, draft.text
    invoice_id = draft.json()["id"]
    invoice = f"{FINANCE}/invoices/{invoice_id}"
    receipt_count = ops.admin_query("SELECT count(*) FROM payment_receipts WHERE tenant_id=$1", seed.tenant_a_id)
    posted = post(invoice + "/post", {"expected_version": 1})
    assert posted.status_code == 200, posted.text
    response = client.get(invoice + "/share-funding", headers=owner)
    assert response.status_code == 200, response.text
    origin, = response.json()["items"]
    assert origin["contractual_irr"] == origin["remaining_irr"] == "1000000"
    performed = datetime.fromisoformat(origin["performed_at_utc"])
    recognized = datetime.fromisoformat(origin["occurred_at_utc"])
    assert performed < recognized
    report_range = {"staff_id": staff, "start_at_utc": performed.isoformat(), "end_at_utc": recognized.isoformat()}
    assert client.get(SHARES+"/realizations", params=report_range, headers=owner).json()["items"] == []
    cohort = client.get(SHARES+"/realizations", params={**report_range, "date_basis": "performance"}, headers=owner)
    assert [event["source_kind"] for event in cohort.json()["items"]] == ["CLINIC_ORIGIN"]

    payload = {"origin_id": origin["id"], "amount_irr": 200_000, "expected_remaining_irr": 1_000_000,
               "evidence_reference": "SYNTHETIC-REV-01", "reason": "Verified funding correction"}
    reversal_path = invoice + "/share-funding/reversals"
    assert client.post(reversal_path, json=payload, headers={
        **ops.unauthorized(), "Idempotency-Key": str(uuid4()),
    }).status_code == 403
    assert post(reversal_path, {**payload, "evidence_reference": "   "}).status_code == 400
    with ThreadPoolExecutor(max_workers=2) as pool:
        both = list(pool.map(lambda _: post(reversal_path, payload), range(2)))
    assert sorted(result.status_code for result in both) == [200, 409]
    assert post(reversal_path, {**payload, "expected_remaining_irr": 800_000}).status_code == 409
    final_payload = {**payload, "expected_remaining_irr": 800_000, "amount_irr": 800_000,
                     "evidence_reference": "SYNTHETIC-REV-02"}
    key = str(uuid4())
    final = post(reversal_path, final_payload, **{"Idempotency-Key": key})
    assert final.status_code == 200, final.text
    assert final.json()["remaining_irr"] == "0"
    assert post(reversal_path, final_payload, **{"Idempotency-Key": key}).json()["replayed"] is True
    report_range = {**report_range, "end_at_utc": (recognized + timedelta(minutes=1)).isoformat()}
    events = client.get(SHARES+"/realizations", params=report_range, headers=owner).json()["items"]
    assert [event["delta_irr"] for event in reversed(events)] == ["1000000", "-200000", "-800000"]
    assert all(event["patient_funded_irr"] == "0" for event in events)
    assert all(event["reverses_event_id"] == origin["id"] for event in events[:2])
    assert ops.admin_query("SELECT count(*) FROM payment_receipts WHERE tenant_id=$1", seed.tenant_a_id) == receipt_count
    assert client.get(invoice, headers=owner).json()["allocations"] == []


@pytest.mark.parametrize(("kind","value","default","selected","funding","days"), [
    ("PERCENT_BPS",1000,"CLINIC_FUNDED","AFFECTS_SHARE",0,25),
    ("FIXED_IRR",700_000,"AFFECTS_SHARE","CLINIC_FUNDED",700_000,26),
])
def test_discount_election_is_frozen_for_one_beneficiary(ops,clinic,kind,value,default,selected,funding,days):
    resource, staff = clinic
    client, owner, seed = ops.client, ops.owner(), ops.seed.base
    rules = f"{SHARES}/staff/{staff}/rules"
    versions = client.get(rules, headers=owner).json()["items"]
    rule = client.put(rules,headers=owner,json={"rule_kind":kind,"rule_value":value,"discount_policy":default,
        "expected_version":versions[0]["version"] if versions else 0})
    assert rule.status_code==200,rule.text

    def post(path,json=None,**headers):
        return client.post(path,json=json,headers={**owner,"Idempotency-Key":str(uuid4()),**headers})

    date = datetime.now(timezone.utc)+timedelta(days=days)
    booked = post("/api/v1/appointments",{
        "beneficiary_patient_id":str(seed.patient_a_id),"service_id":str(seed.service_no_req_id),"resource_ids":[resource],
        "start_at_utc":date.isoformat(),"end_at_utc":(date+timedelta(minutes=30)).isoformat(),
    })
    assert booked.status_code==200,booked.text
    appointment=booked.json()["appointment_id"]
    draft=post(FINANCE+"/invoices/draft",{"patient_id":str(seed.patient_a_id),"lines":[{
        "line_kind":"SERVICE","description":"Synthetic discount election","code":"SYN-SCOPE-DISCOUNT",
        "unit_price_irr":10_000_000,"service_id":str(seed.service_no_req_id),"appointment_id":appointment,
    }]})
    assert draft.status_code==200,draft.text
    invoice_id=draft.json()["id"]
    invoice=f"{FINANCE}/invoices/{invoice_id}"
    line = client.get(invoice,headers=owner).json()["lines"][0]["id"]
    preview=client.get(FINANCE+"/discounts/share-terms",headers=owner,params={"invoice_id":invoice_id,"invoice_line_id":line})
    assert preview.status_code==200, preview.text
    option, = preview.json()["items"]
    assert option["staff_profile_id"]==staff and option["default_policy"]==default
    policy={"staff_profile_id":staff,"rule_id":option["rule_id"],"policy":selected,
            "expected_invoice_version":preview.json()["invoice_version"],"reason":"Verified synthetic election"}
    payload={"invoice_id":invoice_id,"invoice_line_id":line,"discount_scope":"LINE","calculation_kind":"FIXED_IRR",
             "requested_value":10_000_000,"reason_code":"SYNTHETIC","share_policy":policy}
    discount=FINANCE+"/discounts"
    denied=client.post(discount,headers={**ops.unauthorized(),"Idempotency-Key":str(uuid4())},json=payload)
    assert denied.status_code==403
    if selected=="AFFECTS_SHARE":
        rejected=post(discount,payload)
        assert rejected.status_code==400 and rejected.json()["error"]=="share_policy_evidence_required"
        policy["authorization_reference"]="DEMO-DISCOUNT-REQUEST"
    key=str(uuid4())
    changed=post(discount,payload,**{"Idempotency-Key":key})
    assert changed.status_code==200,changed.text
    assert post(discount,payload,**{"Idempotency-Key":key}).json()["replayed"]
    assert post(discount,payload).status_code==409
    new_rule=client.put(rules,headers=owner,json={"rule_kind":kind,"rule_value":1,"discount_policy":default,
                         "expected_version":rule.json()["version"]})
    assert new_rule.status_code==200,new_rule.text
    route=f"/api/v1/appointments/{appointment}"
    booked_version=client.get(route,headers=owner).json()["aggregate_version"]
    completed=post(route+"/complete",**{"If-Match":str(booked_version)})
    assert completed.status_code==200,completed.text
    stale_election=post(discount,{**payload,"share_policy":{**policy,"expected_invoice_version":2}})
    assert stale_election.status_code==409 and stale_election.json()["error"]=="share_policy_stale"
    posted=post(invoice+"/post",{"expected_version":2})
    assert posted.status_code==200,posted.text
    row,=ops.admin_query("""
        SELECT e.event_kind,e.clinic_funded_irr,p.selected_policy,p.default_policy,
          p.authorization_reference,r.rule_value FROM revenue_share_realization_events e
        JOIN revenue_share_performed_terms t ON t.tenant_id=e.tenant_id AND t.id=e.terms_id
        JOIN invoice_line_share_policies p ON p.tenant_id=t.tenant_id AND p.id=t.policy_override_id
        JOIN practitioner_share_rule_versions r ON r.tenant_id=t.tenant_id AND r.id=t.rule_id
        WHERE e.tenant_id=$1 AND e.invoice_line_id=$2
    """,seed.tenant_a_id,UUID(line))
    assert tuple(row)==("CLINIC_ORIGIN" if funding else "ORDINARY",funding,selected,default,
                        policy.get("authorization_reference"),value)
    assert client.get(invoice,headers=owner).json()["allocations"]==[]


def test_shared_allocator_is_exact_and_individually_monotone_in_postgresql(ops):
    result=ops.admin_query("""
      WITH inputs AS (
        SELECT ARRAY[a::bigint,b::bigint,c::bigint] AS targets,a+b+c AS total
        FROM generate_series(0,6) a,generate_series(0,6) b,generate_series(0,6) c
      ), pools AS (
        SELECT targets,total,r,ops_allocate_frozen_pool(r::bigint,targets) AS distribution
        FROM inputs CROSS JOIN LATERAL generate_series(0,total) r
      ), compared AS (
        SELECT *,lag(distribution) OVER (PARTITION BY targets ORDER BY r) AS previous FROM pools
      )
      SELECT count(*) AS cases,count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM unnest(distribution) WITH ORDINALITY AS values(amount,ordinal)
        WHERE amount>targets[ordinal] OR amount<0 OR (previous IS NOT NULL AND amount<previous[ordinal])
      ) OR (SELECT sum(x) FROM unnest(distribution) x)<>r
        OR (r=total AND distribution<>targets)) AS violations,
        ops_freeze_weighted_pool(100000,ARRAY[1,1,1]::bigint[]) AS residual
      FROM compared
    """)[0]
    assert tuple(result)==(3430,0,[33334,33333,33333])


@pytest.mark.parametrize("free", [True,False])
def test_shared_service_posts_frozen_terms_and_exact_monotone_collections(ops,clinic,free):
    first_resource,first_staff=clinic
    seed=ops.seed.base
    client,owner=ops.client,ops.owner()

    def post(path,body=None,*,expected=200,headers=None):
        response=client.post(path,json=body,headers={**owner,"Idempotency-Key":str(uuid4()),**(headers or {})})
        assert response.status_code==expected,response.text
        return response.json()

    async def resources_for(group):
        conn=await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.executemany("""
              INSERT INTO bookable_resources(id,tenant_id,resource_type,resource_name,is_active,created_at_utc)
              VALUES ($1,$2,'PRACTITIONER','Synthetic explicit shared service',true,now())
            """,[(resource,seed.tenant_a_id) for resource in group])
        finally:
            await conn.close()

    weights,values = ([60,40],[3000,4000]) if free else ([5,3,1],[5,3,1])
    extra=[uuid4() for _ in range(len(weights)-1)]
    asyncio.run(resources_for(extra))
    recipients=[first_staff]
    for resource in extra:
        staff=post("/api/v1/staff",{"first_name":"Synthetic","last_name":"Shared plan","staff_kind":"DOCTOR"},
                   expected=201)["staff_profile_id"]
        post("/api/v1/ops/practitioner-mappings",{"staff_profile_id":staff,"resource_id":str(resource)})
        recipients.append(staff)
    for staff,value in zip(recipients,values,strict=True):
        endpoint=f"{SHARES}/staff/{staff}/rules"
        old=client.get(endpoint,headers=owner).json()["items"]
        response=client.put(endpoint,headers=owner,json={"rule_kind":"PERCENT_BPS" if free else "FIXED_IRR",
            "rule_value":value,"discount_policy":"CLINIC_FUNDED","expected_version":old[0]["version"] if old else 0})
        assert response.status_code==200,response.text
    at=datetime.now(timezone.utc)+timedelta(days=30 if free else 31)
    appointment=post("/api/v1/appointments",{"beneficiary_patient_id":str(seed.patient_a_id),
        "service_id":str(seed.service_no_req_id),"resource_ids":[str(first_resource),*map(str,extra)],
        "start_at_utc":at.isoformat(),"end_at_utc":(at+timedelta(minutes=30)).isoformat()})["appointment_id"]
    gross=10_000_000 if free else 9
    draft=post(FINANCE+"/invoices/draft",{"patient_id":str(seed.patient_a_id),"lines":[{
        "line_kind":"SERVICE","description":"Explicit shared service","code":"SHARED-PO","unit_price_irr":gross,
        "discount_amount":gross if free else 0,"service_id":str(seed.service_no_req_id),"appointment_id":appointment,
    }]})["id"]
    invoice=f"{FINANCE}/invoices/{draft}"
    line=client.get(invoice,headers=owner).json()["lines"][0]["id"]
    route=invoice+f"/lines/{line}/shared-basis"
    response=client.get(route,headers=owner)
    assert response.status_code==200,response.text
    options={item["staff_profile_id"]:item["rule_id"] for item in response.json()["options"]}
    payload={"expected_version":1,"reason":"Authorized synthetic shared service",
             "members":[{"staff_profile_id":staff,"weight":weight,"rule_id":options[staff]}
                        for staff,weight in zip(recipients,weights,strict=True)]}
    result=post(route+"-preview",payload)
    target=[1_800_000,1_600_000] if free else values
    assert [int(row["contractual_irr"]) for row in result["items"]]==target
    if free:
        assert result["clinic_limit_irr"]=="3400000"
    assert client.post(route,json=payload,headers={**ops.unauthorized(),"Idempotency-Key":str(uuid4())}).status_code==403
    assert post(route,payload)["invoice_version"]==2
    post(FINANCE+"/discounts",{"invoice_id":draft,"invoice_line_id":line,"discount_scope":"LINE",
                              "reason_code":"SYNTHETIC","calculation_kind":"FIXED_IRR","requested_value":1},expected=409)
    post(invoice+"/post",{"expected_version":2})
    appt=f"/api/v1/appointments/{appointment}"
    post(appt+"/complete",headers={"If-Match":str(client.get(appt,headers=owner).json()["aggregate_version"])})
    current=lambda: [row["cumulative_irr"] for row in ops.admin_query("""
        SELECT DISTINCT ON (m.ordinal) m.ordinal,e.cumulative_irr FROM revenue_share_realization_events e
        JOIN revenue_share_performed_terms t ON t.tenant_id=e.tenant_id AND t.id=e.terms_id
        JOIN invoice_shared_share_members m ON m.tenant_id=t.tenant_id AND m.plan_id=t.shared_plan_id
          AND m.staff_profile_id=t.staff_profile_id
        WHERE e.tenant_id=$1 AND e.invoice_line_id=$2 ORDER BY m.ordinal,e.position DESC
    """,seed.tenant_a_id,UUID(line))]
    if free:
        assert current()==target
        assert client.get(invoice,headers=owner).json()["allocations"]==[]
        return
    assert current()==[0,0,0]
    records=[]
    for received,want in [(4,[2,1,1]),(1,[2,2,1]),(4,target)]:
        rec=post(FINANCE+"/receipts",{"invoice_id":draft,"amount_irr":received,"payment_method":"CASH",
                  "allocations":[{"invoice_line_id":line,"amount_irr":received}]})
        records.append((rec["id"],received))
        assert current()==want
    allocations={a["receipt_id"]:a["id"] for a in client.get(invoice,headers=owner).json()["allocations"]}
    for receipt,amount in reversed(records):
        post(FINANCE+"/refunds",{"invoice_id":draft,"invoice_line_id":line,"original_receipt_id":receipt,
            "original_allocation_id":allocations[receipt],"amount_irr":amount,"refund_method":"CASH","reason_code":"SYNTHETIC"})
    assert current()==[0,0,0]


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
    post(route+"/complete",version=client.get(route,headers=owner).json()["aggregate_version"])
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


@pytest.mark.parametrize("payments,expected_debt,expected_pending", [
    ((4_000_000,6_000_000),2_000_000,0),
    ((20_000_000,20_000_000),0,28_000_000),
])
def test_independent_treatment_package_real_installments_and_cancellation(ops, clinic, payments, expected_debt, expected_pending):
    resource,staff=clinic
    owner,client=ops.owner(),ops.client
    seed=ops.seed.base
    package_path=FINANCE+"/treatment-packages"
    service=str(seed.service_no_req_id)
    starts=datetime.now(timezone.utc)

    def request(path,data=None,*,key=None,version=None):
        headers={**owner,"Idempotency-Key":key or str(uuid4())}
        if version is not None:
            headers["If-Match"]=str(version)
        return client.post(path,headers=headers,json=data)

    def post(path,data=None,*,expected=200,**kwargs):
        response=request(path,data,**kwargs)
        assert response.status_code==expected,response.text
        return response.json()

    def get(path,**params):
        response=client.get(path,headers=owner,params=params)
        assert response.status_code==200,response.text
        return response.json()

    rule_url=f"{SHARES}/staff/{staff}/rules"
    rules=get(rule_url)["items"]
    rule_result=client.put(rule_url,headers=owner,json={
        "rule_kind":"PERCENT_BPS","rule_value":2500,"discount_policy":"AFFECTS_SHARE",
        "expected_version":rules[0]["version"] if rules else 0,
    })
    assert rule_result.status_code==200,rule_result.text
    body={"patient_id":str(seed.patient_a_id),"reference":f"توافق-{uuid4()}","title":"بسته ده‌جلسه‌ای بازتوانی",
          "price_irr":40_000_000,"services":[{"service_id":service,"count":10}]}
    options=get(package_path+"/purchase-options",patient_id=str(seed.patient_a_id))
    assert service in {row["id"] for row in options["services"]}
    purchase_key=str(uuid4())
    draft=post(package_path,body,expected=201,key=purchase_key)
    assert post(package_path,body,expected=201,key=purchase_key)["replayed"]
    post(package_path,body,expected=409)
    pkg=f"{package_path}/{draft['id']}"
    invoice=f"{FINANCE}/invoices/{draft['invoice_id']}"
    detail=get(pkg)
    assert detail["invoice_status"]=="DRAFT" and len(detail["units"])==10
    assert all(u["value_irr"]==4_000_000 and u["service_record_id"] is None for u in detail["units"])
    assert client.get(pkg,headers=ops.unauthorized()).status_code==403
    assert post(invoice+"/post",{"expected_version":1})["status"]=="POSTED"
    assert get(invoice)["lines"][0]["line_kind"]=="PACKAGE"

    def receive(amount):
        return post(FINANCE+"/receipts",{"invoice_id":draft["invoice_id"],"amount_irr":amount,"payment_method":"CASH",
             "allocations":[{"invoice_line_id":draft["invoice_line_id"],"amount_irr":amount}]})

    receipt=receive(payments[0])
    assert ops.admin_query("SELECT 1 FROM revenue_share_realization_events WHERE invoice_line_id=$1",
                           UUID(draft["invoice_line_id"]))==[]
    initial_receipt_count=ops.admin_query("SELECT count(*) AS n FROM payment_receipts WHERE tenant_id=$1",seed.tenant_a_id)[0]["n"]
    for index in range(3):
        slot=starts+timedelta(days=(33 if expected_pending else 30)+index)
        booking=post("/api/v1/appointments",{"beneficiary_patient_id":str(seed.patient_a_id),"service_id":service,
             "resource_ids":[resource],"start_at_utc":slot.isoformat(),"end_at_utc":(slot+timedelta(minutes=30)).isoformat()})
        appointment=booking["appointment_id"]
        route="/api/v1/appointments/"+appointment
        coverage=get(f"{package_path}/appointment/{appointment}")["items"]
        assert any(row["id"]==draft["id"] and row["unit_ordinal"] is None for row in coverage), coverage
        post(route+"/complete",version=get(route)["aggregate_version"])
        record=ops.admin_query("SELECT id FROM service_records WHERE appointment_id=$1 AND record_kind='PERFORMED'",UUID(appointment))[0]["id"]
        redemption={"service_record_id":str(record)}
        eligible=get(pkg+"/eligible-services")["items"]
        assert str(record) in {row["id"] for row in eligible}
        if index==0:
            with ThreadPoolExecutor(max_workers=2) as executor:
                outcomes=list(executor.map(lambda _: request(pkg+"/redeem",redemption),range(2)))
            assert sorted(r.status_code for r in outcomes)==[200,409],[r.text for r in outcomes]
            assert sum(row["service_record_id"] is not None for row in get(pkg)["units"])==1
        else:
            post(pkg+"/redeem",redemption)
        assert get(pkg)["used_irr"]==(index+1)*4_000_000
        coverage=get(f"{package_path}/appointment/{appointment}")["items"]
        assert any(row["id"]==draft["id"] and row["unit_ordinal"]==index+1 for row in coverage), coverage
        post(FINANCE+"/invoices/draft",{"patient_id":str(seed.patient_a_id),"lines":[{
            "line_kind":"SERVICE","description":"شارژ تکراری خدمت","code":"DUP","unit_price_irr":4_000_000,
            "service_id":service,"appointment_id":appointment}]},expected=409)
    assert ops.admin_query("SELECT count(*) AS n FROM payment_receipts WHERE tenant_id=$1",seed.tenant_a_id)[0]["n"]==initial_receipt_count
    second=receive(payments[1])
    detail=get(pkg)
    assert detail["allocated_irr"]==sum(payments)
    assert detail["unused_contract_irr"]==28_000_000
    assert detail["used_irr"]==12_000_000
    close_body={"reason":"درخواست بیمار برای لغو جلسات باقیمانده","expected_used_irr":12_000_000,
                "expected_allocated_irr":sum(payments),"expected_pending_refund_irr":0}
    post(pkg+"/cancel",{**close_body,"expected_allocated_irr":0},expected=409)
    closed=post(pkg+"/cancel",close_body)
    assert closed["retained_irr"]==12_000_000 and closed["released_irr"]==28_000_000
    after_close=get(pkg)
    assert (after_close["outstanding_irr"],after_close["pending_refund_irr"],after_close["refunded_irr"])==(expected_debt,expected_pending,0)
    if expected_pending:
        allocations={a["receipt_id"]:a["id"] for a in get(invoice)["allocations"] if a["allocation_kind"]=="APPLY"}
        for source,amount in ((second,8_000_000),(receipt,5_000_000)):
            post(FINANCE+"/refunds",{"invoice_id":draft["invoice_id"],"invoice_line_id":draft["invoice_line_id"],
                "original_receipt_id":source["id"],"original_allocation_id":allocations[source["id"]],
                "amount_irr":amount,"refund_method":"CASH","reason_code":"OTHER","reason_text":"بازپرداخت توافق بسته"})
        after_cash=get(pkg)
        assert (after_cash["refunded_irr"],after_cash["pending_refund_irr"],after_cash["allocated_irr"])==(13_000_000,15_000_000,12_000_000)
    ledger=ops.admin_query("""SELECT sum(delta_irr) AS amount, count(DISTINCT package_use_id) AS units
                                FROM revenue_share_realization_events WHERE invoice_line_id=$1""",UUID(draft["invoice_line_id"]))[0]
    assert (ledger["amount"],ledger["units"])==((12_000_000-expected_debt)//4,3)
    movements=get(SHARES+"/realizations",staff_id=staff,service_id=service,
                  start_at_utc=starts.isoformat(),end_at_utc=(starts+timedelta(minutes=10)).isoformat())["items"]
    package_events=[row for row in movements if row["package_use_id"]]
    assert sum(int(row["delta_irr"]) for row in package_events)==(12_000_000-expected_debt)//4
    assert {row["tariff_irr"] for row in package_events}=={"4000000"}
    assert len({row["package_use_id"] for row in package_events})==3
    performance=get(FINANCE+"/performed-performance",staff_id=staff,service_id=service,
                    start_at_utc=starts.isoformat(),end_at_utc=(starts+timedelta(minutes=10)).isoformat())["items"]
    package_rows=[row for row in performance if any(src.get("package_id")==draft["id"] for src in row["sources"])]
    assert len(package_rows)==3
    assert {r["payable_irr"] for r in package_rows}=={"4000000"}
    assert sum(int(r["package_unit_allocated_irr"]) for r in package_rows)==12_000_000-expected_debt
    assert all(r["applied_irr"] is None and r["refunded_irr"] is None for r in package_rows)
    assert sum(int(r["net_irr"]) for r in package_rows)==(12_000_000-expected_debt)//4



def test_exceptional_review_resumes_and_reconciles_charge_course_and_share(ops, clinic):
    resource,staff=clinic
    owner,client,seed=ops.owner(),ops.client,ops.seed.base
    patient,service=str(seed.patient_a_id),str(seed.service_no_req_id)

    def post(path,data=None,*,version=None,key=None,expected=200,headers=None):
        request_headers={**(headers or owner),"Idempotency-Key":key or str(uuid4())}
        if version:
            request_headers["If-Match"]=str(version)
        response=client.post(path,headers=request_headers,json=data)
        assert response.status_code==expected,response.text
        return response.json()

    rule_url=f"{SHARES}/staff/{staff}/rules"
    rules=client.get(rule_url,headers=owner).json()["items"]
    rule=client.put(rule_url,headers=owner,json={"rule_kind":"PERCENT_BPS","rule_value":3000,
        "discount_policy":"AFFECTS_SHARE","expected_version":rules[0]["version"] if rules else 0})
    assert rule.status_code==200,rule.text
    now=datetime.now(timezone.utc)
    slot=now+timedelta(days=41)
    booking=post("/api/v1/appointments",{"beneficiary_patient_id":patient,"service_id":service,
        "resource_ids":[resource],"start_at_utc":slot.isoformat(),"end_at_utc":(slot+timedelta(minutes=30)).isoformat()})
    appointment=booking["appointment_id"]
    root=f"/api/v1/appointments/{appointment}"
    review=root+"/exceptional-review"
    draft=post(FINANCE+"/invoices/draft",{"patient_id":patient,"lines":[{
        "line_kind":"SERVICE","description":"ویزیت آزمایشی ثبت اشتباه","code":"CORR-TEST","service_id":service,
        "appointment_id":appointment,"unit_price_irr":10_000_000}]})
    invoice=FINANCE+"/invoices/"+draft["id"]
    post(invoice+"/post",{"expected_version":1})
    line=client.get(invoice,headers=owner).json()["lines"][0]["id"]
    receipt=post(FINANCE+"/receipts",{"invoice_id":draft["id"],"payment_method":"CASH","amount_irr":6_000_000,
        "allocations":[{"invoice_line_id":line,"amount_irr":6_000_000}]})
    post(root+"/complete",version=client.get(root,headers=owner).json()["aggregate_version"])
    source=ops.admin_query("SELECT id,occurred_at_utc FROM service_records WHERE appointment_id=$1",UUID(appointment))[0]
    course=post("/api/v1/courses/enroll",{"patient_id":patient,"service_id":service,"planned_sessions":1,
        "interval_kind":"FIXED_DAYS","interval_value":7})
    course_url=f"/api/v1/courses/{course['id']}/sessions"
    completed=post(course_url+"/complete",{"service_record_id":str(source["id"]),"idempotency_key":str(uuid4())},
        version=client.get(course_url,headers=owner).json()["aggregate_version"])
    assert client.get(review,headers=ops.unauthorized()).status_code==403

    def plan(assessment,target):
        response=client.get(review,headers=owner,params={"assessment":assessment,"target_status":target})
        assert response.status_code==200,response.text
        value=response.json()
        return {**{key:value[key] for key in ("assessment","target_status","plan_token")},
                "expected_version":value["appointment"]["aggregate_version"]},value

    denied=client.get(review,headers=owner,params={"assessment":"ACTUAL","target_status":"CANCELLED"})
    assert denied.status_code==400,denied.text
    actual,_=plan("ACTUAL","COMPLETED")
    stale,_=plan("ERRONEOUS","CANCELLED")
    post(review,{**actual,"reason":"تأیید انجام در بررسی اولیه","evidence_reference":"پرونده آزمایشی الف"})
    assert len(ops.admin_query("SELECT 1 FROM effective_service_records WHERE id=$1",source["id"]))==1
    post(review,{**stale,"reason":"بررسی مستند اصلاح","evidence_reference":"پرونده آزمایشی ب"},expected=409)
    command,before=plan("ERRONEOUS","CANCELLED")
    assert before["charge_release_required"] and before["pending_effects"]==["FINANCE"]
    pending=post(review,{**command,"reason":"ثبت اولیه پرونده اصلاح","evidence_reference":"پرونده آزمایشی ب"})
    assert pending["state"]=="AWAITING_EFFECTS" and pending["pending_effects"]==["FINANCE"]
    assert client.get(root,headers=owner).json()["status"]=="COMPLETED"

    command,_=plan("ERRONEOUS","CANCELLED")
    full={**command,"reason":"انجام به اشتباه ثبت شد و هزینه باید آزاد شود","evidence_reference":"پرونده آزمایشی ب",
          "resume_review_id":pending["id"],"confirm_financial_release":True}
    concurrent_keys=[str(uuid4()),str(uuid4())]
    with ThreadPoolExecutor(max_workers=2) as executor:
        submitted=list(executor.map(lambda key: client.post(
            review,headers={**owner,"Idempotency-Key":key},json=full,
        ),concurrent_keys))
    assert sorted(r.status_code for r in submitted)==[200,409],[r.text for r in submitted]
    key,response=next((key,result.json()) for key,result in zip(concurrent_keys,submitted,strict=True) if result.status_code==200)
    assert response["state"]=="APPLIED" and response["pending_effects"]==[]
    assert post(review,full,key=key)["replayed"]
    post(review,full,expected=409)
    result=client.get(root,headers=owner).json()
    assert result["status"]=="CANCELLED"
    assert list(ops.admin_query("SELECT id,occurred_at_utc FROM service_records WHERE appointment_id=$1",UUID(appointment)))==[source]
    assert not ops.admin_query("SELECT 1 FROM effective_service_records WHERE id=$1",source["id"])
    assert client.get(course_url,headers=owner).json()["items"][0]["status"]=="SUPERSEDED"
    original_session=ops.admin_query("SELECT service_record_id,completion_at_utc FROM treatment_course_sessions WHERE id=$1",
                                     UUID(completed["session_id"]))[0]
    assert original_session["service_record_id"]==source["id"] and original_session["completion_at_utc"]==source["occurred_at_utc"]
    financial=client.get(invoice,headers=owner).json()
    assert (financial["outstanding"],financial["pending_refund_irr"],financial["refunds"])==(0,6_000_000,[])
    assert [row["adjustment_kind"] for row in financial["adjustments"]]==["CHARGE_CANCELLATION"]
    assert ops.admin_query("SELECT amount_irr FROM payment_receipts WHERE id=$1",UUID(receipt["id"]))[0]["amount_irr"]==6_000_000
    movements=ops.admin_query("""SELECT delta_irr,event_kind,reverses_event_id,performance_review_id
        FROM revenue_share_realization_events WHERE invoice_line_id=$1 ORDER BY position""",UUID(line))
    assert [row["delta_irr"] for row in movements]==[1_800_000,-1_800_000]
    assert movements[-1]["event_kind"]=="PERFORMANCE_REVERSAL" and movements[-1]["reverses_event_id"]
    assert str(movements[-1]["performance_review_id"])==response["id"]
    replacement_slot=slot+timedelta(hours=2)
    replacement=post("/api/v1/appointments",{"beneficiary_patient_id":patient,"service_id":service,"resource_ids":[resource],
       "start_at_utc":replacement_slot.isoformat(),"end_at_utc":(replacement_slot+timedelta(minutes=30)).isoformat()})
    replace=f"/api/v1/appointments/{replacement['appointment_id']}"
    post(replace+"/complete",version=client.get(replace,headers=owner).json()["aggregate_version"])
    facts=client.get(course_url,headers=owner).json()
    candidate=next(row for row in facts["candidates"] if row["appointment_id"]==replacement["appointment_id"])
    restored=post(course_url+"/complete",{"service_record_id":candidate["id"],"idempotency_key":str(uuid4())},
                  version=facts["aggregate_version"])
    assert restored["session_no"]==1


@pytest.mark.parametrize("has_other_line", [False, True])
def test_exceptional_review_releases_only_erroneous_draft_lines(ops, clinic, has_other_line):
    from clinic_ecosystem.domain.access import permissions as perm
    from tests.integration.beta02_seed import TARGET_PASSWORD

    resource, _ = clinic
    owner, client, seed = ops.owner(), ops.client, ops.seed.base
    patient, service = str(seed.patient_a_id), str(seed.service_no_req_id)
    start = datetime.now(timezone.utc) + timedelta(days=45)

    def post(path, body=None, *, version=None, expected=200, account=None, key=None):
        headers = {**(account or owner), "Idempotency-Key": key or str(uuid4())}
        if version is not None:
            headers["If-Match"] = str(version)
        response = client.post(path, headers=headers, json=body)
        assert response.status_code == expected, response.text
        return response.json()

    lines = []
    for index in range(1 + has_other_line):
        slot = start + timedelta(hours=index)
        booking = post("/api/v1/appointments", {
            "beneficiary_patient_id": patient, "service_id": service, "resource_ids": [resource],
            "start_at_utc": slot.isoformat(), "end_at_utc": (slot + timedelta(minutes=30)).isoformat(),
        })
        lines.append({
            "line_kind": "SERVICE", "description": f"ویزیت آزمایشی {index + 1}", "code": f"CORR-DRAFT-{index}",
            "service_id": service, "appointment_id": booking["appointment_id"], "unit_price_irr": 10_000_000,
        })
    appointment = f"/api/v1/appointments/{lines[0]['appointment_id']}"
    draft = post(FINANCE + "/invoices/draft", {"patient_id": patient, "lines": lines})
    invoice = FINANCE + "/invoices/" + draft["id"]
    before = client.get(invoice, headers=owner).json()
    post(appointment + "/complete", version=client.get(appointment, headers=owner).json()["aggregate_version"])
    review = appointment + "/exceptional-review"
    query = {"assessment": "ERRONEOUS", "target_status": "CANCELLED"}
    plan = client.get(review, params=query, headers=owner).json()
    assert plan["charge_release_required"] and plan["pending_effects"] == ["FINANCE"]
    request = {**query, "plan_token": plan["plan_token"], "expected_version": plan["appointment"]["aggregate_version"],
               "reason": "خدمت انجام نشده و پیش‌نویس باید اصلاح شود", "evidence_reference": "مدرک آزمایشی پیش‌نویس"}
    pending = post(review, request)
    assert pending["state"] == "AWAITING_EFFECTS"
    assert client.get(invoice, headers=owner).json()["lines"][0]["line_status"] == "ACTIVE"
    plan = client.get(review, params=query, headers=owner).json()
    scoped = owner
    if has_other_line:
        permissions = [perm.APPOINTMENTS_VIEW_DETAILS,perm.APPOINTMENTS_CORRECT_STATUS,
                       perm.FINANCE_INVOICE_VIEW,perm.FINANCE_ADJUSTMENT]
        custom = post("/api/v1/access/roles", {"role_code":"H05_REVIEW_TEST",
            "role_name":"مسئول آزمایشی رسیدگی", "permissions":permissions}, expected=201)
        scope_url = f"/api/v1/access/roles/{custom['role_id']}/permission-scopes"

        def change_scope(permission, scopes):
            entries = client.get(scope_url,headers=owner).json()["permissions"]
            revision = next(row["revision"] for row in entries if row["code"]==permission)
            changed = client.put(scope_url+"/"+permission,headers=owner,json={
                "expected_revision":revision,"scopes":scopes,
            })
            assert changed.status_code==200,changed.text

        for permission in permissions:
            change_scope(permission,[{"scope_mode":"ALL"}])
        assert client.put(f"/api/v1/access/accounts/{ops.seed.target_account_id}/roles",headers=owner,
                          json={"role_ids":[custom["role_id"]]}).status_code==200
        scoped = ops.login(ops.seed.target_login,TARGET_PASSWORD)
        authorized_plan = client.get(review, params=query, headers=scoped)
        assert authorized_plan.status_code==200,authorized_plan.text
        plan = authorized_plan.json()
    full = {**request, "plan_token": plan["plan_token"], "resume_review_id": pending["id"],
            "confirm_financial_release": True}
    key = str(uuid4())
    result = post(review, full, account=scoped, key=key)
    assert result["state"] == "APPLIED"
    if has_other_line:
        assert post(review, full, account=scoped, key=key)["replayed"]
        change_scope(perm.FINANCE_ADJUSTMENT,[])
        post(review, full, account=scoped, key=key, expected=403)
        change_scope(perm.FINANCE_ADJUSTMENT,[{"scope_mode":"ALL"}])
        assert post(review, full, account=scoped, key=key)["id"] == result["id"]
    after = client.get(invoice, headers=owner).json()
    assert after["status"] == ("DRAFT" if has_other_line else "VOIDED")
    assert after["aggregate_version"] == before["aggregate_version"] + 1
    assert after["lines"][0]["id"] == before["lines"][0]["id"]
    assert after["lines"][0]["line_status"] == "REMOVED"
    assert after["lines"][0]["patient_payable_amount"] == before["lines"][0]["patient_payable_amount"]
    assert after["allocations"] == after["refunds"] == after["adjustments"] == []
    assert after["received_attributed_total"] == 0
    if has_other_line:
        assert after["lines"][1] == before["lines"][1]
        post(invoice + "/post", {"expected_version": after["aggregate_version"]})
        assert client.get(invoice, headers=owner).json()["outstanding"] == 10_000_000
    else:
        post(invoice + "/post", {"expected_version": after["aggregate_version"]}, expected=409)


@pytest.mark.parametrize("cancelled", [False, True])
def test_exceptional_review_reconciles_package_capacity_and_real_funds(ops, clinic, cancelled):
    resource,staff=clinic
    owner,client,seed=ops.owner(),ops.client,ops.seed.base
    patient,service=str(seed.patient_a_id),str(seed.service_no_req_id)

    def send(path,body=None,*,code=200,version=None):
        headers={**owner,"Idempotency-Key":str(uuid4())}
        if version:
            headers["If-Match"]=str(version)
        response=client.post(path,json=body,headers=headers)
        assert response.status_code==code,response.text
        return response.json()

    def get(path,**params):
        result=client.get(path,headers=owner,params=params)
        assert result.status_code==200,result.text
        return result.json()

    rule_url=f"{SHARES}/staff/{staff}/rules"
    rules=get(rule_url)["items"]
    assert client.put(rule_url,headers=owner,json={
        "rule_kind":"PERCENT_BPS","rule_value":2500,"discount_policy":"AFFECTS_SHARE",
        "expected_version":rules[0]["version"] if rules else 0,
    }).status_code==200
    now=datetime.now(timezone.utc)
    agreement=send(FINANCE+"/treatment-packages",{"patient_id":patient,"title":"بسته آزمایشی اصلاح جلسه",
        "reference":f"توافق اصلاح {uuid4()}","price_irr":12_000_000,
        "services":[{"service_id":service,"count":3}]},code=201)
    invoice=FINANCE+"/invoices/"+agreement["invoice_id"]
    package=FINANCE+"/treatment-packages/"+agreement["id"]
    send(invoice+"/post",{"expected_version":1})
    received = 12_000_000 if cancelled else 4_000_000
    receipt = send(FINANCE+"/receipts",{"invoice_id":agreement["invoice_id"],"payment_method":"CASH","amount_irr":received,
        "allocations":[{"invoice_line_id":agreement["invoice_line_id"],"amount_irr":received}]})
    observed=[]
    for index in range(3):
        slot=now+timedelta(days=44,hours=index+4*cancelled)
        book=send("/api/v1/appointments",{"beneficiary_patient_id":patient,"service_id":service,"resource_ids":[resource],
            "start_at_utc":slot.isoformat(),"end_at_utc":(slot+timedelta(minutes=30)).isoformat()})
        path="/api/v1/appointments/"+book["appointment_id"]
        send(path+"/complete",version=get(path)["aggregate_version"])
        fact=ops.admin_query("SELECT id FROM service_records WHERE appointment_id=$1",UUID(book["appointment_id"]))[0]["id"]
        observed.append((path,fact))
        if index<2:
            send(package+"/redeem",{"service_record_id":str(fact)})
    if cancelled:
        send(package+"/cancel", {"reason":"لغو جلسات مصرف‌نشده", "expected_used_irr":8_000_000,
             "expected_allocated_irr":received, "expected_pending_refund_irr":0})
        allocation = next(row for row in get(invoice)["allocations"] if row["allocation_kind"]=="APPLY")
        send(FINANCE+"/refunds", {"invoice_id":agreement["invoice_id"],"invoice_line_id":agreement["invoice_line_id"],
             "original_receipt_id":receipt["id"],"original_allocation_id":allocation["id"],
             "amount_irr":1_000_000,"refund_method":"CASH","reason_code":"OTHER","reason_text":"استرداد واقعی آزمایشی"})
    before=get(package)
    original_refunds = get(invoice)["refunds"]
    assert before["used_irr"]==8_000_000 and before["allocated_irr"]==(8_000_000 if cancelled else received)
    review=observed[0][0]+"/exceptional-review"
    plan=get(review,target_status="CANCELLED",assessment="ERRONEOUS")
    assert plan["charge_release_required"] is cancelled
    approval=send(review,{"assessment":"ERRONEOUS","target_status":"CANCELLED",
        "expected_version":plan["appointment"]["aggregate_version"],"plan_token":plan["plan_token"],
        "reason":"جلسه به بیمار دیگری تعلق داشت","evidence_reference":"مدرک ثبت اشتباه آزمایشی",
        "confirm_financial_release":cancelled})
    assert approval["state"]=="APPLIED"
    after=get(package)
    assert (after["used_irr"],after["allocated_irr"],after["outstanding_irr"])==(4_000_000,4_000_000,0 if cancelled else 8_000_000)
    assert get(invoice)["refunds"] == original_refunds
    assert get(observed[0][0])["status"]=="CANCELLED"
    adjustments = get(invoice)["adjustments"]
    if cancelled:
        assert after["cancellation"] == before["cancellation"]
        assert (after["payable_irr"],after["refunded_irr"],after["pending_refund_irr"],after["matched_receipts_irr"]) == (
            4_000_000,1_000_000,7_000_000,12_000_000)
        assert [(item["reason_code"], item["patient_delta_irr"]) for item in adjustments] == [
            ("PACKAGE_PERFORMANCE_CORRECTION",-4_000_000), ("PACKAGE_CANCELLATION",-4_000_000)]
        send(package+"/redeem",{"service_record_id":str(observed[2][1])},code=409)
        shares=ops.admin_query("SELECT SUM(delta_irr) AS n FROM revenue_share_realization_events WHERE invoice_line_id=$1",
                               UUID(agreement["invoice_line_id"]))
        assert shares[0]["n"]==1_000_000
        return
    assert adjustments == []
    renewed=send(package+"/redeem",{"service_record_id":str(observed[2][1])})
    assert renewed["unit_ordinal"]==1
    assert ops.admin_query("""SELECT count(*) AS n FROM treatment_package_uses
        WHERE package_id=$1 AND unit_ordinal=1""",UUID(agreement["id"]))[0]["n"]==2
    end=ops.admin_query("""SELECT e.event_kind,e.delta_irr FROM revenue_share_realization_events e
        WHERE e.invoice_line_id=$1 AND e.delta_irr<>0 ORDER BY e.position""",UUID(agreement["invoice_line_id"]))
    assert [tuple(row) for row in end]==[("ORDINARY",1_000_000),("PERFORMANCE_REVERSAL",-1_000_000),
                                      ("PACKAGE_REBALANCE",1_000_000)]


def test_package_freezes_unequal_unit_values_and_explicit_fee(ops, clinic):
    owner,client,seed=ops.owner(),ops.client,ops.seed.base
    root=FINANCE+"/treatment-packages"

    def post(url,body,expected=200):
        result=client.post(url,headers={**owner,"Idempotency-Key":str(uuid4())},json=body)
        assert result.status_code==expected,result.text
        return result.json()

    services=[str(seed.service_no_req_id),str(seed.service_a_id)]
    purchase=post(root,{"title":"بسته با دو خدمت متفاوت","reference":f"بسته {uuid4()}",
        "patient_id":str(seed.patient_a_id),"price_irr":1_000_001,"agreed_cancellation_fee_irr":100_000,
        "services":[{"service_id":services[0],"count":1,"weight":1},{"service_id":services[1],"count":1,"weight":2}]},201)
    inv=f"{FINANCE}/invoices/{purchase['invoice_id']}"
    url=f"{root}/{purchase['id']}"
    detail=client.get(url,headers=owner).json()
    assert [(row["service_id"],row["value_irr"]) for row in detail["units"]]==[(services[0],333_334),(services[1],666_667)]
    post(inv+"/post",{"expected_version":1})
    post(FINANCE+"/receipts",{"invoice_id":purchase["invoice_id"],"payment_method":"CASH","amount_irr":200_000,
        "allocations":[{"invoice_line_id":purchase["invoice_line_id"],"amount_irr":200_000}]})
    cancelled=post(url+"/cancel",{"reason":"توقف بسته با هزینهٔ مصوب","expected_used_irr":0,
                         "expected_allocated_irr":200_000,"expected_pending_refund_irr":0})
    assert (cancelled["retained_irr"],cancelled["released_irr"])==(100_000,900_001)
    summary=client.get(url,headers=owner).json()
    assert (summary["unused_contract_irr"],summary["pending_refund_irr"],summary["refunded_irr"])==(1_000_001,100_000,0)
    assert [unit["value_irr"] for unit in summary["units"]]==[333_334,666_667]
