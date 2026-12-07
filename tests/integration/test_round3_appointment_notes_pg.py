"""PostgreSQL 15 evidence for operational note scope, display and retraction."""

from datetime import datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import UUID, uuid4

import pytest

from clinic_ecosystem.domain.access.permissions import (
    APPOINTMENTS_CORRECT_STATUS, APPOINTMENTS_LIST, APPOINTMENTS_SCHEDULE_MANUAL, APPOINTMENTS_VIEW_DETAILS,
)
from tests.integration.beta02_support import make_ops_stack

pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def ops(plane_topology):
    yield from make_ops_stack(plane_topology, disposable_ops=True)


def test_appointment_note_authorization_report_marker_and_immutable_retraction(ops):
    client, owner = ops.client, ops.owner()
    seed = ops.seed.base
    slot = datetime.now(timezone.utc)+timedelta(days=3)
    window = {"start_at_utc":slot.isoformat(),"end_at_utc":(slot+timedelta(minutes=30)).isoformat()}
    booking = client.post("/api/v1/appointments",headers={**owner,"Idempotency-Key":str(uuid4())},json={
        **window,"beneficiary_patient_id":str(seed.patient_a_id),"service_id":str(seed.service_no_req_id),
        "resource_ids":[str(seed.resource_a2_id)],
    })
    assert booking.status_code == 200, booking.text
    appointment = booking.json()["appointment_id"]
    route = f"/api/v1/appointments/{appointment}/operational-notes"
    unauthorized = ops.unauthorized()
    assert client.get(route,headers=unauthorized).status_code == 403
    payload = {"note_kind":"DELAY","body":"Synthetic delay","show_in_report":True}
    key = str(uuid4())
    added = client.post(route,headers={**owner,"Idempotency-Key":key},json=payload)
    assert added.status_code == 200,added.text
    note_id = added.json()["id"]
    assert client.post(route,headers={**owner,"Idempotency-Key":key},json=payload).json() == {
        "id":note_id,"replayed":True,
    }

    def calendar(headers):
        response = client.get("/api/v1/appointments/calendar",headers=headers,params=window)
        assert response.status_code == 200, response.text
        return next(row for row in response.json()["items"] if row["appointment_id"]==appointment)

    item = calendar(owner)
    assert item["has_operational_notes"] and payload["body"] not in str(item)
    scope_role = client.post("/api/v1/access/roles",headers=owner,json={
        "role_code":"CALENDAR_ONLY","role_name":"Synthetic calendar only","permissions":[APPOINTMENTS_LIST],
    })
    assert scope_role.status_code == 201,scope_role.text
    role_id = scope_role.json()["role_id"]
    root = f"/api/v1/access/roles/{role_id}/permission-scopes"
    grant = client.get(root,headers=owner).json()["permissions"][0]
    scoped = client.put(root+"/"+APPOINTMENTS_LIST,headers=owner,json={
        "expected_revision":grant["revision"],"scopes":[{"scope_mode":"ALL"}],
    })
    assert scoped.status_code==200, scoped.text
    assigned = client.put(f"/api/v1/access/accounts/{seed.unauthorized_account_id}/roles",headers=owner,
                          json={"role_ids":[role_id]})
    assert assigned.status_code==200, assigned.text
    calendar_only = ops.unauthorized()
    assert not calendar(calendar_only)["has_operational_notes"]
    assert client.post(route,headers={**calendar_only,"Idempotency-Key":str(uuid4())},json=payload).status_code == 403
    report = client.get(route,headers=owner,params={"report_only":"true"})
    assert [row["id"] for row in report.json()["items"]] == [note_id]
    search = {"q":"  SYNTHETIC deLay " }
    assert client.get(route,headers=calendar_only,params=search).status_code == 403
    assert [row["id"] for row in client.get(route,headers=owner,params=search).json()["items"]] == [note_id]
    assert client.get(route,headers=owner,params={"q":"%"}).json()["items"] == []
    revision_path = route + f"/{note_id}/revisions"
    revision = {"body": "تأخیر اصلاح‌شدهٔ آزمایشی", "reason": "تطبیق زمان تماس", "expected_version": 0}
    assert client.post(revision_path, headers={**calendar_only, "Idempotency-Key": str(uuid4())}, json=revision).status_code == 403
    barrier = Barrier(2)

    def edit(revision_key):
        barrier.wait(timeout=10)
        return client.post(revision_path, headers={**owner, "Idempotency-Key": revision_key}, json=revision)

    edit_keys = [str(uuid4()), str(uuid4())]
    with ThreadPoolExecutor(2) as executor:
        edits = list(executor.map(edit, edit_keys))
    assert sorted(response.status_code for response in edits) == [200, 409], [response.text for response in edits]
    accepted = next(i for i, response in enumerate(edits) if response.status_code == 200)
    assert client.post(revision_path, headers={**owner, "Idempotency-Key": edit_keys[accepted]}, json=revision).json() == {
        "id": note_id, "version": 1, "replayed": True,
    }
    history = client.get(revision_path, headers=owner).json()["items"]
    assert [(row["version"], row["body"], row["reason"]) for row in history] == [
        (1, revision["body"], revision["reason"]), (0, payload["body"], None),
    ]
    current_report = client.get(route, headers=owner, params={"report_only": "true", "q": "تأخیر اصلاح‌شده"}).json()["items"]
    assert [(row["id"], row["body"], row["version"]) for row in current_report] == [(note_id, revision["body"], 1)]
    assert client.get(route, headers=owner, params=search).json()["items"] == []
    reason = {"reason":"Synthetic retraction for an input error"}
    retracted = client.post(route+f"/{note_id}/retract",headers={**owner,"Idempotency-Key":str(uuid4())},json=reason)
    assert retracted.status_code == 200,retracted.text
    stale_revision = client.post(revision_path, headers={**owner, "Idempotency-Key": str(uuid4())},
                                 json={**revision, "expected_version": 1})
    assert stale_revision.status_code == 409 and stale_revision.json()["error"] == "appointment_note_retracted"
    assert not calendar(owner)["has_operational_notes"]
    assert client.get(route,headers=owner,params={"report_only":"true"}).json()["items"] == []
    assert client.get(route,headers=owner,params=search).json()["items"] == []
    events = ops.admin_query("""
        SELECT note_kind,body,retracts_note_id FROM appointment_operational_notes
        WHERE appointment_id=$1 ORDER BY created_at_utc,id
    """, UUID(appointment))
    assert [tuple(row) for row in events]==[("DELAY",payload["body"],None),("RETRACTION",reason["reason"],UUID(note_id))]


def test_retraction_replay_requires_current_author_or_moderator(ops):
    client, owner, seed = ops.client, ops.owner(), ops.seed.base

    def request(method, path, body=None, *, headers=None, key=None, status=200):
        reply = client.request(method, path, json=body, headers={**(headers or owner), "Idempotency-Key": key or str(uuid4())})
        assert reply.status_code == status, reply.text
        return reply.json()

    start = datetime.now(timezone.utc) + timedelta(days=4)
    appointment = request("POST", "/api/v1/appointments", {
        "start_at_utc": start.isoformat(), "end_at_utc": (start + timedelta(minutes=30)).isoformat(),
        "beneficiary_patient_id": str(seed.patient_a_id), "service_id": str(seed.service_no_req_id),
        "resource_ids": [str(seed.resource_a2_id)],
    })["appointment_id"]
    notes = f"/api/v1/appointments/{appointment}/operational-notes"
    original = request("POST", notes, {"body": "Synthetic note written by another user"})["id"]
    other = request("POST", notes, {"body": "Second original note"})["id"]
    role_ids = []
    for code, permissions in (("AUTHOR", [APPOINTMENTS_VIEW_DETAILS, APPOINTMENTS_SCHEDULE_MANUAL]),
                              ("MODERATOR", [APPOINTMENTS_CORRECT_STATUS])):
        role = request("POST", "/api/v1/access/roles", {"role_code": f"H06_NOTE_{code}",
                         "role_name": f"Synthetic note {code}", "permissions": permissions}, status=201)["role_id"]
        role_ids.append(role)
        root = f"/api/v1/access/roles/{role}/permission-scopes"
        for grant in request("GET", root)["permissions"]:
            request("PUT", f"{root}/{grant['code']}", {"expected_revision": grant["revision"],
                    "scopes": [{"scope_mode": "ALL"}]})
    assignments = f"/api/v1/access/accounts/{seed.unauthorized_account_id}/roles"
    request("PUT", assignments, {"role_ids": role_ids})
    session = ops.unauthorized()
    retract, key = f"{notes}/{original}/retract", str(uuid4())
    reason = {"reason": "Synthetic correction"}
    response = request("POST", retract, reason, headers=session, key=key)
    assert request("POST", retract, reason, headers=session, key=key) == {**response, "replayed": True}
    request("PUT", assignments, {"role_ids": role_ids[:1]})
    request("POST", retract, reason, headers=session, key=key, status=403)
    request("POST", f"{notes}/{other}/retract", reason, headers=session, status=403)
    own = request("POST", notes, {"body": "Own note remains editable"}, headers=session)["id"]
    request("POST", f"{notes}/{own}/retract", reason, headers=session)
    request("PUT", assignments, {"role_ids": role_ids})
    assert request("POST", retract, reason, headers=session, key=key) == {**response, "replayed": True}
