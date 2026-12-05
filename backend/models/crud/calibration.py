from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models.calibration import Calibration
from models.state import State


async def create_calibration(
    db_session: AsyncSession,
    state_id: int,
    simulation_id: int | None,
    overall_drift_pct: float,
    parameter_drifts: list,
    suggestions: list,
    user_id: int,
) -> Calibration:
    record = Calibration(
        state_id=state_id,
        simulation_id=simulation_id,
        overall_drift_pct=overall_drift_pct,
        parameter_drifts=parameter_drifts,
        suggestions=suggestions,
    )
    db_session.add(record)
    await db_session.flush()
    await db_session.refresh(record)
    return record


async def get_calibrations_by_state(
    db_session: AsyncSession,
    state_id: int,
    user_id: int,
    limit: int = 20,
) -> list[Calibration]:
    result = await db_session.execute(
        select(Calibration)
        .join(State, State.id == Calibration.state_id)
        .where(Calibration.state_id == state_id, State.user_id == user_id)
        .order_by(Calibration.created_at.desc())
        .limit(limit)
    )
    return list(result.scalars().all())


async def delete_calibration(
    db_session: AsyncSession,
    calibration_id: int,
    state_id: int,
    user_id: int,
) -> bool:
    result = await db_session.execute(
        select(Calibration)
        .join(State, State.id == Calibration.state_id)
        .where(Calibration.id == calibration_id, Calibration.state_id == state_id, State.user_id == user_id)
    )
    record = result.scalar_one_or_none()
    if not record:
        return False
    await db_session.delete(record)
    return True


async def mark_calibration_applied(
    db_session: AsyncSession,
    calibration_id: int,
    applied_updates: list,
    user_id: int,
) -> Calibration | None:
    result = await db_session.execute(
        select(Calibration)
        .join(State, State.id == Calibration.state_id)
        .where(Calibration.id == calibration_id, State.user_id == user_id)
    )
    record = result.scalar_one_or_none()
    if record:
        record.applied_updates = applied_updates
    return record
