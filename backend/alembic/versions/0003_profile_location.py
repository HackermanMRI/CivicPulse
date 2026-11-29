"""Profile location instead of interests (29 Nov 2026, design: docs/superpowers/specs/2026-11-29-profile-redesign-design.md).

- users.home_district_id / users.home_place_id: the optional public profile location, ids from
  app/data/bd_places.json. A place is never stored without its district.
- users.interests is dropped: the feature is removed, and stored interests are deleted with it.

Feed areas (user_addresses) are unchanged; existing users start with an empty profile location.

Revision ID: 0003
Revises: 0002
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("home_district_id", sa.SmallInteger()))
    op.add_column("users", sa.Column("home_place_id", sa.Integer()))
    op.create_check_constraint("ck_users_home_place", "users", "home_place_id IS NULL OR home_district_id IS NOT NULL")
    op.drop_column("users", "interests")


def downgrade() -> None:
    op.add_column("users", sa.Column("interests", postgresql.ARRAY(sa.String(40)), server_default="{}", nullable=False))
    op.drop_constraint("ck_users_home_place", "users", type_="check")
    op.drop_column("users", "home_place_id")
    op.drop_column("users", "home_district_id")
