"""Access tokens issued before a password reset stop working (7 Dec 2026, docs/AUDIT.md N3).

users.tokens_valid_after: an access token whose `iat` is older than this time is refused. It is set when the password
is reset and when a stolen refresh token is detected, so a session someone else holds ends at once instead of
running on for up to 15 minutes. Existing rows stay NULL (no limit); the app role's table grants cover the column.

Revision ID: 0005
Revises: 0004
"""
import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("tokens_valid_after", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "tokens_valid_after")
