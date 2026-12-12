"""Scoped exact reception lookup verifies data minimization with PostgreSQL 15."""

import asyncio
from uuid import UUID

import asyncpg
import pytest
from clinic_ecosystem.domain.access import permissions as perm
from clinic_ecosystem.infrastructure.demo.crypto_hooks import preview_demo_pii_env
from clinic_ecosystem.infrastructure.demo.ids import synthetic_national_id
from tests.integration.beta02_support import make_ops_stack
from tests.integration.test_dashboard_department_scope_pg import replace_scope

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_exact_lookups_use_department_grant_without_full_profile_access(ops, monkeypatch):
    for key, value in preview_demo_pii_env().items():
        monkeypatch.setenv(key, value)
    client, owner, receptionist = ops.client, ops.owner(), ops.receptionist()
    seed = ops.seed.base
    identifiers = {"national_id":synthetic_national_id(192034,13),"phone":"09122221043"}
    created = client.post("/api/v1/patients", headers=owner,
        json={**identifiers, "first_name":"Scoped", "last_name":"Synthetic", "gender":"FEMALE", "coverage_status":"UNINSURED"})
    assert created.status_code == 201, created.text
    patient = created.json()["patient_profile_id"]
    assert created.json()["gender"] == "FEMALE"
    coverage = client.get(f"/api/v1/patients/{patient}/insurance", headers=owner)
    assert coverage.status_code == 200, coverage.text
    assert coverage.json()["coverage_status"] == "UNINSURED"
    identified = client.post("/api/v1/patients/lookup/identifier", headers=owner, json={"value":identifiers["national_id"]})
    assert identified.status_code == 200, identified.text
    assert identified.json()["gender"] == "FEMALE" and identified.json()["is_active"] is True
    department_ids = []
    for idx in range(2):
        department = client.post("/api/v1/ops/departments", headers=owner,
            json={"department_code":f"LOOKUP-{idx}","department_name":f"Synthetic lookup {idx}"})
        assert department.status_code == 200, department.text
        department_ids.append(department.json()["id"])

    async def restrict():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("SELECT set_config('app.current_tenant_id',$1,false)", str(seed.tenant_a_id))
            for permission in (perm.PATIENTS_SEARCH, perm.APPOINTMENTS_SCHEDULE_MANUAL, perm.PATIENTS_VIEW_PROFILE):
                await replace_scope(conn,tenant=seed.tenant_a_id,role=seed.role_recv_id,permission=permission,
                    actor=ops.seed.owner_account_id,service=None,department=UUID(department_ids[0]))
        finally:
            await conn.close()

    asyncio.run(restrict())
    assert client.get("/api/v1/patients?q=Synthetic",headers=receptionist).status_code == 403
    assert client.get(f"/api/v1/patients/{patient}",headers=receptionist).status_code == 403
    # Registration options are narrower than profile access and do not grant profile editing.
    options = client.get("/api/v1/ops/insurance/registration-options",headers=receptionist)
    assert options.status_code == 200, options.text
    assert all(set(row) == {"id", "insurer_name"} for row in options.json()["items"])
    new_patient = client.post("/api/v1/patients",headers=receptionist,json={
        "first_name":"Coverage", "last_name":"Registration", "identity_type":"EXCEPTION",
        "coverage_status":"UNINSURED", "gender":"MALE",
    })
    assert new_patient.status_code == 201, new_patient.text
    new_id = new_patient.json()["patient_profile_id"]
    assert client.get(f"/api/v1/patients/{new_id}/insurance",headers=owner).json()["coverage_status"] == "UNINSURED"
    assert client.get(f"/api/v1/patients/{new_id}/insurance",headers=receptionist).status_code == 403
    for kind, body in (("phone",{"phone":identifiers["phone"]}), ("identifier",{"value":identifiers["national_id"]})):
        route=f"/api/v1/patients/lookup/{kind}"
        assert client.post(route,headers=receptionist,json=body).status_code == 403
        assert client.post(route,headers=receptionist,json={**body,"department_id":department_ids[1]}).status_code == 403
        found = client.post(route,headers=receptionist,json={**body,"department_id":department_ids[0]})
        assert found.status_code == 200, found.text
        row = found.json()["items"][0] if kind=="phone" else found.json()
        assert (row["patient_profile_id"],row["first_name"],row["last_name"]) == (patient,"Scoped","Synthetic")
        assert row["person_id"] is None
        assert all(row.get(field) is None for field in ("masked_display","masked_phone","verification_status","id_type","birth_date","gender"))
