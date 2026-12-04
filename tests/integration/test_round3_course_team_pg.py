"""PostgreSQL 15 evidence for explicit course membership and shared-note scopes."""

from concurrent.futures import ThreadPoolExecutor
import asyncio
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import asyncpg
import pytest

from clinic_ecosystem.domain.access.permissions import PRACTITIONER_CLINICAL_VIEW, PRACTITIONER_CLINICAL_WRITE
from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_course_team_grants_initial_sessions_and_only_intentionally_shared_notes(ops):
    client, owner = ops.client, ops.owner()
    seed = ops.seed.base
    patient, service = str(seed.patient_a_id), str(seed.service_no_req_id)
    role_codes = [PRACTITIONER_CLINICAL_VIEW, PRACTITIONER_CLINICAL_WRITE]

    def request(method, path, headers=owner, body=None, code=200):
        response = client.request(method, path, headers={**headers, "Idempotency-Key": str(uuid4())}, json=body)
        assert response.status_code == code, response.text
        return response.json()

    role = request("POST", "/api/v1/access/roles", body={
        "role_code": "ROUND3_CLINICIAN", "role_name": "Synthetic clinical", "permissions": role_codes,
    }, code=201)
    scope_path = f"/api/v1/access/roles/{role['role_id']}/permission-scopes"
    for grant in request("GET",scope_path)["permissions"]:
        request("PUT",scope_path+"/"+grant["code"],body={
            "expected_revision":grant["revision"],"scopes":[{"scope_mode":"ALL"}],
        })

    second_resource = uuid4()

    async def create_second_resource():
        conn = await asyncpg.connect(ops.topology.cloud_tenant.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            await conn.execute("""
                INSERT INTO bookable_resources(id,tenant_id,resource_type,resource_name,is_active,created_at_utc)
                VALUES ($1,$2,'PRACTITIONER','Synthetic second practitioner',true,now())
            """, second_resource, seed.tenant_a_id)
        finally:
            await conn.close()

    asyncio.run(create_second_resource())
    clinicians = []
    for idx, resource in enumerate((seed.resource_a2_id, second_resource)):
        login = f"synthetic-clinician-{idx}@test.local"
        password = f"Synthetic-Round3-Pass-{idx}!"
        staff = request("POST","/api/v1/staff",body={
            "first_name":"Synthetic","last_name":f"Clinician {idx}","staff_kind":"DOCTOR","create_login_account":True,
            "login":{"login_identifier":login,"password":password},
        },code=201)
        mapping = request("POST","/api/v1/ops/practitioner-mappings",body={
            "staff_profile_id":staff["staff_profile_id"],"resource_id":str(resource),
        })["id"]
        request("PUT",f"/api/v1/access/accounts/{staff['account_id']}/roles",body={"role_ids":[role["role_id"]]})
        slot = datetime.now(timezone.utc)+timedelta(days=2,hours=idx)
        booking = request("POST","/api/v1/appointments",body={
            "beneficiary_patient_id":patient,"service_id":service,"resource_ids":[str(resource)],
            "start_at_utc":slot.isoformat(),"end_at_utc":(slot+timedelta(minutes=30)).isoformat(),
        })
        appointment = f"/api/v1/appointments/{booking['appointment_id']}"
        for action in ("check-in","complete"):
            version = request("GET",appointment)["aggregate_version"]
            request("POST",appointment+"/"+action,headers={**owner,"If-Match":str(version)})
        clinicians.append((mapping,appointment+"/clinical-encounter",ops.login(login,password)))

    first, first_encounter, first_headers = clinicians[0]
    second, second_encounter, second_headers = clinicians[1]
    course = request("POST","/api/v1/courses/enroll",body={
        "patient_id":patient,"service_id":service,"planned_sessions":4,
    })["id"]
    team = f"/api/v1/courses/{course}/team"
    assert request("GET",first_encounter,first_headers)["courses"] == []
    request("GET",team,headers=second_headers,code=403)
    assert request("PUT",team+"/"+first,body={
        "expected_version":0,"is_active":True,"can_share_notes":True,
    }) == {"version":1}
    request("PUT",team+"/"+second,body={"expected_version":0,"is_active":True})
    first_course = request("GET",first_encounter,first_headers)["courses"][0]
    assert (first_course["planned_sessions"],first_course["completed_sessions"],first_course["can_record"]) == (4,0,True)
    request("POST",first_encounter+"/session",first_headers,
        {"course_id":course,"expected_version":first_course["aggregate_version"]})
    request("POST",first_encounter+"/notes",first_headers,{"body":"Private synthetic care"})
    shared = request("POST",first_encounter+"/notes",first_headers,{
        "body":"Shared synthetic care","shared_course_id":course,"show_in_report":True,
    })["id"]

    second_state = request("GET",second_encounter,second_headers)
    assert second_state["notes"] == []
    assert second_state["courses"][0]["completed_sessions"] == 1
    assert second_state["courses"][0]["related_completed_sessions"] == 0
    progress = "/api/v1/appointments/clinical-encounter/assigned-course-progress"
    dashboard = request("GET",progress,second_headers)["items"]
    assert [(row["id"],row["completed_sessions"]) for row in dashboard] == [(course,1)]
    request("POST",second_encounter+"/notes",second_headers,{"body":"Denied","shared_course_id":course},code=403)
    request("PUT",team+"/"+second,body={"expected_version":1,"is_active":True,"can_share_notes":True})
    assert [row["body"] for row in request("GET",second_encounter,second_headers)["notes"]] == ["Shared synthetic care"]
    assert [row["id"] for row in request("GET",second_encounter+"?report_only=true",second_headers)["notes"]]==[shared]
    assert request("GET",second_encounter+"?q=private",second_headers)["notes"] == []
    assert [row["id"] for row in request("GET",first_encounter+"?q=SHARED",first_headers)["notes"]] == [shared]
    retract = f"/notes/{shared}/retract"
    request("POST",second_encounter+retract,second_headers,{"reason":"Not the author"},code=403)
    request("POST",first_encounter+retract,first_headers,{"reason":"Synthetic clinical correction"})
    assert request("GET",second_encounter+"?report_only=true",second_headers)["notes"]==[]
    assert request("GET",first_encounter+"?q=shared",first_headers)["notes"]==[]
    history = request("GET",first_encounter,first_headers)["notes"]
    assert next(item for item in history if item["id"]==shared)["retraction_reason"]=="Synthetic clinical correction"
    record = ops.admin_query("SELECT body FROM encounter_clinical_notes WHERE id=$1",UUID(shared))
    assert record[0]["body"]=="Shared synthetic care"

    def revoke(_):
        return client.put(team+"/"+second,headers=owner,json={"expected_version":2,"is_active":False})
    with ThreadPoolExecutor(max_workers=2) as pool:
        revocations = list(pool.map(revoke,range(2)))
    assert sorted(response.status_code for response in revocations)==[200,412]
    request("PUT",team+"/"+second,body={"expected_version":2,"is_active":True},code=412)
    state = request("GET",second_encounter,second_headers)
    assert state["courses"] == state["notes"] == []
    assert request("GET",progress,second_headers)["items"] == []
    request("POST",second_encounter+"/session",second_headers,
        {"course_id":course,"expected_version":first_course["aggregate_version"]+1},code=403)
    assert ops.admin_query("""
        SELECT count(*) FROM treatment_course_team_versions WHERE course_id=$1
    """, UUID(course))[0]["count"] == 4
