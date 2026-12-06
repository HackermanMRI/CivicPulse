#!/bin/sh
# Runs once when the database volume is first created.
# Creates the limited role the API uses; Alembic grants it table rights (audit_log: INSERT/SELECT only).
# The password reaches psql as a variable and psql quotes it itself (:'app_pw' and format %L), so a password with
# quotes or other special characters cannot break this script or run extra SQL (docs/AUDIT.md L13).
set -eu
psql -v ON_ERROR_STOP=1 -v app_pw="$APP_DB_PASSWORD" -v db="$POSTGRES_DB" \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
SELECT format('CREATE ROLE civicpulse_app LOGIN PASSWORD %L', :'app_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'civicpulse_app') \gexec
GRANT CONNECT ON DATABASE :"db" TO civicpulse_app;
SQL
