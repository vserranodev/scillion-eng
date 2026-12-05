"""rename_dynamics_hessian_to_jacobian

Revision ID: caf1df8e7ac2
Revises: 41549479c51f
Create Date: 2026-04-12 16:28:25.899328

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'caf1df8e7ac2'
down_revision: Union[str, None] = '41549479c51f'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column(
        'predictive_models',
        'dynamics_hessian_matrix',
        new_column_name='dynamics_jacobian_matrix',
    )


def downgrade() -> None:
    op.alter_column(
        'predictive_models',
        'dynamics_jacobian_matrix',
        new_column_name='dynamics_hessian_matrix',
    )
