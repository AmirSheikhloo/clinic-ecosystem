"""PG15: waitlist API retry, active targets, scoped counts and terminal state."""
from uuid import uuid4

import pytest

from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def waitlist_ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_waitlist_create_retry_and_status_counts(waitlist_ops):
    ops = waitlist_ops
    rec = ops.receptionist()
    seed = ops.seed.base
    marker = f"waitlist-regression-{uuid4()}"
    url = "/api/v1/waitlist/entries"
    headers = {**rec, "Idempotency-Key": str(uuid4())}
    body = {
        "patient_id": str(seed.patient_a_id),
        "service_id": str(seed.service_a_id),
        "notes": marker,
        "priority": 50,
    }
    first = ops.client.post(url, headers=headers, json=body)
    assert first.status_code == 200, first.text
    first_data = first.json()
    assert first_data["replayed"] is False
    retry = ops.client.post(url, headers=headers, json=body)
    assert retry.status_code == 200, retry.text
    assert retry.json()["id"] == first_data["id"]
    assert retry.json()["replayed"] is True
    conflict = ops.client.post(url, headers=headers, json={**body, "priority": 51})
    assert conflict.status_code == 409, conflict.text
    entry_id = first_data["id"]

    def list_rows(status=None):
        params = {"q": marker, "limit": 1}
        if status:
            params["status"] = status
        res = ops.client.get(url, headers=rec, params=params)
        assert res.status_code == 200, res.text
        return res.json()

    listed = list_rows("OPEN")
    assert listed["total"] == 1
    assert listed["status_counts"] == {"OPEN":1,"CONTACTED":0,"CONVERTED":0,"CANCELLED":0,"EXPIRED":0}
    assert listed["items"][0]["id"] == entry_id
    assert listed["items"][0]["can_manage"] is True
    changed = ops.client.patch(f"{url}/{entry_id}", headers=rec, json={
        "status":"CONTACTED", "contact_state":"CONTACTED", "expected_version":1,
    })
    assert changed.status_code == 200, changed.text
    assert list_rows("OPEN")["total"] == 0
    contacted = list_rows("CONTACTED")
    assert contacted["total"] == 1
    assert contacted["status_counts"]["CONTACTED"] == 1
    assert contacted["items"][0]["contact_state"] == "CONTACTED"
    stale = ops.client.patch(f"{url}/{entry_id}", headers=rec, json={"status":"CANCELLED","expected_version":1})
    assert stale.status_code in {404,409}, stale.text
    cancelled = ops.client.patch(f"{url}/{entry_id}", headers=rec, json={"status":"CANCELLED","expected_version":2})
    assert cancelled.status_code == 200, cancelled.text
    final = list_rows("CANCELLED")
    assert final["items"][0]["can_manage"] is False
    assert final["status_counts"]["CANCELLED"] == 1
    assert final["status_counts"]["CONTACTED"] == 0
    denied = ops.unauthorized()
    assert ops.client.get(url, headers=denied).status_code == 403
    assert ops.client.post(url, headers=denied, json=body).status_code == 403


def test_waitlist_creation_rejects_inactive_and_other_tenant_targets(waitlist_ops):
    ops = waitlist_ops
    rec = ops.receptionist()
    seed = ops.seed.base
    url = "/api/v1/waitlist/entries"
    body = {"patient_id":str(seed.patient_a_id),"service_id":str(seed.service_a_id)}
    for patch, code in (
        ({"patient_id":str(seed.patient_inactive_id)}, "patient_not_found"),
        ({"patient_id":str(seed.patient_b_id)}, "patient_not_found"),
        ({"service_id":str(seed.service_inactive_id)}, "service_not_found"),
        ({"service_id":str(seed.service_b_id)}, "service_not_found"),
        ({"department_id":str(uuid4())}, "department_not_found"),
    ):
        res = ops.client.post(url, headers={**rec,"Idempotency-Key":str(uuid4())}, json={**body,**patch})
        assert res.status_code == 404, res.text
        assert res.json()["error"] == code
