"""Financial permission equivalence classes with current signed requests on PG15."""

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from clinic_ecosystem.domain.access import permissions as perm
from tests.integration.beta02_seed import TARGET_PASSWORD
from tests.integration.test_round3_share_realization_pg import FINANCE, clinic, ops

pytestmark = pytest.mark.integration


@pytest.mark.parametrize(("operation", "write_permission"), [
    ("receipt", perm.FINANCE_RECEIPT_RECORD),
    ("receipt_method", perm.FINANCE_RECEIPT_RECORD),
    ("refund", perm.FINANCE_REFUND),
    ("refund_batch", perm.FINANCE_REFUND),
    ("discount", perm.FINANCE_DISCOUNT),
    ("settlement", perm.FINANCE_ADJUSTMENT),
    ("adjustment", perm.FINANCE_ADJUSTMENT),
])
def test_financial_writes_recheck_object_scope_on_replay(ops, clinic, operation, write_permission):
    client, owner = ops.client, ops.owner()
    patient = str(ops.seed.base.patient_a_id)
    service = str(ops.seed.base.service_no_req_id)
    tag = uuid4().hex[:8].upper()

    def checked(method, path, *, body=None, headers=None, status=200):
        response = client.request(method, path, json=body, headers=headers or owner)
        assert response.status_code == status, (method, path, response.text)
        return response.json()

    def post(path, body, *, headers=None, key=None, status=200):
        return checked("POST", path, body=body, status=status,
                       headers={**(headers or owner), "Idempotency-Key": key or str(uuid4())})

    def make_department(suffix):
        return post("/api/v1/ops/departments", {
            "department_code": f"H06-{tag}-{suffix}", "department_name": f"Synthetic {suffix}",
        })["id"]

    first, second, denied = (make_department(suffix) for suffix in ("A", "B", "C"))

    def make_invoice(department):
        draft = post(FINANCE + "/invoices/draft", {"patient_id": patient, "department_id": department, "lines": [{
            "line_kind": "SERVICE", "description": "Synthetic scope check", "code": f"H06-{number}",
            "service_id": service, "charge_without_service_reason": "Synthetic financial permission fixture",
            "unit_price_irr": 50_000,
        } for number in range(2)]})
        invoice_id = draft["id"]
        path = FINANCE + "/invoices/" + invoice_id
        if operation != "discount":
            post(path + "/post", {"expected_version": 1})
            post(FINANCE + "/shifts", {"department_id": department, "label": "Synthetic scoped register",
                                      "opening_cash_irr": 0})
        data = checked("GET", path)
        line = data["lines"][0]["id"]
        if operation in {"receipt_method", "refund", "refund_batch"}:
            receipt = post(FINANCE + "/receipts", {
                "invoice_id": invoice_id, "payment_method": "CASH", "amount_irr": 30_000,
                "allocations": [{"invoice_line_id": row["id"], "amount_irr": 15_000} for row in data["lines"]],
            })
            if operation == "receipt_method":
                return path, FINANCE + f"/receipts/{receipt['id']}/correct-method", {
                    "payment_method": "POS", "expected_revision": 0, "reason": "Synthetic classification correction",
                }
            items = [{"original_receipt_id": receipt["id"], "original_allocation_id": row["id"],
                      "invoice_line_id": row["invoice_line_id"], "amount_irr": 1_000}
                     for row in checked("GET", path)["allocations"]]
            if operation == "refund":
                return path, FINANCE + "/refunds", {
                    "invoice_id": invoice_id, "refund_method": "CASH", "reason_code": "PATIENT_REQUEST", **items[0],
                }
            return path, path + "/refund-batch", {"refund_method": "CASH",
                                                "reason_code": "PATIENT_REQUEST", "items": items}
        if operation == "receipt":
            return path, FINANCE + "/receipts", {
                "invoice_id": invoice_id, "payment_method": "CASH", "amount_irr": 5_000,
                "allocations": [{"invoice_line_id": line, "amount_irr": 5_000}],
            }
        shared = {"invoice_id": invoice_id, "invoice_line_id": line}
        if operation == "discount":
            return path, FINANCE + "/discounts", {
                **shared, "discount_scope": "LINE", "calculation_kind": "FIXED_IRR",
                "requested_value": 1_000, "reason_code": "STAFF_COURTESY",
            }
        if operation == "adjustment":
            return path, FINANCE + "/adjustments", {
                **shared, "adjustment_kind": "WRITE_OFF", "patient_delta_irr": -1_000, "reason_code": "OTHER",
            }
        return path, FINANCE + "/line-settlement", {
            **shared, "operation": "DISCOUNT", "amount_irr": 1_000, "reason_code": "STAFF_COURTESY",
            "expected": {"payable_irr": 50_000, "paid_irr": 0, "refundable_irr": 0, "pending_irr": 0},
        }

    invoices = [make_invoice(dept) for dept in (first, second, denied)]

    def make_grant(code, permission, *departments):
        role = post("/api/v1/access/roles", {"role_code": f"H06_{tag}_{code}",
                    "role_name": f"Synthetic {code}", "permissions": [permission]}, status=201)["role_id"]
        url = f"/api/v1/access/roles/{role}/permission-scopes"

        def set_departments(*targets):
            revision = checked("GET", url)["permissions"][0]["revision"]
            checked("PUT", f"{url}/{permission}", body={
                "expected_revision": revision,
                "scopes": [{"scope_mode": "FILTER", "department_id": target} for target in targets],
            })

        set_departments(*departments)
        return role, set_departments

    reader, _ = make_grant("READ", perm.FINANCE_INVOICE_VIEW, first, second)
    writer, write = make_grant("WRITE", write_permission, first)
    checked("PUT", f"/api/v1/access/accounts/{ops.seed.target_account_id}/roles",
            body={"role_ids": [reader, writer]})
    session = ops.login(ops.seed.target_login, TARGET_PASSWORD)

    first_url, path, body = invoices[0]
    second_url, second_path, second_body = invoices[1]
    third_url, third_path, third_body = invoices[2]
    checked("GET", first_url, headers=session)
    checked("GET", second_url, headers=session)
    checked("GET", third_url, headers=session, status=403)
    post(second_path, second_body, headers=session, status=403)
    post(third_path, third_body, headers=session, status=403)

    key = str(uuid4())
    result = post(path, body, headers=session, key=key)
    assert post(path, body, headers=session, key=key) == {**result, "replayed": True}
    after = checked("GET", first_url)
    write(second)
    post(path, body, headers=session, key=key, status=403)
    checked("GET", first_url, headers=session)
    assert checked("GET", first_url) == after
    post(second_path, second_body, headers=session)

    write(first, second)
    assert post(path, body, headers=session, key=key) == {**result, "replayed": True}
    assert checked("GET", first_url) == after


def test_cross_department_credit_replay_rechecks_source_even_after_full_use(ops, clinic):
    client, owner, (provider, staff) = ops.client, ops.owner(), clinic
    seed = ops.seed.base
    patient, service = str(seed.patient_a_id), str(seed.service_no_req_id)
    tag = uuid4().hex[:8].upper()

    def request(method, path, body=None, *, headers=None, key=None, status=200):
        reply = client.request(method, path, json=body, headers={**(headers or owner), "Idempotency-Key": key or str(uuid4())})
        assert reply.status_code == status, reply.text
        return reply.json()

    def post(path, body):
        return request("POST", path, body)

    source = post("/api/v1/ops/departments", {"department_code": f"H06-{tag}-S", "department_name": "Credit source"})["id"]
    target = post("/api/v1/ops/departments", {"department_code": f"H06-{tag}-T", "department_name": "Credit target"})["id"]
    mapping = ops.admin_query("SELECT id FROM staff_practitioner_resources WHERE staff_profile_id=$1 AND is_active", staff)[0]["id"]
    for kind, identifier in (("service", service), ("practitioner", str(mapping))):
        request("PUT", f"/api/v1/ops/departments/{source}/links", {"kind": kind, "target_id": identifier, "is_active": True})
    post(FINANCE + "/shifts", {"department_id": source, "label": "Synthetic credit", "opening_cash_irr": 0})
    slot = datetime.now(timezone.utc) + timedelta(days=25)
    appointment = post("/api/v1/appointments", {
        "beneficiary_patient_id": patient, "service_id": service, "resource_ids": [provider], "department_id": source,
        "start_at_utc": slot.isoformat(), "end_at_utc": (slot + timedelta(minutes=30)).isoformat(),
    })["appointment_id"]
    deposit = post(FINANCE + "/desk-checkout", {
        "patient_id": patient, "payment_method": "CASH", "payment_amount_irr": 15_000,
        "accept_unapplied_credit": True, "lines": [{"appointment_id": appointment, "service_id": service}],
    })
    credit = deposit["unapplied_credit_irr"]
    assert credit == 10_000
    draft = post(FINANCE + "/invoices/draft", {"patient_id": patient, "department_id": target, "lines": [{
        "line_kind": "SERVICE", "description": "Credit target", "code": "H06-CREDIT", "service_id": service,
        "charge_without_service_reason": "Synthetic credit fixture", "unit_price_irr": 20_000,
    }]})
    invoice = f"{FINANCE}/invoices/{draft['id']}"
    post(invoice + "/post", {"expected_version": 1})
    line = request("GET", invoice)["lines"][0]["id"]
    role = request("POST", "/api/v1/access/roles", {"role_code": f"H06_CREDIT_{tag}",
        "role_name": "Synthetic departmental credit", "permissions": [perm.FINANCE_INVOICE_VIEW, perm.FINANCE_RECEIPT_RECORD]},
        status=201)["role_id"]
    root = f"/api/v1/access/roles/{role}/permission-scopes"

    def scopes(permission, departments):
        grant = next(item for item in request("GET", root)["permissions"] if item["code"] == permission)
        request("PUT", f"{root}/{permission}", {"expected_revision": grant["revision"],
                "scopes": [{"scope_mode": "FILTER", "department_id": department} for department in departments]})

    for permission in (perm.FINANCE_INVOICE_VIEW, perm.FINANCE_RECEIPT_RECORD):
        scopes(permission, (source, target))
    request("PUT", f"/api/v1/access/accounts/{ops.seed.target_account_id}/roles", {"role_ids": [role]})
    session = ops.login(ops.seed.target_login, TARGET_PASSWORD)
    route, key = invoice + "/credit", str(uuid4())
    body = {"receipt_id": deposit["receipt_id"], "invoice_line_id": line, "amount_irr": credit}
    assert any(item["id"] == deposit["receipt_id"] for item in request("GET", route, headers=session)["items"])
    result = request("POST", route, body, headers=session, key=key)
    assert request("POST", route, body, headers=session, key=key) == {**result, "replayed": True}
    scopes(perm.FINANCE_RECEIPT_RECORD, (target,))
    assert request("GET", invoice, headers=session)["outstanding"] == 10_000
    request("POST", route, body, headers=session, key=key, status=403)
    scopes(perm.FINANCE_RECEIPT_RECORD, (source, target))
    assert request("POST", route, body, headers=session, key=key) == {**result, "replayed": True}
    assert len(request("GET", invoice)["allocations"]) == 1
