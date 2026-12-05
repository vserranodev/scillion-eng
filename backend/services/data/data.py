from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession
from fastapi import HTTPException

from models.parameter import Parameter
from models.state import State


async def assert_entity_name_unique(
    db_session: AsyncSession,
    name: str,
    *,
    # For model-scoped entities: pass state_id
    state_id: int | None = None,
    # For user-scoped entities (states/models): pass user_id
    user_id: int | None = None,
    # Override: check only this specific model class instead of the default set.
    # Use for entity types with their own namespace (e.g. Simulation, PredictiveModel).
    model_class: type | None = None,
    # Exclude an existing row when renaming
    exclude_id: int | None = None,
    entity_label: str = "entity",
) -> None:
    """Raise HTTP 409 if `name` is already taken within the given scope.

    Default model-scoped (state_id, no model_class): checks Parameter — names are
    unique across all parameter kinds inside one state.

    Single-entity scoped (state_id + model_class): checks only that table, for entity
    types with their own namespace (Simulation, PredictiveModel, etc.).

    User-scoped (user_id): checks State names across the user's models.
    """
    if state_id is not None:
        models_to_check = (model_class,) if model_class is not None else (Parameter,)
        scope_col = "state_id"
        scope_val = state_id
    elif user_id is not None:
        models_to_check = (State,)
        scope_col = "user_id"
        scope_val = user_id
    else:
        raise ValueError("assert_entity_name_unique requires either state_id or user_id")

    for model in models_to_check:
        q = select(func.count()).where(
            getattr(model, scope_col) == scope_val,
            model.name == name,
        )
        if exclude_id is not None:
            q = q.where(model.id != exclude_id)
        if (await db_session.execute(q)).scalar_one():
            raise HTTPException(
                status_code=409,
                detail=(
                    f"A model named '{name}' already exists."
                    if model is State
                    else f"A {entity_label} named '{name}' already exists in this state."
                ),
            )
