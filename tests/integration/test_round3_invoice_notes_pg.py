"""PostgreSQL 15 evidence for financial note scope and source attribution."""

from uuid import UUID,uuid4

import pytest

from tests.integration.beta02_support import make_ops_stack

pytestmark=pytest.mark.integration
FINANCE="/api/v1/finance"


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology,disposable_ops=True)


def test_invoice_notes_attach_only_to_same_invoice_and_preserve_retractions(ops):
    owner,client=ops.owner(),ops.client
    seed=ops.seed.base

    def post(path,body,expected=200,key=None):
        response=client.post(path,headers={**owner,"Idempotency-Key":key or str(uuid4())},json=body)
        assert response.status_code==expected,response.text
        return response.json()

    post(FINANCE+"/shifts",{"label":"Synthetic invoice notes","opening_cash_irr":0})

    def invoice():
        draft=post(FINANCE+"/invoices/draft",{
            "patient_id":str(seed.patient_a_id),"lines":[{
                "line_kind":"SERVICE","description":"Synthetic operation","code":"NOTE",
                "unit_price_irr":20_000,"discount_amount":1_000,"service_id":str(seed.service_a_id),
                "charge_without_service_reason":"Isolated financial note test",
            }],
        })
        path=f"{FINANCE}/invoices/{draft['id']}"
        post(path+"/post",{"expected_version":1})
        line=client.get(path,headers=owner).json()["lines"][0]["id"]
        post(FINANCE+"/receipts",{
            "invoice_id":draft["id"],"payment_method":"CASH","amount_irr":10_000,
            "allocations":[{"invoice_line_id":line,"amount_irr":10_000}],
        })
        return draft["id"],line,path

    invoice_id,line,path=invoice()
    _,_,other=invoice()
    route=path+"/operational-notes"
    other_route=other+"/operational-notes"
    origin=client.get(path,headers=owner).json()["allocations"][0]
    refund=post(FINANCE+"/refunds",{
        "invoice_id":invoice_id,"invoice_line_id":line,"original_receipt_id":origin["receipt_id"],
        "original_allocation_id":origin["id"],"amount_irr":2_000,
        "refund_method":"CASH","reason_code":"SYNTHETIC",
    })
    assert client.get(route,headers=ops.unauthorized()).status_code==403
    options=client.get(route,headers=owner)
    assert options.status_code==200,options.text
    sources={(row["kind"],row["id"]) for row in options.json()["sources"]}
    assert {("ALLOCATION",origin["id"]),("DISCOUNT",line),("REFUND",refund["id"])} <= sources
    payload={"source_kind":"REFUND","source_id":refund["id"],"body":"Synthetic refund explanation","show_in_report":True}
    assert post(other_route,payload,expected=400)["error"]=="invoice_note_source_invalid"
    assert post(route,{**payload,"source_kind":"ALLOCATION"},expected=400)["error"]=="invoice_note_source_invalid"
    key=str(uuid4())
    added=post(route,payload,key=key)
    assert post(route,payload,key=key)=={"id":added["id"],"replayed":True}
    post(route,{"body":"Internal note outside report"})
    assert [row["body"] for row in client.get(route,headers=owner,params={"report_only":"true"}).json()["items"]]==[
        "Synthetic refund explanation",
    ]
    other_note = post(route,{"body":"Second reportable note","show_in_report":True})
    page = client.get(route,headers=owner,params={"report_only":True,"limit":1}).json()
    assert page["has_more"] and len(page["items"]) == 1
    exported = client.get(route,headers=owner,params={
        "report_only":True,"export_all":True,"limit":1,"offset":99,
    }).json()
    assert not exported["has_more"] and {row["id"] for row in exported["items"]} == {added["id"],other_note["id"]}
    post(route+f"/{added['id']}/retract",{"reason":"Synthetic correction"})
    assert client.get(route,headers=owner,params={"report_only":True,"q":"refund"}).json()["items"]==[]
    assert ops.admin_query("""
        SELECT count(*) FROM invoice_operational_notes WHERE invoice_id=$1
    """, UUID(invoice_id))[0]["count"]==4
