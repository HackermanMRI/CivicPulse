# CityPulse

CityPulse lets citizens report two kinds of local information from their phones:

- **Green Guard**: civic problems such as garbage, waterlogging, broken roads and street lights, each with a photo and its GPS position.
- **Price Patrol**: what daily goods (rice, onion, eggs, oil...) cost at local markets today.

Other citizens check each report by voting. CityPulse then gives every report a **credibility** score and an
**uncertainty** score, so the local government and the public can see which problems and prices are well supported.

CityPulse is a final-year project (CSE, Jagannath University) and was formerly called CivicPulse. The code, the
database and the Docker project still use the internal name `civicpulse`.

This README takes you from an empty machine to the running app. You only need Docker: Python, Node,
PostgreSQL and the rest all run inside containers.

## Contents

1. [What runs](#what-runs)
2. [What you need](#what-you-need)
3. [Run it from scratch](#run-it-from-scratch)
4. [Open it on a phone](#open-it-on-a-phone)
5. [Optional extras](#optional-extras)
6. [Everyday commands](#everyday-commands)
7. [Development](#development)
8. [Project layout](#project-layout)
9. [Troubleshooting](#troubleshooting)
10. [More documentation](#more-documentation)

## What runs

`docker compose up` starts six containers:

```mermaid
graph LR
    B[Browser / phone] -->|HTTPS 443| N[nginx<br/>React app + proxy]
    N -->|/api| A[api<br/>FastAPI]
    A --> D[(db<br/>PostgreSQL 16 + PostGIS)]
    A --> R[(redis)]
    W[worker<br/>ML scoring] --> D
    W --> R
    S[scheduler<br/>hourly and daily jobs] --> R
```

| Container | What it does |
|---|---|
| `nginx` | The only container you reach from outside (ports 443 and 80). It serves the React app over HTTPS and passes `/api` to the API. |
| `api` | The FastAPI backend: accounts, reports, votes, scoring, the dashboard data. When it starts, it creates and updates the database tables by itself. |
| `worker` | Runs the slower jobs: the AI image and text checks (PyTorch) and full scoring runs. |
| `scheduler` | Queues the hourly and daily jobs: hotspots, emerging-issue alerts, auto-hiding, collusion checks. |
| `db` | PostgreSQL 16 with PostGIS 3.4 (maps and distances). |
| `redis` | Job queue, rate limits and live notifications. |

Stack: React 19 + Vite + Tailwind CSS + MapLibre on the frontend; FastAPI + SQLAlchemy + Alembic + PostGIS + RQ on the
backend.

## What you need

| Tool | Why | How to check it is installed |
|---|---|---|
| Docker (Docker Desktop on Windows and macOS, Docker Engine + Compose plugin on Linux) | Runs every part of CityPulse | `docker compose version` |
| Git | Downloads the code | `git --version` |
| mkcert | Makes a local HTTPS certificate. The camera and precise GPS only work over HTTPS. | `mkcert -version` |
| Python 3 (any recent version) | Only to make random passwords in step 3. Nothing else needs it. | `python --version` or `python3 --version` |

Plan for roughly 10 GB of free disk space: the worker image includes PyTorch. On Windows, Docker Desktop should use
the WSL 2 backend (the default).

You do **not** need Node.js, npm, pip or PostgreSQL on your machine.

## Run it from scratch

Commands are shown for **Windows (PowerShell)** and for **macOS / Linux (Terminal)** where they differ. Run every
command from inside the project folder unless the step says otherwise.

### Step 1. Install the tools

#### Windows

1. Install Docker Desktop from https://www.docker.com/products/docker-desktop/ and start it once.
2. In PowerShell:
   ```powershell
   winget install Git.Git
   winget install FiloSottile.mkcert
   winget install Python.Python.3.12
   ```
3. Close and reopen PowerShell so it finds the new commands.

#### macOS (with [Homebrew](https://brew.sh))

1. Install Docker Desktop from https://www.docker.com/products/docker-desktop/ and start it once.
2. In Terminal:
   ```bash
   brew install git mkcert nss python
   ```
   (`nss` lets Firefox trust the local certificate.)

#### Linux (Ubuntu / Debian)

```bash
# Docker Engine + Compose plugin: follow https://docs.docker.com/engine/install/ubuntu/
sudo apt install git mkcert libnss3-tools python3
sudo usermod -aG docker $USER     # lets you run docker without sudo; log out and back in afterwards
```

Check that Docker is running before you continue:

```bash
docker compose version
docker run --rm hello-world
```

### Step 2. Get the code

```bash
git clone https://github.com/HackermanMRI/civicpulse.git
cd civicpulse
```

This gives you the `main` branch. To try another branch: `git checkout <branch-name>`.

### Step 3. Create your `.env` file

The `.env` file holds your passwords and settings. It is never committed to Git.

Copy the example:

```powershell
# Windows
copy .env.example .env
```
```bash
# macOS / Linux
cp .env.example .env
```

Make four random values by running this command four times:

```bash
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

(On macOS / Linux, use `python3` if `python` is not found.)

Open `.env` in any text editor and set these lines:

| Variable | What to put |
|---|---|
| `OWNER_DB_PASSWORD` | random value 1 |
| `APP_DB_PASSWORD` | random value 2 |
| `SECRET_KEY` | random value 3 |
| `IP_HASH_SALT` | random value 4 |
| `DEMO_PASSWORD` | a password for the demo accounts: 8+ characters, not only digits, for example `demo-pass-1234` |
| `FRONTEND_ORIGIN` | `https://localhost` for now. Add your computer's LAN address later if you want to use a phone ([see below](#open-it-on-a-phone)). |

Leave everything else as it is. Every variable is explained by a comment inside `.env.example`.

> **Database passwords:** use only letters, digits, `-` and `_` (the command above does that). The passwords go
> inside a database URL, where characters like `@`, `/` or `:` break the connection.

### Step 4. Make the HTTPS certificate (once per computer)

nginx will not start without this certificate.

```powershell
# Windows
mkcert -install
mkdir docker\certs
mkcert -cert-file docker\certs\cert.pem -key-file docker\certs\key.pem localhost 127.0.0.1
```
```bash
# macOS / Linux
mkcert -install
mkdir -p docker/certs
mkcert -cert-file docker/certs/cert.pem -key-file docker/certs/key.pem localhost 127.0.0.1
```

`mkcert -install` makes your computer trust certificates that mkcert creates, so the browser shows no warning. The
`docker/certs` folder is ignored by Git.

### Step 5. Build and start everything

```bash
docker compose up -d --build
```

| Part of the command | Meaning |
|---|---|
| `up` | create and start all the containers |
| `-d` | run them in the background, so your terminal stays free |
| `--build` | build the images from the code first |

The first build takes a while: it downloads PyTorch for the worker, the Python packages and the Node packages.
Later builds reuse what was already downloaded and are much faster.

Watch the containers come up:

```bash
docker compose ps
```

Wait until `api` shows `(healthy)`. The worker, scheduler and nginx wait for the API before they start, so give it a
minute or two.

### Step 6. Check that it works

```bash
curl http://127.0.0.1:8000/api/health
```

On Windows PowerShell, type `curl.exe` instead of `curl`.

You should see something like:

```json
{"status":"ok","database":true,"postgis":"3.4 ...","migration":"0002","tables":36,"categories":7,"config_hash":"..."}
```

`"database": true` and `"categories": 7` mean the database is ready.

Now open **https://localhost** in your browser. You should see the CityPulse login page.

### Step 7. Load the demo data and log in

A fresh install has no wards, markets or reports, so the map and the feed are empty. The demo data fills every
screen with realistic, clearly labelled **synthetic** data (it is never used in research results):

```bash
docker compose exec api python -m app.cli seed-demo
```

This takes about 1 to 3 minutes. Then log in at https://localhost with:

| Phone (type it after the +880) | Password |
|---|---|
| `1700000001` | your `DEMO_PASSWORD` |
| `1700000002` | your `DEMO_PASSWORD` |
| `1700000003` | your `DEMO_PASSWORD` |

To remove all demo data again (real data is kept):

```bash
docker compose exec api python -m app.cli reset-demo --yes
```

Demo dates are relative to the moment you load them. To refresh them (for example before a presentation), run
`seed-demo --reset`. Details: [docs/DEMO_DATA.md](docs/DEMO_DATA.md).

### Step 8. Create an admin account (optional)

```bash
docker compose exec api python -m app.cli create-admin --phone 01XXXXXXXXX --name "Your Name"
```

It asks for the password twice. Log in with that phone number and password. Admins also need a one-time code at
every login; with `DEV_MODE=true` (the default in `.env.example`) the code appears on screen instead of in an SMS.
Admins land on the admin portal at https://localhost/admin.

CityPulse is now running. Everything below is optional.

## Open it on a phone

The phone and the computer must be on the same Wi-Fi.

1. Find your computer's LAN address (it looks like `192.168.x.x`):

   | OS | Command |
   |---|---|
   | Windows | `ipconfig` (look for "IPv4 Address") |
   | macOS | `ipconfig getifaddr en0` |
   | Linux | `hostname -I` |

2. Add it to `FRONTEND_ORIGIN` in `.env`, separated by a comma:
   ```
   FRONTEND_ORIGIN=https://localhost,https://192.168.0.105
   ```

3. Make the certificate again, this time including that address (use `\` instead of `/` on Windows):
   ```bash
   mkcert -cert-file docker/certs/cert.pem -key-file docker/certs/key.pem localhost 127.0.0.1 192.168.0.105
   ```

4. Restart so both changes load:
   ```bash
   docker compose up -d --force-recreate api nginx
   ```

5. Install mkcert's root certificate on the phone, so it trusts your computer. Find the file with `mkcert -CAROOT`
   and copy `rootCA.pem` to the phone.
   - **Android:** Settings → Security → Encryption & credentials → Install a certificate → CA certificate.
   - **iPhone:** open the file to install the profile, then Settings → General → About → Certificate Trust Settings
     and switch it on.

6. Open **https://192.168.0.105** (your address) on the phone.

## Optional extras

### AI models for image and text checks

Without the models, CityPulse still works. Reports are scored on the other evidence, and the image and text parts
are stored as "unavailable", never faked. To download the models once (needs internet):

```bash
docker compose run --rm tools python -m scripts.fetch_models
docker compose restart worker
```

The weights are saved in `models/` (ignored by Git). Details: [docs/MODELS_AND_DATA.md](docs/MODELS_AND_DATA.md).

### Base map

Without a base map, the dashboard draws reports, wards and hotspots on a plain background and shows "Base map not
installed". To add the self-hosted map:

1. Download the `pmtiles` tool for your OS from https://github.com/protomaps/go-pmtiles/releases.
2. Pick a recent build date from https://maps.protomaps.com/builds/ and extract the area from Bashundhara to Narayanganj:
   ```bash
   pmtiles extract https://build.protomaps.com/20261001.pmtiles tiles/pilot.pmtiles --bbox=90.38,23.58,90.56,23.86 --maxzoom=15
   ```
   Replace `20261001` with the build you picked. On Windows, run it as `.\pmtiles.exe extract ...` from the folder
   where you unzipped it. The file is a few tens of MB.
3. `docker compose restart nginx` and reload the dashboard.

Details: [docs/MAPS.md](docs/MAPS.md).

### NVIDIA GPU for the worker

The worker uses the CPU by default. To use an NVIDIA GPU, set these two lines in `.env`:

```
TORCH_INDEX=https://download.pytorch.org/whl/cu124
DEVICE=cuda
```

Then rebuild the worker with the GPU file added:

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build worker
```

## Everyday commands

| Task | Command |
|---|---|
| Get the latest code and run it | `git pull` then `docker compose up -d --build` |
| See what is running | `docker compose ps` |
| Follow the logs | `docker compose logs -f api worker scheduler` |
| Stop everything (data is kept) | `docker compose down` |
| Start again | `docker compose up -d` |
| Delete **all** data and start clean | `docker compose down -v` then `docker compose up -d --build` |
| Open a database shell | `docker compose exec db psql -U civicpulse_owner -d civicpulse` |

After a `git pull`, run `docker compose up -d --build` so the containers use the new code. The database
updates itself when the API starts.

## Development

### Run the tests

The API tests need their own empty database (the tests wipe it on every run, so never point them at `civicpulse`):

```bash
docker compose exec db createdb -U civicpulse_owner civicpulse_test
docker compose exec -e TEST_DATABASE_URL=postgresql+psycopg2://civicpulse_owner:<OWNER_DB_PASSWORD>@db:5432/civicpulse_test api python -m pytest -q
```

Replace `<OWNER_DB_PASSWORD>` with the value from your `.env`. You only need to run `createdb` once. Without
`TEST_DATABASE_URL`, only the scoring tests run and the API tests are skipped.

### Frontend with live reload

Use this when you change React code and want to see each edit at once. It needs Node.js 22 on your machine, and the
Docker stack must be running (the dev server sends `/api` calls to the API on `127.0.0.1:8000`).

1. In `.env`, set `COOKIE_SECURE=false`, then `docker compose up -d api` (the dev server uses plain http).
2. Run:
   ```bash
   cd frontend
   npm install
   npm run dev
   ```
3. Open http://localhost:5173. The camera works on `localhost` without a certificate.

Set `COOKIE_SECURE=true` again when you are done.

### Configuration

| File | Holds |
|---|---|
| `.env` | secrets and per-machine settings (from `.env.example`) |
| `config/civicpulse.yaml` | scoring weights, thresholds, categories, photo limits. The API loads it at start; restart `api` and `worker` after you change it. |

With `DEV_MODE=true`, the API documentation is at https://localhost/api/docs. Set `DEV_MODE=false` for anything that
is not a local demo: it hides the docs and stops showing login codes on screen.

## Project layout

```
civicpulse/
├── backend/                 FastAPI app
│   ├── app/
│   │   ├── routers/         API endpoints (auth, reports, votes, insights, prices, admin...)
│   │   ├── scoring/         credibility, uncertainty, reputation, hotspots, alerts
│   │   ├── ml/              image and text model inference (worker)
│   │   ├── services/        report pipeline
│   │   ├── worker/          background jobs and the scheduler
│   │   ├── demo/            DEMO seed data
│   │   └── cli.py           python -m app.cli ... (seed-demo, create-admin, research tools)
│   ├── alembic/             database migrations
│   ├── scripts/             model download and evaluation scripts
│   ├── tests/               pytest (scoring + API)
│   ├── Dockerfile           api image
│   └── Dockerfile.worker    worker / scheduler image (adds PyTorch)
├── frontend/                React app (Vite); its Dockerfile builds it into the nginx image
├── config/civicpulse.yaml   scoring and app settings
├── docker/                  nginx config, database init script, your certificate (docker/certs)
├── docs/                    detailed guides (below)
├── tiles/                   optional base map (pilot.pmtiles)
├── docker-compose.yml       the whole stack
├── docker-compose.gpu.yml   optional GPU override for the worker
└── .env.example             every setting, explained
```

Folders that Docker creates on your machine and Git ignores: `models/` (AI weights), `exports/` (research
exports), `data/` (private research data).

## Troubleshooting

| Problem | Fix |
|---|---|
| `set OWNER_DB_PASSWORD in .env` | The `.env` file is missing or still has empty values. Do [step 3](#step-3-create-your-env-file). |
| `env file .../.env not found` | You are not in the project folder, or you skipped step 3. |
| `nginx` keeps restarting | `docker/certs/cert.pem` or `key.pem` is missing. Do [step 4](#step-4-make-the-https-certificate-once-per-computer). |
| `bind: address already in use` on port 80 or 443 | Another program (IIS, Apache, Skype, another web server) uses the port. Stop it, then `docker compose up -d`. |
| The browser warns that the connection is not private | Run `mkcert -install` again and restart the browser. On a phone, install the root certificate. |
| Login works, but you are logged out after a reload | The address in the browser bar is not in `FRONTEND_ORIGIN`. Add it and run `docker compose up -d --force-recreate api`. |
| Camera or location is blocked on the phone | Open the site with `https://` and install the mkcert root certificate on the phone. |
| The map and feed are empty | Load the demo data ([step 7](#step-7-load-the-demo-data-and-log-in)). |
| Reports stay on "Checking..." | The worker is not running: `docker compose logs worker`. The scheduler re-queues waiting reports every 5 minutes. |
| You changed the database passwords in `.env` and now nothing connects | The passwords are fixed when the database is first created. `docker compose down -v` deletes all data and starts fresh with the new passwords. |
| The build stops with "no space left on device" | Free disk space, or clear old Docker data with `docker system prune`. |

## More documentation

| Guide | About |
|---|---|
| [docs/VERIFY.md](docs/VERIFY.md) | A checklist to confirm every part of the system works |
| [docs/DEMO_DATA.md](docs/DEMO_DATA.md) | What the demo data contains and how it stays apart from real data |
| [docs/MODELS_AND_DATA.md](docs/MODELS_AND_DATA.md) | AI models, datasets, labelling and evaluation |
| [docs/MAPS.md](docs/MAPS.md) | The self-hosted base map |
| [docs/FEATURE_CHECKLIST.md](docs/FEATURE_CHECKLIST.md) | The status of every feature |
