"""Scoped append-only cashier discrepancy review on PostgreSQL 15."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest

from tests.integration.beta02_support import make_ops_stack

SHIFTS = "/api/v1/finance/shifts"
pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def ops(isolated_plane_topology):
    yield from make_ops_stack(isolated_plane_topology, disposable_ops=True)


def post(ops, path, headers, body, key=None):
    return ops.client.post(path, headers={**headers, "Idempotency-Key": key or str(uuid4())}, json=body)


def test_discrepancy_review_is_scoped_serialized_and_append_only(ops):
    owner = ops.owner()
    receptionist = ops.receptionist()
    before = ops.client.get(SHIFTS, headers=owner)
    assert before.status_code == 200, before.text
    assert before.json()["can_open_unassigned"]
    count = before.json()["unresolved_discrepancies"]
    opened = post(ops, SHIFTS, owner, {"label": "صندوق بررسی آزمایشی", "opening_cash_irr": 100_000})
    assert opened.status_code == 200, opened.text
    shift_id = opened.json()["id"]
    path = f"{SHIFTS}/{shift_id}/reviews"
    review = {"status": "REVIEWED", "expected_revision": 0, "explanation": "تطبیق وجه نقد با رسید"}
    assert post(ops, path, owner, review).status_code == 409
    closed = post(ops, f"{SHIFTS}/{shift_id}/close", owner, {"counted_cash_irr": 92_000})
    assert closed.status_code == 200, closed.text
    amounts = {"expected_cash_irr": "100000", "counted_cash_irr": "92000", "variance_irr": "-8000"}
    assert all(closed.json()[key] == value for key, value in amounts.items())
    pending = ops.client.get(SHIFTS, headers=owner).json()
    assert pending["unresolved_discrepancies"] == count + 1
    assert next(item for item in pending["items"] if item["id"] == shift_id)["review_status"] == "PENDING"
    assert post(ops, path, receptionist, review).status_code == 403
    assert post(ops, path, owner, {**review, "status": "RESOLVED"}).status_code == 409

    barrier = Barrier(2)
    keys = [str(uuid4()), str(uuid4())]

    def concurrent(key):
        barrier.wait(timeout=10)
        return post(ops, path, owner, review, key)

    with ThreadPoolExecutor(2) as workers:
        responses = list(workers.map(concurrent, keys))
    assert sorted(result.status_code for result in responses) == [200, 409]
    winner = keys[next(index for index, result in enumerate(responses) if result.status_code == 200)]
    assert post(ops, path, owner, review, winner).json()["replayed"] is True
    assert ops.client.get(SHIFTS, headers=owner).json()["unresolved_discrepancies"] == count + 1

    resolution = post(ops, path, owner, {
        "status": "RESOLVED", "expected_revision": 1, "explanation": "مستند شمارش بررسی شد",
        "supporting_reference": "صورت‌جلسه داخلی آزمایشی",
    })
    assert resolution.status_code == 200, resolution.text
    listed = ops.client.get(path, headers=owner)
    assert listed.status_code == 200, listed.text
    assert [(row["revision"], row["review_status"]) for row in listed.json()["items"]] == [
        (1, "REVIEWED"), (2, "RESOLVED"),
    ]
    after = ops.client.get(SHIFTS, headers=owner).json()
    assert after["unresolved_discrepancies"] == count
    resolved = next(item for item in after["items"] if item["id"] == shift_id)
    assert resolved["review_status"] == "RESOLVED"
    assert all(resolved[key] == value for key, value in amounts.items())
    assert ops.admin_query("SELECT COUNT(*) AS count FROM cashier_shift_reviews WHERE shift_id=$1::text::uuid",
                           shift_id)[0]["count"] == 2


def test_manager_review_scope_must_cover_the_shift_department(ops):
    from clinic_ecosystem.domain.access import permissions as perm

    owner = ops.owner()
    manager = ops.manager()
    manager_id = ops.client.get("/api/v1/auth/me", headers=manager).json()["account_id"]

    def manage(method, path, body=None, expected=200):
        response = ops.client.request(method, path, headers=owner, json=body)
        assert response.status_code == expected, response.text
        return response.json()

    departments = [
        manage("POST", "/api/v1/ops/departments", {
            "department_code": f"REVIEW-SCOPE-{code}", "department_name": f"بخش بررسی {code}",
        })["id"] for code in ("A", "B")
    ]
    role = manage("POST", "/api/v1/access/roles", {
        "role_code": "SCOPED_CASH_REVIEW", "role_name": "بررسی مغایرت در یک بخش",
        "permissions": [perm.CASHIER_SHIFT_MANAGE, perm.FINANCE_ADJUSTMENT],
    }, expected=201)
    path = f"/api/v1/access/roles/{role['role_id']}/permission-scopes"
    for grant in manage("GET", path)["permissions"]:
        scope = {"scope_mode": "ALL"} if grant["code"] == perm.CASHIER_SHIFT_MANAGE else {
            "scope_mode": "FILTER", "department_id": departments[0],
        }
        manage("PUT", f"{path}/{grant['code']}", {"expected_revision": grant["revision"], "scopes": [scope]})
    manage("PUT", f"/api/v1/access/accounts/{manager_id}/roles", {"role_ids": [role["role_id"]]})

    for index, department_id in enumerate(departments):
        created = post(ops, SHIFTS, owner, {
            "department_id": department_id, "label": "صندوق آزمایشی بخش", "opening_cash_irr": 1000,
        })
        assert created.status_code == 200, created.text
        shift = created.json()["id"]
        closed = post(ops, f"{SHIFTS}/{shift}/close", owner, {"counted_cash_irr": 900})
        assert closed.status_code == 200, closed.text
        listing = ops.client.get(SHIFTS, headers=manager)
        assert listing.status_code == 200, listing.text
        listed = next(row for row in listing.json()["items"] if row["id"] == shift)
        assert listed["can_review"] is (index == 0)
        outcome = post(ops, f"{SHIFTS}/{shift}/reviews", manager, {
            "status": "REVIEWED", "expected_revision": 0, "explanation": "تطبیق مدارک شیفت",
        })
        assert outcome.status_code == (200 if index == 0 else 403), outcome.text
