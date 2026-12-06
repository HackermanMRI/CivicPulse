"""Retry counter for pending reports (7 Dec 2026, docs/AUDIT.md L3).

reports.process_attempts counts how often the scheduler re-queued a report that is still pending. After a few tries
it stops, so a report whose job always fails cannot be re-queued for ever and crowd out new ones. Existing rows start
at 0; the app role's table grants already cover the new column.

Revision ID: 0004
Revises: 0003
"""
import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("reports", sa.Column("process_attempts", sa.SmallInteger(), server_default="0", nullable=False))
    op.create_index("ix_reports_pending", "reports", ["submitted_at"], postgresql_where=sa.text("status = 'pending'"))


def downgrade() -> None:
    op.drop_index("ix_reports_pending", table_name="reports")
    op.drop_column("reports", "process_attempts")
