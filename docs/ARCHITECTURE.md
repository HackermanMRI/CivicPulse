# CityPulse architecture

CityPulse (internal name `civicpulse`) lets citizens post two kinds of reports from a phone:

- **Green Guard:** civic problems, each with a photo and GPS.
- **Price Patrol:** market prices.

Every report gets a **credibility** and an **uncertainty** score from a Beta(α, β) evidence model built on seven
components. This file describes how the system is put together. For how to run it, see `README.md`; for feature
status, see `docs/PROGRESS.md`.

## 1. Components

```
Phone / browser ──HTTPS 443──> nginx ──/api──> api (FastAPI) ──> PostgreSQL 16 + PostGIS 3.4
                                 │                 │   │
                          React build,             │   └──> /data/uploads (photos, avatars; volume)
                          /tiles (PMTiles)         ▼
                                              Redis 7 (RQ queue, rate limits, pub/sub)
                                                 ▲        ▲
                         worker (RQ + PyTorch) ──┘        └── scheduler (Python loop)
```

| Container | Image / code | Responsibility |
|---|---|---|
| `nginx` | `frontend/Dockerfile` (Node build → nginx 1.27), `docker/nginx/nginx.conf` | Only public entry (443, 80→443). Serves the React build, `/tiles/` (PMTiles base map), proxies `/api/`, SSE unbuffered on `/api/stream`, CSP and security headers, 30 r/s per-IP limit, 10 MB body limit, no query strings in logs |
| `api` | `backend/Dockerfile`, `backend/app/main.py` | FastAPI app, 13 routers. On start: `alembic upgrade head` (owner role) → `seed-config` → uvicorn (1–4 processes, app role). Port 8000 bound to `127.0.0.1` only |
| `worker` | `backend/Dockerfile.worker` (adds torch), `app/worker/jobs.py` | RQ worker: scoring jobs, ML text/image scores, analytics jobs. Reads `models/` read-only. Runs with `--job-class app.worker.safe_job.SafeJob`: only functions defined in `app.worker.jobs` run |
| `scheduler` | same image, `app/worker/scheduler.py` | Queues jobs: every min `mark_live`, every 5 min `requeue_pending` (oldest first, at most 5 tries per report), hourly `auto_hide`, daily 12:10 AM Dhaka `daily_alerts`, `daily_hotspots`, `collusion_scan` |
| `db` | `postgis/postgis:16-3.4`, `docker/db/01_app_role.sh` | All data. Two roles: `civicpulse_owner` (migrations) and `civicpulse_app` (runtime, no UPDATE/DELETE on `audit_log`) |
| `redis` | `redis:7.4-alpine`, no persistence | Job queue `civicpulse`, rate-limit and failed-login counters, used OTP tickets, open-stream slots, `notify:{user_id}` pub/sub |
| `tools` (profile) | worker image | One-off: `scripts.fetch_models`, E7/E8, `evaluate`, simulations; read-write `models/`, read-only `data/` |

### Backend modules (`backend/app/`)

| Module | Job |
|---|---|
| `routers/` | HTTP API: `auth`, `users` (`/api/me`), `people` (public profiles), `geo` (wards, markets, places), `capture` (capture tokens), `reports`, `feed`, `votes`, `notifications` (+ SSE), `insights` (dashboard), `prices`, `admin`, `health` |
| `core/` | `deps` (current user, roles, device), `tokens` (JWT + refresh rotation), `ratelimit` (Redis, memory fallback), `audit`, `params`, `timeutil` (Asia/Dhaka) |
| `services/` | `pipeline` (DB glue for scoring), `views` (response shapes + blind-voting rule), `photos` (intake), `notify`, `analytics`, `reputation`, `places`, `labels` |
| `scoring/` | Pure maths, no DB: `beta`, `engine`, `components`, `prices`, `reputation`, `hotspots`, `alerts`, `collusion`, `params` (YAML schema) |
| `ml/` | `inference` (zero-shot text encoder + CLIP, lazy torch import), `metrics`, `profile_b`, `simulate` |
| `worker/` | `queue` (enqueue, JSON serializer, inline mode), `jobs`, `scheduler` |
| `demo/` | DEMO seed and reset (synthetic, labelled data) |
| `cli.py`, `research.py` | Admin and research commands (`python -m app.cli ...`) |
| `models/` | SQLAlchemy models (34 tables); schema owned by `alembic/versions/` (0001 frozen SQL, 0002, 0003, 0004 `reports.process_attempts`, 0005 `users.tokens_valid_after`) |

### Frontend (`frontend/src/`)

| Part | Job |
|---|---|
| `App.jsx`, `lib/router.jsx` | Own history router; `/gg/*` Green Guard, `/pp/*` Price Patrol, `/admin*`, `/login`, `/signup`, `/forgot`, `/modules` |
| `lib/api.js`, `lib/store.jsx` | Fetch wrapper: bearer token in memory, refresh on 401, `X-Device-Id`, screen cache; session store |
| `lib/stream.js` | SSE read with `fetch()` (so the bearer header is sent); falls back to polling every 60 s |
| `pages/` | `GreenGuard` (feed, 5-step report form, pinned), `Dashboard` (filters, MapLibre map, charts), `prices/Prices`, `Account` (alerts, profile, feed areas), `People` (public profile, edit profile), `auth/Auth`, `admin/Admin` |
| `components/` | `Report` (card, pop-up, vote flow), `Camera` (getUserMedia + capture tokens), `MapView` + `mapIntensity` (layers, heatmap, 3D, hot zones), `ProfileCover`, `ui` (Radix wrappers) |

## 2. Data flows

### Civic report
1. Camera opens → `POST /api/capture-tokens` → `capture_tokens` row; capture time is fixed now.
2. `POST /api/reports/civic` (multipart). The API locks the user's row, then checks the device, the category, the
   1-per-day limit, the token and GPS. `photos.prepare` checks magic bytes, size and pixels, re-encodes the image and
   computes SHA-256 + pHash, all in memory. `photos.commit_with` writes the file to `/data/uploads/YYYY/MM/` and commits
   the `evidence` and `reports` (`pending`) rows together, removing the file again if the commit fails. Then
   `enqueue("process_report")`.
3. The worker runs `pipeline.process_civic` in this order:
   1. Reuse check. A copied photo auto-hides the report.
   2. Ward: polygon first, else the fallback radius. DEMO reports only use DEMO wards.
   3. Event: same category, ≤ 50 m, ≤ 72 h. Marks the report as a duplicate or a corroboration.
   4. Text and image scores, or "unavailable" when no model is installed.
   5. GPS and metadata scores.
   6. `score_civic`, which builds the displayed and judging views. Writes `scoring_runs`, 14 `trust_scores` rows and
      the report columns, then reputation events, notifications and a re-score of the event's other reports.
4. Reports still `pending` after 2 minutes are re-queued every 5 minutes, oldest first, at most 5 times each
   (`reports.process_attempts`; the last try writes a `report.retry_limit` audit row).

### Vote
`POST /api/reports/{id}/votes`. The server proves the vote mode and moves it **down** to the proven one:
on-spot needs ≤ 100 m plus a fresh verification photo that is not a copy of a stored photo (checked in SQL before
anything is saved); same-ward needs GPS in the ward. A failed upgrade keeps the earlier vote. It stores a `votes` row
with a reputation-based weight (a double tap gets 409), writes the photo file only with the commit, then enqueues
`rescore_report`. The re-score reuses the stored text, image, GPS and metadata scores, recomputes community, history
and reputation, and computes leave-one-out voter outcomes.
3 "Fixed now" votes from 3 different **people** on 3 different devices mark the event Resolved.

### Price report
`POST /api/reports/price` stores `reports` + `price_details` (+ optional photo and receipt). The worker then runs
`process_price`: GPS vs the market radius, metadata, community agreement (±25 %) and reputation.
`update_price_cell` re-scores the cell and flags outliers. It writes `verified_prices`: the median of at least 3
eligible reports. `price_alert_check` notifies users who watch the product when the price moves ±10 % in 7 days.
Hiding a report (admin, or the hourly auto-hide) runs `pipeline.after_visibility_change`: its price cell, or the
other reports of its event, are computed again without it (job `refresh_after_hide`).

### Reads
- Feed `GET /api/feed`: only wards in the user's `user_addresses`. Cards are **blind** (no status, scores or
  reputation) until the viewer votes (`services/views.py`).
- Dashboard: `GET /api/insights/summary|map|grid|hotspots|alerts|pulse`, `/api/wards/shapes`. Counts are
  aggregates. Per-report status is sent only to the reporter, voters and admins. On the map, a single-status filter
  (`supported`, `not_supported`, …) only narrows reports the viewer posted or voted on; `all` and `credible` (W18)
  work as before.
- Notifications: rows in `notifications`. The live push goes through Redis `notify:{user}` **after** the commit
  (a rollback drops it), then `GET /api/stream` (at most 5 open streams per user). A pinned report's new status goes
  only to pinners who may see results.

## 3. Trust boundaries

| Boundary | What is trusted / enforced |
|---|---|
| Internet → nginx | TLS (mkcert), CSP `default-src 'self'` (no inline scripts, `connect-src 'self'`), `X-Frame-Options DENY`, `Cross-Origin-Opener-Policy same-origin`, per-IP rate limit, 10 MB body. Only nginx publishes ports (443, 80); the API port is `127.0.0.1:8000`. `/api/health` through nginx says only `status`; the details are for the direct port |
| Docker networks | `edge` (nginx's published ports), `web` (nginx ↔ api only), `internal` (api, worker, scheduler, tools, db, redis). nginx cannot reach db or redis |
| nginx → API (client IP) | nginx overwrites `X-Real-IP`. The API believes that header only when the connection comes from an address in `TRUSTED_PROXIES` (default: the `nginx` container, resolved by name); uvicorn no longer trusts forwarded headers from everyone. A direct caller on port 8000 is identified by its own address |
| Browser → API | **Nothing the client claims is trusted.** Vote mode is re-proven from GPS and photo; capture time comes from the server-side token; photos are re-encoded from real content; the device id is hashed; prices and dates are re-validated. Request bodies use `extra="forbid"` |
| Device ids (limit) | `X-Device-Id` is a random value the browser makes, so it is a **soft** signal: it stops honest double accounts, not a determined person. Hence: at most 3 new devices per account in 30 days (each audited as `auth.new_device`), and rules that need "different people" (an event resolved by 3 × Fixed now) count distinct voters, not devices. Capture tokens prove when the camera opened, not that the bytes came from the camera; fresh tokens are capped per day (per report for verification photos) |
| Identity | Access JWT (HS256, 15 min, issuer/audience pinned) in memory → `Authorization: Bearer`. Refresh token: HttpOnly SameSite=Strict cookie on `/api/auth`, rotated, reuse revokes the family, except a token rotated ≤ 10 s ago while the family is alive (two tabs refreshing together; the frontend also serialises refreshes with Web Locks). The Origin check on `/refresh` and `/logout` is the CSRF guard. A password reset or a reused refresh token sets `users.tokens_valid_after`, so access tokens (and live streams) issued earlier stop at once. Admins need an OTP on every login; `/login/admin` gives one answer for every failure and refuses suspended admins. OTP tickets work once. Wrong codes are capped per phone and purpose across all codes (10 an hour). Only failed logins are counted: per phone+IP+device (5), per phone (20), per IP (50) in 10 minutes. Deleting an account needs the password |
| OTP delivery | Codes go to the mock SMS gateway (`_deliver`: the api log with `OTP_TO_CONSOLE=true`). `DEV_MODE=true` also shows **sign-up** codes on screen, never reset or admin codes. A sign-up code request answers the same whether or not the number has an account |
| Roles | `require_citizen` (report, vote, capture) vs `require_admin` (`/api/admin/*`). Admins cannot report or vote; suspended → 403 and sessions revoked |
| Object access | Hidden reports → 404 for others. Photos only through `GET /api/photos/{id}` with checks: verification photos only after voting, receipts only for the reporter or an admin. Notifications and addresses are owner-only. A public profile → 404 unless the viewer voted on that person's report. Feed areas are never public |
| Blind voting | Scores, status and reporter reputation are hidden until the viewer has voted (`views.py`). The dashboard map shows presence under the Credible filter (decision W18), not per-report scores; single-status filters apply only to reports the viewer may see. Pinning sends status changes only to pinners who voted. A public profile shows reputation and the credible-report count only to the person and admins |
| API → DB | App role cannot UPDATE/DELETE `audit_log` (plus a DB trigger). Every admin action is audited in the same transaction. The owner (migration) credentials exist only in the api's start script: it unsets them before uvicorn starts, and worker, scheduler and tools get them blanked; no `.env` file is copied into an image (`**/.env` in `.dockerignore`) |
| Worker ↔ models | Weights only from local `models/` in safetensors, `local_files_only=True`, `trust_remote_code=False`, mounted read-only; RQ uses the JSON serializer (no pickle); jobs carry only string ids; the worker's job class refuses any function outside `app.worker.jobs` |
| DEMO ↔ real data | `is_seed` / `is_demo` columns. DEMO accounts vote only on DEMO reports and report only at DEMO markets. DEMO reports use DEMO wards. Research exports refuse DEMO data |
| Uploads | Stored outside the web root with random names. `abs_path` refuses paths outside `UPLOAD_DIR`. A file is written only together with its database row. JPEGs are decoded at reduced size; PNG/WebP are capped at 16 MP; at most 2 decodes at once per API process |
| Research exports | Only reports (and on-the-spot photos) of people whose newest `research_use` consent is granted and whose account is not deleted. CSV cells starting with `= + - @`, a tab or a carriage return get a leading `'` |

## 4. External services and data

| Service | Used for | When |
|---|---|---|
| PostgreSQL 16 + PostGIS 3.4 | All data, spatial queries (`ST_Covers`, `ST_DWithin`, grid) | Runtime |
| Redis 7.4 | RQ queue, rate limits, SSE pub/sub | Runtime (the API still works without it: jobs wait, rate limits fall back to memory, no live push) |
| Hugging Face | Download `openai/clip-vit-base-patch32` and the text encoder (`kazalbrur/bangla-embed-e5-small-banglish`; E7 candidates with `--all`) | Once, `scripts.fetch_models` |
| Protomaps builds | Base-map extract into `tiles/pilot.pmtiles` | Once, manual `pmtiles extract` |
| mkcert | Local HTTPS certificate in `docker/certs/` | Once per machine |
| PyTorch wheel index | CPU or CUDA torch for the worker image (`TORCH_INDEX`) | Image build |
| SMS gateway | **None.** OTP is mocked: codes are printed in the api log (`OTP_TO_CONSOLE=true`); sign-up codes also on screen when `DEV_MODE=true` | — |

No cloud API is called at runtime; the CSP allows only same-origin connections.

## 5. Configuration

| Where | What |
|---|---|
| `.env` (from `.env.example`) | Secrets (`SECRET_KEY`, DB passwords, `IP_HASH_SALT`), `DEV_MODE` (default `false`), `OTP_TO_CONSOLE`, `FRONTEND_ORIGIN`, `TRUSTED_PROXIES`, `COOKIE_SECURE`, `JOBS_INLINE`, `DEVICE`, `TORCH_INDEX`, `DEMO_PASSWORD`, pool sizes |
| `config/civicpulse.yaml` | Every scoring constant, the 7 categories, ML model names. Validated by `scoring/params.py`; its SHA-256 is stored with every scoring run, so **any byte change (even a comment) changes the config hash** |
| `scoring/params.py` `ProfileCfg`, `AuthCfg`, `CaptureCfg`, new fields in `SessionsCfg` / `UploadsCfg` | Defaults kept in code on purpose, so the YAML hash does not change: profile rules; login, OTP, device and stream limits; capture-token caps; the refresh grace window (10 s); the lossless pixel cap (16 MP) and decode slots (2) |
