from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from models.agent import AgentMemory, Chat
from models.crud.parameter import (
    create_parameter,
    get_parameter,
    get_parameters_by_state,
    update_parameter,
    delete_parameter,
)
from models.crud.state import get_state, get_states, update_state, delete_state
from models.crud.simulation import get_simulations_by_state
from models.simulation import Simulation
from models.state import State
from schemas.parameter import ParameterCreate, ParameterUpdate
from schemas.state import StateUpdate

parameter_keys = ("id", "name", "stateful", "value", "operation", "description")


def _state_not_found_error() -> HTTPException:
    return HTTPException(status_code=404, detail="Model not found")


async def _commit_execution(db_session: AsyncSession, obj, keys: tuple) -> dict | None:
    if obj is None:
        return None

    await db_session.flush()
    return {k: getattr(obj, k) for k in keys}


async def get_state_snapshot_tool(db_session: AsyncSession, state_id: int, user_id: int) -> dict:
    db_state = await get_state(db_session, state_id=state_id, user_id=user_id)
    if db_state is None:
        raise _state_not_found_error()
    all_parameters = await get_parameters_by_state(db_session, state_id=state_id, user_id=user_id)
    stateful_parameters = [parameter for parameter in all_parameters if parameter.stateful]
    stateless_parameters = [parameter for parameter in all_parameters if not parameter.stateful]
    return {
        "state": {"id": db_state.id, "name": db_state.name, "description": db_state.description, "axes": db_state.axes},
        "counts": {"stateful": len(stateful_parameters), "stateless": len(stateless_parameters), "total": len(all_parameters)},
        "stateful_parameters": [{"id": parameter.id, "name": parameter.name, "value": parameter.value, "operation": parameter.operation, "description": parameter.description} for parameter in stateful_parameters],
        "stateless_parameters": [{"id": parameter.id, "name": parameter.name, "value": parameter.value, "operation": parameter.operation, "description": parameter.description} for parameter in stateless_parameters],
    }


def _flat(v: object) -> float:
    """Unwrap a potentially nested list/array down to a scalar float."""
    while isinstance(v, (list, tuple)):
        v = v[0]
    return float(v)  # type: ignore[arg-type]


async def get_last_simulation_tool(db_session: AsyncSession, state_id: int, user_id: int) -> dict | None:
    # Include running operation simulations — they accumulate step results while status stays "running".
    # Exclude steps=0 rows: those are lightweight notification checkpoints written by the operation
    # scheduler, not real simulation records (they have a "notification" key in results, no history).
    query_result = await db_session.execute(
        select(Simulation)
        .join(State, State.id == Simulation.state_id)
        .where(
            Simulation.state_id == state_id,
            State.user_id == user_id,
            Simulation.status.in_(["completed", "running"]),
            Simulation.steps > 0,
        )
        .order_by(Simulation.created_at.desc())
        .limit(1)
    )
    sim = query_result.scalar_one_or_none()
    if not sim or not sim.results:
        return None
    history: dict = sim.results.get("history", {})
    steps_done = sim.results.get("current_step") or sim.steps

    sim_labels = sim.results.get("labels")
    is_multi_index = isinstance(sim_labels, list) and bool(sim_labels) and isinstance(sim_labels[0], list)

    if is_multi_index:
        axis0_labels: list[str] = sim_labels[0]
        axis1_labels: list[str] = sim_labels[1]
        axis1_length = len(axis1_labels)
        axis0_length = len(axis0_labels)
        expected_length = axis0_length * axis1_length

        def _reshape_to_labeled_matrix(flat_values: list) -> dict[str, dict[str, float]]:
            return {
                axis0_labels[i]: {
                    axis1_labels[j]: round(float(flat_values[i * axis1_length + j]), 4)
                    for j in range(axis1_length)
                }
                for i in range(axis0_length)
            }

        def _scenario_means(flat_values: list) -> dict[str, float]:
            return {
                axis0_labels[i]: round(float(sum(flat_values[i * axis1_length:(i + 1) * axis1_length]) / axis1_length), 4)
                for i in range(axis0_length)
            }

        multi_index_parameters: dict = {}
        for name, vals in history.items():
            if not vals or not isinstance(vals[-1], (list, tuple)):
                continue
            final_flat = vals[-1]
            if len(final_flat) != expected_length:
                continue
            initial_flat = vals[0] if isinstance(vals[0], (list, tuple)) and len(vals[0]) == expected_length else final_flat
            multi_index_parameters[name] = {
                "final": _reshape_to_labeled_matrix(final_flat),
                "initial": _reshape_to_labeled_matrix(initial_flat),
                "by_scenario_final": _scenario_means(final_flat),
            }

        parameters_section = {
            name: (
                {"by_scenario_final": multi_index_parameters[name]["by_scenario_final"]}
                if name in multi_index_parameters
                else {
                    "initial": _flat(vals[0]),
                    "final":   _flat(vals[-1]),
                    "min":     min(_flat(v) for v in vals),
                    "max":     max(_flat(v) for v in vals),
                }
            )
            for name, vals in history.items()
            if isinstance(vals, list) and vals
        }
    else:
        multi_index_parameters = {}
        parameters_section = {
            name: {
                "initial": _flat(vals[0]),
                "final":   _flat(vals[-1]),
                "min":     min(_flat(v) for v in vals),
                "max":     max(_flat(v) for v in vals),
            }
            for name, vals in history.items()
            if isinstance(vals, list) and vals
        }

    ret: dict = {
        "simulation_id": sim.id,
        "status": sim.status,
        "steps_done": steps_done,
        "total_steps": sim.steps,
        "dt": sim.dt,
        "ran_at": sim.created_at.isoformat() if sim.created_at else None,
        "parameters": parameters_section,
        "history": history,
        "final_parameters": sim.results.get("final_parameters") or {},
    }
    if is_multi_index:
        ret["multi_index"] = {
            "shape": [axis0_length, axis1_length],
            "axis0_labels": axis0_labels,
            "axis1_labels": axis1_labels,
            "parameters": multi_index_parameters,
        }
    if sim.results.get("parameters"):
        ret["parameters"] = sim.results["parameters"]
    if sim.results.get("timestamps"):
        ret["timestamps"] = sim.results["timestamps"]
    if sim.results.get("overrides"):
        ret["overrides_applied"] = sim.results["overrides"]
    return ret


async def list_simulations_tool(db_session: AsyncSession, state_id: int, user_id: int) -> list[dict]:
    sims = await get_simulations_by_state(db_session, state_id=state_id, user_id=user_id)
    return [
        {"id": s.id, "name": s.name, "steps": s.steps, "dt": s.dt, "status": s.status,
         "created_at": s.created_at.isoformat() if s.created_at else None}
        for s in sims
        if s.steps > 0  # exclude notification checkpoint rows
    ]


async def get_parameters_tool(
    db_session: AsyncSession, state_id: int, user_id: int,
) -> list[dict]:
    all_parameters = await get_parameters_by_state(db_session, state_id=state_id, user_id=user_id)
    return [{"id": parameter.id, "name": parameter.name, "stateful": parameter.stateful, "value": parameter.value, "operation": parameter.operation, "description": parameter.description} for parameter in all_parameters]


async def get_parameter_tool(db_session: AsyncSession, state_id: int, user_id: int, parameter_id: int) -> dict | None:
    db_parameter = await get_parameter(db_session, parameter_id=parameter_id, user_id=user_id)
    if db_parameter is None or db_parameter.state_id != state_id:
        return None
    return {"id": db_parameter.id, "name": db_parameter.name, "stateful": db_parameter.stateful, "value": db_parameter.value, "operation": db_parameter.operation, "description": db_parameter.description}


async def create_parameter_tool(
    db_session: AsyncSession, state_id: int, user_id: int,
    name: str, value: float | list = 0.0,
    operation: str | None = None, deviation: float | list | None = None,
    description: str | None = None,
) -> dict | None:
    db_parameter = await create_parameter(
        db_session=db_session,
        parameter_schema=ParameterCreate(
            state_id=state_id, name=name,
            value=value, operation=operation, deviation=deviation, description=description,
        ),
        user_id=user_id,
    )
    return await _commit_execution(db_session, db_parameter, parameter_keys)


async def update_parameter_tool(
    db_session: AsyncSession, parameter_id: int, user_id: int,
    name: str | None = None, value: float | list | None = None,
    operation: str | None = None, deviation: float | list | None = None,
    description: str | None = None,
) -> dict | None:
    update_fields = {key: val for key, val in {"name": name, "value": value, "operation": operation, "deviation": deviation, "description": description}.items() if val is not None}
    db_parameter = await update_parameter(db_session=db_session, parameter_id=parameter_id, parameter_schema=ParameterUpdate(**update_fields), user_id=user_id)
    return await _commit_execution(db_session, db_parameter, parameter_keys)


async def delete_parameter_tool(db_session: AsyncSession, parameter_id: int, user_id: int) -> bool:
    return await delete_parameter(db_session=db_session, parameter_id=parameter_id, user_id=user_id)


async def get_states_tool(db_session: AsyncSession, user_id: int) -> list[dict]:
    states = await get_states(db_session, user_id=user_id)
    return [{"id": s.id, "name": s.name, "description": s.description, "axes": s.axes} for s in states]


async def update_state_tool(
    db_session: AsyncSession, state_id: int, user_id: int,
    name: str | None = None, description: str | None = None,
    axes: list[dict] | None = None,
) -> dict | None:
    update_fields = {k: v for k, v in {"name": name, "description": description, "axes": axes}.items() if v is not None}
    obj = await update_state(db_session=db_session, state_id=state_id, state_schema=StateUpdate(**update_fields), user_id=user_id)
    return await _commit_execution(db_session, obj, ("id", "name", "description", "axes"))



async def delete_state_tool(db_session: AsyncSession, state_id: int, user_id: int) -> bool:
    return await delete_state(db_session=db_session, state_id=state_id, user_id=user_id)


async def get_memory_by_chat_id(
    db_session: AsyncSession,
    chat_id: int,
    user_id: int,
):
    """Fetch memory by chat_id only — session_id-agnostic, survives page reloads."""
    query = (
        select(AgentMemory)
        .where(
            AgentMemory.chat_id == chat_id,
            AgentMemory.user_id == user_id,
        )
        .order_by(AgentMemory.id.desc())
        .limit(1)
    )
    result = await db_session.execute(query)
    return result.scalars().first()


async def _get_memory_tool(
    db_session: AsyncSession,
    session_id: str,
    user_id: int,
    chat_id: int | None = None,
    state_id: int | None = None,
):
    query = select(AgentMemory).where(
        AgentMemory.session_id == session_id,
        AgentMemory.user_id == user_id,
    )

    if chat_id is not None:
        query = query.where(AgentMemory.chat_id == chat_id)
    elif state_id is not None:
        query = query.where(AgentMemory.state_id == state_id)

    query = query.order_by(AgentMemory.id.desc()).limit(1)
    result = await db_session.execute(query)
    return result.scalars().first()


async def get_memory_tool(
    db_session: AsyncSession,
    user_id: int,
    session_id: str,
    chat_id: int | None = None,
    state_id: int | None = None,
) -> AgentMemory:
    """
    Fetches/initializes memory. If chat_id is provided, fetches by chat_id
    (session-agnostic so memory survives page reloads).
    Also overlays the user's settings into memory.global_context.
    """
    if chat_id is not None:
        memory = await get_memory_by_chat_id(db_session, chat_id=chat_id, user_id=user_id)
    else:
        memory = await _get_memory_tool(db_session, session_id, user_id, chat_id, state_id)

    if not memory:
        # Guard against a stale state_id referencing a deleted state
        if state_id is not None:
            state_check = await db_session.execute(select(State).where(State.id == state_id).limit(1))
            if state_check.scalars().first() is None:
                state_id = None
        memory = AgentMemory(
            session_id=session_id,
            user_id=user_id,
            chat_id=chat_id,
            state_id=state_id,
            messages=[],
            context={},
            global_context={},
            pending_actions=[],
            metadata_context={},
        )
        db_session.add(memory)
        await db_session.flush()

    # Overlay the user's saved settings so every chat inherits them
    from models.user import User as UserModel  # local import to avoid circular deps
    user_result = await db_session.execute(
        select(UserModel).where(UserModel.id == user_id).limit(1)
    )
    user = user_result.scalars().first()
    if user and user.settings:
        memory.global_context = dict(user.settings)

    return memory


async def get_chat(
    db_session: AsyncSession,
    chat_id: int,
    user_id: int,
):
    query = select(Chat).where(Chat.id == chat_id, Chat.user_id == user_id)
    result = await db_session.execute(query)
    return result.scalar_one_or_none()


async def create_chat(
    db_session: AsyncSession,
    user_id: int,
    name: str = "Untitled chat",
    description: str | None = None,
    status: str = "active",
):
    chat = Chat(
        user_id=user_id,
        name=name,
        description=description,
        status=status,
        messages=[],
        chat_metadata={},
    )
    db_session.add(chat)
    await db_session.flush()
    return chat


async def list_chats(
    db_session: AsyncSession,
    user_id: int,
):
    query = select(Chat).where(Chat.user_id == user_id).order_by(Chat.updated_at.desc())
    result = await db_session.execute(query)
    return result.scalars().all()