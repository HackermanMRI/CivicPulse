# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Compact rule: keep the API changes and test commands

CityPulse (internal name `civicpulse`): FastAPI + PostGIS + Redis/RQ backend, React 19 + Vite frontend, all run with
Docker Compose. Architecture: `docs/ARCHITECTURE.md`. Feature status and known issues: `docs/PROGRESS.md`.
Older docs (`docs/FEATURE_CHECKLIST.md`, `docs/VERIFY.md`) are partly out of date; **the code is the truth**.

## Working rules (from the owner)

- Never run git branch/commit/push. Edit files only; the owner commits and pushes.
- No source fixes unless the owner asks for them in that turn.
- Explain in easy words; use tables for comparisons; 12-hour times.

## Install and run (Docker is the supported path)

Run every command from the repo root in PowerShell. The first run needs `.env` (copied from `.env.example`) and
`docker/certs/cert.pem` + `key.pem` from mkcert. Both already exist on the owner's machine.

```powershell
docker compose up -d --build          # build images and start nginx, api, worker, scheduler, db, redis
docker compose ps                     # wait for api (healthy)
curl.exe http://127.0.0.1:8000/api/health
docker compose exec api python -m app.cli seed-demo         # DEMO data (DEMO_PASSWORD from .env)
docker compose exec api python -m app.cli reset-demo --yes  # remove DEMO data only
docker compose logs -f api worker scheduler
```

App: https://localhost. DEMO logins are `1700000001/2/3` (typed after the +880) with `DEMO_PASSWORD`.
API docs: https://localhost/api/docs (only when `DEV_MODE=true`).

**Frontend with live reload** (Node 22+): set `COOKIE_SECURE=false` in `.env`, run `docker compose up -d api`, then
`cd frontend; npm install; npm run dev` and open http://localhost:5173. Vite proxies `/api` to `127.0.0.1:8000` and
`/tiles` to `https://localhost`. Set `COOKIE_SECURE=true` again afterwards.

## Tests

The API tests need an **empty** PostGIS database that gets wiped on every run. Never point them at `civicpulse`.

```powershell
docker compose exec db createdb -U civicpulse_owner civicpulse_test        # once
# Scoring/ML unit tests only (no DB needed):
docker compose exec api python -m pytest -q tests/scoring
# Everything (replace <OWNER_DB_PASSWORD> with the value from .env):
docker compose exec -e TEST_DATABASE_URL=postgresql+psycopg2://civicpulse_owner:<OWNER_DB_PASSWORD>@db:5432/civicpulse_test api python -m pytest -q
# One test:
docker compose exec -e TEST_DATABASE_URL=... api python -m pytest -q tests/api/test_reports.py::test_name
# Security-audit tests only (docs/AUDIT.md, one or more per finding ID):
docker compose exec -e TEST_DATABASE_URL=... api python -m pytest -q tests/api/test_audit.py
# Deployment-file tests (compose, start-api.sh, 01_app_role.sh, .env.example); run on the host, they skip in the container:
cd backend; python -m pytest -q tests/infra
```

- Without `TEST_DATABASE_URL` the whole `tests/api` package is skipped. `conftest.py` sets `JOBS_INLINE=true`, so jobs
  run inside the request, and points Redis at a dead address, so rate limits fall back to memory.
- OTP codes in tests: the autouse `sms_outbox` fixture captures `auth._deliver`; read a code with
  `otp_code(response, phone, purpose)`. Don't rely on `dev_code`: the API only returns it for sign-up with `DEV_MODE`.
- `TRUSTED_PROXIES=testclient` in the tests, so `X-Real-IP` set by a test is believed.
- The API image is built from the repo, so **rebuild `api` after you change backend code or tests**:
  `docker compose up -d --build api`.

## Build and lint

- Frontend build: `cd frontend; npm run build` (or `docker compose build nginx`, which runs the same Vite build).
- There is **no linter or formatter configured**: no ESLint, ruff or flake8, even though the source has
  `eslint-disable` and `noqa` comments. Don't claim lint passes.

## Gotchas you can't see from one file

- **Config hash:** `config/civicpulse.yaml` is hashed byte for byte and stored with every scoring run, so even a
  comment edit changes it. Ask before editing. New tunables with defaults go in `scoring/params.py` instead (see
  `ProfileCfg`). Restart `api` and `worker` after a config change.
- **Migrations:** `0001` is frozen SQL (`0001_schema.sql`); add new migrations as Alembic files. The API runs
  `alembic upgrade head` at start (`backend/docker/start-api.sh`) as the owner role, then runs as `civicpulse_app`,
  which has no UPDATE/DELETE on `audit_log`.
- **Jobs:** they take string ids only and use RQ's JSON serializer. Commit before `enqueue(...)`, because the job opens
  its own session. Reports stuck in `pending` mean the worker is down; the scheduler re-queues them every 5 minutes.
- **Blind voting:** what a viewer may see is decided in `services/views.py` (`can_see_results`), not in each router.
  Any new report response must go through `report_cards` / `report_detail`.
- **DEMO separation:** `is_seed` on users and reports, `is_demo` on wards, markets and commodities. DEMO reports only
  match DEMO wards, so a test report from a real GPS position outside the synthetic DEMO wards gets no ward: it shows
  in no feed and triggers no alert.
- **Geography:** loaded geography values are never sent back to PostGIS as parameters. Use the scalar-subquery
  helpers (`pipeline._loc`, `_point`), because GeoAlchemy2 would need Shapely.
- **ML:** the API image has no torch. Text and image scores only come from the worker, and only when `models/` holds
  safetensors weights. Otherwise they are stored as "unavailable" (never faked). After `fetch_models`, run
  `docker compose restart worker`.
- **Line endings:** `.sh`, `.py`, `.yaml` and `.yml` must stay LF (`.gitattributes`); a CRLF `01_app_role.sh` breaks
  the db container.
- **Auth from scripts:** requests need `Authorization: Bearer <access>` plus `X-Device-Id` (16–128 characters) for
  reporting and voting. The refresh cookie is path-scoped to `/api/auth`, and the server checks the `Origin` header
  on `/refresh` and `/logout`.
- **Gitignored local state** that the app needs: `.env`, `docker/certs/`, `models/`, `data/`, `exports/`,
  `tiles/*.pmtiles`, `Files/`.
- **Stale containers after a rebuild:** on this machine (Compose v5.6) `docker compose up -d --build` built new images
  but kept the containers on the old ones. Check with
  `docker inspect -f '{{.Image}}' civicpulse-api-1` against `docker image inspect -f '{{.Id}}' civicpulse-api:latest`,
  and use `docker compose up -d --force-recreate api worker scheduler nginx` when they differ.
- **Owner's `.env`:** `DEV_MODE=false`, so there are no `/api/docs` and no on-screen OTP; `OTP_TO_CONSOLE=true`
  prints codes to `docker compose logs api`. Don't print `.env` values; read the passwords into a shell variable.
- **OTP and `DEV_MODE` (AUDIT H1):** even with `DEV_MODE=true` only a **sign-up** code comes back as `dev_code`.
  Password-reset and admin codes are only in `docker compose logs api` (`OTP_TO_CONSOLE=true`). A sign-up code request
  for a phone that already has an account answers like a real send (a decoy code); a reset for an unknown phone too.
- **Client IP (AUDIT L12):** the API believes `X-Real-IP` only from `TRUSTED_PROXIES` (default `nginx`); uvicorn no
  longer runs with `--forwarded-allow-ips="*"`. Scripts hitting port 8000 directly are limited by their own IP.
- **Rate limits (AUDIT L2, L6, L9, M4):** only failed logins count (per phone + IP + device, per phone, per IP). At most
  3 new devices per account in 30 days, 5 live streams per user, and capped fresh capture tokens. All tunables are in
  `AuthCfg` / `CaptureCfg` in `scoring/params.py`, not the YAML.
- **Owner credentials (AUDIT M6):** `start-api.sh` unsets `OWNER_DB_PASSWORD`, `MIGRATION_DATABASE_URL` and
  `TEST_DATABASE_URL` before uvicorn starts, and compose blanks them for worker, scheduler and tools. So the test command
  must pass `TEST_DATABASE_URL` with `-e` (as above). `.dockerignore` has `**/.env`, so no local `.env` is baked in.

## API changes from the security-audit fixes (7 Dec 2026, `docs/AUDIT.md` "Fix status")

| Endpoint | Change |
|---|---|
| `POST /api/auth/otp/request` | `dev_code` only for `purpose=signup` with `DEV_MODE`; same answer whether or not the account exists |
| `POST /api/auth/login` | Failure-only limits (429); a 4th new device in 30 days → 429; duplicate device race → 409 |
| `POST /api/auth/login/admin` | Same limits; one 401 "Phone number, password or code is wrong." for every failure, suspended/deleted admins included |
| `POST /api/auth/register`, `/password/reset` | An OTP ticket works once (400 "already used"); races → 409 |
| `POST /api/auth/refresh` | A cookie rotated in the last 10 s (`sessions.refresh_grace_seconds`) still works while the family is live |
| `DELETE /api/me` | Needs JSON body `{"password": "..."}`; 403 when wrong, 5 tries per 10 min |
| `GET /api/people/{id}` | `reputation` and `stats.credible_reports` only for the person themself and admins |
| `GET /api/insights/map` | A single-status filter only narrows reports you posted or voted on (admins: all) |
| `GET /api/stream` | 429 above 5 open streams per user |
| `POST /api/capture/token` | 429 above the daily / per-report caps (renewals not counted) |
| `POST /api/reports/{id}/vote` | A failed upgrade (copied photo included) → 422, the earlier vote kept; a copied photo on a new vote downgrades it; race → 409 |
| Uploads | PNG/WebP above 16 MP → 413; 503 when the decode slots stay busy for 30 s |

**Second pass (7 Dec 2026, `docs/AUDIT.md` "Second pass", tests in `tests/api/test_audit2.py`):**

| Endpoint / part | Change |
|---|---|
| `POST /api/auth/otp/verify`, `/login/admin` | More than 10 wrong codes per phone and purpose in an hour → 429, even for the right code (N1) |
| Every signed-in route, `GET /api/stream` | Access tokens issued before a password reset or a refresh-token reuse → 401 (`users.tokens_valid_after`, migration 0005, N3) |
| `POST /api/reports/price` | Parallel duplicates → 429, not 500 (N5) |
| `GET /api/health` | Through nginx only `{"status"}`; the direct port 8000 keeps the details (N6) |
| Worker | Runs only functions defined in `app.worker.jobs` (`--job-class app.worker.safe_job.SafeJob`); nginx is on its own `web` network and cannot reach db or redis (N2) |

## Baseline (7 Dec 2026, code at commit 8281921 on `main`, nothing fixed)

| Check | Command | Result |
|---|---|---|
| Frontend deps | `cd frontend; npm install --no-audit --no-fund` | OK (synced `node_modules` to the lockfile; lockfile unchanged) |
| Frontend build | `cd frontend; npm run build` | **Pass** in ~10 s. Warning: `MapView` chunk 1,131 kB (> 900 kB limit); main chunk 537 kB / 173 kB gzip |
| Docker images | `docker compose build` | **Pass** (api, worker, nginx) |
| Start | `docker compose up -d --force-recreate api worker scheduler nginx` | **Pass**: all 6 up, api healthy |
| Health | `curl.exe http://127.0.0.1:8000/api/health` | `status ok`, `migration 0003`, `tables 36`, `categories 7` |
| Unit tests | `docker compose exec api python -m pytest -q tests/scoring` | **54 passed** (1.5 s) |
| All tests | `docker compose exec -e TEST_DATABASE_URL=...civicpulse_test api python -m pytest -q` | **109 passed**, 1 warning (starlette `BlockingPortal` deprecation), 23 s. The test DB was created on 7 Dec |
| nginx | `https://localhost/` 200, `http://` → 301, `/tiles/pilot.pmtiles` range 206, `/api/feed` without token 401 | **Pass** |
| Worker / scheduler | `docker compose logs worker` | Listening on `civicpulse`; all scheduled jobs `Job OK`; `models_ready` True in the worker (weights present), False in api (expected) |
| UI (browser) | `https://localhost/login`, `/signup` | Render; `/api/wards` 200. Only console error: the expected 401 from the start-up `/api/auth/refresh` with no cookie |
| DEMO data | `docker compose exec -T api python -m app.cli seed-demo` | **Loaded** on 7 Dec 2026 (37 s): 29 users, 5 wards, 3 markets, 9 commodities, 78 civic + 1,042 price reports, 134 votes, 6 hotspots. Real pilot data (27 wards, 28 markets, 8 reports) is still there, kept apart by `is_seed` / `is_demo` |
| Signed-in API | Login as `+8801700000001` and `…02`, then GET `/api/me`, `/feed`, `/me/saved`, `/insights/summary\|map\|grid\|hotspots\|alerts`, `/notifications`, `/me/reputation`, `/reports/{id}`, `/prices/dashboard\|alerts`, `/me/reports?type=price`, `/me/price-watch`, `/markets`, `/commodities`; POST `/auth/refresh`, `/auth/logout` | **Pass**: all 200 (logout 204). Feed 20 cards; report detail is blind (`results_visible=false`, `can_vote=true`); price dashboard 12 cards |
| Signed-in UI | Browser at `https://localhost` as DEMO user 1: feed, report pop-up, dashboard, alerts, profile, Price Patrol | **Pass**: all render; the dashboard numbers match the API (49 / 18 / 1 / 6) and the map draws; the pop-up hides the status until you vote. No console errors apart from the 401 before sign-in |
| Lint | — | None configured |


## After the audit fixes (7 Dec 2026, working tree on top of 8281921, not committed)

| Check | Result |
|---|---|
| Health | `migration 0004`, `tables 36`, `categories 7` |
| All tests | **139 passed, 1 skipped** (the infra module, which only runs on the host), 1 warning (starlette: `httpx` with `TestClient` deprecated), ~48 s |
| Unit tests | 54 passed |
| Infra tests (host) | `cd backend; python -m pytest -q tests/infra`: 5 passed |
| Frontend build | Pass (same chunk-size warning) |
| Packages | `fastapi 0.165.2`, `starlette 1.10.0`, `python-multipart 0.0.34`, `pyjwt 2.15.1`, `pillow 13.0.0`, `pytest 9.2.0`; `pip-audit` on the api image: no known vulnerabilities. Worker image: `transformers` 4.47.1 and `filelock` 4.2.4 still flagged (owner decision, see AUDIT.md "Still open"); models load and score on the new packages |
| Runtime | uvicorn's environment has no owner password; worker and scheduler have it blank; the image has no `/app/.env`; worker jobs OK |


## Commands
- Install: npm ci
- All tests (quiet): npm test -- --silent
- One test file: npx vitest run path/to/file.test.ts
- Lint: npm run lint
- Typecheck: npx tsc --noEmit

## Conventions
- Validate all request bodies with zod schemas in src/schemas/
- Never commit .env; config comes from env vars

## Gotchas
- Integration tests need DATABASE_URL (see .env.example)

## After the second security pass (7 Dec 2026, working tree, not committed)

| Check | Result |
|---|---|
| Health (direct port) | `migration 0005`, `tables 36`, `categories 7`; through nginx only `{"status":"ok"}` |
| All tests | **148 passed, 1 skipped**, 1 warning (starlette `httpx`), ~88 s |
| Infra tests (host) | 9 passed |
| Images | api, worker, nginx rebuilt (`nginx` now with `npm ci`); containers checked against the new image ids |
| Live | nginx cannot resolve `redis` / `db`; a queued `platform.node` job fails with `PermissionError`; real jobs `Job OK` |
