"""
Shared state-building helpers used by both the HTTP simulation router and the Celery task runner.
No FastAPI / fastapi_users / pysindy dependencies here.

This module is the frontier between how a model is STORED and how it RUNS.

It no longer translates. A formula is stored the way it runs, and whether a quantity carries state
is read off it: a parameter whose own name is among its operands depends on its previous value,
which is what carrying state means. `stock = stock + inflow - outflow` accumulates, `flow = a * b`
does not, and no column anywhere declares which is which.
"""
import logging
import re

import numpy as np
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from models.crud.operations_parsing.operations import compile_operation, referenced_names
from models.state import State as state_model

logger = logging.getLogger(__name__)


def display_value(value):
    """Serialise an engine value to float or list — numpy only, no engine import."""
    if value is None:
        return 0.0
    array = np.asarray(value, dtype=np.float64)
    array = np.where(np.isfinite(array), array, 0.0)
    if array.size == 1:
        return float(array.reshape(-1)[0])
    return array.tolist()


def apply_constraints(simulation_state, constraints: dict | None) -> None:
    """Run-level bounds, written onto the parameters they belong to.

    A bound is a property of the quantity, so it lives on the parameter — it used to travel to
    `simulate` as a dictionary keyed by name and get looked up again on every step. A request that
    brings its own overrides the stored ones for that run only, since the state is rebuilt per
    request and nothing survives into the next one.
    """
    bounds_by_name = constraints or {}
    if not bounds_by_name:
        return
    for parameter in simulation_state.parameters:
        if parameter.name in bounds_by_name:
            parameter.constraints = bounds_by_name[parameter.name]


def _axes_from_state(db_state, axis_class):
    """The declared axes, straight across.

    The stored shape and the engine's are the same shape now, so this is a constructor call per
    axis and nothing else. It used to reconcile four columns that nothing kept in step.
    """
    return [axis_class(name=axis["name"], size=axis.get("size"), labels=axis.get("labels"))
            for axis in (db_state.axes or [])]


async def _load_state_with_parameters(db_session: AsyncSession, state_id: int, user_id: int):
    result = await db_session.execute(
        select(state_model)
        .where(state_model.id == state_id, state_model.user_id == user_id)
        .options(selectinload(state_model.parameters))
    )
    return result.scalar_one_or_none()


async def build_state_from_db(db_session: AsyncSession, state_id: int, user_id: int):
    """
    Load a State from the DB and build the runtime engine objects.
    Returns (simulation_state, parameters_by_id).
    Raises ValueError if not found or cannot be assembled.
    """
    from backend.engine import Axis as engine_axis, Parameter as engine_parameter, State as engine_state

    db_state = await _load_state_with_parameters(db_session, state_id, user_id=user_id)
    if not db_state:
        raise ValueError(f"State {state_id} not found for user {user_id}")

    try:
        all_parameters = db_state.parameters
        known_names = {parameter.name for parameter in all_parameters}

        # Guard: every identifier in an operation must resolve to a defined parameter, or the engine
        # hits a NameError at eval time. Surfaced here instead of failing part-way through a run.
        from models.crud.parameter import RESERVED_PARAMETER_NAMES
        allowed = RESERVED_PARAMETER_NAMES | {"True", "False", "None", "and", "or", "not", "if", "else"}
        dangling: dict[str, list[str]] = {}
        for parameter in all_parameters:
            if not parameter.operation:
                continue
            identifiers = set(re.findall(r"\b[a-zA-Z_][a-zA-Z0-9_]*\b", parameter.operation))
            missing = identifiers - known_names - allowed
            if missing:
                dangling[parameter.name] = sorted(missing)
        if dangling:
            detail = "; ".join(f"'{name}' → {', '.join(refs)}" for name, refs in dangling.items())
            raise ValueError(
                f"Model has operation(s) referencing undefined parameter(s): {detail}. "
                f"Create those parameters or fix the operation(s)."
            )

        # Every parameter, one class, values whole. The value used to be truncated to its first
        # component here, which silently discarded every element of a vector past the first.
        # Bounds and the rate flag come off the parameter now; they used to be a dictionary on the
        # state keyed by name, looked up again for every row that was already right there.
        engine_by_id: dict = {}
        engine_by_name: dict = {}
        for db_parameter in all_parameters:
            built = engine_parameter(
                name=db_parameter.name,
                value=db_parameter.value,
                deviation=db_parameter.deviation if db_parameter.deviation is not None else 0.0,
                constraints=db_parameter.constraints,
                dt=db_parameter.dt,
            )
            engine_by_id[db_parameter.id] = built
            engine_by_name[db_parameter.name] = built


        for db_parameter in all_parameters:
            operation = db_parameter.operation
            if not operation:
                continue
            operand_names = referenced_names(operation, known_names)
            operands = [engine_by_name[name] for name in operand_names if name in engine_by_name]
            built = engine_by_id[db_parameter.id]
            built.operation = compile_operation(operation, [operand.name for operand in operands])
            built.operands = operands

        simulation_state = engine_state(
            list(engine_by_id.values()),
            axes=_axes_from_state(db_state, engine_axis),
        )

        simulation_state.labels = [axis.labels for axis in simulation_state.axes if axis.labels]

        return simulation_state, engine_by_id

    except ValueError:
        raise
    except Exception as exc:
        logger.error(f"Failed to build state from db: {exc}", exc_info=True)
        raise ValueError(f"Unable to build state model from db: {exc}") from exc
