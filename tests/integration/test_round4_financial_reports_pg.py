"""Reconcile performance and receivables against posted PostgreSQL 15 facts."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from tests.integration.test_round3_share_realization_pg import FINANCE, SHARES, clinic, ops

pytestmark = pytest.mark.integration


def test_performed_cohort_and_invoice_aging_reconcile_without_double_count(ops, clinic, monkeypatch):
    monkeypatch.setenv("CLINIC_OPS_SCHEMA_MODE","disposable")
    resource,staff = clinic
    client,owner,seed = ops.client,ops.owner(),ops.seed.base
    service = str(seed.service_no_req_id)
    patient = str(seed.patient_a_id)
    start = datetime.now(timezone.utc)

    def post(path, body=None, version=None):
        headers = {**owner,"Idempotency-Key":str(uuid4())}
        if version is not None:
            headers["If-Match"] = str(version)
        result = client.post(path,headers=headers,json=body)
        assert result.status_code==200,result.text
        return result.json()

    def get(path,params=None):
        result = client.get(path,headers=owner,params=params)
        assert result.status_code==200,result.text
        return result.json()

    def perform(days):
        slot = start+timedelta(days=days)
        appointment = post("/api/v1/appointments",{
            "beneficiary_patient_id":patient,"service_id":service,"resource_ids":[resource],
            "start_at_utc":slot.isoformat(),"end_at_utc":(slot+timedelta(minutes=30)).isoformat(),
        })["appointment_id"]
        draft = post(FINANCE+"/invoices/draft",{
            "patient_id":patient,"lines":[{
                "line_kind":"SERVICE","description":"Synthetic performance","code":"R4-REPORT",
                "unit_price_irr":10_000,"discount_amount":2_000,"service_id":service,"appointment_id":appointment,
            }],
        })["id"]
        invoice = f"{FINANCE}/invoices/{draft}"
        post(invoice+"/post",{"expected_version":1})
        route = f"/api/v1/appointments/{appointment}"
        checked = post(route+"/check-in",version=get(route)["aggregate_version"])
        post(route+"/complete",version=checked["aggregate_version"])
        return draft,get(invoice)["lines"][0]["id"]

    rules = f"{SHARES}/staff/{staff}/rules"
    first_rule = client.put(rules,headers=owner,json={"rule_kind":"PERCENT_BPS","rule_value":3000,"expected_version":0})
    assert first_rule.status_code==200,first_rule.text
    invoice_id,line_id = perform(4)
    second_rule = client.put(rules,headers=owner,json={"rule_kind":"PERCENT_BPS","rule_value":0,"expected_version":1})
    assert second_rule.status_code==200,second_rule.text
    other_id,_ = perform(5)
    before_collection = datetime.now(timezone.utc)
    receipt = post(FINANCE+"/receipts",{
        "invoice_id":invoice_id,"amount_irr":8_000,"payment_method":"CASH",
        "allocations":[{"invoice_line_id":line_id,"amount_irr":8_000}],
    })
    allocation = get(FINANCE+"/invoices/"+invoice_id)["allocations"][0]
    post(FINANCE+"/refunds",{
        "invoice_id":invoice_id,"invoice_line_id":line_id,"original_receipt_id":receipt["id"],
        "original_allocation_id":allocation["id"],"amount_irr":2_000,"refund_method":"CASH","reason_code":"SYNTHETIC",
    })
    end = datetime.now(timezone.utc)+timedelta(minutes=10)
    scope = {"start_at_utc":start.isoformat(),"end_at_utc":end.isoformat(),"staff_id":staff,"service_id":service}
    path = FINANCE+"/performed-performance"
    assert client.get(path,headers=ops.unauthorized(),params=scope).status_code==403
    assert get(path,{**scope,"limit":1})["has_more"]
    report = get(path,{**scope,"limit":1,"offset":99,"export_all":True})
    assert report["performed_count"]==2
    by_invoice = {row["sources"][0]["invoice_id"]:row for row in report["items"]}
    assert set(by_invoice)=={invoice_id,other_id}
    with_share = by_invoice[invoice_id]
    amounts = ("gross_irr","discount_irr","applied_irr","refunded_irr","contractual_irr","earned_irr",
               "adjusted_irr","net_irr","remainder_irr")
    assert [with_share[field] for field in amounts] == ["10000","2000","8000","2000","2400","2400","-600","1800","4200"]
    assert by_invoice[other_id]["net_irr"]=="0"
    assert with_share["sources"][0]["unit_tariff_irr"]=="10000"

    aging = FINANCE+"/receivables"
    assert client.get(aging,headers=ops.unauthorized(),params={"end_at_utc":end.isoformat()}).status_code==403
    assert get(aging,{"end_at_utc":before_collection.isoformat()})["outstanding_irr"]=="16000"
    after = {"end_at_utc":(end+timedelta(days=35)).isoformat(),"min_age_days":30}
    aged = get(aging,{**after,"limit":1,"offset":5,"export_all":True})
    assert [(row["outstanding_irr"],row["age_days"]) for row in aged["items"]] == [("2000",35),("8000",35)]
    assert aged["outstanding_irr"]==aged["aged_30_irr"]=="10000"
