"""Merge the study-mode chain (main) with the team-submissions chain.

Both branches added a migration numbered 20261025_0020. The team-submissions
one was renamed 20261025_0020b before merging; this joins the two heads.

Revision ID: 20261122_0023
Revises: 20261025_0020, 20261115_0022
Create Date: 2026-11-22
"""

from typing import Sequence, Union

revision: str = "20261122_0023"
down_revision: Union[str, Sequence[str], None] = ("20261025_0020", "20261115_0022")
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
