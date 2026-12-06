from uuid import uuid4

import pytest

from clinic_ecosystem.application.shared.errors import Conflict, ValidationFailed
from clinic_ecosystem.infrastructure.persistence.line_settlement import ApplyBalance, plan_moves


def balance(amount, reversed=0, refunded=0, method="CASH"):
    return ApplyBalance(uuid4(), uuid4(), amount, reversed, refunded, method, "STAFF_USER", None)


@pytest.mark.parametrize("paid,discount,expected_reverse", [(0,20,0),(50,20,0),(90,20,10),(100,20,20),(100,100,100)])
def test_discount_reverses_only_excess(paid,discount,expected_reverse):
    payable,moves=plan_moves(payable=100,balances=[balance(paid)] if paid else [],operation="DISCOUNT",amount=discount,method=None)
    assert payable == 100-discount
    assert sum(m.reverse for m in moves)==expected_reverse
    assert sum(m.refund for m in moves)==0


def test_mixed_receipts_refund_and_pending_cap():
    a,b=balance(40),balance(60,method="MANUAL_CARD_TRANSFER")
    payable,moves=plan_moves(payable=100,balances=[a,b],operation="DISCOUNT",amount=70,method="CASH")
    assert payable==30 and sum(m.refund for m in moves)==70
    pending=balance(100,20,0)
    _,moves=plan_moves(payable=80,balances=[pending],operation="REFUND",amount=20,method="CASH")
    assert sum(m.reverse for m in moves)==0 and sum(m.refund for m in moves)==20
    with pytest.raises(Conflict):
        plan_moves(payable=80,balances=[pending],operation="REFUND",amount=21,method="CASH")


def test_reject_excess_and_incompatible_refund():
    with pytest.raises(ValidationFailed):
        plan_moves(payable=100,balances=[],operation="DISCOUNT",amount=101,method=None)
    with pytest.raises(Conflict):
        plan_moves(payable=100,balances=[balance(100)],operation="REFUND",amount=1,method="POS")
