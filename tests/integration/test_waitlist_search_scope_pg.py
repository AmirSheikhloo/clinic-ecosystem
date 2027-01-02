"""PG15 coverage for actual waitlist search, scoped count/page and terminal guards."""
from __future__ import annotations

from datetime import datetime, timezone
from urllib.parse import quote_plus

import asyncpg
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from clinic_ecosystem.infrastructure.ops_schema import apply_ops_schema
from clinic_ecosystem.infrastructure.persistence.permissions import PermissionScope
from clinic_ecosystem.infrastructure.persistence.waitlist_ops import SqlWaitlistOps
from clinic_ecosystem.shared_kernel.uuid7 import new_uuid7
from tests.integration.alembic_runner import upgrade_tenant_plane_async
from tests.integration.beta02_seed import seed_beta02_operations
from tests.integration.docker_probe import DOCKER_AVAILABLE, SKIP_REASON

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_waitlist_real_search_count_page_scope_and_terminal(plane_topology):
    if not DOCKER_AVAILABLE:
        pytest.skip(SKIP_REASON)
    await upgrade_tenant_plane_async(plane_topology.cloud_tenant.sqlalchemy_async_url())
    conn = await asyncpg.connect(plane_topology.cloud_tenant.asyncpg_dsn())
    try:
        await conn.execute("SET ROLE db_migrator")
        await apply_ops_schema(conn, explicit=True)
        seed = await seed_beta02_operations(conn)
    finally:
        await conn.close()
    tenant = seed.base.tenant_a_id
    service = seed.base.service_a_id
    user = seed.owner_account_id
    other = seed.base.tenant_b_id
    ep = plane_topology.cloud_tenant
    pwd = plane_topology.passwords["tp_app_login"]
    engine = create_async_engine(
        f"postgresql+asyncpg://tp_app_login:{quote_plus(pwd)}@{ep.host}:{ep.port}/tenant_app"
    )
    factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with factory() as session:
            await session.execute(text("SELECT set_config('app.current_tenant_id', :t, true)"), {"t": str(tenant)})
            ops = SqlWaitlistOps(session)
            marker = f"waitlist-{new_uuid7()}"
            now = datetime.now(timezone.utc)
            ids = []
            # More than one page at limit=2, including a literal percent/underscore.
            for index in range(5):
                ids.append(await ops.create_entry(
                    tenant_id=tenant, patient_id=seed.base.patient_a_id, service_id=service,
                    department_id=None, priority=100 + index, preferred_start_utc=None,
                    preferred_end_utc=None, notes=marker + ("%_" if index == 4 else str(index)),
                    user_id=user, now=now,
                ))
            allowed = [PermissionScope("waitlist", "FILTER", None, service, None)]
            denied = [PermissionScope("waitlist", "FILTER", None, new_uuid7(), None)]
            both = [PermissionScope("waitlist", "FILTER", new_uuid7(), service, None)]
            assert await ops.count_entries(tenant_id=tenant, status="OPEN", q=marker, scopes=allowed) == 5
            assert await ops.status_counts(tenant_id=tenant, q=marker, scopes=allowed) == {"OPEN":5,"CONTACTED":0,"CONVERTED":0,"CANCELLED":0,"EXPIRED":0}
            last = await ops.list_entries(tenant_id=tenant, status="OPEN", q=marker, scopes=allowed, limit=2, offset=4)
            assert [row["id"] for row in last] == [ids[4]]
            literal = await ops.list_entries(tenant_id=tenant, status="OPEN", q=marker + "%_", scopes=allowed, limit=10, offset=0)
            assert [row["id"] for row in literal] == [ids[4]]
            for scopes in ([], denied, both):
                assert await ops.count_entries(tenant_id=tenant, q=marker, scopes=scopes) == 0
                assert sum((await ops.status_counts(tenant_id=tenant, q=marker, scopes=scopes)).values()) == 0
                assert await ops.list_entries(tenant_id=tenant, status=None, q=marker, scopes=scopes, limit=10, offset=0) == []
            assert await ops.count_entries(tenant_id=other, q=marker, scopes=allowed) == 0
            assert await ops.update_status(tenant_id=tenant, entry_id=ids[4], status="EXPIRED", contact_state=None,
                                           user_id=user, expected_version=1, now=now, scopes=denied) is None
            assert await ops.update_status(tenant_id=tenant, entry_id=ids[4], status="EXPIRED", contact_state=None,
                                           user_id=user, expected_version=1, now=now, scopes=allowed) == 2
            assert await ops.update_status(tenant_id=tenant, entry_id=ids[4], status="OPEN", contact_state=None,
                                           user_id=user, expected_version=2, now=now, scopes=allowed) is None
            assert await ops.count_entries(tenant_id=tenant, status="OPEN", q=marker, scopes=allowed) == 4
            assert await ops.count_entries(tenant_id=tenant, status="EXPIRED", q=marker, scopes=allowed) == 1
            assert await ops.status_counts(tenant_id=tenant, q=marker, scopes=allowed) == {"OPEN":4,"CONTACTED":0,"CONVERTED":0,"CANCELLED":0,"EXPIRED":1}
            await session.rollback()
    finally:
        await engine.dispose()
