"""Verify the operational referral source without creating financial evidence."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from threading import Barrier
from zoneinfo import ZoneInfo

import pytest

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
