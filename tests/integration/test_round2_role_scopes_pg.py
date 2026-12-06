"""Configure and remove real role scopes without bypassing authority or RLS."""

from uuid import uuid4

import pytest
from clinic_ecosystem.domain.access import permissions as perm
from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_roles_are_fail_closed_until_scope_and_scope_removal_is_atomic(ops):
    client, owner = ops.client, ops.owner()
    role = client.post("/api/v1/access/roles", headers=owner, json={
        "role_code":"SCOPE_ROUND2","role_name":"Synthetic explicit scope","permissions":[perm.APPOINTMENTS_LIST],
    })
    assert role.status_code == 201, role.text
    role_id = role.json()["role_id"]
    base = f"/api/v1/access/roles/{role_id}/permission-scopes"
    assert client.get(base,headers=ops.unauthorized()).status_code == 403
    read = client.get(base,headers=owner)
    assert read.status_code == 200, read.text
    initial = read.json()["permissions"][0]
    assert initial["scopes"] == [] and initial["can_edit"] is True
    target = client.post("/api/v1/ops/departments",headers=owner,json={
        "department_code":"ROLE-SCOPE","department_name":"Synthetic department",
    })
    assert target.status_code == 200, target.text
    new_scope = {"scope_mode":"FILTER","department_id":target.json()["id"]}
    path = f"{base}/{perm.APPOINTMENTS_LIST}"
    invalid = client.put(path,headers=owner,json={
        "scopes":[{"scope_mode":"ALL"},new_scope],"expected_revision":initial["revision"],
    })
    assert invalid.status_code == 400
    assert client.put(path,headers=owner,json={
        "scopes":[{"scope_mode":"FILTER","department_id":str(uuid4())}],"expected_revision":initial["revision"],
    }).status_code == 400
    change = {"scopes":[new_scope],"expected_revision":initial["revision"]}
    saved = client.put(path,headers=owner,json=change)
    assert saved.status_code == 200, saved.text
    assert saved.json()["scopes"][0]["department_id"] == new_scope["department_id"]
    assert client.put(path,headers=owner,json=change).status_code == 412
    assigned = client.put(f"/api/v1/access/accounts/{ops.seed.target_account_id}/roles",
                          headers=owner,json={"role_ids":[role_id]})
    assert assigned.status_code == 200, assigned.text
    effective = client.get(f"/api/v1/access/accounts/{ops.seed.target_account_id}/effective-permissions",headers=owner)
    assert effective.status_code == 200, effective.text
    assert effective.json()["items"][0]["scopes"] == saved.json()["scopes"]
    deleted = client.put(f"/api/v1/access/roles/{role_id}/permissions",headers=owner,json={"permissions":[]})
    assert deleted.status_code == 200, deleted.text
    assert client.get(base,headers=owner).json()["permissions"] == []
