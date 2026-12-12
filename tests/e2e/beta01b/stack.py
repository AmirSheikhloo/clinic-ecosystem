"""Disposable PG15 + FastAPI + Next.js stack for BETA-01B browser E2E.

Uses Testcontainers PostgreSQL 15 and the existing BETA-01B seed.
Never connects to production. Credentials are kept out of stdout.
"""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote_plus
from uuid import uuid4

import asyncpg

from tests.integration.alembic_runner import upgrade_tenant_plane_async
from tests.integration.beta02_seed import (
    DEPUTY_PASSWORD,
    MANAGER_PASSWORD,
    OWNER_PASSWORD,
    seed_beta02_operations,
)
from tests.integration.conftest import (
    DbEndpoint,
    _bootstrap_cloud,
)
from tests.integration.docker_probe import DOCKER_AVAILABLE, SKIP_REASON

from clinic_ecosystem.infrastructure.demo.crypto_hooks import preview_demo_pii_env
from clinic_ecosystem.infrastructure.demo.loader import load_demo_dataset
from clinic_ecosystem.infrastructure.demo.profiles import DEMO_SEED
from clinic_ecosystem.infrastructure.ops_schema import apply_ops_schema

REPO_ROOT = Path(__file__).resolve().parents[3]
PANEL_DIR = REPO_ROOT / "beta-panel"


SRC_DIR = REPO_ROOT / "src"


def python_path_env(base: dict[str, str] | None = None) -> dict[str, str]:
    """Environment whose PYTHONPATH exposes the src-layout package on every platform."""
    env = dict(os.environ if base is None else base)
    parts = [str(SRC_DIR), str(REPO_ROOT)]
    existing = env.get("PYTHONPATH")
    if existing:
        parts.append(existing)
    env["PYTHONPATH"] = os.pathsep.join(parts)
    return env


def panel_start_command(port: int) -> list[str]:
    """Start `next start` without relying on bare `npm` resolving to npm.cmd on Windows."""
    next_cli = PANEL_DIR / "node_modules" / "next" / "dist" / "bin" / "next"
    node = shutil.which("node")
    if node and next_cli.exists():
        return [node, str(next_cli), "start", "--port", str(port), "--hostname", "127.0.0.1"]
    npm = shutil.which("npm")
    if not npm:
        raise RuntimeError("Node.js/npm was not found on PATH; install Node.js 22 and retry.")
    return [npm, "run", "start", "--", "--port", str(port), "--hostname", "127.0.0.1"]


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _wait_http(url: str, *, timeout_s: float = 90.0) -> None:
    deadline = time.time() + timeout_s
    last_err: Exception | None = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:
                if 200 <= resp.status < 500:
                    return
        except Exception as exc:  # noqa: BLE001 — probe only
            last_err = exc
        time.sleep(0.4)
    raise TimeoutError(f"service not ready at {url}: {last_err}")


@dataclass
class BrowserStack:
    panel_base_url: str
    api_base_url: str
    receptionist_login: str
    receptionist_password: str
    unauthorized_login: str
    unauthorized_password: str
    owner_login: str
    owner_password: str
    manager_login: str
    manager_password: str
    deputy_login: str
    deputy_password: str
    service_name: str
    resource_name: str
    tenant_a_id: str
    artifact_dir: Path
    _cloud: object
    _api_proc: subprocess.Popen[str]
    _panel_proc: subprocess.Popen[str]
    _signing_secret: str

    def write_env_file(self, path: Path) -> None:
        # Playwright reads this; do not print contents.
        # Quote values so shells can `source` the file when names contain spaces.
        def q(value: object) -> str:
            text = str(value)
            return "'" + text.replace("'", "'\"'\"'") + "'"

        path.write_text(
            "\n".join(
                [
                    f"BETA01B_PANEL_BASE_URL={q(self.panel_base_url)}",
                    f"BETA01B_API_BASE_URL={q(self.api_base_url)}",
                    f"BETA01B_RECEPTIONIST_LOGIN={q(self.receptionist_login)}",
                    f"BETA01B_RECEPTIONIST_PASSWORD={q(self.receptionist_password)}",
                    f"BETA01B_UNAUTHORIZED_LOGIN={q(self.unauthorized_login)}",
                    f"BETA01B_UNAUTHORIZED_PASSWORD={q(self.unauthorized_password)}",
                    f"BETA02_OWNER_LOGIN={q(self.owner_login)}",
                    f"BETA02_OWNER_PASSWORD={q(self.owner_password)}",
                    f"BETA02_MANAGER_LOGIN={q(self.manager_login)}",
                    f"BETA02_MANAGER_PASSWORD={q(self.manager_password)}",
                    f"BETA02_DEPUTY_LOGIN={q(self.deputy_login)}",
                    f"BETA02_DEPUTY_PASSWORD={q(self.deputy_password)}",
                    f"BETA01B_SERVICE_NAME={q(self.service_name)}",
                    f"BETA01B_RESOURCE_NAME={q(self.resource_name)}",
                    f"BETA01B_TENANT_A_ID={q(self.tenant_a_id)}",
                    f"BETA01B_ARTIFACT_DIR={q(self.artifact_dir)}",
                ]
            )
            + "\n",
            encoding="utf-8",
        )
        path.chmod(0o600)

    def stop(self) -> None:
        for proc in (self._panel_proc, self._api_proc):
            if proc.poll() is None:
                proc.send_signal(signal.SIGTERM)
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    proc.kill()
        cloud = self._cloud
        try:
            cloud.stop()  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            pass


def require_docker_for_browser_e2e() -> None:
    require = os.environ.get("BETA01B_REQUIRE_BROWSER_E2E", "").strip().lower() in {
        "1",
        "true",
        "yes",
    } or os.environ.get("M0_REQUIRE_DOCKER", "").strip().lower() in {
        "1",
        "true",
        "yes",
    }
    if not DOCKER_AVAILABLE:
        if require:
            raise RuntimeError(
                "BETA-01B browser E2E requires Docker/PostgreSQL 15 Testcontainers, "
                "but Docker is unavailable."
            )
        raise RuntimeError(f"SKIP_BROWSER_E2E: {SKIP_REASON}")


def start_browser_stack(
    *, artifact_dir: Path, default_demo_profile: str = "demo", staff_sessions: bool = False,
) -> BrowserStack:
    require_docker_for_browser_e2e()

    from testcontainers.postgres import PostgresContainer

    artifact_dir.mkdir(parents=True, exist_ok=True)
    passwords = {
        "tp_migrator_login": secrets.token_urlsafe(24),
        "tp_app_login": secrets.token_urlsafe(24),
        "cp_migrator_login": secrets.token_urlsafe(24),
        "cp_app_login": secrets.token_urlsafe(24),
    }
    signing_secret = secrets.token_urlsafe(48)

    cloud = PostgresContainer("postgres:15")
    cloud.start()

    cloud_admin = DbEndpoint(
        host=cloud.get_container_host_ip(),
        port=int(cloud.get_exposed_port(5432)),
        user=cloud.username,
        password=cloud.password,
        database=cloud.dbname,
    )
    asyncio.run(_bootstrap_cloud(cloud_admin, passwords))

    migrator = DbEndpoint(
        host=cloud_admin.host,
        port=cloud_admin.port,
        user="tp_migrator_login",
        password=passwords["tp_migrator_login"],
        database="tenant_app",
    )

    async def _migrate_and_seed():
        await upgrade_tenant_plane_async(migrator.sqlalchemy_async_url())
        # Deterministic non-prod PII keys so demo can seal phones / National IDs.
        for key, value in preview_demo_pii_env(DEMO_SEED).items():
            os.environ.setdefault(key, value)
        # Disposable ACR-D0.11 ops schema (never official Alembic).
        os.environ.setdefault("CLINIC_OPS_SCHEMA_MODE", "disposable")
        demo_profile = os.environ.get("CLINIC_DEMO_PROFILE", "").strip() or default_demo_profile
        conn = await asyncpg.connect(migrator.asyncpg_dsn())
        try:
            await conn.execute("SET ROLE db_migrator")
            ops_apply = await apply_ops_schema(conn, explicit=True)
            (artifact_dir / "ops_schema_apply.json").write_text(
                json.dumps(ops_apply, indent=2) + "\n", encoding="utf-8"
            )
            ops = await seed_beta02_operations(conn)
            demo = await load_demo_dataset(
                conn,
                tenant_id=ops.base.tenant_a_id,
                receptionist_person_id=ops.base.receptionist_person_id,
                receptionist_account_id=ops.base.receptionist_account_id,
                profile=demo_profile,
                seed=DEMO_SEED,
            )
            from clinic_ecosystem.infrastructure.demo.seed_preview_aliases import (
                apply_preview_demo_aliases,
            )

            alias_info = await apply_preview_demo_aliases(
                conn,
                tenant_id=ops.base.tenant_a_id,
                receptionist_login=ops.base.receptionist_login,
            )
            if demo.profile == "acceptance":
                from clinic_ecosystem.infrastructure.demo.acceptance_ops import localize_acceptance_base
                await localize_acceptance_base(conn, ops.base.tenant_a_id)
            else:
                # Keep the finance scenario independent from the clinician-mapping scenario.
                await conn.execute("""
                    INSERT INTO bookable_resources(id,tenant_id,resource_type,resource_name,is_active,created_at_utc)
                    VALUES ($1,$2,'PRACTITIONER','Synthetic commission acceptance',true,now())
                """, uuid4(), ops.base.tenant_a_id)
            return ops, demo, alias_info
        finally:
            await conn.close()

    try:
        ops_seed, demo_result, alias_info = asyncio.run(_migrate_and_seed())
    except BaseException:
        cloud.stop()
        raise
    seed = ops_seed.base
    from clinic_ecosystem.infrastructure.auth.demo_aliases import DEMO_SHARED_PASSWORD

    # Preview uses the shared demo password after alias seed rewrite.
    preview_password = DEMO_SHARED_PASSWORD
    # Persist demo manifest beside artifacts for Product Owner / validation.
    (artifact_dir / "demo_dataset_manifest.json").write_text(
        json.dumps(demo_result.manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    app_url = (
        f"postgresql+asyncpg://{quote_plus('tp_app_login')}:"
        f"{quote_plus(passwords['tp_app_login'])}"
        f"@{cloud_admin.host}:{cloud_admin.port}/tenant_app"
    )

    api_port = _free_port()
    panel_port = _free_port()
    api_base = f"http://127.0.0.1:{api_port}"
    panel_base = f"http://127.0.0.1:{panel_port}"

    guide = artifact_dir / "ACCEPTANCE-FA.md"
    from clinic_ecosystem.infrastructure.demo.acceptance_guide import (
        HISTORICAL_SHARE_DOCUMENT, render_historical_share_document, render_scenario_index,
    )
    share_document = artifact_dir / HISTORICAL_SHARE_DOCUMENT
    if demo_result.profile == "acceptance":
        guide.write_text(render_scenario_index(demo_result.manifest, panel_base), encoding="utf-8")
        share_document.write_text(render_historical_share_document(demo_result.manifest), encoding="utf-8")
    else:
        guide.unlink(missing_ok=True)
        share_document.unlink(missing_ok=True)

    api_env = python_path_env()
    api_env.update(
        {
            "CLINIC_ENV": "test",
            "CLINIC_BETA_AUTH_REALM_ENABLED": "1",
            "CLINIC_BETA_AUTH_REALM_TENANT_ID": str(seed.tenant_a_id),
            "CLINIC_ACCESS_TOKEN_SIGNING_SECRET": signing_secret,
            "CLINIC_DATABASE_URL": app_url,
            "CLINIC_ACCESS_TOKEN_TTL_SECONDS": "900",
            "CLINIC_OPS_SCHEMA_MODE": "disposable",
            "CLINIC_DEMO_ALIASES_ENABLED": "1",
            "CLINIC_DEMO_DISPOSABLE_MARKER": "clinic-ecosystem-synthetic-preview-v1",
            "CLINIC_DEMO_ALIAS_OWNER": ops_seed.owner_login,
            "CLINIC_DEMO_ALIAS_MANAGER": ops_seed.manager_login,
            "CLINIC_DEMO_ALIAS_DEPUTY": ops_seed.deputy_login,
            "CLINIC_DEMO_ALIAS_RECEPTIONIST": seed.receptionist_login,
            "CLINIC_DEMO_ALIAS_HEAD": "head",
            "CLINIC_DEMO_ALIAS_LIMITED": "limited",
            "CLINIC_DEMO_ALIAS_DOCTOR": "doctor",
            "CLINIC_DEMO_ALIAS_CLERK": "clerk",
            "PYTHONUNBUFFERED": "1",
        }
    )
    # Keep the same preview PII keys available to the API process.
    for key, value in preview_demo_pii_env(DEMO_SEED).items():
        api_env.setdefault(key, value)
    if staff_sessions or os.environ.get("CLINIC_E2E_STAFF_SESSIONS") == "1":
        from clinic_ecosystem.infrastructure.auth.access_tokens import generate_preview_staff_key
        api_env["CLINIC_STAFF_SESSION_RSA_PRIVATE_KEY"] = generate_preview_staff_key()
    api_log = (artifact_dir / "api.log").open("w", encoding="utf-8")
    api_proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "clinic_ecosystem.presentation.http.app:create_app",
            "--factory",
            "--host",
            "127.0.0.1",
            "--port",
            str(api_port),
            "--log-level",
            "warning",
        ],
        cwd=str(REPO_ROOT),
        env=api_env,
        stdout=api_log,
        stderr=subprocess.STDOUT,
        text=True,
    )

    panel_env = os.environ.copy()
    panel_env.update(
        {
            "CLINIC_ENV": "test",
            "CLINIC_BETA_PANEL_ENABLED": "1",
            "CLINIC_DEMO_ALIASES_ENABLED": "1",
            "CLINIC_API_BASE_URL": api_base,
            "PORT": str(panel_port),
            "HOSTNAME": "127.0.0.1",
            "NEXT_PUBLIC_CLINIC_DEMO_ALIASES": "1",
        }
    )
    panel_log = (artifact_dir / "panel.log").open("w", encoding="utf-8")
    panel_proc = subprocess.Popen(
        panel_start_command(panel_port),
        cwd=str(PANEL_DIR),
        env=panel_env,
        stdout=panel_log,
        stderr=subprocess.STDOUT,
        text=True,
    )

    stack = BrowserStack(
        panel_base_url=panel_base,
        api_base_url=api_base,
        receptionist_login=seed.receptionist_login,
        receptionist_password=preview_password,
        unauthorized_login=seed.unauthorized_login,
        # Alias seed rewrites clerk-no-perms to the shared demo password.
        unauthorized_password=preview_password,
        owner_login=ops_seed.owner_login,
        owner_password=preview_password,
        manager_login=ops_seed.manager_login,
        manager_password=preview_password,
        deputy_login=ops_seed.deputy_login,
        deputy_password=preview_password,
        service_name="ویزیت آشنایی" if demo_result.profile == "acceptance" else "Tenant A Consultation",
        resource_name="اتاق معاینه پذیرش" if demo_result.profile == "acceptance" else "Room Alpha",
        tenant_a_id=str(seed.tenant_a_id),
        artifact_dir=artifact_dir,
        _cloud=cloud,
        _api_proc=api_proc,
        _panel_proc=panel_proc,
        _signing_secret=signing_secret,
    )
    try:
        _wait_http(f"{api_base}/health", timeout_s=90)
        _wait_http(f"{panel_base}/login", timeout_s=120)
        # Sanity: API login works before browser work.
        payload = json.dumps(
            {
                "login_identifier": seed.receptionist_login,
                "password": preview_password,
            }
        ).encode("utf-8")
        req = urllib.request.Request(
            f"{api_base}/api/v1/auth/login",
            data=payload,
            headers={"content-type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        if body.get("tenant_id") != str(seed.tenant_a_id):
            raise RuntimeError("stack login returned unexpected tenant")
        if "access_token" not in body:
            raise RuntimeError("stack login missing access_token")
    except Exception:
        stack.stop()
        raise
    return stack
