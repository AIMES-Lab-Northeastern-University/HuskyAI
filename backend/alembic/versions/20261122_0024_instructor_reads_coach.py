"""Per-assignment setting: instructors may read students' private coach chats.

Revision ID: 20261122_0024
Revises: 20261122_0023
Create Date: 2026-11-22
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261122_0024"
down_revision: Union[str, None] = "20261122_0023"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("classroom_challenges", sa.Column(
        "instructor_reads_coach", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("classroom_challenges", "instructor_reads_coach")
