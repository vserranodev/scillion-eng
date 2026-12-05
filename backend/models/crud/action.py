from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from fastapi import HTTPException

from services.cryptography.crypto import encrypt_token, decrypt_token
from models.simulation import OperationAction, Simulation
from models.state import State
from schemas.action import ActionCreate, ActionUpdate


def _encrypt_action_config(config: dict) -> dict:
    """Encrypt credentials in an ActionConfig dict before storing — same pattern as data sources."""
    config = dict(config)
    if config.get("token"):
        config["token"] = encrypt_token(config["token"])
    if config.get("api_key"):
        config["api_key"] = encrypt_token(config["api_key"])
    return config


def get_decrypted_config(action: OperationAction) -> dict:
    """Return config with credentials decrypted — for Celery task execution only."""
    config = dict(action.config or {})
    for field in ("token", "api_key"):
        if config.get(field):
            try:
                config[field] = decrypt_token(config[field])
            except Exception:
                pass
    return config


def strip_config_credentials(config: dict) -> dict:
    """Remove credentials from config before returning to client."""
    config = dict(config)
    config.pop("token", None)
    config.pop("api_key", None)
    return config


async def _assert_operation_owned(db_session: AsyncSession, operation_id: int, user_id: int) -> Simulation:
    result = await db_session.execute(
        select(Simulation)
        .join(State, State.id == Simulation.state_id)
        .where(Simulation.id == operation_id, State.user_id == user_id, Simulation.time_config.isnot(None))
    )
    operation = result.scalars().first()
    if not operation:
        raise HTTPException(status_code=404, detail="Operation not found")
    return operation


async def create_action(db_session: AsyncSession, operation_id: int, schema: ActionCreate, user_id: int) -> OperationAction:
    await _assert_operation_owned(db_session, operation_id, user_id)
    config = _encrypt_action_config(schema.config.model_dump())
    action = OperationAction(
        operation_id=operation_id,
        name=schema.name,
        description=schema.description,
        config=config,
        trigger_condition=schema.trigger_condition.model_dump() if schema.trigger_condition else None,
        status="ready",
    )
    db_session.add(action)
    await db_session.flush()
    await db_session.refresh(action)
    return action


async def get_actions(db_session: AsyncSession, operation_id: int, user_id: int) -> list[OperationAction]:
    await _assert_operation_owned(db_session, operation_id, user_id)
    result = await db_session.execute(
        select(OperationAction)
        .where(OperationAction.operation_id == operation_id)
        .order_by(OperationAction.created_at)
    )
    return list(result.scalars().all())


async def get_action(db_session: AsyncSession, action_id: int, user_id: int) -> OperationAction | None:
    result = await db_session.execute(
        select(OperationAction)
        .join(Simulation, Simulation.id == OperationAction.operation_id)
        .join(State, State.id == Simulation.state_id)
        .where(OperationAction.id == action_id, State.user_id == user_id)
    )
    return result.scalars().first()


async def update_action(db_session: AsyncSession, action_id: int, schema: ActionUpdate, user_id: int) -> OperationAction | None:
    action = await get_action(db_session, action_id, user_id)
    if not action:
        return None
    if schema.name is not None:
        action.name = schema.name
    if schema.description is not None:
        action.description = schema.description
    if schema.config is not None:
        action.config = _encrypt_action_config(schema.config.model_dump())
    if "trigger_condition" in schema.model_fields_set:
        action.trigger_condition = schema.trigger_condition.model_dump() if schema.trigger_condition else None
    await db_session.flush()
    await db_session.refresh(action)
    return action


async def delete_action(db_session: AsyncSession, action_id: int, user_id: int) -> bool:
    action = await get_action(db_session, action_id, user_id)
    if not action:
        return False
    await db_session.delete(action)
    return True


async def get_action_by_id_internal(db_session: AsyncSession, action_id: int) -> OperationAction | None:
    """No ownership check — for internal use by Celery task only."""
    result = await db_session.execute(select(OperationAction).where(OperationAction.id == action_id))
    return result.scalars().first()


async def set_action_status(
    db_session: AsyncSession,
    action_id: int,
    user_id: int,
    status: str,
    trigger_note: str | None = None,
) -> OperationAction | None:
    action = await get_action(db_session, action_id, user_id)
    if not action:
        return None
    action.status = status
    if trigger_note is not None:
        action.trigger_note = trigger_note
    await db_session.flush()
    await db_session.refresh(action)
    return action
