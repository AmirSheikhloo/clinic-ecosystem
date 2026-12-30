"""PostgreSQL 15 evidence for rule history, recorded shares, and informational coverage."""

import asyncio
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import asyncpg
import pytest

from clinic_ecosystem.domain.access.permissions import PRACTITIONER_SHARE_VIEW_OWN
from tests.integration.beta02_support import make_ops_stack
from tests.integration.permission_grant import grant_permission
from tests.integration.test_beta02_staff import _create

pytestmark = pytest.mark.integration
SHARES = "/api/v1/finance/practitioner-shares"


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_default_specific_zero_disable_history_and_stale_version(ops):
    owner, client = ops.owner(), ops.client
    created = _create(ops, owner, str(uuid4()), first_name="Commission", last_name="Rules")
    assert created.status_code == 201, created.text
    root = f"{SHARES}/staff/{created.json()['staff_profile_id']}"
    service = str(ops.seed.base.service_a_id)
    default = {"rule_kind":"PERCENT_BPS","rule_value":1000,"expected_version":0}

    assert client.put(root+"/rules", headers=ops.receptionist(), json=default).status_code == 403
    assert client.put(root+"/rules", headers=owner, json={**default,"rule_value":10001}).status_code == 400
    created_default = client.put(root+"/rules",headers=owner,json=default)
    assert created_default.status_code == 200, created_default.text
    fixed = {"service_id":service,"rule_kind":"FIXED_IRR","rule_value":2_000_000,"expected_version":0}
    created_specific = client.put(root+"/rules",headers=owner,json=fixed)
    assert created_specific.status_code == 200, created_specific.text
    assert client.put(root+"/rules",headers=owner,json=fixed).status_code == 412

    def effective(service_id=None):
        response=client.get(root+"/rules",headers=owner,params={"service_id":service_id} if service_id else {})
        assert response.status_code == 200,response.text
        return response.json()["effective"]

    assert effective()["rule_value"] == "1000"
    assert effective(service)["rule_value"] == "2000000"
    zero = {**fixed,"rule_value":0,"expected_version":1}
    assert client.put(root+"/rules",headers=owner,json=zero).json() == {"version":2}
    assert effective(service)["rule_value"] == "0"
    disabled = {**zero,"is_active":False,"expected_version":2}
    assert client.put(root+"/rules",headers=owner,json=disabled).json() == {"version":3}
    assert effective(service)["rule_value"] == "1000"
    history = client.get(root+"/history",headers=owner,params={"service_id":service,"limit":2}).json()
    assert [(row["version"],row["rule_value"],row["is_active"]) for row in history["items"]] == [(3,"0",False),(2,"0",True)]
    assert history["next_before_version"] == 2
    oldest = client.get(root+"/history",headers=owner,params={"service_id":service,"before_version":2}).json()["items"]
    assert oldest[0]["rule_value"] == "2000000"
    changed_policy = {**default, "discount_policy": "CLINIC_FUNDED", "expected_version": 1}
    assert client.put(root+"/rules", headers=owner, json=changed_policy).json() == {"version": 2}
    assert effective(service)["discount_policy"] == "CLINIC_FUNDED"
    history = client.get(root+"/history", headers=owner).json()["items"]
    assert [row["discount_policy"] for row in history] == ["CLINIC_FUNDED", "AFFECTS_SHARE"]


def test_registered_coverage_does_not_change_checkout_amount(ops):
    owner, client, seed = ops.owner(), ops.client, ops.seed.base
    other = client.post("/api/v1/patients",headers=owner,json={"first_name":"Synthetic","last_name":"Uninsured"})
    assert other.status_code == 201,other.text
    other_id = other.json()["patient_profile_id"]
    insurer = uuid4()

    async def insurer_fixture():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("""
                INSERT INTO clinic_insurers (id,tenant_id,insurer_code,insurer_name,is_active,created_at_utc)
                VALUES ($1,$2,'ROUND2-EVIDENCE','Synthetic insurer',true,now())
            """, insurer, seed.tenant_a_id)
        finally:
            await conn.close()

    asyncio.run(insurer_fixture())
    insured = f"/api/v1/patients/{seed.patient_a_id}/insurance"
    uninsured = f"/api/v1/patients/{other_id}/insurance"
    assert client.get(insured,headers=ops.unauthorized()).status_code == 403
    assert client.get(f"/api/v1/patients/{seed.patient_b_id}/insurance",headers=owner).status_code == 404
    assert client.get(insured,headers=owner).json()["version"] == 0
    assert client.put(insured,headers=owner,json={"coverage_status":"RECORDED","expected_version":0}).status_code == 400
    coverage = {"coverage_status":"RECORDED","insurer_id":str(insurer),"expected_version":0}
    coverage["supplementary_id"]=str(insurer)
    assert client.put(insured,headers=owner,json=dict(coverage,supplementary_id=str(uuid4()))).status_code==400
    saved = client.put(insured,headers=owner,json=coverage)
    assert saved.status_code == 200,saved.text
    assert client.put(insured,headers=owner,json=coverage).status_code == 412
    assert client.get(insured,headers=owner).json()["supplementary_name"] == "Synthetic insurer"
    assert client.get(insured,headers=owner).json()["insurer_name"] == "Synthetic insurer"
    assert client.put(uninsured,headers=owner,json={"coverage_status":"UNINSURED","expected_version":0}).status_code == 200
    summary = client.get("/api/v1/ops/insurance/summary",headers=owner)
    assert summary.status_code == 200,summary.text
    assert any(row["insurer_id"]==str(insurer) and row["patient_count"]==1 for row in summary.json()["items"])
    directory = "/api/v1/patients/directory"
    by_company = client.get(directory, headers=owner, params={"insurer_id": str(insurer)})
    assert by_company.status_code == 200, by_company.text
    assert by_company.json()["total"] == 1
    assert by_company.json()["items"][0]["patient_profile_id"] == str(seed.patient_a_id)
    without_coverage = client.get(directory, headers=owner, params={"coverage_status": "UNINSURED"})
    assert without_coverage.status_code == 200, without_coverage.text
    assert {row["patient_profile_id"] for row in without_coverage.json()["items"]} == {other_id}
    assert client.get(directory, headers=ops.unauthorized(),
                      params={"insurer_id": str(insurer)}).status_code == 403

    amounts = []
    for patient in (str(seed.patient_a_id),other_id):
        result = client.post("/api/v1/finance/desk-checkout",headers={**owner,"Idempotency-Key":str(uuid4())},json={
            "patient_id":patient,"lines":[{"service_id":str(seed.service_a_id),"charge_without_service_reason":"Price parity test"}],
        })
        assert result.status_code == 200,result.text
        invoice_id = UUID(result.json()["id"])
        amount = ops.admin_query("""
            SELECT patient_payable_amount,basic_insurance_expected_share,supplementary_insurance_expected_share
            FROM invoice_lines WHERE invoice_id=$1
        """,invoice_id)
        amounts.append(tuple(amount[0]))
    assert amounts[0] == amounts[1] == (150_000,0,0)


def test_recorded_share_reports_only_posted_facts_and_personal_scope(ops):
    tenant, client, owner = ops.seed.base.tenant_a_id, ops.client, ops.owner()
    login, password = f"share-{uuid4().hex[:8]}@test.local", "Synthetic-share-test-benchmark-1"
    first = _create(ops,owner,str(uuid4()),first_name="First",last_name="Beneficiary",create_login_account=True,
                    login={"login_identifier":login,"password":password})
    second = _create(ops,owner,str(uuid4()),first_name="Other",last_name="Beneficiary")
    assert first.status_code == second.status_code == 201
    pair = [UUID(result.json()["staff_profile_id"]) for result in (first,second)]
    draft = client.post("/api/v1/finance/invoices/draft",headers={**owner,"Idempotency-Key":str(uuid4())},json={
        "patient_id":str(ops.seed.base.patient_a_id),"lines":[{"line_kind":"SERVICE","description":"Recorded facts fixture",
          "unit_price_irr":100_000,"code":"RECORDED","service_id":str(ops.seed.base.service_a_id),
          "charge_without_service_reason":"Legacy recorded share fixture"}],
    })
    assert draft.status_code == 200,draft.text
    invoice = UUID(draft.json()["id"])
    line = ops.admin_query("SELECT id FROM invoice_lines WHERE invoice_id=$1",invoice)[0]["id"]
    start = datetime.now(timezone.utc)-timedelta(seconds=5)

    async def recorded_facts_fixture():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            role = uuid4()
            await conn.execute("""
                INSERT INTO tenant_roles (id,tenant_id,role_code,role_name,is_system_defined,created_at_utc)
                VALUES ($1,$2,'ROUND2_SHARE_OWN','Own recorded share',false,now())
            """,role,tenant)
            await grant_permission(conn,tenant_id=tenant,role_id=role,permission_code=PRACTITIONER_SHARE_VIEW_OWN,
                                   now=start,created_by_user_id=ops.seed.owner_account_id)
            await conn.execute("""
                INSERT INTO user_role_assignments (id,tenant_id,user_account_id,role_id,assigned_at_utc)
                VALUES ($1,$2,$3,$4,now())
            """,uuid4(),tenant,UUID(first.json()["account_id"]),role)
            await conn.executemany("""
                INSERT INTO revenue_share_allocations (id,tenant_id,invoice_id,invoice_line_id,beneficiary_kind,
                  staff_profile_id,basis_irr,rule_kind,rule_value,amount_irr,policy_version,created_at_utc)
                VALUES ($1,$2,$3,$4,'DOCTOR',$5,100000,'FIXED_IRR',$6,$6,'legacy-fixture',now())
            """,[(uuid4(),tenant,invoice,line,pair[0],10000),(uuid4(),tenant,invoice,line,pair[1],20000)])
        finally:
            await conn.close()

    asyncio.run(recorded_facts_fixture())
    params = {"start_at_utc":start.isoformat(),"end_at_utc":(start+timedelta(minutes=10)).isoformat()}
    assert client.get(SHARES+"/recorded",headers=owner,params=params).json()["items"] == []
    posted = client.post(f"/api/v1/finance/invoices/{invoice}/post",headers=owner,json={"expected_version":1})
    assert posted.status_code == 200,posted.text
    report = client.get(SHARES+"/recorded",headers=owner,params=params)
    assert report.status_code == 200,report.text
    assert {row["staff_profile_id"]:row["net_share_irr"] for row in report.json()["items"]} == {str(pair[0]):"10000",str(pair[1]):"20000"}
    first_page = client.get(SHARES+"/recorded",headers=owner,params={**params,"limit":1}).json()
    assert first_page["has_more"] and len(first_page["items"]) == 1
    assert first_page["range_net_irr"] == "30000"
    complete_export = client.get(SHARES+"/recorded",headers=owner,params={**params,"limit":1,"export_all":"true"})
    assert complete_export.status_code == 200 and not complete_export.json()["has_more"]
    assert complete_export.json()["range_net_irr"] == "30000"
    assert len(complete_export.json()["items"]) == 2
    personal = ops.login(login,password)
    assert client.get(SHARES+"/recorded",headers=personal,params=params).status_code == 403
    own = client.get(SHARES+"/recorded",headers=personal,params={**params,"own":"true"})
    assert own.status_code == 200,own.text
    assert own.json()["range_net_irr"] == "10000"
    assert [row["staff_profile_id"] for row in own.json()["items"]] == [str(pair[0])]
    assert client.get(SHARES+"/recorded",headers=personal,params={**params,"own":"true","staff_id":str(pair[1])}).json()["items"] == []

    adjustment = client.post(
        "/api/v1/finance/adjustments",
        headers={**owner, "Idempotency-Key": str(uuid4())},
        json={
            "invoice_id": str(invoice),
            "invoice_line_id": str(line),
            "adjustment_kind": "CORRECTION",
            "patient_delta_irr": -1000,
            "reason_code": "SYNTHETIC_RECORDED_SHARE_EVIDENCE",
        },
    )
    assert adjustment.status_code == 200, adjustment.text
    original = ops.admin_query(
        "SELECT id FROM revenue_share_allocations WHERE staff_profile_id=$1", pair[0],
    )[0]["id"]

    async def recorded_adjustment_fixture():
        # A historical share adjustment has already been authorized and recorded.
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("""
                INSERT INTO revenue_share_adjustments (id,tenant_id,original_share_id,financial_adjustment_id,
                    delta_irr,reason_code,operator_user_id,actor_type,actor_id,correlation_id,occurred_at_utc,created_at_utc)
                VALUES ($1,$2,$3,$4,-2500,'SYNTHETIC_EXISTING_ADJUSTMENT',$5,'STAFF_USER',$5,$6,now(),now())
            """, uuid4(), tenant, original, UUID(adjustment.json()["id"]), ops.seed.owner_account_id, uuid4())
        finally:
            await conn.close()

    asyncio.run(recorded_adjustment_fixture())
    adjusted_own = client.get(SHARES+"/recorded", headers=personal, params={**params, "own": "true"})
    assert adjusted_own.status_code == 200, adjusted_own.text
    assert adjusted_own.json()["range_net_irr"] == "7500"
    assert adjusted_own.json()["items"][0]["adjustment_irr"] == "-2500"
    adjusted_total = client.get(SHARES+"/recorded", headers=owner, params={**params, "limit": 1})
    assert adjusted_total.status_code == 200, adjusted_total.text
    assert adjusted_total.json()["range_net_irr"] == "27500"
