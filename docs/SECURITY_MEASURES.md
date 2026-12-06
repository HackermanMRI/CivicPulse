# CityPulse security measures

| | |
|---|---|
| Last updated | 7 Dec 2026 |
| Code | working tree on top of commit `8281921` (`main`), with all fixes below; not committed yet |
| Covers | Every security concern found so far, how and when it was fixed, the risks that are still open, and the plan |
| Details | `docs/AUDIT.md` (each finding in full, with the test that proves the fix), `docs/ARCHITECTURE.md` §3 (trust boundaries) |

**Severity**

| Level | Meaning |
|---|---|
| High | Someone can take over accounts or break a core promise of the app with little effort |
| Medium | A real weakness, but it needs a signed-in user, a special setup or extra steps, or the damage is limited |
| Low | A small gap, a hardening point or a rare edge case |
| Info | Not a weakness in the app; something the owner should know or decide |

## 1. At a glance

| | Count |
|---|---|
| Concerns found and fixed | **40** (3 before the audit, 29 in the first audit, 8 in the second pass) |
| High | 1 found, 1 fixed |
| Medium | 12 found, 12 fixed (counting K1 as Medium) |
| Open risks (accepted, owner decision, or later work) | 21, none High; see §5 |
| Security tests | 30 first-audit tests (`tests/api/test_audit.py`), 9 second-pass tests (`tests/api/test_audit2.py`), 9 deployment-file tests (`tests/infra`), plus the original auth/access tests |
| Last full test run | 7 Dec 2026: **148 passed, 1 skipped** (API + scoring); infra on the host: **9 passed** |
| Dependency scans | `pip-audit` (api image): clean. `npm audit` (frontend): **0 vulnerabilities**. Worker image: 2 packages flagged (open, §5) |

## 2. Timeline

| Date | What happened |
|---|---|
| 21 Sep 2026 | First commit |
| 11 Oct 2026 | Security built in from the start: argon2id passwords, JWT + rotating refresh cookie, blind voting enforced on the server, photo checks, audit log with a limited database role, nginx with HTTPS and CSP. First 32 API and security tests |
| 5 Nov 2026 | `OTP_TO_CONSOLE`: codes go to the api log (the mock SMS gateway) instead of only the screen |
| 26 Nov 2026 | Public profile with a safe avatar upload (re-encoded, EXIF/GPS removed, served only through the API) |
| 29 Nov 2026 | `maplibre-gl` 5.24.0 → 6.20.0 for GHSA-jrc7-96c5-q579 / CVE-2026-85061 |
| 7 Dec 2026 | **First audit** (code read by hand): 29 findings (H1, M1–M9, K1–K5, L1–L13). All fixed the same day, each with a test that failed first. `pip-audit` run; 6 packages upgraded |
| 7 Dec 2026 | **Second pass** (code review **and live tests** on the running stack): 8 more findings (N1–N8), all fixed with tests. `npm audit` run: 0 vulnerabilities. Migration 0005 |

## 3. Security measures in place

### 3.1 Network and server

| Measure | Where |
|---|---|
| nginx is the only public entry (ports 443 and 80 → 443). The API port is bound to `127.0.0.1:8000` | `docker-compose.yml` |
| Three Docker networks: `edge` (published ports), `web` (nginx ↔ api only), `internal` (api, worker, scheduler, tools, db, redis). nginx cannot reach the database or Redis (N2) | `docker-compose.yml` |
| TLS 1.2/1.3 (mkcert certificate); CSP `default-src 'self'` with no inline scripts; `X-Frame-Options DENY`; `nosniff`; `Referrer-Policy same-origin`; `Permissions-Policy`; `Cross-Origin-Opener-Policy same-origin` (N7) | `docker/nginx/nginx.conf` |
| 30 requests/s per IP (burst 60), 10 MB body limit, no query strings in the access log | `docker/nginx/nginx.conf` |
| The API sets the same headers itself (for runs without nginx) and `Cache-Control: no-store` on `/api/` | `app/main.py` |
| `/api/health` through nginx answers only `status`; version details only on the direct port (N6) | `routers/health.py` |
| API docs and CORS only with `DEV_MODE=true` (shipped `false`) | `app/main.py`, `.env.example` |
| api, worker and scheduler run as a non-root user (uid 10001); nginx uses the stock image (master process as root, workers as `nginx`); no `.env` is copied into any image (`**/.env` in `.dockerignore`) | `backend/Dockerfile*`, `.dockerignore` |
| The frontend image installs exactly `package-lock.json` with `npm ci` (N4) | `frontend/Dockerfile` |

### 3.2 Accounts and sessions

| Measure | Values |
|---|---|
| Passwords: argon2id (19 MiB, 2 iterations), a dummy hash so login timing does not reveal which numbers exist; at least 8 characters, not only digits | `security/passwords.py` |
| Access token: JWT HS256, 15 min, algorithm, issuer, audience and type pinned; kept in memory only, never in `localStorage` | `core/tokens.py`, `lib/api.js` |
| Refresh token: 384-bit random, stored as SHA-256, HttpOnly + Secure + SameSite=Strict cookie on `/api/auth`, rotated on each use; reuse of an old one ends the whole family (10 s grace for two tabs, M8). Citizens 30 days, admins 1 day | `core/tokens.py` |
| A password reset or a reused refresh token sets `users.tokens_valid_after`: older access tokens and live streams stop at once (N3) | `core/deps.py`, migration 0005 |
| OTP: 6 digits, 5 minutes, 5 tries per code, stored as an HMAC, row locked; **at most 10 wrong codes per phone and purpose per hour across all codes** (N1); a ticket works once (L5) | `routers/auth.py` |
| Codes are never shown on screen except sign-up codes with `DEV_MODE`; reset and admin codes only reach the "SMS" (the api log) (H1) | `routers/auth.py` |
| A sign-up or reset code request answers the same whether or not the number has an account (L11) | `routers/auth.py` |
| Login limits count only failures: per phone + IP + device (5), per phone (20), per IP (50) in 10 min (L2) | `AuthCfg` in `scoring/params.py` |
| Admins: password **and** an OTP on every login, one answer for every failure, suspended admins refused (M3, L10) | `routers/auth.py` |
| CSRF: the API uses a Bearer header; the cookie routes (`/refresh`, `/logout`) also check `Origin` | `routers/auth.py` |
| One account per device, at most 3 new devices per account in 30 days, each audited (M4) | `routers/auth.py` |
| Deleting an account needs the password (5 tries per 10 min) and anonymises the person (L8) | `routers/users.py` |
| Suspension: refresh tokens revoked, every request refused | `routers/admin.py`, `core/deps.py` |

### 3.3 Access control and privacy

| Measure | Where |
|---|---|
| Roles: `require_citizen` (report, vote, capture) and `require_admin` (all `/api/admin/*`); admins cannot report or vote | `core/deps.py` |
| Owner checks on notifications, addresses, saved posts, price watch; hidden reports give 404 to others | routers |
| Photos are never served by nginx: `/api/photos/{id}` checks rights (verification photos only after voting, receipts only for the reporter and admins); paths outside the upload folder are refused | `routers/reports.py`, `services/photos.py` |
| Blind voting: status, scores, votes and reporter reputation stay hidden until the viewer votes; the map's single-status filters, pinned-report notifications and public profiles follow the same rule (M1, M2, M9) | `services/views.py`, `routers/insights.py`, `routers/people.py` |
| Public profiles open only after you voted on that person's report; phone, consents, feed areas and (unless switched on) email are never public | `routers/people.py` |
| Raw IPs are never stored (salted SHA-256 in the audit log); vote GPS is used only for the check (only distance and in-ward are kept) | `core/audit.py`, `routers/votes.py` |
| Research exports: only people whose newest research consent is "yes", no deleted accounts, no DEMO data; spreadsheet formulas are neutralised (M5) | `research.py` |

### 3.4 Input, uploads and jobs

| Measure | Where |
|---|---|
| Request bodies refuse unknown fields (`extra="forbid"`); dates, prices, coordinates and text lengths re-checked on the server | routers |
| SQL only through the ORM or bound parameters | everywhere |
| Profile website: only `http(s)` with a real host, no quotes; React escapes all text; the only `dangerouslySetInnerHTML` is fixed icon SVG | `routers/users.py`, `components/icons.jsx` |
| Photos: magic bytes, 8 MB, pixel limits (JPEG decoded at reduced size; PNG/WebP ≤ 16 MP), at most 2 decodes at once, Pillow re-encode that drops EXIF/GPS, random file name, file written only with its database row (L4, K3) | `services/photos.py` |
| Copied photos found by SHA-256 + pHash in the database (K5); a copied report photo hides the report, a copied verification photo only weakens that vote | `services/pipeline.py`, `routers/votes.py` |
| Capture tokens: single use, 10 min, per-day and per-report caps (L9) | `routers/capture.py` |
| Daily limits hold under parallel requests (row lock): 1 civic report a day (L1), 1 price report per product, market and day (N5) | `routers/reports.py` |
| Jobs: JSON serializer (no pickle), string ids only; **the worker runs only functions defined in `app.worker.jobs`** (N2); a report that keeps failing stops after 5 tries (L3) | `worker/safe_job.py`, `worker/queue.py`, `worker/jobs.py` |
| ML models only from local safetensors, read-only mount, no remote code | `ml/inference.py`, `docker-compose.yml` |

### 3.5 Data and audit

| Measure | Where |
|---|---|
| Two database roles: the owner (migrations only) and `civicpulse_app` (runtime) with no UPDATE/DELETE on `audit_log`, plus a trigger | migration 0001, `docker/db/01_app_role.sh` |
| The owner password is removed before uvicorn starts and blanked for worker, scheduler and tools (M6) | `backend/docker/start-api.sh`, `docker-compose.yml` |
| Every admin action is audited in the same transaction; so are logins, failed logins, new devices, renames, consent changes and deletions | `core/audit.py` |
| The DB init script passes the app password as a psql variable (L13) | `docker/db/01_app_role.sh` |
| Secrets (`SECRET_KEY` ≥ 32 characters, `IP_HASH_SALT` ≥ 16) have no defaults; the app refuses to start without them | `app/config.py` |

## 4. Concerns found and how they were fixed

### 4.1 Before the audit

| Date | Concern | Fix |
|---|---|---|
| 5 Nov 2026 | OTP codes were only shown on screen | `OTP_TO_CONSOLE` prints them to the api log (mock SMS gateway) |
| 26 Nov 2026 | Profile photos could carry EXIF/GPS or unsafe content | Re-encoded square JPEG, EXIF dropped, random name, served only through the API |
| 29 Nov 2026 | `maplibre-gl` 5.24.0 had GHSA-jrc7-96c5-q579 / CVE-2026-85061 | Upgraded to 6.20.0 |

### 4.2 First audit (found and fixed 7 Dec 2026)

Full write-ups: `docs/AUDIT.md`. Tests: `backend/tests/api/test_audit.py`, `backend/tests/infra/test_deploy_files.py`.

| ID | Severity | Concern | Fix |
|---|---|---|---|
| H1 | **High** | With `DEV_MODE=true` the API returned every OTP (reset and admin too), so anyone could take over any account | Codes only go to the SMS gateway (api log); only sign-up codes on screen with `DEV_MODE`; `.env.example` ships `DEV_MODE=false` |
| M1 | Medium | The dashboard map's status filters revealed every report's status before voting | Single-status filters only narrow reports the viewer posted or voted on |
| M2 | Medium | Pinning a report without voting sent its status changes | Status notifications only to pinners who may see the result |
| M3 | Medium | `/login/admin` let you test admin passwords without the per-phone limit | Same failure limits as `/login`, one answer, password and code checked together, audited |
| M4 | Medium | Client-made device ids let one person fake "3 devices resolve an event" and farm devices | Resolve needs 3 distinct voters; max 3 new devices per account in 30 days, audited |
| M5 | Medium | Research export ignored withdrawn consent; CSV formula injection | Newest consent checked, deleted users left out, risky cells prefixed with `'` |
| M6 | Medium | The owner database password was inside the running app containers (and an old `.env` was baked into images) | Unset before uvicorn, blanked elsewhere, `**/.env` in `.dockerignore` |
| M7 | Medium | starlette 0.41.3 had published DoS fixes missing | `pip-audit`; fastapi 0.165.2, starlette 1.10.0, python-multipart 0.0.34, PyJWT 2.15.1, Pillow 13.0.0, pytest 9.2.0 |
| M8 | Medium | Two tabs refreshing at once logged the user out everywhere | 10 s grace window; frontend refreshes under a Web Lock |
| M9 | Medium | A public profile showed reputation, which then shaped later votes | Reputation and credible count only for the person and admins |
| K1 | Medium | Hiding a report did not recompute its price cell or event | `after_visibility_change` job on admin hide and auto-hide |
| K2 | Low | A failed upgrade vote replaced the earlier vote with a weaker one | Copy check before the replace; earlier vote kept |
| K3 | Low | Failed votes left files and kept the capture token usable (disk filling) | Validate in memory; write files only with the commit |
| K4 | Low | Live push sent before the database commit | Published after commit, dropped on rollback |
| K5 | Low | The photo reuse check loaded every hash on each upload | Hamming distance computed in PostgreSQL |
| L1 | Low | "1 civic report per day" could be raced | User row locked before counting |
| L2 | Low | Anyone could lock a victim out of login and OTP | Only failures count, per source / phone / IP |
| L3 | Low | A report that always failed was re-queued forever | `process_attempts` (migration 0004), max 5, oldest first |
| L4 | Low | Very memory-heavy image decodes | JPEG draft decode, PNG/WebP 16 MP cap, 2 decode slots |
| L5 | Low | OTP tickets could be used more than once | `jti` marked used in Redis |
| L6 | Low | No limit on open live streams | 5 per user |
| L7 | Low | Double taps gave 500 errors | `IntegrityError` → 409 |
| L8 | Low | Account deletion needed no password | Password required, 5 tries per 10 min |
| L9 | Low | Retake limit only enforced if the client asked | Server-side caps on fresh capture tokens |
| L10 | Low | `/login/admin` ignored a suspended admin's state | Refused with the same answer |
| L11 | Low | Sign-up code request revealed which numbers have accounts | Same answer either way (decoy code) |
| L12 | Low | On port 8000 the client IP could be faked | `X-Real-IP` trusted only from `TRUSTED_PROXIES` (nginx); uvicorn no longer trusts everyone |
| L13 | Low | DB init script put the password inside an SQL string | psql variable + `format('%L')` |

### 4.3 Second pass (found and fixed 7 Dec 2026)

Found by code review **and live tests on the running stack**. Tests: `backend/tests/api/test_audit2.py`, `backend/tests/infra/test_deploy_files.py`.

| ID | Severity | Concern | How it was confirmed | Fix |
|---|---|---|---|---|
| N1 | **Medium** | OTP guessing across many codes: about 7,000 guesses a day at a password-reset code (≈ 0.7 % a day to take over an account) | Test: 30 wrong guesses accepted for one phone in under a minute | At most 10 wrong codes per phone and purpose per hour across all codes, then 429 even for the right code (≈ 0.02 % a day) |
| N2 | **Medium** | nginx could reach Redis (no password) and the database, and the worker ran any queued function name. A bug in nginx could become code execution in the worker | Live: nginx reached `redis:6379` and `db:5432`; a queued `platform.node` ran in the worker | nginx only on the `web` network; worker job class allows only `app.worker.jobs` functions; `enqueue()` uses the same rule |
| N3 | Low | Access tokens and live streams kept working up to 15 min after a password reset or a stolen-token alarm | Test: old token still 200 after the reset | `users.tokens_valid_after` (migration 0005), checked on every request and stream |
| N4 | Low | Frontend image ignored `package-lock.json` (sub-dependencies floated on each build) | Read in the Dockerfile | Lockfile copied, `npm ci` |
| N5 | Low | Parallel price reports for the same product, market and day: the second gave a 500 | Test: `[201, 500]` | User row lock: `[201, 429]` |
| N6 | Low | `/api/health` showed anyone the PostGIS build, migration, table count and config hash | Live, through nginx | Through nginx only `status` |
| N7 | Low | No `Cross-Origin-Opener-Policy` | Read in `nginx.conf` | `same-origin` |
| N8 | Low | A failed lookup of `nginx` was cached 60 s, so after each restart everyone shared one IP in the rate limits for about a minute | Live: 3 of 4 API processes did not trust nginx right after the restart | Failed lookup retried after 5 s |

## 5. Unsolved security risks

None of these is High. "Owner" means it needs a decision or an action from the owner; "Accepted" means it is a known limit of the design.

### 5.1 Open: needs an owner decision or action

| # | Risk | Severity | Why it is open | Suggested action |
|---|---|---|---|---|
| R1 | Worker image packages: `transformers` 4.47.1 (many advisories, fixed only in 5.x) and `filelock` 4.2.4 (fixed in 4.3.0) | Medium | A transformers 5 upgrade can change text and image scores, so it needs a re-run of the model checks (E7/E8). The worker is not reachable from the network and loads only local safetensors, which limits the risk | Upgrade `filelock` now; plan the transformers 5 upgrade with an E7/E8 re-run |
| R2 | Redis has no password | Low | Needs a new `.env` value. After N2 only api, worker and scheduler can reach it | Add `REDIS_PASSWORD` to `.env` and `requirepass` to the redis command; put it in `REDIS_URL` |
| R3 | `Files/` (10 files: PDFs, photos, handoff report) is still tracked in git and on GitHub, although `Files/` is in `.gitignore` | Info | Only the owner runs git. No secret was found in them and the photos carry no GPS; `Files/Imp doc.txt` (which holds secrets, P1) was never committed | `git rm -r --cached Files` and commit if they should not be public |
| R4 | Reporter reputation in a report's result view shows the **current** value, so an old report shows today's reputation (a narrow version of M9) | Low | Needs a design decision (T4) | Show the reputation used in that report's last scoring run |
| R5 | Dashboard summary with very narrow filters (one ward, one category, `not_supported`, short window) can show a count of 1 | Low | It is an aggregate, which X1 allows; restricting it changes the numbers for everyone | Hide counts below 3 for non-admins, or accept |
| R6 | The API does not refuse to start with `DEV_MODE=true` on a LAN address | Low | After H1 `DEV_MODE` only shows sign-up codes, which take over nothing; the test container needs `DEV_MODE=true` | Optional start-up warning in the log |
| R7 | Password rules are weak: 8 characters, not only digits; no check against common or leaked passwords | Low | Not asked for yet; the per-phone failure limit (20 per 10 min) stops online guessing | Refuse the top common passwords (a small local list, no network call) |

### 5.2 Accepted: known limits of this design

| # | Risk | Severity | Why it is accepted | What limits it |
|---|---|---|---|---|
| R8 | Device ids are made by the browser, so "one account per device" stops honest users, not a determined one | Medium | A browser app has no device attestation | Max 3 new devices per account in 30 days, audited; rules that need "different people" count voters, not devices |
| R9 | GPS can be spoofed, so an on-the-spot vote or a report location can be faked by a modified phone | Medium | A browser cannot prove its location | 100 m check, fresh capture token, photo reuse check, collusion scan, reputation weights |
| R10 | A capture token proves when the camera opened, not that the photo came from the camera | Low | Same reason | Capture time is a soft signal; per-day and per-report caps |
| R11 | Map presence under the "Credible" filter shows that a report is credible before you vote (decision W18, 29 Nov 2026) | Low | Owner decision | Only presence; the status and scores stay hidden |
| R12 | OTP is mocked: codes are printed in `docker compose logs api` | Low | No SMS gateway for the defence (Q32) | Only people with Docker access on the laptop can read the log; reset and admin codes never reach the screen |
| R13 | No HSTS | Low | The mkcert hostname is local; HSTS would pin browsers to a local certificate | HTTP redirects to HTTPS |
| R14 | Phones must trust the mkcert root certificate | Low | Local pilot setup | Install the root CA only on the pilot phones |
| R15 | At the defence every phone shares one Wi-Fi IP, so per-IP limits are generous (login failures 50, nginx 30 r/s) | Low | Strict per-IP limits would block everyone at once | Per-phone and per-phone+IP+device limits still apply |
| R16 | If Redis is down, rate limits fall back to each API process's memory (weaker: each of up to 4 processes counts separately) | Low | Keeps the app working without Redis | Redis has a health check; the defence stack always runs it |
| R17 | One laptop: no off-machine backups; the database volume, uploads and `exports/` are not encrypted at rest; the audit log has no copy outside the database | Low (pilot) | Pilot scope | Laptop disk encryption (BitLocker); see the plan |
| R18 | The owner role can still change the audit log (it owns the table and the trigger) | Low | Needed for migrations | The owner password never reaches the running app (M6) |
| R19 | A live-stream slot can stay taken up to 16 min if the client disconnects before the stream starts | Low | The slot expires on its own | 5 slots per user |
| R20 | Product photo and receipt share one capture token (A5/P5) | Low | Agreed fix, not started | Listed in `docs/PROGRESS.md` "In progress" |
| R21 | No automated security checks: no CI, no linter, no scheduled `pip-audit`/`npm audit`, no DAST scanner (e.g. OWASP ZAP) | Low | Not set up yet | See the plan |

## 6. Future plan

### 6.1 Before the defence (next 1–2 weeks)

| # | Task | Why |
|---|---|---|
| 1 | Commit the fixes (owner), then run the full test suite and the infra tests again on the committed code | The fixes are only in the working tree |
| 2 | Upgrade `filelock` to 4.3.0 or later in the worker image | R1, easy part |
| 3 | Add a Redis password | R2 |
| 4 | Decide on `Files/` in git | R3 |
| 5 | Check `.env`: `DEV_MODE=false`, `OTP_TO_CONSOLE=true`, `COOKIE_SECURE=true`, `FRONTEND_ORIGIN` lists only the addresses really used | H1, CSRF guard |
| 6 | Run `pip-audit` (api and worker images) and `npm audit` again on the final build | Advisories change over time |
| 7 | One signed-in walk-through on a real phone over the event Wi-Fi (login, report, vote, logout) | The live checks in the second pass were done without signing in a DEMO user |
| 8 | Turn on disk encryption on the laptop and keep `Files/Imp doc.txt` out of any shared folder | R17, P1 |

### 6.2 After the pilot

| # | Task | Why |
|---|---|---|
| 9 | transformers 5 upgrade with an E7/E8 re-run | R1 |
| 10 | Decide R4 (reputation in old results) and R5 (small counts) | Blind-voting promise |
| 11 | Common-password check at sign-up and reset | R7 |
| 12 | A small CI job: the test suite, the infra tests, `pip-audit`, `npm audit` and a secret scan on every push | R21 |
| 13 | An automated scan of the running stack (for example OWASP ZAP baseline) and a Playwright security walk-through (blind view, IDOR, logout) | R21 |
| 14 | Daily encrypted backup of the database and uploads to a second disk; export the audit log daily | R17, R18 |

### 6.3 Before any public (non-pilot) release

| # | Task | Why |
|---|---|---|
| 15 | Real SMS gateway; remove `OTP_TO_CONSOLE` and `DEV_MODE` from the production build | R12 |
| 16 | A real domain with a public certificate and HSTS | R13, R14 |
| 17 | Secrets from a secret store instead of `.env`; a plan to rotate `SECRET_KEY` | Operations |
| 18 | Stronger device and location signals (for example Play Integrity / App Attest in a native app) | R8, R9, R10 |
| 19 | Audit log copied to append-only storage outside the database | R18 |
| 20 | An outside security review or penetration test | Independent check |
| 21 | Privacy review against Bangladesh law (consent texts, retention periods for photos, GPS and research exports) | Personal data |

## 7. How to check the measures yourself

Run from the repo root in PowerShell. Read the owner password into a variable; never print `.env` values.

```powershell
docker compose up -d --build
docker compose exec api python -m pytest -q tests/scoring
docker compose exec -e TEST_DATABASE_URL=postgresql+psycopg2://civicpulse_owner:<OWNER_DB_PASSWORD>@db:5432/civicpulse_test api python -m pytest -q tests/api/test_audit.py tests/api/test_audit2.py
cd backend; python -m pytest -q tests/infra; cd ..
cd frontend; npm audit; cd ..
```

| Live check | Expected |
|---|---|
| `curl.exe -sk https://localhost/api/health` | `{"status":"ok"}` only |
| `curl.exe http://127.0.0.1:8000/api/health` | Full details, `migration 0005` |
| `docker compose exec nginx sh -c "nc -z -w2 redis 6379"` | `bad address 'redis'` (nginx cannot reach Redis) |
| `curl.exe -skI https://localhost/` | CSP, `X-Frame-Options DENY`, `Cross-Origin-Opener-Policy same-origin` |
| `curl.exe -sk https://localhost/api/feed` | 401 |

## 8. When to update this file

Update it (and `docs/AUDIT.md`) whenever one of these happens:

- A new finding, or a fix for one of the open risks in §5.
- A change to login, tokens, OTP, roles, uploads, the blind-voting rule, Docker networks or nginx.
- A new dependency scan result.
- Before the defence and before any release.
