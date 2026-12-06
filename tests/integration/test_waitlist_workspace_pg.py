"""PG15: waitlist API retry, active targets, scoped counts and terminal state."""
import asyncio
from datetime import datetime, timezone
from uuid import uuid4

import asyncpg
import pytest

from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7
from tests.integration.permission_grant import grant_permission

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


def test_waitlist_view_and_manage_scopes_are_not_interchangeable(waitlist_ops):
    ops = waitlist_ops
    seed = ops.seed.base
    rec = ops.receptionist()
    url = "/api/v1/waitlist/entries"
    marker = f"mixed-scope-{uuid4()}"

    async def grant_mixed_scopes():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute(
                "SELECT set_config('app.current_tenant_id', $1, false)", str(seed.tenant_a_id),
            )
            now = datetime.now(timezone.utc)
            async with conn.transaction():
                await grant_permission(
                    conn, tenant_id=seed.tenant_a_id,
                    role_id=ops.seed.role_deputy_id,
                    permission_code=perm.WAITLIST_VIEW, now=now,
                    created_by_user_id=ops.seed.owner_account_id,
                )
                grant_id = new_uuid7()
                await conn.execute(
                    "INSERT INTO role_permission_assignments "
                    "(id, tenant_id, role_id, permission_code, granted_at_utc) VALUES ($1,$2,$3,$4,$5)",
                    grant_id, seed.tenant_a_id, ops.seed.role_deputy_id, perm.WAITLIST_MANAGE, now,
                )
                await conn.execute(
                    """
                    INSERT INTO role_permission_scopes (
                        id, tenant_id, role_permission_assignment_id, scope_mode,
                        department_id, service_id, provider_resource_id,
                        created_by_user_id, created_at_utc
                    ) VALUES ($1,$2,$3,'FILTER',NULL,$4,NULL,$5,$6)
                    """,
                    new_uuid7(), seed.tenant_a_id, grant_id, seed.service_a_id,
                    ops.seed.owner_account_id, now,
                )
        finally:
            await conn.close()

    asyncio.run(grant_mixed_scopes())
    ids = []
    for service in (seed.service_a_id, seed.service_no_req_id):
        response = ops.client.post(
            url, headers={**rec, "Idempotency-Key": str(uuid4())},
            json={"patient_id": str(seed.patient_a_id), "service_id": str(service), "notes": marker},
        )
        assert response.status_code == 200, response.text
        ids.append(response.json()["id"])
    deputy = ops.deputy()
    response = ops.client.get(url, headers=deputy, params={"q": marker, "status": "OPEN"})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["total"] == 2
    assert result["status_counts"]["OPEN"] == 2
    assert {row["id"]: row["can_manage"] for row in result["items"]} == {ids[0]: True, ids[1]: False}
    patch = {"status": "CONTACTED", "contact_state": "CONTACTED", "expected_version": 1}
    denied = ops.client.patch(f"{url}/{ids[1]}", headers=deputy, json=patch)
    assert denied.status_code in {403, 404, 409}, denied.text
    allowed = ops.client.patch(f"{url}/{ids[0]}", headers=deputy, json=patch)
    assert allowed.status_code == 200, allowed.text
    result = ops.client.get(url, headers=deputy, params={"q": marker}).json()
    assert result["status_counts"]["OPEN"] == 1
    assert result["status_counts"]["CONTACTED"] == 1
