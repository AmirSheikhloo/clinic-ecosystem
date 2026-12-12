"""Verify the operational referral source without creating financial evidence."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from threading import Barrier
from zoneinfo import ZoneInfo

import pytest

from clinic_ecosystem.domain.access import permissions as perm
from tests.integration.beta02_seed import TARGET_PASSWORD
from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def ops(isolated_plane_topology):
    yield from make_ops_stack(isolated_plane_topology, disposable_ops=True)


def test_referral_source_is_versioned_scoped_and_financially_inert(ops):
    client, owner, denied = ops.client, ops.owner(), ops.unauthorized()
    seed = ops.seed.base
    path = f"/api/v1/patients/{seed.patient_a_id}/referral-source"
    report = "/api/v1/ops/referrals/summary"
    assert client.get(path, headers=owner).json()["version"] == 0
    assert client.get(path, headers=denied).status_code == 403
    assert client.get(report, headers=denied).status_code == 403
    assert client.get(f"/api/v1/patients/{seed.patient_b_id}/referral-source", headers=owner).status_code == 404
    assert client.put(path, headers=denied, json={"source_code": "DIRECT", "expected_version": 0}).status_code == 403
    assert client.put(path, headers=owner, json={"source_code": "PERSONAL_NAME", "expected_version": 0}).status_code == 422

    metrics = """
        SELECT (SELECT count(*) FROM invoice_lines WHERE tenant_id=$1),
               (SELECT count(*) FROM payment_receipts WHERE tenant_id=$1),
               (SELECT count(*) FROM revenue_share_allocations WHERE tenant_id=$1),
               (SELECT count(*) FROM revenue_share_realization_events WHERE tenant_id=$1)
    """
    before = ops.admin_query(metrics, seed.tenant_a_id)
    barrier = Barrier(2)

    def save(code):
        barrier.wait(timeout=10)
        return client.put(path, headers=owner, json={"source_code": code, "expected_version": 0})

    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(save, ("DIRECT", "PROFESSIONAL_REFERRAL")))
    assert sorted(result.status_code for result in results) == [200, 412]
    assigned = next(result.json()["source_code"] for result in results if result.status_code == 200)
    assert client.get(path, headers=owner).json()["source_code"] == assigned
    assert client.put(path, headers=owner, json={"source_code": assigned, "expected_version": 1}).json()["version"] == 1

    today = datetime.now(ZoneInfo("Asia/Tehran")).date().isoformat()
    response = client.get(report, headers=owner, params={"start_date": today, "end_date": today})
    assert response.status_code == 200, response.text
    assert {"source_code": assigned, "patient_count": 1} in response.json()["items"]
    assert response.json()["total"] >= 1
    empty = client.get(report, headers=owner, params={"end_date": "1990-01-01"})
    assert empty.json() == {"items": [], "total": 0}
    assert client.get(report, headers=owner, params={"start_date": "2090-01-05", "end_date": today}).status_code == 400

    assert client.put(path, headers=owner, json={"source_code": None, "expected_version": 1}).json()["version"] == 2
    history = ops.admin_query("""
        SELECT version,source_code FROM patient_referral_source_versions
        WHERE tenant_id=$1 AND patient_profile_id=$2 ORDER BY version
    """, seed.tenant_a_id, seed.patient_a_id)
    assert [tuple(row) for row in history] == [(1, assigned), (2, None)]
    assert ops.admin_query(metrics, seed.tenant_a_id) == before


def test_report_requires_unrestricted_combined_grants_on_the_same_active_session(ops):
    client, owner, seed = ops.client, ops.owner(), ops.seed
    patient = f"/api/v1/patients/{seed.base.patient_a_id}/referral-source"
    report = "/api/v1/ops/referrals/summary"
    new_department = client.post("/api/v1/ops/departments", headers=owner, json={
        "department_code": "REFERRAL-SCOPE", "department_name": "بخش آزمایشی گزارش",
    })
    assert new_department.status_code == 200, new_department.text

    def create_role(name, permission, scope):
        response = client.post("/api/v1/access/roles", headers=owner, json={
            "role_code": name, "role_name": name, "permissions": [permission],
        })
        assert response.status_code == 201, response.text
        role_id = response.json()["role_id"]
        path = f"/api/v1/access/roles/{role_id}/permission-scopes"
        current = client.get(path, headers=owner).json()["permissions"][0]
        updated = client.put(f"{path}/{permission}", headers=owner, json={
            "scopes": [scope], "expected_revision": current["revision"],
        })
        assert updated.status_code == 200, updated.text
        return role_id

    all_scope = {"scope_mode": "ALL"}
    profile = create_role("REFERRAL_PROFILE", perm.PATIENTS_VIEW_PROFILE, all_scope)
    restricted = create_role("REFERRAL_SCOPED_SUMMARY", perm.FINANCE_SUMMARY, {
        "scope_mode": "FILTER", "department_id": new_department.json()["id"],
    })
    summary = create_role("REFERRAL_SUMMARY", perm.FINANCE_SUMMARY, all_scope)
    active_session = ops.login(seed.target_login, TARGET_PASSWORD)
    for roles, profile_status, report_status in (
        ([restricted], 403, 403),
        ([profile, restricted], 200, 403),
        ([profile, restricted, summary], 200, 200),
        ([profile, restricted], 200, 403),
    ):
        assigned = client.put(f"/api/v1/access/accounts/{seed.target_account_id}/roles",
                              headers=owner, json={"role_ids": roles})
        assert assigned.status_code == 200, assigned.text
        profile_result = client.get(patient, headers=active_session)
        assert profile_result.status_code == profile_status, profile_result.text
        if profile_status == 200:
            assert profile_result.json()["can_edit"] is False
        assert client.get(report, headers=active_session).status_code == report_status
        assert client.put(patient, headers=active_session, json={
            "source_code": "DIRECT", "expected_version": 0,
        }).status_code == 403
