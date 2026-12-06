# CityPulse audit: bugs and security

| | |
|---|---|
| Date | 7 Dec 2026 |
| Code | commit `8281921` on `main` (the only uncommitted changes are docs) |
| Scope | `backend/app` (all routers, `core/`, `services/`, `worker/`, `research.py`, `cli.py`), Docker Compose, nginx, `start-api.sh`, `01_app_role.sh`, migration 0001 (constraints, grants, audit trigger), `.env.example`, frontend `lib/api.js`, `lib/stream.js` and the XSS sinks |
| Method | The code was read by hand. No exploit was run, no test was run and **no source file was changed**. Package versions were read from the running `api` container |
| Fixed | **All 29 findings fixed on 7 Dec 2026** (same day, in the working tree on top of `8281921`). Each one first got a test that failed on the old code. See "Fix status" below |
| Second pass | Same day: code review **and live tests**, 8 more findings (N1–N8), all fixed. See "Second pass" below |
| Already known | `docs/PROGRESS.md` lists P2–P7. They are still in the code and are listed here as K1–K5, so this file is complete, but they are not new |

**Severity**

| Level | Meaning |
|---|---|
| High | Someone can take over accounts or break a core promise of the app with little effort |
| Medium | A real weakness, but it needs a signed-in user, a special setup or extra steps, or the damage is limited |
| Low | A small gap, a hardening point or a rare edge case |

**Confidence**

| Level | Meaning |
|---|---|
| High | Traced line by line in the code; the effect follows directly |
| Medium | The code path is clear, but the effect depends on timing, load, setup or a library version I did not test |

## Summary

| ID | Severity | Finding | Main place | Confidence | Status |
|---|---|---|---|---|---|
| H1 | **High** (Critical while `DEV_MODE=true`) | OTP code is returned in the API answer, so anyone can take over any account, including an admin | `routers/auth.py:104` | High | **Fixed** |
| M1 | Medium | The dashboard map shows each report's exact status before you vote (blind voting is bypassed) | `routers/insights.py:161` | High | **Fixed** |
| M2 | Medium | Pinning a report without voting sends you its status changes (blind voting is bypassed) | `routers/feed.py:68`, `services/pipeline.py:210` | High | **Fixed** |
| M3 | Medium | `/login/admin` lets you guess admin passwords without the per-phone limit | `routers/auth.py:259` | High | **Fixed** |
| M4 | Medium | Device ids are made by the client, so "one account per device" and "3 devices resolve an event" can be faked | `core/deps.py:68`, `services/pipeline.py:357` | High | **Fixed** |
| M5 | Medium | Research export ignores withdrawn research consent; report text can inject spreadsheet formulas | `research.py:42` | High | **Fixed** |
| M6 | Medium | The owner DB password is in the environment of the running api, worker and scheduler | `docker-compose.yml:42` | High | **Fixed** |
| M7 | Medium | starlette 0.41.3 is older than published DoS fixes | `backend/requirements.txt:2` | Medium | **Fixed** |
| M8 | Medium | Two tabs refreshing at once log the user out everywhere | `core/tokens.py:84`, `frontend/src/lib/api.js:50` | Medium | **Fixed** |
| M9 | Medium | A public profile shows reputation, which then shapes votes on that person's later reports | `routers/people.py:43` | High | **Fixed** |
| K1 | Medium | (P2) Hiding a report does not recompute its price cell or event | `routers/admin.py:159` | High | **Fixed** |
| K2 | Low | (P3) An upgrade vote with a copied photo replaces the earlier vote with a weaker one | `routers/votes.py:116` | High | **Fixed** |
| K3 | Low | (P4) Failed votes leave photo files on disk and keep the token usable, so the disk can be filled | `routers/votes.py:98` | High | **Fixed** |
| K4 | Low | (P6) Live push is sent before the database commit | `services/notify.py:27` | High | **Fixed** |
| K5 | Low | (P7) The photo reuse check reads every stored photo hash on each upload | `services/pipeline.py:95` | High | **Fixed** |
| L1 | Low | The "1 civic report per day" check can be raced | `routers/reports.py:66` | High | **Fixed** |
| L2 | Low | Anyone can lock a victim out of login and OTP for 10 minutes at a time | `routers/auth.py:162`, `:227` | High | **Fixed** |
| L3 | Low | A report that always fails is re-queued forever and can starve new ones | `worker/jobs.py:58` | Medium | **Fixed** |
| L4 | Low | The 40-megapixel limit allows very memory-heavy image decodes | `services/photos.py:54` | Medium | **Fixed** |
| L5 | Low | OTP tickets can be used more than once for 15 minutes | `core/tokens.py:54` | High | **Fixed** |
| L6 | Low | No limit on open live streams per user | `routers/notifications.py:93` | Medium | **Fixed** |
| L7 | Low | Two requests at the same moment give a 500 error instead of a clear message | `routers/votes.py:74`, `routers/auth.py:194` | High | **Fixed** |
| L8 | Low | Account deletion needs no password, and the phone can never sign up again | `routers/users.py:243` | Medium | **Fixed** |
| L9 | Low | The retake limit only works if the client asks for it; a capture token does not prove a camera photo | `routers/capture.py:67` | High | **Fixed** |
| L10 | Low | `/login/admin` does not check if the admin is suspended or deleted | `routers/auth.py:259` | High | **Fixed** |
| L11 | Low | The sign-up OTP request tells anyone whether a phone number has an account | `routers/auth.py:165` | High | **Fixed** |
| L12 | Low | On the direct API port, the client IP can be faked | `core/deps.py:63` | High | **Fixed** |
| L13 | Low | The DB init script puts the app password inside an SQL string | `docker/db/01_app_role.sh:9` | High | **Fixed** |


## Fix status (7 Dec 2026)

Every finding below first got a test that **failed on the old code for the reason in this file**, then the root cause
was fixed. API tests: `backend/tests/api/test_audit.py` (30 tests, named after the IDs). Deployment-file tests:
`backend/tests/infra/test_deploy_files.py` (5 tests, run on the host: `cd backend; python -m pytest -q tests/infra`).
Full suite after the fixes: **139 passed, 1 skipped** (the infra module, which skips inside the container), 3 runs
of the audit module in a row all green. Frontend build passes.

| ID | What was changed (root cause) | Test |
|---|---|---|
| H1 | Codes go through `_deliver` (the mock SMS gateway: api log with `OTP_TO_CONSOLE`). With `DEV_MODE` only a **sign-up** code is also put in the answer; reset and admin codes never are. `.env.example` ships `DEV_MODE=false`, `OTP_TO_CONSOLE=true` | `test_h1_…`, `test_h1_env_example_…` |
| M1 | `/api/insights/map`: a single-status filter (`strongly_supported`, `supported`, `uncertain`, `not_supported`) only narrows reports the viewer posted or voted on (admins: all). `all` and `credible` (W18) unchanged | `test_m1_…` |
| M2 | `_notify_status_change` sends `pinned_report_status` only to pinners who may see results (`views.who_can_see_results`, the same rule as `can_see_results`) | `test_m2_…` |
| M3 | `/login/admin` uses the same failure counters as `/login` (per phone + IP + device, per phone, per IP), checks password and code together, gives one answer (`401 Phone number, password or code is wrong.`) and audits `auth.login_failed` | `test_m3_…` |
| M4 | `check_resolved` needs 3 distinct **voters** (and 3 devices). A login from a new device id is capped at 3 new devices per account in 30 days (`429`), each audited as `auth.new_device` (`auth.device_limit` when refused). The limit of client device ids is written down in ARCHITECTURE.md §3 | `test_m4_…` (2 tests) |
| M5 | `research.consenting_users()`: only users whose **newest** `research_use` consent is granted and who are not deleted; also for voters' on-the-spot photos. Every CSV text cell starting with `= + - @`, tab or CR gets a leading `'` (labelling and eval exports). Decision: deleted (anonymised) accounts are left out | `test_m5_…` |
| M6 | `start-api.sh` unsets `MIGRATION_DATABASE_URL`, `OWNER_DB_PASSWORD`, `TEST_DATABASE_URL` after the migration step, before `exec uvicorn`. worker, scheduler and tools get `OWNER_DB_PASSWORD` and `TEST_DATABASE_URL` blanked. `**/.env` added to `.dockerignore`: an old `backend/.env` (with `SECRET_KEY` and `DATABASE_URL`) was being copied into every image as `/app/.env`. Checked live: uvicorn's environment has neither variable and the image has no `.env` | `test_m6_…` (2 tests) |
| M7 | First `starlette==0.50.0` (the two CVEs above). Then `pip-audit` was run in the api image, as suggested: it still listed advisories for starlette 0.50 (fixed only in 1.x), python-multipart 0.0.19, PyJWT 2.10.1, Pillow 11.0.0 and pytest 8.3.4. Now pinned: `fastapi==0.165.2`, `starlette==1.10.0`, `python-multipart==0.0.34`, `pyjwt==2.15.1`, `pillow==13.0.0`, `pytest==9.2.0`. `pip-audit` on the rebuilt api image: **no known vulnerabilities**. No app code needed changing | `test_m7_…` (2 tests; the second checks the lowest fixed version of each package) |
| M8 | `rotate_refresh`: a token rotated ≤ `sessions.refresh_grace_seconds` (10) ago, in a family that still has a live token, gets a fresh sibling instead of revoking the family. Logout, password reset and real reuse still end the family. Frontend: `refresh()` runs under a Web Lock, so tabs refresh one at a time | `test_m8_…`; `test_refresh_rotation_and_reuse_revokes_family` now replays after the window |
| M9 | `/api/people/{id}` sends `reputation` and `stats.credible_reports` only to the person themself and admins. The profile page hides the "Rated credible" tile and the two badges that depend on them | `test_m9_…` |
| K1 | New `pipeline.after_visibility_change` (job `refresh_after_hide`): admin hide recomputes the price cell, or re-scores the other visible reports of the event (`recompute`). The hourly auto-hide calls it too | `test_k1_…` (2 tests) |
| K2 | The copy check runs **before** the earlier vote is replaced; a failed upgrade (copied photo included) answers 422 "… Your earlier vote is kept." | `test_k2_…` |
| K3 | `photos.prepare` validates, re-encodes and hashes in memory; `photos.commit_with` writes the files and commits together (and removes them if the commit fails). Failed votes, failed reports and copied verification photos leave no file | `test_k3_…` |
| K4 | `notify()` queues the push on the session; it is published from the `after_commit` event and dropped on rollback | `test_k4_…` |
| K5 | `pipeline.find_reuse` computes the Hamming distance in PostgreSQL (`bit_count(phash # :p)`), so no hash is loaded into Python. (It still scans the evidence table; fine at pilot scale.) | `test_k5_…` |
| L1 | `submit_civic` locks the user's row (`FOR NO KEY UPDATE`) before counting today's reports | `test_l1_…` (two parallel requests) |
| L2 | Only **failed** logins count, per phone + IP + device id (5), per phone (20) and per IP (50) in 10 minutes; a success clears its own source. OTP requests: per phone + IP (3), per phone (10), per IP (10). All in `AuthCfg` (`scoring/params.py`) so the owner can raise the per-IP limits for the event network | `test_l2_…` |
| L3 | Migration **0004** adds `reports.process_attempts`. `requeue_pending` takes the oldest first, at most 5 tries each, and writes a `report.retry_limit` audit row on the last one | `test_l3_…` |
| L4 | JPEGs are decoded in draft mode (1/2–1/8 size); PNG/WebP are capped at `uploads.max_pixels_lossless` (16 MP); at most `uploads.decode_slots` (2) decodes at once per process. Same for avatars. `uploads.max_pixels` in the YAML is unchanged (hash) | `test_l4_…` |
| L5 | `use_otp_ticket` marks the ticket's `jti` used in Redis (memory fallback), right before register / password reset save | `test_l5_…` |
| L6 | `GET /api/stream` takes one of `auth.streams_per_user` (5) slots in Redis (expires on its own) and releases it when the stream ends; `429` when full. Not added: an nginx `limit_conn` per IP, because at the defence every phone shares one IP | `test_l6_…` |
| L7 | `IntegrityError` on a vote, sign-up or new-device login is answered with 409 instead of 500 | `test_l7_…` (vote and sign-up) |
| L8 | `DELETE /api/me` needs `{"password": …}` (403 when wrong, 5 tries per 10 min, audited `user.delete_failed`). The profile page asks for it in a dialog. **Decision:** device rows stay linked to the deleted account (anti-Sybil, C11); the dialog now says the phone can't be used for a new account | `test_l8_…` |
| L9 | Fresh capture tokens (anything but a renewal) are capped: `report` 10 a day, `price_photo` 60 a day, `verification` 6 per report (`CaptureCfg`). Capture time is documented as a soft signal | `test_l9_…` |
| L10 | `/login/admin` refuses suspended and deleted admins (same 401 as other failures) | `test_l10_…` |
| L11 | A sign-up code request for a number that already has an account answers exactly like a real send (with `DEV_MODE`, a decoy code that never works); the api log says no code was sent | `test_l11_…` |
| L12 | `client_ip` believes `X-Real-IP` only from `TRUSTED_PROXIES` (default `nginx`, resolved by name and cached for a minute). `start-api.sh` drops `--proxy-headers --forwarded-allow-ips="*"`, so uvicorn trusts forwarded headers only from 127.0.0.1 (its default). Checked live: through nginx the real IP is used; a direct caller with a fake header is not believed | `test_l12_…`, `test_l12_uvicorn_…` |
| L13 | `01_app_role.sh` passes the password with `psql -v app_pw=…` and builds the statement with `format('%L', :'app_pw')` + `\gexec`. Checked live with the test password `it's "odd"; DROP TABLE x; --`: the old script stopped the database's first start (`unrecognized role option "s"`); the new one creates the role and the app can log in with that password | `test_l13_…` |

**Still open / decisions for the owner**

| Item | Why it is left |
|---|---|
| Dashboard summary with very narrow filters | `/api/insights/summary` with `status=not_supported`, one ward, one category and a short window can still show a count of 1. It is an aggregate, which X1 allows; restricting it would change the dashboard numbers for everyone |
| Reporter reputation in a report's result view | After you vote on a report you see its reporter's **current** reputation there (by design, T4). Re-opening an old report later therefore shows the reputation as it is now: the same signal M9 removed from the profile, through a narrower door. Fixing it means showing the reputation used in that report's last scoring run instead; needs an owner decision |
| Start-up refusal for `DEV_MODE=true` on a LAN address | Not added: after H1, `DEV_MODE` only shows sign-up codes, which take over nothing, and the test container itself runs with `DEV_MODE=true` and a non-localhost `FRONTEND_ORIGIN` |
| `pip-audit` on the **worker** image | Not part of this audit (M7 is the api image). It lists `transformers` 4.47.1 (43 advisories, fixed only in the 5.x line), `filelock` 4.2.4 (fixed in 4.3.0), and pip/setuptools from the base image; torch was skipped (installed from the PyTorch index). The worker is not reachable from the network and loads only local safetensors (S2), but a transformers 5 upgrade can change the text and image scores, so it needs an owner decision and a re-run of the model checks (E7/E8) |
| `npm audit` | Run in the second pass (7 Dec 2026): **0 vulnerabilities** with the current `package-lock.json`. Run it and `pip-audit` again before the defence build |

---

## Second pass (7 Dec 2026, after the fixes above)

A second review of the whole working tree (all routers, `core/`, `services/`, worker, Compose, nginx, Dockerfiles,
frontend API client) **plus live tests against the running stack**. It found 8 new issues (N1–N8); all are fixed. Each
API finding first got a test that failed on the code above (`tests/api/test_audit2.py`); the deployment findings got
host tests in `tests/infra/test_deploy_files.py`. N8 was found while checking the N6 fix live; its test was written
together with the fix.

| ID | Severity | Finding | How it was confirmed | Fix | Test |
|---|---|---|---|---|---|
| N1 | **Medium** | OTP guessing across many codes. Each code allows 5 tries, but a new code (asked from new IPs) gives 5 more: up to 50 guesses per 10 min per phone, about 7,000 a day (≈ 0.7 % a day to hit a 6-digit **password-reset** code, so a full account takeover over a few weeks) | Test: 30 wrong guesses accepted for one phone in under a minute | Wrong codes are also counted per phone and purpose across all codes: at most `auth.otp_fail_per_phone` (10) per `otp_fail_window_s` (1 h), then 429 even for the right code. ≈ 240 guesses a day at most (≈ 0.02 %) | `test_n1_…` (2) |
| N2 | **Medium** (defence in depth) | nginx (the public container) shared the `internal` network with Redis (no password) and PostgreSQL, and the RQ worker runs **any** function name a queued job carries (`os.system` included). A bug in nginx would have meant code execution in the worker | Live: `nc` from nginx reached `redis:6379` and `db:5432`; a job `platform.node` queued in Redis ran in the worker and returned its host name | nginx is only on `web` (shared with the api) and `edge`. The worker starts with `--job-class app.worker.safe_job.SafeJob`, which runs only public functions defined in `app.worker.jobs` (`PermissionError` otherwise); `enqueue()` uses the same rule. Checked live: nginx can no longer resolve `redis` or `db`; `platform.node` now fails with `PermissionError`, real jobs still run | `test_n2_…` (2 API, 2 infra) |
| N3 | Low | Access tokens (15 min) and live streams kept working after a password reset, and after a stolen refresh token was detected | Test: the old token still got 200 after the reset | Migration **0005** adds `users.tokens_valid_after`; it is set on password reset and on refresh-token reuse, and every request and `/api/stream` refuses tokens issued earlier | `test_n3_…` |
| N4 | Low (supply chain) | The frontend image copied only `package.json` and ran `npm install`, so every build resolved sub-dependencies afresh instead of using `package-lock.json` | Read in `frontend/Dockerfile` | Copy the lockfile and `npm ci` (exact versions and integrity hashes; fails if the two files disagree). The nginx image builds with it | `test_n4_…` (infra) |
| N5 | Low | "1 price report per product, market and day" could be raced; the second request got a **500** | Test: two parallel requests gave `[201, 500]` | The same user-row lock as civic reports (L1) before the count: now `[201, 429]` | `test_n5_…` |
| N6 | Low | `/api/health` told anyone on the network the PostGIS build, migration, table count and config hash | Live: `https://localhost/api/health` showed them | Through nginx only `{"status": …}`; the direct port `127.0.0.1:8000` and the Docker health check keep the details | `test_n6_…` (2) |
| N7 | Low (hardening) | No `Cross-Origin-Opener-Policy` | Read in `nginx.conf` | `Cross-Origin-Opener-Policy: same-origin` (checked live) | `test_n7_…` (infra) |
| N8 | Low | `_trusted_proxies` cached a failed lookup of `nginx` for 60 s. The API starts before nginx, so for about a minute after each restart some API processes did not trust nginx: every visitor shared nginx's IP in the per-IP limits (and N6 still showed details) | Live: 3 of 4 API processes answered as if the caller were not nginx right after the restart; 0 of 40 a few minutes later | A failed lookup is retried after 5 s; a good one is kept 60 s | `test_n8_…` |

Full suite after the second pass: **148 passed, 1 skipped** (the infra module, which only runs on the host); host
infra tests: **9 passed**. Live after the rebuild: all 6 containers up, api healthy, migration `0005`, worker jobs OK,
`/api/feed` without a token 401, the SPA 200.

**Checked again in this pass and found OK:** JWT handling (algorithm pinned, `iss`/`aud`/`typ` checked), refresh
rotation and grace window, admin login, OTP tickets, account deletion, every IDOR path (notifications, addresses,
saved posts, price watch, photos, avatars, people), blind-voting views (`views.py`, map, notifications), uploads
(magic bytes, pixel caps, re-encode), SQL (ORM or bound parameters only), the SPA route, CORS, the CSRF guard,
frontend sinks (only fixed icon SVG; the profile link is `http(s)` only with `rel="noopener noreferrer"`), photo
blob cache (cleared on sign-out), nginx TLS and headers, and secrets in tracked files and in git history (none).

**For the owner (not changed, your call):**

| Item | Why |
|---|---|
| `Files/` is still tracked in git | `.gitignore` lists `Files/`, but the 10 files committed before that (PDFs, photos, the 4 Nov handoff report) are still tracked and on GitHub. None holds a secret and the photos carry no GPS, but if they should not be public: `git rm -r --cached Files` and commit. `Files/Imp doc.txt` was never committed |
| Redis has no password | After N2 only api, worker and scheduler can reach it. A `requirepass` would need a new `.env` value, so it is left out |
| Password rules | At least 8 characters, not only digits. No check against common passwords; the per-phone failure limit (20 per 10 min) is what stops guessing |
| Feed areas (A1) | `POST /api/me/addresses` still has no cap of 20. It is bounded by the number of wards × 3 kinds, so it is not a security issue; it stays on the PROGRESS.md list |

---

## High

### H1. `DEV_MODE=true` gives away every OTP, so any account can be taken over

- **Where:** `backend/app/routers/auth.py:104-105` (`out["dev_code"] = code`), `:159-170` (`/otp/request`),
  `:300-313` (`/password/reset`), `:238-240` and `:259-270` (admin OTP); `.env.example:19` (`DEV_MODE=true`).
- **Root cause:** with `DEV_MODE=true`, `_send_otp` puts the real code in the HTTP answer. The code goes to whoever
  asked for it, not to the phone owner. The `reset` purpose sends a code for any phone that has an account.
- **Impact:** anyone who can reach the site (for example everyone on the defence Wi-Fi) can:
  1. `POST /api/auth/otp/request {phone: <victim>, purpose: "reset"}` and read `dev_code`;
  2. `POST /otp/verify` to get a reset ticket, then `POST /password/reset` with a new password;
  3. for an admin, `POST /login`, which answers with the admin `dev_code`, then `POST /login/admin`.

  That is a full takeover of any citizen or admin account. Today the owner's `.env` has `DEV_MODE=false`, so the
  live machine is **not** exposed. But `.env.example` ships `true`, and `docs/ARCHITECTURE.md` calls this the
  "defence build".
- **Severity:** High; Critical whenever `DEV_MODE=true` on a network other people use.
- **Suggested fix:** never return the code for `purpose="reset"` or for the admin login. Better: split this into its
  own flag (for example `OTP_ON_SCREEN`) that is allowed only when the request comes from `127.0.0.1`. Ship
  `.env.example` with `DEV_MODE=false` and use `OTP_TO_CONSOLE=true` for demos (it is already supported). Make the
  API refuse to start with `DEV_MODE=true` while `FRONTEND_ORIGIN` holds a non-localhost address.
- **Confidence:** High.

---

## Medium

### M1. The dashboard map tells you each report's status before you vote

- **Where:** `backend/app/routers/insights.py:56` (`StatusFilter`), `:63-71` (`_result_filters`), `:161-192`
  (`/api/insights/map`).
- **Root cause:** `/map` takes `status=strongly_supported|supported|uncertain|not_supported`. It returns the id and
  exact position of every visible civic report in the whole city that has that status. Only the status *label* is
  hidden from people who have not voted.
- **Impact:** with 4 calls (one per status), any signed-in user learns the exact status of every report, then opens
  `/api/reports/{id}` for the photo and text. Blind voting (T4) breaks for anyone who tries. The map also ignores
  the feed's "only my wards" rule. Decision W18 accepted that *presence under the Credible filter* shows
  credibility, but the single-status filters (especially `not_supported` and `uncertain`) go further than that.
- **Severity:** Medium (it breaks a core promise, but it is partly accepted by W18).
- **Suggested fix:** for viewers who have not voted, accept only `all` and `credible` and refuse the single-status
  values (or apply them only to reports the viewer voted on, posted, or to admins). Re-check that W18 still says
  what the owner wants.
- **Confidence:** High.

### M2. Pinning a report without voting sends you its status changes

- **Where:** `backend/app/routers/feed.py:68-74` (`PUT /api/reports/{id}/saved`: only needs `visible_report`),
  `backend/app/services/pipeline.py:201-213` (`_notify_status_change` → `pinned_report_status` with `status`).
- **Root cause:** anyone can pin any visible report. When the status changes, every user who pinned it gets a
  notification with the new status (`"A ... report you pinned is now Supported."`). The code never checks if they
  voted.
- **Impact:** a user who pins a report and does not vote learns its status on every later change (after votes, a
  corroboration or a restore). The very first status is not sent, because changes from `pending` are skipped. This
  is a second way around blind voting.
- **Severity:** Medium.
- **Suggested fix:** in `_notify_status_change`, send `pinned_report_status` only to pinners who can see results
  (voted on the report, or admin). Or send a neutral text ("A report you pinned was updated") with no status.
- **Confidence:** High.

### M3. Admin password guessing through `/login/admin`

- **Where:** `backend/app/routers/auth.py:259-270`.
- **Root cause:** `/login/admin` checks the password **before** the OTP and answers differently: a wrong password
  gives 401 `"Phone number or password is wrong."`, and a right password with no valid code gives 400 (`"This code
  has expired..."` or `"That code is wrong..."`). It has only the per-IP limit (20 per 10 min). It does **not** have
  the per-phone limit that `/login` has (`:228`), and it writes no `auth.login_failed` audit row.
- **Impact:** an attacker can use `/login/admin` to test admin passwords, with no per-phone cap and no trace in the
  audit log. Spreading the guesses over many IPs raises the rate. The OTP is still needed to get in, but the
  password, the first factor, leaks.
- **Severity:** Medium.
- **Suggested fix:** add `ratelimit.enforce(f"login:phone:{phone}", ...)` with the same key as `/login`. Return one
  answer for every failure. Audit failures. Check the OTP and the password together and refuse when no admin OTP
  is outstanding for that phone.
- **Confidence:** High.

### M4. Device ids come from the client, so device rules can be faked

- **Where:** `backend/app/core/deps.py:68-84`, `backend/app/routers/auth.py:241-250` (login adds any new device to
  the user), `backend/app/services/pipeline.py:357-372` (`check_resolved` counts devices),
  `frontend/src/lib/api.js:18-30` (the id is a random value in `localStorage`).
- **Root cause:** `X-Device-Id` is any 16–128 character string the client sends. A user who sends a new id at login
  gets a new `Device` row with no limit. `check_resolved` marks an event Resolved after 3 "Fixed now" on-the-spot
  votes from **3 different devices**, not from 3 different people.
- **Impact:**
  - "One account per device" (C11) only stops honest users. A new account just sends a new id.
  - One person can resolve an event alone if the event holds at least 3 reports by other people. They vote "Fixed
    now" on each report, from a different device id each time (they still have to pass the 100 m GPS check and take
    fresh photos). A resolved event freezes the status of all its reports (N3) and leaves hotspots and alerts.
  - The collusion and corroboration rules that look at `device_id` (`pipeline.py:164`) are just as weak.
- **Severity:** Medium (a known limit of a browser-only app, but `check_resolved` makes it worse than it needs to be).
- **Suggested fix:** in `check_resolved`, count distinct `Vote.voter_id` (and maybe also distinct devices). Cap the
  devices per user (for example 3) and audit new devices. Write the limit of client device ids down in
  ARCHITECTURE.md (trust boundaries).
- **Confidence:** High for the code path; the real-world effect depends on GPS spoofing.

### M5. Research export ignores withdrawn consent; report text can inject spreadsheet formulas

- **Where:** `backend/app/research.py:42-46` (`real_reports`), `:51-94` (`export_for_labelling`), `:195-243`
  (`export_eval`); consent changes at `backend/app/routers/users.py:294-300`.
- **Root cause:** `real_reports` filters only `is_seed` and `pending`. It never reads the newest `consents` row for
  `research_use`, so a user who switched research use **off** is still exported. That includes GPS position, photos
  (also voters' verification photos) and description. Deleted (anonymised) users' reports are exported too. The
  `description` is written to CSV as it is: a text that starts with `=`, `+`, `-` or `@` becomes a formula when an
  annotator opens `reports.csv` in Excel or LibreOffice.
- **Impact:** data from people who said no goes into research files (a privacy and consent problem). The formula
  injection can open links or leak cells on the annotator's computer.
- **Severity:** Medium.
- **Suggested fix:** join each report's user and keep only users whose newest `research_use` consent is `granted`
  (also check voters for verification photos). Decide and write down whether deleted users are kept. Before writing
  CSV text cells, put a `'` in front of values that start with `= + - @` or a tab.
- **Confidence:** High.

### M6. The owner database password is inside the running app containers

- **Where:** `docker-compose.yml:42` (`env_file: .env` for `api`), `:45` (`MIGRATION_DATABASE_URL` with the owner
  password), `:68` (worker), `:82` (scheduler); `backend/docker/start-api.sh:4` and `:11` (uvicorn starts with the
  same environment); `.env.example:9` (`OWNER_DB_PASSWORD` is in `.env`).
- **Root cause:** the owner credentials are only needed for `alembic upgrade head`, but every container gets the
  whole `.env`, and uvicorn inherits it.
- **Impact:** the "app role cannot UPDATE/DELETE `audit_log`" boundary in ARCHITECTURE.md §3 only holds while the app
  process is never taken over. Any code execution, or a bug that leaks environment variables, in api, worker or
  scheduler gets the owner role. The table owner can drop the audit trigger and rewrite the log.
- **Severity:** Medium (defence in depth).
- **Suggested fix:** do not give `OWNER_DB_PASSWORD` to worker and scheduler (use `environment:` lists instead of
  the whole `env_file`, or a separate env file). In `start-api.sh`, `unset MIGRATION_DATABASE_URL OWNER_DB_PASSWORD`
  after `alembic upgrade head` and `seed-config`, or run migrations in a one-off `migrate` service.
- **Confidence:** High.

### M7. starlette 0.41.3 is older than published DoS fixes

- **Where:** `backend/requirements.txt:2-3` (`fastapi==0.115.6`, which pins starlette `<0.42`). The `api` container
  has `starlette==0.41.3`.
- **Root cause / impact (from my knowledge of the advisories, not tested here):**
  - CVE-2025-54121 (fixed in starlette 0.47.2): a large multipart upload that rolls over to disk can block the event
    loop. The report, vote and avatar uploads are multipart.
  - CVE-2025-62727 (fixed in 0.49.1): a crafted `Range` header on `FileResponse` costs a lot of CPU. `/api/photos/{id}`
    and `/api/people/{id}/avatar` use `FileResponse` (sign-in needed); the `STATIC_DIR` SPA route does not need it.
- **Severity:** Medium (denial of service; most paths need a signed-in user).
- **Suggested fix:** run `pip-audit` in the api image (PROGRESS.md already lists it as not done). Upgrade FastAPI to
  a release that allows starlette ≥ 0.49.1, then run the full test suite.
- **Confidence:** Medium (version confirmed; check the advisory details with `pip-audit`).

### M8. Two tabs refreshing at once log the user out everywhere

- **Where:** `backend/app/core/tokens.py:84-106` (`rotate_refresh`), `frontend/src/lib/api.js:50-64`.
- **Root cause:** each refresh rotates the token, and using an already-rotated token revokes the whole family. The
  frontend shares one refresh call per **tab** (`refreshing`), not across tabs. When two tabs start together (the
  app calls `/api/auth/refresh` on start-up), both send the same cookie. The second request waits on the
  `FOR UPDATE` lock, sees `revoked_at` set, and revokes the family.
- **Impact:** users who open two tabs or restore a browser session are logged out at random. Each time, a
  misleading `auth.refresh_reuse` audit row ("token used again") is written.
- **Severity:** Medium (correctness and usability; it also hides real reuse alerts in noise).
- **Suggested fix:** allow a short grace window. If the token was rotated less than about 10 seconds ago, answer
  with a new access token for its replacement (`replaced_by`) instead of revoking. Or share the refresh across tabs
  in the frontend (`BroadcastChannel` or the Web Locks API).
- **Confidence:** Medium (depends on timing; the code path is clear).

### M9. A public profile shows reputation that then shapes later votes

- **Where:** `backend/app/routers/people.py:28-54` (`can_view`: "voted on **any** report of this person"; the answer
  includes `reputation` and `stats`), `backend/app/routers/users.py:136-146` (`profile_stats`: `credible_reports`,
  counts).
- **Root cause:** after one vote on a person's report, the voter can see that person's reputation and how many of
  their reports are credible, for good. The module docstring says "a profile can never shape a vote", but it can
  shape votes on the same person's **next** reports.
- **Impact:** reporter reputation is meant to be hidden until the vote (`views.py`, T4). Regular voters in a ward
  will know the reputation of regular reporters before voting on their new reports.
- **Severity:** Medium (it weakens blind voting; the owner may decide this is acceptable).
- **Suggested fix:** leave `reputation` and `credible_reports` out of `/api/people/{id}` for viewers other than the
  person themself and admins. Or ask the owner and write the decision down.
- **Confidence:** High (code trace); whether it matters is a design call.

---

## Known issues still in the code (from `docs/PROGRESS.md`)

| ID | PROGRESS id | Where | What happens | Severity |
|---|---|---|---|---|
| K1 | P2 / A2 | `routers/admin.py:159-172`, `services/pipeline.py:495-506` | Admin hide and hourly auto-hide change `visibility` but do not re-run `update_price_cell` or the event's other reports. A hidden price report keeps counting in `verified_prices` (and in alerts) until another report arrives in that cell | Medium | **Fixed** |
| K2 | P3 / A3 | `routers/votes.py:116-143` | On an upgrade, the old vote is replaced first. If the new photo turns out to be a copy, the new vote drops to `same_ward`/`far_away`, so the user loses their earlier (maybe better) vote | Low | **Fixed** |
| K3 | P4 / A4 | `routers/votes.py:98`, `:107-110`, `:140`; `routers/reports.py:73`, `:132-133` | `photos.intake` writes the file **before** the checks that can fail (`422 Fixed now…`, `Upgrade failed…`). The rollback also undoes `tok.used_at`, so **the same capture token can be sent again and again**, writing a new file each time (limited only by `votes.burst_per_minute` = 10/min). A matched copy is deleted from the DB (`db.delete(ev)`) but its file stays. Over time, an attacker can fill the disk | Low (Medium if the disk is small) | **Fixed** |
| K4 | P6 / A6 | `services/notify.py:27-31` | `_publish` pushes to Redis inside the transaction. If the job then fails, the user saw a notification that does not exist | Low | **Fixed** |
| K5 | P7 | `services/pipeline.py:95-104` | `_reuse_hit` loads every `evidence.phash` and compares them in Python, on every report and every on-the-spot vote. This runs inside the vote request, so it gets slower as photos pile up | Low | **Fixed** |

---

## Low

### L1. The "1 civic report per day" check can be raced
- **Where:** `routers/reports.py:66-70`, insert at `:76-82`.
- **Root cause:** count first, insert later, with no lock and no unique constraint. Two requests sent at the same
  moment (each with its own capture token; 10 tokens per minute are allowed) both see `0`.
- **Impact:** a user can post more than one civic report per day.
- **Fix:** lock the user row (`SELECT ... FOR UPDATE` on `users`) before counting, or add a unique index on
  `(user_id, Dhaka day)` for civic reports.
- **Confidence:** High.

### L2. Anyone can lock a victim out of login and OTP
- **Where:** `routers/auth.py:162-163` (OTP: 3 per phone per 10 min), `:227-228` (login: 10 per phone and 20 per IP
  per 10 min); `docker/nginx/nginx.conf:14` notes that every phone at the defence shares one Wi-Fi IP.
- **Root cause:** the per-phone limits count every request, including other people's wrong guesses.
- **Impact:** an attacker who knows a phone number can stop that person from logging in, signing up or resetting a
  password, 10 minutes at a time, again and again. On a shared Wi-Fi, 20 wrong logins block **everyone** behind that
  IP.
- **Fix:** count only failed logins per phone, and reset the count on success. Add a short delay instead of a hard
  block. Use a bigger per-IP limit for a known event network.
- **Confidence:** High.

### L3. A report that always fails is re-queued forever
- **Where:** `worker/jobs.py:58-68` (`requeue_pending`), `:16-33` (`process_report`).
- **Root cause:** a report whose job raises an error (bad data, missing category, model crash outside the
  `try`) stays `pending` and is queued again every 5 minutes. The query takes 200 rows with **no `ORDER BY`**.
- **Impact:** the jobs fail over and over. With 200 or more such reports, new pending reports may never be picked
  up.
- **Fix:** count attempts (a column or `job.meta`), mark the report `failed` after N tries, and `ORDER BY
  submitted_at`.
- **Confidence:** Medium.

### L4. Very memory-heavy image decodes are allowed
- **Where:** `services/photos.py:54-73`, `:111-135`; `config/civicpulse.yaml` `uploads.max_pixels: 40000000`.
- **Root cause:** a small, highly compressed PNG or WebP (well under 8 MB) can decode to 40 megapixels, about 120 MB
  as RGB. `exif_transpose` and `convert` make more copies before `thumbnail`.
- **Impact:** a few uploads at the same time (a signed-in user with capture tokens, or avatars: 10 per hour) can
  push the api container out of memory.
- **Fix:** lower `max_pixels` to about the camera's real maximum (for example 16 MP); use `Image.draft()` for JPEG;
  limit how many uploads run at once.
- **Confidence:** Medium.

### L5. OTP tickets can be used more than once
- **Where:** `core/tokens.py:54-67`; `routers/auth.py:300-313`.
- **Root cause:** the ticket has a `jti`, but it is never stored or checked, so a reset ticket works for its whole
  15 minutes.
- **Impact:** small: whoever holds the ticket can reset the password again within 15 minutes.
- **Fix:** store used `jti` values (Redis with a 15-minute expiry) and refuse them a second time.
- **Confidence:** High.

### L6. No limit on open live streams per user
- **Where:** `routers/notifications.py:93-139`; `docker/nginx/nginx.conf:50-60` (`/api/stream` has no `limit_req`).
- **Root cause:** each stream holds a connection and its own Redis connection for up to 15 minutes, with no cap.
- **Impact:** one signed-in user can open hundreds of streams and use up connections.
- **Fix:** add `limit_conn` per IP for `/api/stream` in nginx, and/or a per-user counter in Redis.
- **Confidence:** Medium.

### L7. Two requests at the same moment give a 500 error
- **Where:** `routers/votes.py:74-77` (first vote: `FOR UPDATE` finds no row, so nothing is locked; the unique index
  `uq_active_vote` stops the second insert); `routers/auth.py:194-208` (`users_phone_key`,
  `devices_device_hash_key`).
- **Impact:** a double tap gives a 500 error instead of "You already voted". The data stays correct.
- **Fix:** catch `IntegrityError` and answer 409.
- **Confidence:** High.

### L8. Account deletion: no password check, and the phone can never sign up again
- **Where:** `routers/users.py:243-263`; `routers/auth.py:196-199`.
- **Root cause:** `DELETE /api/me` needs only an access token. The `devices` row stays linked to the deleted user,
  so a new sign-up from the same browser hits "One account per device".
- **Impact:** a stolen 15-minute access token can delete an account for good. A user who deletes their account
  cannot come back on the same phone. I am not sure if that is intended (it may be anti-Sybil).
- **Fix:** ask for the password (or an OTP) before deleting. Decide whether device rows should be released, and
  write the decision down.
- **Confidence:** Medium.

### L9. Retake limit and capture time are only partly enforced
- **Where:** `routers/capture.py:67-84`.
- **Root cause:** `retake_index` grows only if the client sends `retake_of`. A client that asks for a fresh token
  each time is never limited. The token proves *when the camera screen was opened*, not that the uploaded bytes came
  from the camera (a gallery file can be sent).
- **Impact:** the retake limit and the metadata (capture-gap) score can be gamed by a modified client.
- **Fix:** limit tokens per purpose per hour on the server (or per report for `verification`). Write down that
  capture time is a soft signal.
- **Confidence:** High.

### L10. `/login/admin` does not check the account state
- **Where:** `routers/auth.py:259-270`.
- **Root cause:** the query filters only on `role="admin"`, not on `state`.
- **Impact:** small: a suspended admin who still has a valid OTP gets a refresh cookie and an access token, but every
  later request is refused by `_load_user`.
- **Fix:** refuse when `user.state != "active"`.
- **Confidence:** High.

### L11. The sign-up OTP request reveals which numbers have accounts
- **Where:** `routers/auth.py:165-166`.
- **Root cause:** `purpose="signup"` answers 409 for numbers that have an account. The `reset` branch hides this on
  purpose; sign-up does not.
- **Impact:** limited by 10 requests per IP per 10 minutes, but anyone can check whether a phone number uses the app.
- **Fix:** accept the risk (it is common for sign-up), or answer "sent" every time and tell the owner by SMS.
- **Confidence:** High.

### L12. On the direct API port, the client IP can be faked
- **Where:** `core/deps.py:63-65` (trusts `X-Real-IP`), `backend/docker/start-api.sh:11`
  (`--forwarded-allow-ips="*"`), `docker-compose.yml:53` (port `127.0.0.1:8000`).
- **Root cause:** nginx overwrites `X-Real-IP`, so traffic through nginx is safe. A client that talks to port 8000
  directly can set any IP.
- **Impact:** only on this computer (the port is bound to localhost): rate limits per IP and audit IP hashes can be
  faked.
- **Fix:** trust `X-Real-IP` only when `request.client.host` is the nginx container; set `--forwarded-allow-ips` to
  the Docker network instead of `*`.
- **Confidence:** High.

### L13. The DB init script puts the app password inside an SQL string
- **Where:** `docker/db/01_app_role.sh:9` (`PASSWORD '${APP_DB_PASSWORD}'`).
- **Root cause:** shell interpolation inside an SQL literal.
- **Impact:** a password that contains `'` breaks the first start of the database (or runs extra SQL). Only the
  operator sets it, so the risk is low.
- **Fix:** use `psql -v pw="$APP_DB_PASSWORD"` and `PASSWORD :'pw'`.
- **Confidence:** High.

---

## Checked and found OK

| Area | What I checked |
|---|---|
| SQL injection | All queries use the ORM or bound parameters (`GRID_SQL`, `WARD_SHAPES_SQL`). The one f-string SQL (`demo/seed.py:459`) uses fixed table and column names only |
| Path traversal | `photos.abs_path` resolves the path and refuses anything outside `UPLOAD_DIR`; the SPA route (`main.py:54-61`) checks `static_root in target.parents`; upload names are random |
| XSS | The profile `website` allows only `http(s)` with a real host and no quotes (`users.py:85-98`); React escapes all text; `dangerouslySetInnerHTML` is used only for fixed icon SVG (`components/icons.jsx`); the CSP has no `unsafe-inline` script |
| CSRF | The API uses `Authorization: Bearer`, which a browser does not send on its own; the refresh cookie is `HttpOnly`, `SameSite=Strict`, path `/api/auth`, plus an `Origin` check |
| Tokens and passwords | JWT algorithm, issuer and audience are pinned, and `typ` is checked; refresh tokens are 384-bit and stored as SHA-256; argon2id at the OWASP minimum; a dummy hash evens out login timing; OTP: 6 digits, 5 tries, hashed with HMAC, row locked |
| Access control (IDOR) | Owner checks on notifications, addresses, saved posts and price watch; `visible_report` gives 404 for hidden reports; the photo route checks vote and receipt rights; all `/api/admin/*` routes use `require_admin`; admins cannot report or vote |
| Uploads | Magic bytes, size limit, pixel limit, Pillow re-encode (drops EXIF/GPS), served as `image/jpeg` with `nosniff` |
| Jobs and models | RQ uses the JSON serializer (no pickle); jobs take string ids only and the job name must exist; models load from local safetensors only |
| Audit log | The app role has no UPDATE/DELETE, plus a trigger (see M6 for the limit) |
| Transport and headers | nginx: TLS 1.2/1.3, CSP, `X-Frame-Options DENY`, `nosniff`, no query strings in logs; CORS is only on in `DEV_MODE` |
| Secrets in code | None found in tracked source; `SECRET_KEY` and `IP_HASH_SALT` have no defaults. (`Files/Imp doc.txt`, P1, is handled by the owner) |

## Not covered (limits of this audit)

- No dynamic testing: nothing was exploited, and no test was run.
- `pip-audit` and `npm audit` were not run during the audit (see M7). `pip-audit` was run later, with the fixes. The frontend dependencies are recent pinned versions, and Vite
  is only used at build time.
- The scoring maths (`scoring/`) was not re-derived; only its database glue (`services/pipeline.py`) was read.
- Frontend pages were only spot-checked (links, HTML sinks, token handling); the DEMO seed and reset code was skimmed.
- Severity assumes the setup in `docs/ARCHITECTURE.md` (one laptop, LAN phones, nginx in front).
