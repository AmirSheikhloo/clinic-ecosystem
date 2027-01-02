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


def test_commercial_package_requires_current_finance_and_department_grants(ops):
    from tests.integration.beta02_seed import TARGET_PASSWORD

    owner,client=ops.owner(),ops.client
    patient=str(ops.seed.base.patient_a_id)
    service=str(ops.seed.base.service_no_req_id)
    second_service=str(ops.seed.base.service_a_id)
    root="/api/v1/finance/treatment-packages"

    def department(code):
        result=client.post("/api/v1/ops/departments",headers=owner,json={
            "department_code":code,"department_name":f"Synthetic {code}",
        })
        assert result.status_code==200,result.text
        return result.json()["id"]

    first=department("PACKAGE-A")
    second=department("PACKAGE-B")
    for dept in (first,second):
        linked=client.put(f"/api/v1/ops/departments/{dept}/links",headers=owner,json={
            "kind":"service","target_id":service,"is_active":True,
        })
        assert linked.status_code==200,linked.text
    role=client.post("/api/v1/access/roles",headers=owner,json={
        "role_code":"PACKAGE_SCOPED","role_name":"Synthetic package operator",
        "permissions":[perm.FINANCE_INVOICE_VIEW,perm.FINANCE_INVOICE_DRAFT],
    })
    assert role.status_code==201,role.text
    role_id=role.json()["role_id"]
    scopes_path=f"/api/v1/access/roles/{role_id}/permission-scopes"

    def set_scopes(permission,*departments):
        snapshot=client.get(scopes_path,headers=owner).json()
        previous=next(row for row in snapshot["permissions"] if row["code"]==permission)
        changed=client.put(scopes_path+"/"+permission,headers=owner,json={
            "expected_revision":previous["revision"],
            "scopes":[{"scope_mode":"FILTER","department_id":dept} for dept in departments],
        })
        assert changed.status_code==200,changed.text

    set_scopes(perm.FINANCE_INVOICE_VIEW,first)
    set_scopes(perm.FINANCE_INVOICE_DRAFT,second)
    assert client.put(f"/api/v1/access/accounts/{ops.seed.target_account_id}/roles",headers=owner,json={
        "role_ids":[role_id],
    }).status_code==200
    scoped=ops.login(ops.seed.target_login,TARGET_PASSWORD)
    payload={"title":"بسته آزمایشی محدود به بخش","reference":"توافق دامنه آزمون","patient_id":patient,
             "department_id":first,"price_irr":1_000_000,"services":[{"service_id":service,"count":2}]}
    request={**scoped,"Idempotency-Key":str(uuid4())}
    for dept in (first,second):
        response=client.post(root,headers=request,json={**payload,"department_id":dept})
        assert response.status_code==403,response.text

    set_scopes(perm.FINANCE_INVOICE_DRAFT,first)
    invalid=client.post(root,headers={**scoped,"Idempotency-Key":str(uuid4())},json={
        **payload,"services":[{"service_id":second_service,"count":1}],
    })
    assert invalid.status_code==409 and invalid.json()["error"]=="department_service_unavailable",invalid.text
    created=client.post(root,headers=request,json=payload)
    assert created.status_code==201,created.text
    package=f"{root}/{created.json()['id']}"
    assert client.get(package,headers=scoped).status_code==200
    assert client.get(package,headers=ops.unauthorized()).status_code==403
    for operation,body in (
        ("/redeem",{"service_record_id":str(uuid4())}),
        ("/cancel",{"reason":"آزمون دسترسی","expected_used_irr":0,"expected_allocated_irr":0,"expected_pending_refund_irr":0}),
    ):
        assert client.post(package+operation,headers={**scoped,"Idempotency-Key":str(uuid4())},json=body).status_code==403
    other=client.post(root,headers={**owner,"Idempotency-Key":str(uuid4())},json={
        **payload,"department_id":second,"reference":"توافق بخش دوم",
    })
    assert other.status_code==201,other.text
    other_url=f"{root}/{other.json()['id']}"
    assert client.get(other_url,headers=scoped).status_code==403
    assert len(client.get(root,headers=scoped,params={"patient_id":patient}).json()["items"])==1
    set_scopes(perm.FINANCE_INVOICE_VIEW,first,second)
    assert client.get(other_url,headers=scoped).status_code==200
    assert len(client.get(root,headers=scoped,params={"patient_id":patient}).json()["items"])==2
    set_scopes(perm.FINANCE_INVOICE_VIEW,second)
    assert client.get(package,headers=scoped).status_code==403
    assert client.post(root,headers=request,json=payload).status_code==403
    assert client.get(other_url,headers=scoped).status_code==200
