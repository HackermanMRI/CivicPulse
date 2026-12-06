# CityPulse progress

Status as of **7 Dec 2026**, from a full read of the code. It replaces the older `docs/FEATURE_CHECKLIST.md`
(last updated 11 Oct 2026), which is out of date in several places (see "Docs out of date" below).

**Decisions from the owner (7 Dec 2026):**
- When docs and code disagree, **the code is right**: the docs are updated to match it.
- Feed areas: enforce **at most 20, always** (at sign-up and on the Feed areas page).
- Category text examples and CLIP prompts: **the review is done**. 3 examples (Bangla, English, Banglish) and
  1 prompt per category are final.

## Done

| Area | What works | Where |
|---|---|---|
| Stack | 6-container Docker Compose, nginx HTTPS + CSP, `tools` profile, GPU override | `docker-compose*.yml`, `docker/` |
| Database | 34 tables, migrations 0001 (frozen SQL) → 0002 (profile fields) → 0003 (profile location, interests dropped) → 0004 (`reports.process_attempts`, re-queue limit) → 0005 (`users.tokens_valid_after`); audit trigger; limited app role | `backend/alembic/` |
| Accounts | Sign-up with mock OTP (5 steps; codes go to `docker compose logs api`, and with `DEV_MODE` a sign-up code is also shown on screen), login, admin OTP on every login, rotating refresh cookie with a 10 s grace for parallel tabs, logout, forgot password, one account per device (at most 3 new devices per account in 30 days), 3 consents, account deletion (anonymise, password needed); failure-only login limits | `routers/auth.py`, `routers/users.py` |
| Photos | Capture tokens, magic bytes, size/pixel limits, re-encode, SHA-256 + pHash reuse check, authorised photo route | `routers/capture.py`, `services/photos.py` |
| Green Guard | 5-step report form, 1 per day, ward lookup, events (50 m / 72 h), feed with keyset pages and filters, pins, abuse reports | `routers/reports.py`, `routers/feed.py`, `pages/GreenGuard.jsx` |
| Voting | Blind voting, server-proven mode, upgrade to on-the-spot only, verification photos as comments, "3 × Fixed now" resolves | `routers/votes.py`, `components/Report.jsx` |
| Scoring | Beta model F0–F22, displayed vs judging, gate, leave-one-out, flags, hourly auto-hide, reputation with decay | `scoring/`, `services/pipeline.py` |
| Price Patrol | Verified price (median of ≥ 3), outliers, cards, 7-day change, history, compare, ±10 % alerts, watch list, Explore (7 days) | `routers/prices.py`, `pages/prices/Prices.jsx` |
| Analytics | Hotspots (DBSCAN), emerging-issue alerts, collusion scan, live days | `services/analytics.py` |
| Dashboard | KPIs; filters for period (7 / 30 days / this year), category, status, ward, show resolved; MapLibre markers, clusters, heatmap with "weight by severity", hot zones, 3D columns, time-lapse; hotspots, emerging issues, per category, per day, ward comparison | `routers/insights.py`, `pages/Dashboard.jsx` |
| Notifications | New report in your ward, status changes (own and pinned), emerging issues, price alerts; tabs, unread counts, SSE with polling fallback | `routers/notifications.py`, `lib/stream.js` |
| Profile v2 | Avatar, bio/occupation/website, public email switch, profile location (district → thana/upazila), animated cover, private Feed areas page, public profiles only after voting, admin clear-profile | `routers/users.py`, `routers/people.py`, `pages/People.jsx`, `components/ProfileCover.jsx` |
| Admin | Overview, collusion alerts (solve with outcome + note), report review (displayed/judging tables, runs, votes, abuse), hide/restore with reason, suspend/reinstate, audit log | `routers/admin.py`, `pages/admin/Admin.jsx` |
| DEMO data | Seed through the real pipeline, reset keeps real data, strict separation | `app/demo/`, `docs/DEMO_DATA.md` |
| Research tools | Labelling export/import, Cohen's κ, final labels, eval export with split, reference-price import, `evaluate.py`, simulations E4/E5/E10 | `app/research.py`, `backend/scripts/` |
| Model choice | E7 run on 50 samples; text encoder `kazalbrur/bangla-embed-e5-small-banglish` set in config; E8-lite CLIP check done | `config/civicpulse.yaml`, `scripts/e7_*.py`, `scripts/e8_*.py` |
| Tests | 54 scoring/ML unit tests + 94 API tests (these need a PostGIS test DB; 30 of them are the security-audit tests in `test_audit.py`, 9 the second-pass tests in `test_audit2.py`): **148 passed, 1 skipped** on 7 Dec 2026. Plus 9 deployment-file tests run on the host (`tests/infra`). The frontend build passes (baseline in `CLAUDE.md`) | `backend/tests/` |
| Security audit | All 29 findings of `docs/AUDIT.md` (H1, M1–M9, K1–K5, L1–L13) fixed on 7 Dec 2026, each with a test that failed first; `pip-audit` clean for the api image. Second pass the same day (code + live tests): N1–N8 fixed (OTP guessing cap, nginx network isolation + worker job allow-list, tokens end on password reset, lockfile build, price race, health details, COOP, proxy lookup retry) | `docs/AUDIT.md` "Fix status", "Second pass" |

## In progress (agreed, not started)

These fixes were agreed on 7 Dec 2026. A2, A3, A4 and A6 were done the same day as part of the security audit
(K1, K2, K3, K4 in `docs/AUDIT.md`); the rest are **not done yet**:

| ID | Fix | Files |
|---|---|---|
| A1 | Enforce at most 20 feed areas on `POST /api/me/addresses` (sign-up already limits to 20) | `routers/users.py`, `scoring/params.py` |
| A5 / P5 | Product photo and receipt each need their own capture token; nginx body limit 10 → 20 MB | `routers/reports.py`, `pages/prices/Prices.jsx`, `docker/nginx/nginx.conf` |
| B | Frontend: admin overview only for admins; "See my reports" link; "Show on map" inside the dashboard; camera permission before capture token; remove dead code | `pages/admin/Admin.jsx`, `pages/GreenGuard.jsx`, `pages/Dashboard.jsx`, `components/Camera.jsx` |
| C | Bring `FEATURE_CHECKLIST.md`, `MODELS_AND_DATA.md`, `VERIFY.md`, `README.md` and the profile spec up to date | `docs/`, `README.md` |

## Missing / blocked

| What | Why / blocked on |
|---|---|
| Real pilot wards, markets, commodities | Only hand-run psql files at the repo root (`pilot_wards.sql` reads `/tmp/narayanganj_wards.geojson`, which is not in the repo; markets are `source='osm'`, `verified=false`). No CLI import command |
| TCB / DAM reference band data | Import command exists; the CSV doesn't |
| Pilot labels and evaluation (E1–E3, E6–E9, E11, E12), τ tuning, profile-B fit | Need pilot data and two annotators' labels |
| SMS gateway | Out of scope; OTP stays mocked |
| Bangla UI | Names are stored in both languages; the UI is English only ("planned") |
| Automated browser tests (Playwright) | The walk-through was run once; the script is not in the repo |
| Migration downgrade test, feed-area tests | Not written |
| `npm audit` review, WCAG 2.2 AA / Lighthouse audit, phone end-to-end on the real network | Not done. (`pip-audit` was run on 7 Dec 2026: the api image is clean after the M7 upgrades; the worker image still has `transformers` 4.47.1 and `filelock` 4.2.4 advisories, see AUDIT "Still open") |
| Spec update (H-1) | The full spec file is not in this repo |

## Known issues (found 7 Dec 2026)

| ID | Issue |
|---|---|
| P1 | `Files/Imp doc.txt` holds secrets in plain text. **Handled by the owner:** `Files/` is now in `.gitignore` |
| P2, P3, P4, P6 | **Fixed** 7 Dec 2026 (AUDIT K1, K2, K3, K4) |
| P5 | See "In progress" above |
| P7 | **Fixed** 7 Dec 2026 (AUDIT K5): the Hamming distance is computed in PostgreSQL; it still scans the evidence table, which is fine at pilot scale |
| P8 | A citizen opening `/admin` triggers a failing `/api/admin/overview` call |
| P9 | "See my reports" opens `/gg/profile`; "Show on map" from a pop-up inside the dashboard doesn't move the map |
| P10 | The camera asks for a capture token before camera permission, so a "Deny" wastes a rate-limited token |
| — | Dead code: `pipeline.py:230,254`; unused imports and exports in the frontend; `eslint-disable` comments without ESLint |

## Docs out of date (code is right)

- **`FEATURE_CHECKLIST.md`:**
  - Says Radix and Motion are not used, but both are in use.
  - Lists the dashboard filters, the severity heatmap and the ward comparison as NOT_STARTED, but all three are built.
  - Finding F-6 was replaced by decision W18 (map presence under the status filter).
  - Gives the forms 4 steps; both have 5.
  - Gives 32 API tests; there are now 55.
  - Has ML-2 and ML-3 as blocked, but both are done.
  - Says "unlimited wards"; the rule is 20.
  - Doesn't list the UI v2 profile work.
- **`MODELS_AND_DATA.md`:** says there are 3 encoder candidates (there are 4) and that the prototypes are drafts
  (the review is done). It also doesn't describe the `pilot_*.sql` files.
- **`VERIFY.md` / `README.md`:** say the health check shows migration `0001` / `0002`; the head is `0004`.
- **Profile spec:** says "waiting for approval", but it is built.
- **Stale comments:** `routers/people.py:5-6` and `components/Areas.jsx:1`.
- **`config/civicpulse.yaml:119-120`:** still says "DRAFTS". It is left as is on purpose, because editing the file
  changes the config hash.
