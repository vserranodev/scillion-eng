"""dimensionality_integer_to_jsonb

Revision ID: 6ac4fa38bdfd
Revises: b26059900faa
Create Date: 2026-05-26 23:48:39.750826

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '6ac4fa38bdfd'
down_revision: Union[str, None] = 'b26059900faa'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TABLE states ALTER COLUMN dimensionality DROP DEFAULT")
    op.execute("ALTER TABLE states ALTER COLUMN dimensionality TYPE JSONB USING to_jsonb(dimensionality)")
    op.execute("ALTER TABLE states ALTER COLUMN dimensionality SET DEFAULT '1'::jsonb")


def downgrade() -> None:
    op.execute("ALTER TABLE states ALTER COLUMN dimensionality DROP DEFAULT")
    op.execute("ALTER TABLE states ALTER COLUMN dimensionality TYPE INTEGER USING (dimensionality::text)::integer")
    op.execute("ALTER TABLE states ALTER COLUMN dimensionality SET DEFAULT 1")
    # ### end Alembic commands ###
