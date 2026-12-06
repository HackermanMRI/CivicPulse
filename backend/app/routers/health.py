"""Health check. Through nginx (the public side) it answers only whether the API and database are up; the version
details (PostGIS build, migration, table count, config hash) are for the operator on the direct port 127.0.0.1:8000
and the Docker health check, so strangers cannot fingerprint the stack (docs/AUDIT.md N6)."""
from fastapi import APIRouter, Depends, Request
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core import deps
from app.database import get_db
from app.scoring.params import load_params

router = APIRouter(prefix="/api/health", tags=["Health"])


@router.get("")
def health_check(request: Request, db: Session = Depends(get_db)):
    try:
        postgis = db.execute(text("SELECT PostGIS_Version()")).scalar()
        tables = db.execute(text(
            "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
        )).scalar()
        migration = db.execute(text("SELECT version_num FROM alembic_version")).scalar()
        categories = db.execute(text("SELECT count(*) FROM categories")).scalar()
        database_ok = True
    except Exception:  # noqa: BLE001 - health must answer even when the DB is down
        postgis = tables = migration = categories = None
        database_ok = False
    status = "ok" if database_ok else "degraded"
    if deps.via_proxy(request):
        return {"status": status}
    return {
        "status": status,
        "database": database_ok,
        "postgis": postgis,
        "migration": migration,
        "tables": tables,
        "categories": categories,
        "config_hash": load_params().config_hash[:12],
    }
