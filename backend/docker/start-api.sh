#!/bin/sh
# Apply migrations as the schema owner, load the category config, then start the API as the app role.
set -eu
alembic upgrade head
python -m app.cli seed-config
# The owner (migration) credentials are needed only for the two steps above. Drop them before the API starts, so code
# running inside the API never holds the role that owns the tables and the audit trigger (docs/AUDIT.md M6).
unset MIGRATION_DATABASE_URL OWNER_DB_PASSWORD TEST_DATABASE_URL
# Several worker processes share the port, and the kernel spreads new connections across them (load balancing on
# one machine). Safe because the API keeps no state in memory between requests: sessions, rate limits and live
# updates (SSE) are in Redis and the database. Default: one per CPU core, at most 4 (see DB_POOL_SIZE in app/config.py).
CORES=$(nproc 2>/dev/null || echo 1)
DEFAULT_WORKERS=$(( CORES < 4 ? CORES : 4 ))
# Proxy headers are no longer trusted from everyone: uvicorn now trusts them only from 127.0.0.1 (its default), so a client
# on port 8000 cannot rewrite its own address. The API reads nginx's X-Real-IP itself, and only from nginx
# (TRUSTED_PROXIES in app/config.py, docs/AUDIT.md L12).
exec uvicorn app.main:app --host 0.0.0.0 --port 8000 \
  --workers "${API_WORKERS:-$DEFAULT_WORKERS}"
