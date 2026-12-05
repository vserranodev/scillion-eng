"""Migrate flows stock_id data to flow_targets and drop stock_id column

Revision ID: 2658af264b64
Revises: 2c8e5b7a363e
Create Date: 2026-04-06 19:29:17.183898

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '2658af264b64'
down_revision: Union[str, None] = '2c8e5b7a363e'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
