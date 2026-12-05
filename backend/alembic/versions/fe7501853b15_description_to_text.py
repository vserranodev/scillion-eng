"""description_to_text

Revision ID: fe7501853b15
Revises: de3e598f311b
Create Date: 2026-04-20 21:31:19.358966

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'fe7501853b15'
down_revision: Union[str, None] = 'de3e598f311b'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column('auxiliary_variables', 'description',
                    existing_type=sa.VARCHAR(length=255),
                    type_=sa.Text(),
                    existing_nullable=True)
    op.alter_column('flows', 'description',
                    existing_type=sa.VARCHAR(length=255),
                    type_=sa.Text(),
                    existing_nullable=True)
    op.alter_column('stocks', 'description',
                    existing_type=sa.VARCHAR(length=255),
                    type_=sa.Text(),
                    existing_nullable=True)
    op.alter_column('states', 'description',
                    existing_type=sa.VARCHAR(length=255),
                    type_=sa.Text(),
                    existing_nullable=True)
    op.alter_column('auxiliary_variables', 'operation',
                    existing_type=sa.VARCHAR(length=255),
                    type_=sa.String(length=500),
                    existing_nullable=True)
    op.alter_column('flows', 'operation',
                    existing_type=sa.VARCHAR(length=255),
                    type_=sa.String(length=500),
                    existing_nullable=False)


def downgrade() -> None:
    op.alter_column('flows', 'operation',
                    existing_type=sa.String(length=500),
                    type_=sa.VARCHAR(length=255),
                    existing_nullable=False)
    op.alter_column('auxiliary_variables', 'operation',
                    existing_type=sa.String(length=500),
                    type_=sa.VARCHAR(length=255),
                    existing_nullable=True)
    op.alter_column('states', 'description',
                    existing_type=sa.Text(),
                    type_=sa.VARCHAR(length=255),
                    existing_nullable=True)
    op.alter_column('stocks', 'description',
                    existing_type=sa.Text(),
                    type_=sa.VARCHAR(length=255),
                    existing_nullable=True)
    op.alter_column('flows', 'description',
                    existing_type=sa.Text(),
                    type_=sa.VARCHAR(length=255),
                    existing_nullable=True)
    op.alter_column('auxiliary_variables', 'description',
                    existing_type=sa.Text(),
                    type_=sa.VARCHAR(length=255),
                    existing_nullable=True)
