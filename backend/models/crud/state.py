from datetime import datetime, timezone
from sqlalchemy import select, nulls_last
from sqlalchemy.ext.asyncio import AsyncSession
from models.state import State
from schemas.state import StateCreate, StateUpdate
from services.data.data import assert_entity_name_unique


async def create_state(db_session: AsyncSession, state_schema: StateCreate, user_id: int):
    await assert_entity_name_unique(db_session, state_schema.name, user_id=user_id, entity_label="model")
    db_object = State(**state_schema.model_dump(), user_id=user_id)
    db_session.add(db_object)
    await db_session.flush()
    await db_session.refresh(db_object)
    return db_object

async def get_state(db_session: AsyncSession, state_id: int, user_id: int | None = None, touch: bool = False):
    statement = select(State).where(State.id == state_id)
    if user_id is not None:
        statement = statement.where(State.user_id == user_id)
    result = await db_session.execute(statement)
    db_object = result.scalar_one_or_none()
    if db_object and touch:
        db_object.last_opened_at = datetime.now(timezone.utc)
        await db_session.flush()
    return db_object


async def get_states(db_session: AsyncSession, user_id: int | None = None):
    statement = select(State).order_by(
        nulls_last(State.last_opened_at.desc()),
        State.created_at.desc(),
    )
    if user_id is not None:
        statement = statement.where(State.user_id == user_id)
    result = await db_session.execute(statement)
    return result.scalars().all()


async def update_state(
    db_session: AsyncSession,
    state_id: int,
    state_schema: StateUpdate,
    user_id: int | None = None,
):
    db_object = await get_state(db_session, state_id, user_id=user_id)
    if db_object:
        object_data = state_schema.model_dump(exclude_unset=True)
        if "name" in object_data and object_data["name"] != db_object.name and user_id is not None:
            await assert_entity_name_unique(db_session, object_data["name"], user_id=user_id, exclude_id=state_id, entity_label="model")
        for key, value in object_data.items():
            setattr(db_object, key, value)
        await db_session.flush()
        await db_session.refresh(db_object)
    return db_object


async def delete_state(db_session: AsyncSession, state_id: int, user_id: int | None = None):
    db_object = await get_state(db_session, state_id, user_id=user_id)
    if db_object:
        await db_session.delete(db_object)
        return True
    return False
