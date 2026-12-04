"""Exercise distinct finance, clinical, inventory and management grants on PG15."""

from datetime import datetime,timedelta,timezone
from uuid import uuid4

import pytest

from clinic_ecosystem.domain.access import permissions as perm
from tests.integration.test_round3_share_realization_pg import FINANCE,SHARES,ops

pytestmark = pytest.mark.integration


@pytest.mark.parametrize(("role","expected"),[
    ("owner",             (200,200,200,200,200,200)),
    ("manager",           (200,200,200,200,200,200)),
    ("deputy",            (403,403,403,403,403,403)),
    ("receptionist",      (200,403,403,403,200,403)),
    ("practitioner",      (403,403,403,200,403,200)),
    ("financial",         (200,403,403,403,403,403)),
    ("inventory",         (403,403,403,403,200,403)),
    ("department_custom", (200,403,403,403,403,403)),
])
def test_role_matrix_keeps_reports_stock_and_clinical_access_separate(ops,role,expected):
    owner,client = ops.owner(),ops.client
    grants = {
        "practitioner": [perm.PRACTITIONER_SHARE_VIEW_OWN,perm.PRACTITIONER_CLINICAL_VIEW],
        "financial": [perm.FINANCE_SUMMARY,perm.FINANCE_INVOICE_VIEW],
        "inventory": [perm.INVENTORY_VIEW,perm.INVENTORY_ADJUST],
        "department_custom": [perm.FINANCE_SUMMARY],
    }

    def request(method,path,body=None,code=200):
        response = client.request(method,path,headers={**owner,"Idempotency-Key":str(uuid4())},json=body)
        assert response.status_code==code,response.text
        return response.json()

    if role in grants:
        department = None
        if role=="department_custom":
            department = request("POST","/api/v1/ops/departments",{
                "department_code":"R4-MATRIX","department_name":"Synthetic matrix department",
            })["id"]
        permissions = grants[role]
        role_id = request("POST","/api/v1/access/roles",{
            "role_code":"R4_"+role.upper(),"role_name":"Synthetic "+role,"permissions":permissions,
        },code=201)["role_id"]
        path = f"/api/v1/access/roles/{role_id}/permission-scopes"
        for grant in request("GET",path)["permissions"]:
            scopes = [{"scope_mode":"FILTER","department_id":department}] if department else [{"scope_mode":"ALL"}]
            request("PUT",path+"/"+grant["code"],{"expected_revision":grant["revision"],"scopes":scopes})
        login = f"synthetic-r4-{role}@test.local"
        password = "Synthetic-R4-Matrix-Test!"
        staff = request("POST","/api/v1/staff",{
            "first_name":"Synthetic","last_name":role,"staff_kind":"DOCTOR" if role=="practitioner" else "RECEPTIONIST",
            "create_login_account":True,"login":{"login_identifier":login,"password":password},
        },code=201)
        request("PUT",f"/api/v1/access/accounts/{staff['account_id']}/roles",{"role_ids":[role_id]})
        headers = ops.login(login,password)
    else:
        department = None
        headers = getattr(ops,role)()

    now = datetime.now(timezone.utc)
    period = {"start_at_utc":(now-timedelta(days=1)).isoformat(),"end_at_utc":now.isoformat()}
    cutoff = {"end_at_utc":now.isoformat()}
    for (path,params),status in zip((
        (FINANCE+"/receivables",{**cutoff,"export_all":True}),
        (FINANCE+"/performed-performance",{**period,"export_all":True}),
        (SHARES+"/recorded",period),
        (SHARES+"/recorded",{**period,"own":True}),
        ("/api/v1/ops/inventory/items",{}),
        ("/api/v1/appointments/clinical-encounter/assigned-course-progress",{}),
    ),expected,strict=True):
        result = client.get(path,headers=headers,params=params)
        assert result.status_code==status,(role,path,result.status_code,result.text)
    if department:
        assert client.get(FINANCE+"/receivables",headers=headers,params={**cutoff,"department_id":department}).status_code==200
        assert client.get(FINANCE+"/receivables",headers=headers,params={**cutoff,"department_id":str(uuid4())}).status_code==403
