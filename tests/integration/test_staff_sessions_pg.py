"""Staff-session lifecycle under the real tenant runtime role on PostgreSQL 15."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import jwt
import pytest

from tests.integration.beta02_seed import OWNER_PASSWORD
from tests.integration.beta02_support import make_ops_stack

AUTH = "/api/v1/auth"
pytestmark = pytest.mark.integration


@pytest.fixture(scope="module")
def ops(isolated_plane_topology):
    yield from make_ops_stack(isolated_plane_topology, disposable_ops=True, staff_sessions=True)


def login(ops, *, receptionist=False):
    base = ops.seed.base
    identifier = base.receptionist_login if receptionist else ops.seed.owner_login
    password = base.receptionist_password if receptionist else OWNER_PASSWORD
    response = ops.client.post(f"{AUTH}/login", json={"login_identifier": identifier, "password": password})
    assert response.status_code == 200, response.text
    data = response.json()
    assert jwt.get_unverified_header(data["access_token"])["alg"] == "RS256"
    assert 0 < data["expires_in"] <= 900
    return data


def bearer(data):
    return {"Authorization": f"Bearer {data['access_token']}"}


def renew(ops, data):
    return ops.client.post(f"{AUTH}/session/refresh", json={"credential": data["refresh_credential"]})


def test_activity_logout_and_reuse(ops):
    first = login(ops)
    for _ in range(3):
        current = renew(ops, first)
        assert current.status_code == 200, current.text
        latest = current.json()
        assert latest["refresh_credential"] != first["refresh_credential"]
        assert latest["idle_expires_at_utc"] == first["idle_expires_at_utc"]
        assert latest["absolute_expires_at_utc"] == first["absolute_expires_at_utc"]
        first = latest
    updated = ops.client.post(f"{AUTH}/session/activity", headers=bearer(first))
    assert updated.status_code == 200, updated.text
    assert updated.json()["idle_expires_at_utc"] > first["idle_expires_at_utc"]
    assert updated.json()["absolute_expires_at_utc"] == first["absolute_expires_at_utc"]
    assert ops.client.get(f"{AUTH}/me", headers=bearer(first)).status_code == 200
    logout = ops.client.post(f"{AUTH}/session/logout", json={"credential": first["refresh_credential"]})
    assert logout.status_code == 204, logout.text
    assert renew(ops, first).status_code == 401
    assert ops.client.get(f"{AUTH}/me", headers=bearer(first)).status_code == 401


def test_parallel_refresh_commits_family_revocation(ops):
    original = login(ops)
    other_family = login(ops)
    barrier = Barrier(2)

    def try_renew(_):
        barrier.wait(timeout=10)
        return renew(ops, original)

    with ThreadPoolExecutor(2) as workers:
        responses = list(workers.map(try_renew, range(2)))
    assert sorted(result.status_code for result in responses) == [200, 401]
    rotated = next(result.json() for result in responses if result.status_code == 200)
    assert ops.client.get(f"{AUTH}/me", headers=bearer(rotated)).status_code == 401
    assert renew(ops, rotated).status_code == 401
    assert ops.client.get(f"{AUTH}/me", headers=bearer(other_family)).status_code == 200
    rows = ops.admin_query("SELECT revoked_reason FROM staff_sessions WHERE idle_expires_at = $1::text::timestamptz",
                           original["idle_expires_at_utc"])
    assert [row["revoked_reason"] for row in rows] == ["credential_reuse"]


@pytest.mark.parametrize("absolute", [True, False])
def test_expiration_without_activity(ops, absolute):
    data = login(ops)
    if absolute:
        ops.admin_query("""
            UPDATE staff_sessions SET started_at=now()-interval '13 hours',
                idle_expires_at=now()-interval '1 minute', absolute_expires_at=now()-interval '1 minute'
            WHERE idle_expires_at=$1::text::timestamptz
        """, data["idle_expires_at_utc"])
    else:
        ops.admin_query("UPDATE staff_sessions SET idle_expires_at=now()-interval '1 minute' "
                        "WHERE idle_expires_at=$1::text::timestamptz", data["idle_expires_at_utc"])
    result = renew(ops, data)
    assert result.status_code == 401, result.text
    assert result.json()["detail"]["error"] == ("absolute_expired" if absolute else "idle_expired")
    assert ops.client.get(f"{AUTH}/me", headers=bearer(data)).status_code == 401


def test_suspension_revokes_family_even_after_reactivation(ops):
    staff = login(ops, receptionist=True)
    owner = login(ops)
    path = f"/api/v1/access/accounts/{staff['account_id']}/status"
    version = ops.admin_query("SELECT aggregate_version FROM user_accounts WHERE id=$1::text::uuid",
                              staff["account_id"])[0]["aggregate_version"]
    suspended = ops.client.put(path, headers={**bearer(owner), "If-Match": f'"{version}"'},
                               json={"is_active": False})
    assert suspended.status_code == 200, suspended.text
    assert renew(ops, staff).status_code == 401
    active = ops.client.put(path, headers={**bearer(owner), "If-Match": f'"{version + 1}"'},
                            json={"is_active": True})
    assert active.status_code == 200, active.text
    assert renew(ops, staff).status_code == 401
    assert ops.client.get(f"{AUTH}/me", headers=bearer(login(ops, receptionist=True))).status_code == 200


def test_administrator_can_end_sessions_without_suspending_account(ops):
    owner = login(ops)
    staff = login(ops, receptionist=True)
    path = f"/api/v1/access/accounts/{staff['account_id']}/revoke-sessions"
    assert ops.client.post(path, headers=bearer(staff)).status_code == 403
    result = ops.client.post(path, headers=bearer(owner))
    assert result.status_code == 200, result.text
    assert result.json()["revoked_sessions"] >= 1
    assert renew(ops, staff).status_code == 401
    assert ops.client.get(f"{AUTH}/me", headers=bearer(login(ops, receptionist=True))).status_code == 200
