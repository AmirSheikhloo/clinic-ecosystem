"""Verify atomic multi-allocation refunds and competing requests on PostgreSQL 15."""

from concurrent.futures import ThreadPoolExecutor
from uuid import UUID,uuid4

import pytest

from tests.integration.test_round3_share_realization_pg import FINANCE,clinic,ops

pytestmark = pytest.mark.integration


def test_batch_refund_rolls_back_replays_and_serializes(ops,clinic):
    client,owner,seed = ops.client,ops.owner(),ops.seed.base
    patient,service = str(seed.patient_a_id),str(seed.service_no_req_id)

    def post(path, body, key=None):
        return client.post(path,headers={**owner,"Idempotency-Key":key or str(uuid4())},json=body)

    draft = post(FINANCE+"/invoices/draft",{
        "patient_id":patient,"lines":[{
            "line_kind":"SERVICE","description":f"Synthetic batch {i}","code":f"BATCH-{i}",
            "unit_price_irr":5_000,"service_id":service,"charge_without_service_reason":"Synthetic batch fixture",
        } for i in range(2)],
    })
    assert draft.status_code == 200,draft.text
    invoice_id = draft.json()["id"]
    invoice = f"{FINANCE}/invoices/{invoice_id}"
    assert post(invoice+"/post",{"expected_version":1}).status_code==200
    lines = client.get(invoice,headers=owner).json()["lines"]
    receipt = post(FINANCE+"/receipts",{
        "invoice_id":invoice_id,"amount_irr":10_000,"payment_method":"CASH",
        "allocations":[{"invoice_line_id":line["id"],"amount_irr":5_000} for line in lines],
    })
    assert receipt.status_code==200,receipt.text
    allocations = client.get(invoice,headers=owner).json()["allocations"]
    items = [{
        "original_receipt_id":receipt.json()["id"],"original_allocation_id":row["id"],
        "invoice_line_id":row["invoice_line_id"],"amount_irr":1_000,
    } for row in allocations]
    root = invoice+"/refund-batch"
    payload = {"refund_method":"CASH","reason_code":"DUPLICATE_PAYMENT","items":items}

    def totals():
        return tuple(ops.admin_query("""
            SELECT (SELECT count(*) FROM clinic_payment_refunds WHERE invoice_id=$1),
              (SELECT coalesce(sum(amount_irr),0) FROM receipt_allocations WHERE invoice_id=$1 AND allocation_kind='REVERSE')
        """,UUID(invoice_id))[0])

    denied = client.post(root,headers={**ops.unauthorized(),"Idempotency-Key":str(uuid4())},json=payload)
    assert denied.status_code==403
    duplicate = post(root,{**payload,"items":[items[0],items[0]]})
    assert duplicate.status_code==400 and duplicate.json()["error"]=="duplicate_refund_allocation"
    failed = post(root,{**payload,"items":[items[0],{**items[1],"amount_irr":5_001}]})
    assert failed.status_code==400 and failed.json()["error"]=="refund_exceeds_apply"
    assert totals()==(0,0)
    key = str(uuid4())
    success = post(root,payload,key)
    assert success.status_code==200,success.text
    assert success.json()["amount_irr"]==2_000
    assert post(root,payload,key).json()=={**success.json(),"replayed":True}
    assert totals()==(2,2_000)

    contested = {**payload,"items":[{**item,"amount_irr":3_000} for item in items]}
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _:post(root,contested),range(2)))
    assert sorted(result.status_code for result in results)==[200,400]
    assert totals()==(4,8_000)
    assert client.get(invoice,headers=owner).json()["outstanding"]==8_000
