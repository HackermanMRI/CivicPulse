"""Checks on the deployment files for docs/AUDIT.md (H1, M6, L12, L13).

These files are not inside the api image, so run these tests from the repo on the host:
    cd backend; python -m pytest -q tests/infra
Inside the container they are skipped.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
if not (ROOT / "docker-compose.yml").exists():
    pytest.skip("deployment files are not here (running inside the api image)", allow_module_level=True)

yaml = pytest.importorskip("yaml")


def _compose() -> dict:
    return yaml.safe_load((ROOT / "docker-compose.yml").read_text(encoding="utf-8"))


def _env_example() -> dict[str, str]:
    out = {}
    for line in (ROOT / ".env.example").read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip()
    return out


def test_h1_env_example_does_not_ship_on_screen_codes():
    env = _env_example()
    assert env["DEV_MODE"] == "false"
    assert env.get("OTP_TO_CONSOLE") == "true"          # demos read codes from `docker compose logs api`


def test_m6_owner_password_is_blanked_for_worker_scheduler_and_tools():
    services = _compose()["services"]
    for name in ("worker", "scheduler", "tools"):
        env = services[name].get("environment") or {}
        assert env.get("OWNER_DB_PASSWORD") == "", name
        assert "MIGRATION_DATABASE_URL" not in env, name


def test_m6_api_drops_owner_credentials_before_starting_uvicorn():
    script = (ROOT / "backend" / "docker" / "start-api.sh").read_text(encoding="utf-8")
    unset_at = script.find("unset ")
    assert unset_at != -1, "start-api.sh never unsets the owner credentials"
    unset_line = script[unset_at:script.find("\n", unset_at)]
    for var in ("MIGRATION_DATABASE_URL", "OWNER_DB_PASSWORD"):
        assert var in unset_line
    assert unset_at < script.find("exec uvicorn")


def test_l12_uvicorn_does_not_trust_forwarded_headers_from_everyone():
    script = (ROOT / "backend" / "docker" / "start-api.sh").read_text(encoding="utf-8")
    assert '--forwarded-allow-ips="*"' not in script and "--forwarded-allow-ips='*'" not in script


def test_n2_nginx_cannot_reach_the_database_or_redis():
    services = _compose()["services"]
    nginx = set(services["nginx"]["networks"])
    for name in ("db", "redis", "worker", "scheduler"):
        assert not nginx & set(services[name]["networks"]), name
    assert nginx & set(services["api"]["networks"])                     # but it still reaches the API


def test_n2_worker_runs_only_civicpulse_jobs():
    dockerfile = (ROOT / "backend" / "Dockerfile.worker").read_text(encoding="utf-8")
    cmd = [line for line in dockerfile.splitlines() if line.startswith("CMD")][-1]
    assert "--job-class app.worker.safe_job.SafeJob" in cmd
    assert "--serializer rq.serializers.JSONSerializer" in cmd


def test_n4_frontend_image_installs_exactly_the_lockfile():
    dockerfile = (ROOT / "frontend" / "Dockerfile").read_text(encoding="utf-8")
    assert "package-lock.json" in dockerfile
    assert re.search(r"RUN npm ci\b", dockerfile)
    assert "npm install" not in dockerfile


def test_n7_nginx_isolates_the_browsing_context():
    conf = (ROOT / "docker" / "nginx" / "nginx.conf").read_text(encoding="utf-8")
    assert 'Cross-Origin-Opener-Policy "same-origin" always' in conf


def test_l13_db_init_script_passes_the_password_as_a_psql_variable():
    script = (ROOT / "docker" / "db" / "01_app_role.sh").read_text(encoding="utf-8")
    assert "${APP_DB_PASSWORD}" not in script and "'$APP_DB_PASSWORD'" not in script
    assert re.search(r"-v\s+\w+=\"\$APP_DB_PASSWORD\"", script)
    assert ":'" in script                               # psql quotes the value itself
