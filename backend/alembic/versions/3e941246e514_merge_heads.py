"""merge_heads

Revision ID: 3e941246e514
Revises: 5a8feee20ecf, e046e1ff2ff3
Create Date: 2026-04-26 20:06:03.551925

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '3e941246e514'
down_revision: Union[str, Sequence[str], None] = ('e92ef8a11923', 'e046e1ff2ff3')
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass