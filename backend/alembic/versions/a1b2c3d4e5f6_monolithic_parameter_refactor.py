"""monolithic parameter refactor

Revision ID: a1b2c3d4e5f6
Revises: 6ac4fa38bdfd
Create Date: 2026-05-28 00:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql
from alembic import op

revision: str = 'a1b2c3d4e5f6'
down_revision: Union[str, None] = '6ac4fa38bdfd'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Drop FK constraints that reference tables we're about to drop
    op.drop_constraint(
        "optimized_parameters_optimization_parameter_id_fkey",
        "optimized_parameters",
        type_="foreignkey"
    )
    op.drop_constraint(
        "optimizations_target_stock_id_fkey",
        "optimizations",
        type_="foreignkey"
    )

    # 2. Drop old tables in FK dependency order
    op.drop_table("auxiliary_variable_operands")
    op.drop_table("flow_operands")
    op.drop_table("flow_targets")
    op.drop_table("flows")
    op.drop_table("auxiliary_variables")
    op.drop_table("stocks")

    # 3. Create unified parameters table
    op.create_table(
        "parameters",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("state_id", sa.Integer(), sa.ForeignKey("states.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("value", postgresql.JSONB(), nullable=False, server_default="0"),
        sa.Column("deviation", postgresql.JSONB(), nullable=True),
        sa.Column("operation", sa.String(500), nullable=True),
        sa.Column("data_source", postgresql.JSONB(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )

    # 4. Update optimizations: replace target_stock_id with target_parameter_id
    op.drop_column("optimizations", "target_stock_id")
    op.add_column("optimizations", sa.Column(
        "target_parameter_id", sa.Integer(),
        sa.ForeignKey("parameters.id"), nullable=True
    ))

    # 5. Rewire optimized_parameters FK → parameters
    op.create_foreign_key(
        None,
        "optimized_parameters", "parameters",
        ["optimization_parameter_id"], ["id"]
    )


def downgrade() -> None:
    raise NotImplementedError("Downgrade not supported for monolithic refactor — reset DB manually")
