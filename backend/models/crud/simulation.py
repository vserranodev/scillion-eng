from sqlalchemy import cast, func, Integer, or_, select, String
from sqlalchemy.ext.asyncio import AsyncSession
from fastapi import HTTPException
from services.data.data import assert_entity_name_unique
from models.parameter import Parameter
from models.state import State
from models.simulation import BulkSimulation, Optimization, OptimizationParameter, Simulation
from schemas.simulation import OptimizationCreate, SimulationCreate, SimulationUpdate

async def create_simulation(
    db_session: AsyncSession,
    simulation_schema: SimulationCreate,
    user_id: int,
):
    state_result = await db_session.execute(
        select(State).where(State.id == simulation_schema.state_id, State.user_id == user_id)
    )
    db_state = state_result.scalar_one_or_none()
    if not db_state:
        raise HTTPException(status_code=404, detail="Model not found")

    if simulation_schema.name:
        await assert_entity_name_unique(
            db_session, simulation_schema.name,
            state_id=simulation_schema.state_id, model_class=Simulation, entity_label="operation",
        )

    simulation_data = simulation_schema.model_dump(
        include={"state_id", "steps", "dt", "time_config", "name"},
    )
    if simulation_data.get("time_config") is not None:
        tc = simulation_data["time_config"]
        if hasattr(tc.get("start_time", None), "isoformat"):
            tc["start_time"] = tc["start_time"].isoformat()
    db_object = Simulation(**simulation_data)
    db_session.add(db_object)
    await db_session.flush()
    await db_session.refresh(db_object)
    return db_object

async def create_optimization(
    db_session: AsyncSession,
    optimization_schema: OptimizationCreate,
    user_id: int,
):
    state_result = await db_session.execute(
        select(State).where(State.id == optimization_schema.state_id, State.user_id == user_id)
    )
    db_state = state_result.scalar_one_or_none()
    if not db_state:
        raise HTTPException(status_code=404, detail="Model not found")

    target_parameter_result = await db_session.execute(
        select(Parameter).where(
            Parameter.id == optimization_schema.target_parameter_id,
            Parameter.state_id == optimization_schema.state_id,
        )
    )
    db_target_parameter = target_parameter_result.scalar_one_or_none()
    # Checked after the query: statefulness is read off the formula, so there is no column to
    # compare against in SQL.
    if not db_target_parameter or not db_target_parameter.stateful:
        raise HTTPException(status_code=404, detail="Target parameter not found or does not carry state")

    optimization_data = optimization_schema.model_dump(
        include={
            "state_id",
            "target_parameter_id",
            "dt",
            "steps",
            "mode",
            "learning_rate",
            "epochs",
        },
    )

    db_object = Optimization(**optimization_data)
    db_session.add(db_object)
    await db_session.flush()
    await db_session.refresh(db_object)
    return db_object


async def create_optimization_parameter(
    db_session: AsyncSession,
    optimization_id: int,
    optimization_parameter_id: int,
    user_id: int,
):
    optimization_result = await db_session.execute(
        select(Optimization)
        .join(State, Optimization.state_id == State.id)
        .where(Optimization.id == optimization_id, State.user_id == user_id)
    )
    db_optimization = optimization_result.scalar_one_or_none()
    if not db_optimization:
        raise HTTPException(status_code=404, detail="Optimization not found")

    tunable_parameter_result = await db_session.execute(
        select(Parameter).where(
            Parameter.id == optimization_parameter_id,
            Parameter.state_id == db_optimization.state_id,
        )
    )
    db_parameter = tunable_parameter_result.scalar_one_or_none()
    if not db_parameter:
        raise HTTPException(status_code=404, detail="Tunable parameter not found")

    db_object = OptimizationParameter(
        optimization_id=optimization_id,
        optimization_parameter_id=optimization_parameter_id,
    )
    db_session.add(db_object)
    await db_session.flush()
    await db_session.refresh(db_object)
    return db_object


async def get_simulation_by_id(db_session: AsyncSession, simulation_id: int):
    """Fetch (simulation, user_id) by ID — for internal/system callers (e.g. Celery tasks)."""
    result = await db_session.execute(
        select(Simulation, State.user_id)
        .join(State, Simulation.state_id == State.id)
        .where(Simulation.id == simulation_id)
    )
    row = result.one_or_none()
    if row is None:
        return None, None
    return row[0], row[1]


async def get_running_operations(db_session: AsyncSession):
    """All running operations (simulations with a real time_config) across every user — the
    durable source of truth for the scheduler sweep that resumes overdue operations."""
    result = await db_session.execute(
        select(Simulation).where(
            Simulation.status == "running",
            Simulation.time_config.isnot(None),
            cast(Simulation.time_config, String) != "null",
        )
    )
    return list(result.scalars().all())


async def get_simulation(db_session: AsyncSession, simulation_id: int, user_id: int):
    result = await db_session.execute(
        select(Simulation)
        .join(State, Simulation.state_id == State.id)
        .where(Simulation.id == simulation_id, State.user_id == user_id)
    )
    return result.scalar_one_or_none()

async def get_optimization(db_session: AsyncSession, optimization_id: int, user_id: int):
    result = await db_session.execute(
        select(Optimization)
        .join(State, Optimization.state_id == State.id)
        .where(Optimization.id == optimization_id, State.user_id == user_id)
    )
    return result.scalar_one_or_none()

async def get_simulations_by_state(db_session: AsyncSession, state_id: int, user_id: int):
    result = await db_session.execute(
        select(
            Simulation.id,
            Simulation.state_id,
            Simulation.bulk_simulation_id,
            Simulation.name,
            Simulation.steps,
            Simulation.dt,
            Simulation.status,
            Simulation.created_at,
            Simulation.finished_at,
        )
        .join(State, Simulation.state_id == State.id)
        .where(
            Simulation.state_id == state_id,
            State.user_id == user_id,
            Simulation.steps > 0,  # exclude notification checkpoints (slim Simulation rows with steps=0)
            or_(
                Simulation.time_config.is_(None),
                cast(Simulation.time_config, String) == "null",
            ),
        )
        .order_by(Simulation.created_at.desc())
    )
    return result.mappings().all()


async def get_all_operations(db_session: AsyncSession, user_id: int):
    """Return all scheduled operations (simulations with time_config) for a user across all states."""
    result = await db_session.execute(
        select(
            Simulation.id,
            Simulation.state_id,
            Simulation.bulk_simulation_id,
            Simulation.name,
            Simulation.steps,
            Simulation.dt,
            Simulation.status,
            func.coalesce(
                cast(Simulation.results["current_step"].as_string(), Integer), 0
            ).label("current_step"),
            Simulation.time_config,
            Simulation.created_at,
            Simulation.finished_at,
        )
        .join(State, Simulation.state_id == State.id)
        .where(
            State.user_id == user_id,
            Simulation.time_config.isnot(None),
            cast(Simulation.time_config, String) != "null",
        )
        .order_by(Simulation.created_at.desc())
    )
    return result.mappings().all()


async def get_operation(
    db_session: AsyncSession,
    user_id: int,
    operation_id: int | None = None,
    name: str | None = None,
):
    """Return a single scheduled operation by ID or name (case-insensitive partial match)."""
    q = (
        select(
            Simulation.id,
            Simulation.state_id,
            State.name.label("state_name"),
            Simulation.name,
            Simulation.steps,
            Simulation.dt,
            Simulation.status,
            func.coalesce(
                cast(Simulation.results["current_step"].as_string(), Integer), 0
            ).label("current_step"),
            Simulation.time_config,
            Simulation.results,
            Simulation.created_at,
            Simulation.finished_at,
        )
        .join(State, Simulation.state_id == State.id)
        .where(
            State.user_id == user_id,
            Simulation.time_config.isnot(None),
            cast(Simulation.time_config, String) != "null",
        )
    )
    if operation_id is not None:
        q = q.where(Simulation.id == operation_id)
    elif name is not None:
        q = q.where(Simulation.name.ilike(f"%{name}%"))
    else:
        return None
    result = await db_session.execute(q.limit(1))
    row = result.mappings().first()
    return dict(row) if row else None


async def get_all_checkpoints(
    db_session: AsyncSession, user_id: int, limit: int = 30, offset: int = 0
):
    """Return simulations across all states for a user, newest first, paginated."""
    result = await db_session.execute(
        select(
            Simulation.id,
            Simulation.state_id,
            State.name.label("state_name"),
            Simulation.name,
            Simulation.steps,
            Simulation.status,
            Simulation.time_config,
            func.coalesce(
                cast(Simulation.results["current_step"].as_string(), Integer), 0
            ).label("current_step"),
            Simulation.results["notification"].label("notification_data"),
            # Unified outcome data: from the notification payload (notification checkpoints) or the
            # operation/simulation results otherwise — so every kind can render the same cards.
            func.coalesce(
                Simulation.results["notification"]["parameters"],
                Simulation.results["parameters"],
            ).label("parameters"),
            func.coalesce(
                Simulation.results["notification"]["labels"],
                Simulation.results["labels"],
            ).label("labels"),
            func.coalesce(
                Simulation.results["notification"]["units"],
                Simulation.results["units"],
            ).label("units"),
            Simulation.created_at,
            Simulation.finished_at,
        )
        .join(State, Simulation.state_id == State.id)
        .where(State.user_id == user_id)
        .order_by(Simulation.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    return result.mappings().all()


async def get_bulk_simulation_group(db_session: AsyncSession, bulk_simulation_id: int, user_id: int):
    """Return all Simulation rows in a bulk group, verifying ownership via states."""
    result = await db_session.execute(
        select(Simulation)
        .join(State, Simulation.state_id == State.id)
        .where(Simulation.bulk_simulation_id == bulk_simulation_id, State.user_id == user_id)
        .order_by(Simulation.id)
    )
    return result.scalars().all()


async def update_simulation(db_session: AsyncSession, simulation_id: int, update: SimulationUpdate, user_id: int):
    db_object = await get_simulation(db_session, simulation_id, user_id=user_id)
    if not db_object:
        return None
    fields = update.model_dump(exclude_unset=True)
    new_name = fields.get("name")
    if new_name and new_name != db_object.name:
        await assert_entity_name_unique(
            db_session, new_name,
            state_id=db_object.state_id, model_class=Simulation,
            exclude_id=simulation_id, entity_label="operation",
        )
    for field, value in fields.items():
        setattr(db_object, field, value)
    await db_session.flush()
    await db_session.refresh(db_object)
    return db_object


async def get_optimizations_by_state(db_session: AsyncSession, state_id: int, user_id: int):
    result = await db_session.execute(
        select(Optimization)
        .join(State, Optimization.state_id == State.id)
        .where(Optimization.state_id == state_id, State.user_id == user_id)
        .order_by(Optimization.created_at.desc())
    )
    return result.scalars().all()

async def get_optimization_parameters_by_optimization(
    db_session: AsyncSession,
    optimization_id: int,
    user_id: int,
):
    result = await db_session.execute(
        select(OptimizationParameter)
        .join(Optimization, OptimizationParameter.optimization_id == Optimization.id)
        .join(State, Optimization.state_id == State.id)
        .where(OptimizationParameter.optimization_id == optimization_id, State.user_id == user_id)
    )
    return result.scalars().all()




async def delete_simulation(db_session: AsyncSession, simulation_id: int, user_id: int):
    db_object = await get_simulation(db_session, simulation_id, user_id=user_id)
    if db_object:
        await db_session.delete(db_object)
        return True
    return False


async def delete_optimization(db_session: AsyncSession, optimization_id: int, user_id: int):
    db_object = await get_optimization(db_session, optimization_id, user_id=user_id)
    if db_object:
        await db_session.delete(db_object)
        return True
    return False


async def delete_optimization_parameter(
    db_session: AsyncSession,
    optimization_parameter_link_id: int,
    user_id: int,
):
    result = await db_session.execute(
        select(OptimizationParameter)
        .join(Optimization, OptimizationParameter.optimization_id == Optimization.id)
        .join(State, Optimization.state_id == State.id)
        .where(OptimizationParameter.id == optimization_parameter_link_id, State.user_id == user_id)
    )
    db_object = result.scalar_one_or_none()
    if db_object:
        await db_session.delete(db_object)
        return True
    return False
