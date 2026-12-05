from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from services.data.data import assert_entity_name_unique
from models.predictive_model import PredictiveModel
from models.state import State
from schemas.playground import PredictiveModelCreate


async def get_predictive_models_by_state(
    db_session: AsyncSession,
    state_id: int,
    user_id: int,
):
    result = await db_session.execute(
        select(PredictiveModel)
        .join(State, State.id == PredictiveModel.state_id)
        .where(PredictiveModel.state_id == state_id, State.user_id == user_id)
        .order_by(PredictiveModel.trained_at.desc())
    )
    return result.scalars().all()


async def get_predictive_model_by_id(
    db_session: AsyncSession,
    predictive_model_id: int,
    user_id: int,
):
    result = await db_session.execute(
        select(PredictiveModel)
        .join(State, State.id == PredictiveModel.state_id)
        .where(PredictiveModel.id == predictive_model_id, State.user_id == user_id)
    )
    return result.scalar_one_or_none()


async def save_predictive_model(
    db_session: AsyncSession,
    state_id: int,
    predictive_model_schema: PredictiveModelCreate,
):
    await assert_entity_name_unique(
        db_session, predictive_model_schema.name,
        state_id=state_id, model_class=PredictiveModel, entity_label="predictive model",
    )
    db_object = PredictiveModel(
        state_id = state_id,
        **predictive_model_schema.model_dump(),
    )
    db_session.add(db_object)
    await db_session.flush()
    await db_session.refresh(db_object)
    return db_object


async def update_predictive_model(
    db_session: AsyncSession,
    predictive_model_id: int,
    user_id: int,
    name: str,
):
    db_object = await get_predictive_model_by_id(db_session, predictive_model_id, user_id)
    if db_object:
        if name != db_object.name:
            await assert_entity_name_unique(
                db_session, name,
                state_id=db_object.state_id, model_class=PredictiveModel,
                exclude_id=predictive_model_id, entity_label="predictive model",
            )
        db_object.name = name
        await db_session.flush()
        await db_session.refresh(db_object)
        return db_object
    return None


async def delete_predictive_model(
    db_session: AsyncSession,
    predictive_model_id: int,
    user_id: int,
):
    db_object = await get_predictive_model_by_id(db_session, predictive_model_id, user_id)
    if db_object:
        await db_session.delete(db_object)
        return True
    return False
