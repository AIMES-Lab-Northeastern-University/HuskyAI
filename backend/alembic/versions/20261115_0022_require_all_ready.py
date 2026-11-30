"""Per-assignment setting: a team session ends only when everyone marks ready.

Revision ID: 20261115_0022
Revises: 20261025_0021
Create Date: 2026-11-15
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261115_0022"
down_revision: Union[str, None] = "20261025_0021"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("classroom_challenges", sa.Column(
        "require_all_ready", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("classroom_challenges", "require_all_ready")
