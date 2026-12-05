from datetime import datetime, timezone
import asyncio
import logging
import numpy as np

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

from services.authentication.authentication import current_active_user
from backend.database import Session as db_session_factory
from services.agent.agent import (
    SimulationContext,
    analyze_simulation_context,
)
from backend.database import get_db
from backend.engine import (
    Element as engine_element,
    Parameter as engine_parameter_class,
    display_value,
)

from services.state_builder import apply_constraints, build_state_from_db as _build_state_from_db_service
from services.graph import build_model_graph
from schemas.graph import ModelGraph
from models.crud.simulation import (
    create_optimization,
    create_optimization_parameter,
    create_simulation,
    delete_simulation as crud_delete_simulation,
    get_all_operations,
    get_bulk_simulation_group,
    get_simulation,
    get_simulations_by_state,
    get_optimizations_by_state,
    update_simulation as crud_update_simulation,
)
from models.state import State as state_model
from models.user import User
from models.crud.parameter import get_parameter

from schemas.simulation import (
    BulkSimulationRequest,
    BulkSimulationResponse,
    CheckpointItem,
    OptimizationCreate,
    OptimizationExecutionRequest,
    OptimizationExecutionResponse,
    OptimizationRead,
    SimulationCreate,
    SimulationExecutionRequest,
    SimulationExecutionResponse,
    SimulationRead,
    SimulationResults,
    SimulationSummary,
    SimulationUpdate,
    ValueConstraints,
)
from models.simulation import BulkSimulation as bulk_simulation_model, Simulation as simulation_model

router = APIRouter(prefix="/simulation", tags=["simulation"])


def _serialize_constraints(constraints: dict[str, ValueConstraints] | None) -> dict[str, dict] | None:
    """Convert ValueConstraints objects to plain dicts for the engine's simulate() call."""
    if not constraints:
        return None
    return {name: vc.model_dump(exclude_none=True) for name, vc in constraints.items()}


async def _build_state_from_db(db_session: AsyncSession, state_id: int, user_id: int):
    try:
        return await _build_state_from_db_service(db_session, state_id, user_id)
    except ValueError as exc:
        msg = str(exc)
        if "not found" in msg.lower():
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=msg) from exc
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=msg) from exc


def _get_simulation_target_parameter(
    engine_by_id: dict[int, engine_parameter_class],
    target_parameter_id: int | None,
):
    if target_parameter_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="target_parameter_id is required")
    target_parameter = engine_by_id.get(target_parameter_id)
    if not target_parameter:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target parameter not found in the state")
    return target_parameter


def _get_simulation_parameters(
    engine_by_id: dict[int, engine_parameter_class],
    parameter_ids: list[int],
):
    tunable_parameters = []
    for parameter_id in parameter_ids:
        tunable_parameter = engine_by_id.get(parameter_id)
        if not tunable_parameter:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Parameter {parameter_id} not found in this state")
        tunable_parameters.append(tunable_parameter)
    return tunable_parameters


def _scalar_grad(gradient) -> float:
    """Average a gradient array to a finite scalar (handles Monte Carlo realizations)."""
    arr = np.asarray(gradient, dtype=np.float64).ravel()
    finite = arr[np.isfinite(arr)]
    return float(finite.mean()) if finite.size > 0 else 0.0


@router.post(
    "/simulate",
    response_model=SimulationExecutionResponse,
    summary="simulate_state",
    operation_id="simulate_state",
)
async def simulate_endpoint(
    request: SimulationExecutionRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    logger.info(f"Simulate endpoint called: state_id={request.state_id}, steps={request.steps}, dt={request.dt}, save={request.save}")

    db_simulation = None
    if request.save:
        schema = SimulationCreate(
            state_id=request.state_id,
            name=request.name,
            steps=request.steps,
            dt=request.dt,
            time_config=request.time_config,
        )
        db_simulation = await create_simulation(db_session, schema, user_id=current_user.id)
        logger.info(f"Created simulation record: id={db_simulation.id}")

        if request.time_config is not None:
            await db_session.commit()
            from services.operations.simulation import run_simulation
            run_simulation.apply_async(  # type: ignore[attr-defined]
                args=[db_simulation.id],
                eta=request.time_config.start_time,
            )
            logger.info(f"Simulation {db_simulation.id} scheduled at {request.time_config.start_time}")
            return SimulationExecutionResponse(
                state_id=request.state_id,
                history={}, gradients={}, gradient_matrix={},
                scheduled_at=request.time_config.start_time.isoformat(),
            )

    try:
        logger.info("Building state from database...")
        simulation_state, engine_by_id = (
            await _build_state_from_db(db_session, request.state_id, user_id=current_user.id)
        )
        logger.info(f"State built successfully. Parameters: {len(engine_by_id)}")

        # Apply one-shot overrides (not persisted to DB)
        if request.parameter_overrides:
            for parameter_id, override_value in request.parameter_overrides.items():
                engine_parameter = engine_by_id.get(parameter_id)
                if engine_parameter:
                    # Both branches used to say the same thing twice — set the value at t=0 — and
                    # only differed in which field the seed lived in per class. One class, one line.
                    existing = np.asarray(engine_parameter.initial_value.value)
                    override_array = np.array(override_value, dtype=np.float64) if isinstance(override_value, list) else (np.ones_like(existing) * float(override_value) if existing.size > 1 else float(override_value))
                    engine_parameter.initial_value = engine_element(override_array, label=engine_parameter.name)
                    engine_parameter.reset()

        logger.info(f"Running simulation for {request.steps} steps with dt={request.dt}")
        try:
            # `request.attach_graph` means "attach the canonical model graph to the RESPONSE" — it
            # must never keep the full-horizon autodiff graph in engine memory (cost grows with
            # steps × parameters and grinds large models to a halt). Gradients come from the single
            # graph-attached extra step below; the structure service computes its own Jacobian.
            apply_constraints(simulation_state, _serialize_constraints(request.constraints))
            history = simulation_state.simulate(steps=request.steps, dt=request.dt, attach_graph=False)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc))
        logger.info(f"Simulation completed successfully")

        # One extra step with the graph attached — cheap way to get last-step gradients
        # without keeping the full N-step computational graph in memory.
        simulation_state.step(dt=request.dt, attach_graph=True)
        gradient_matrix: dict = {}
        all_parameters = list(engine_by_id.values())

        def gradients() -> dict:
            return {p.name: _scalar_grad(p.gradient) for p in all_parameters}

        # One row per computed parameter. A parameter without a formula is a constant: nothing
        # upstream of it to differentiate, so it has no row — only a column in everyone else's.
        for parameter in all_parameters:
            if parameter.operation is None:
                continue
            try:
                parameter.value.backprop()
                gradient_matrix[parameter.name] = gradients()
            except Exception:
                pass

        simulation_response = SimulationExecutionResponse(
            state_id=request.state_id,
            parameters={
                parameter.name: display_value(parameter.value.value)
                for parameter in all_parameters
                if "_coefficient_" not in parameter.name
            },
            history=history,
            gradients={
                parameter.name: display_value(parameter.gradient) for parameter in all_parameters
            } if request.attach_graph else {},
            gradient_matrix=gradient_matrix,
            constraints=request.constraints,
            labels=simulation_state.labels,
        )

        # The canonical structure object — assembled by services/graph.py (the one place that
        # owns model structure), reusing the run just computed instead of simulating again.
        if request.attach_graph:
            try:
                simulation_response.graph = ModelGraph.model_validate(
                    await build_model_graph(
                        db_session,
                        request.state_id,
                        current_user.id,
                        steps=request.steps,
                        dt=request.dt,
                        parameter_overrides=request.parameter_overrides,
                        # This response already carries the trajectories in `history` — the graph
                        # would only duplicate them, doubling the payload for nothing.
                        include_trajectories=False,
                        active_run=(history, gradient_matrix, simulation_state),
                    )
                )
            except Exception:
                logger.exception("model graph assembly failed; returning simulation without graph")

        if request.with_agent:
            context = SimulationContext(
                source="simulate",
                parameters={
                    parameter.name: display_value(parameter.value.value)
                    for parameter in all_parameters
                    if isinstance(display_value(parameter.value.value), float)
                },
                optimization_history={},
                target_value=0.0,
            )
            simulation_response.agent_suggestion = analyze_simulation_context(context).model_dump()

        if db_simulation is not None:
            db_simulation.status = "completed"
            db_simulation.results = SimulationResults.model_validate(
                simulation_response.model_dump()
            ).model_dump()
            db_simulation.finished_at = datetime.now(timezone.utc)
            await db_session.commit()

        return simulation_response
    except HTTPException as exc:
        logger.error(f"HTTP exception during simulation: {exc.detail}")
        if db_simulation is not None:
            db_simulation.status = "failed"
            db_simulation.results = SimulationResults(error=str(exc.detail)).model_dump()
            db_simulation.finished_at = datetime.now(timezone.utc)
            await db_session.commit()
        raise
    except Exception as exc:
        logger.error(f"Unexpected error during simulation: {exc}", exc_info=True)
        if db_simulation is not None:
            db_simulation.status = "failed"
            db_simulation.results = SimulationResults(error=str(exc)).model_dump()
            db_simulation.finished_at = datetime.now(timezone.utc)
            await db_session.commit()
        raise


@router.post(
    "/simulate-bulk",
    response_model=BulkSimulationResponse,
    summary="simulate_bulk",
    operation_id="simulate_bulk",
)
async def simulate_bulk_endpoint(
    request: BulkSimulationRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    """Run up to 5 models in parallel, persist each as a Simulation row grouped under a BulkSimulation record."""

    # Commit the group header first — parallel workers use separate sessions and
    # need the FK row to be visible before they can reference it.
    bulk_record = bulk_simulation_model(steps=request.steps, dt=request.dt)
    db_session.add(bulk_record)
    await db_session.commit()
    await db_session.refresh(bulk_record)
    bulk_id: int = int(bulk_record.id)

    async def _execute_simulation(state_id: int) -> tuple[int, str, SimulationExecutionResponse | None, str | None]:
        async with db_session_factory() as session:
            state_obj = await session.get(state_model, state_id)
            if not state_obj or state_obj.user_id != current_user.id:
                return state_id, f"Model {state_id}", None, "Model not found or unauthorized"
            name: str = str(state_obj.name) if state_obj.name else f"Model {state_id}"
            state_constraints = (request.constraints or {}).get(state_id)
            try:
                simulation_state, engine_by_id = await _build_state_from_db(
                    session, state_id, user_id=current_user.id
                )
                apply_constraints(simulation_state, _serialize_constraints(state_constraints))
                history = simulation_state.simulate(steps=request.steps, dt=request.dt)
                result = SimulationExecutionResponse(
                    state_id=state_id,
                    parameters={p.name: display_value(p.value.value) for p in engine_by_id.values() if "_coefficient_" not in p.name},
                    history=history,
                    gradients={},
                    gradient_matrix={},
                    constraints=state_constraints,
                )
                # Persist individual simulation linked to the bulk group.
                sim_row = simulation_model(
                    state_id=state_id,
                    bulk_simulation_id=bulk_id,
                    steps=request.steps,
                    dt=request.dt,
                    status="completed",
                    results=SimulationResults.model_validate(result.model_dump()).model_dump(),
                    finished_at=datetime.now(timezone.utc),
                )
                session.add(sim_row)
                await session.commit()
                return state_id, name, result, None
            except HTTPException as exc:
                return state_id, name, None, exc.detail
            except Exception as exc:
                logger.error(f"Bulk simulation failed for state {state_id}: {exc}", exc_info=True)
                return state_id, name, None, str(exc)

    outcomes = await asyncio.gather(*[_execute_simulation(sid) for sid in request.state_ids])

    successful_runs: list[SimulationExecutionResponse] = []
    state_names: dict[int, str] = {}
    errors: dict[int, str] = {}
    for state_id, name, result, error in outcomes:
        state_names[state_id] = name
        if result is not None:
            successful_runs.append(result)
        else:
            errors[state_id] = error or "Unknown error"

    return BulkSimulationResponse(
        bulk_simulation_id=bulk_id,
        runs=successful_runs,
        state_names=state_names,
        errors=errors or None,
    )


@router.get(
    "/bulk-group/{bulk_simulation_id}",
    response_model=BulkSimulationResponse,
    summary="get_bulk_simulation_group",
    operation_id="get_bulk_simulation_group",
)
async def get_bulk_simulation_group_endpoint(
    bulk_simulation_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    """Reconstruct a bulk run from persisted simulation rows."""
    sims = await get_bulk_simulation_group(db_session, bulk_simulation_id, user_id=current_user.id)
    if not sims:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bulk simulation group not found")

    state_ids = list({sim.state_id for sim in sims})
    states_result = await db_session.execute(
        select(state_model.id, state_model.name).where(state_model.id.in_(state_ids))
    )
    state_name_map: dict[int, str] = {
        row.id: (row.name or f"State {row.id}") for row in states_result.mappings()
    }

    runs: list[SimulationExecutionResponse] = []
    simulation_ids: list[int] = []
    state_names: dict[int, str] = {}
    for sim in sims:
        state_names[sim.state_id] = state_name_map.get(sim.state_id, f"State {sim.state_id}")
        if sim.results:
            runs.append(SimulationExecutionResponse(**sim.results))
            simulation_ids.append(sim.id)

    return BulkSimulationResponse(
        bulk_simulation_id=bulk_simulation_id,
        simulation_ids=simulation_ids,
        runs=runs,
        state_names=state_names,
        errors=None,
    )


@router.post(
    "/optimize",
    response_model=OptimizationExecutionResponse,
    summary="optimize_state",
    operation_id="optimize_state",
)
async def optimize_endpoint(
    request: OptimizationExecutionRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    schema = OptimizationCreate(
        state_id=request.state_id,
        target_parameter_id=request.target_parameter_id,
        steps=request.steps,
        dt=request.dt,
        mode=request.mode,
        learning_rate=request.learning_rate,
        epochs=request.epochs,
    )
    db_optimization = await create_optimization(
        db_session,
        schema,
        user_id=current_user.id,
    )

    try:
        simulation_state, engine_by_id = (
            await _build_state_from_db(db_session, request.state_id, user_id=current_user.id)
        )

        target_parameter = _get_simulation_target_parameter(
            engine_by_id,
            request.target_parameter_id,
        )
        tunable_parameters = _get_simulation_parameters(
            engine_by_id,
            request.tunable_parameter_ids,
        )

        for tunable_parameter_id in request.tunable_parameter_ids:
            db_parameter = await get_parameter(db_session, tunable_parameter_id, current_user.id)
            if db_parameter and db_parameter.operation:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Parameter '{db_parameter.name}' has an operation and cannot be optimized. Only constant parameters (no operation) are tunable.",
                )

        for tunable_parameter_id in request.tunable_parameter_ids:
            await create_optimization_parameter(
                db_session=db_session,
                optimization_id=db_optimization.id,
                optimization_parameter_id=tunable_parameter_id,
                user_id=current_user.id,
            )

        epoch_history = simulation_state.optimize(
            steps=request.steps,
            dt=request.dt,
            target_parameter=target_parameter,
            tunable_parameters=tunable_parameters,
            mode=request.mode,
            learning_rate=request.learning_rate,
            epochs=request.epochs,
        )

        optimized_parameters = {
            tunable_parameter.name: display_value(tunable_parameter.value.value)
            for tunable_parameter in tunable_parameters
        }
        optimization_response = OptimizationExecutionResponse(
            state_id=request.state_id,
            target_parameter_id=request.target_parameter_id,
            target_parameter_name=target_parameter.name,
            target_value=display_value(target_parameter.value.value),
            optimized_parameters=optimized_parameters,
            epoch_history=epoch_history,
        )

        if request.with_agent:
            context = SimulationContext(
                source="optimize",
                parameters={
                    parameter.name: display_value(parameter.value.value)
                    for parameter in engine_by_id.values()
                    if isinstance(display_value(parameter.value.value), float)
                },
                optimization_history={
                    key: [float(item) for item in values]
                    for key, values in epoch_history.items()
                    if isinstance(values, list)
                    and all(isinstance(item, (int, float)) for item in values)
                },
                target_value=float(display_value(target_parameter.value.value)),
            )
            optimization_response.agent_suggestion = analyze_simulation_context(context).model_dump()

        db_optimization.status = "completed"
        db_optimization.optimized_values = optimization_response.model_dump()
        db_optimization.finished_at = datetime.now(timezone.utc)
        await db_session.commit()

        return optimization_response
    except HTTPException as exc:
        db_optimization.status = "failed"
        db_optimization.optimized_values = {"error": str(exc.detail)}
        db_optimization.finished_at = datetime.now(timezone.utc)
        await db_session.commit()
        raise
    except Exception as exc:
        db_optimization.status = "failed"
        db_optimization.optimized_values = {"error": str(exc)}
        db_optimization.finished_at = datetime.now(timezone.utc)
        await db_session.commit()
        raise


@router.get(
    "/operations",
    response_model=list[SimulationSummary],
    summary="get_operations",
    operation_id="get_operations",
)
async def get_operations_endpoint(
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    """Return all scheduled operations (simulations with time_config) across all states for the current user."""
    return await get_all_operations(db_session, user_id=current_user.id)


@router.get(
    "/operations/{operation_id}",
    response_model=SimulationRead,
    summary="get_operation",
    operation_id="get_operation",
)
async def get_operation_endpoint(
    operation_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    """Return a single scheduled operation (simulation with time_config) by ID."""
    sim = await get_simulation(db_session, operation_id, user_id=current_user.id)
    if not sim or not sim.time_config:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Operation not found")
    return sim


@router.get(
    "/checkpoints",
    response_model=list[CheckpointItem],
    summary="get_checkpoints",
    operation_id="get_checkpoints",
)
async def get_checkpoints_endpoint(
    limit: int = 30,
    offset: int = 0,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    """Return simulations across all states as a unified checkpoint timeline, paginated."""
    from models.crud.simulation import get_all_checkpoints
    rows = await get_all_checkpoints(db_session, user_id=current_user.id, limit=limit, offset=offset)
    def _kind(row) -> str:
        if row.get("notification_data") is not None:
            return "notification"
        return "operation" if row["time_config"] else "simulation"
    return [{**dict(row), "kind": _kind(row)} for row in rows]


@router.get(
    "",
    response_model=list[SimulationSummary],
    summary="get_simulations",
    operation_id="get_simulations",
)
async def get_simulations(
    state_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    return await get_simulations_by_state(db_session, state_id, user_id=current_user.id)


@router.get(
    "/optimization",
    response_model=list[OptimizationRead],
    summary="get_optimizations",
    operation_id="get_optimizations",
)
async def get_optimizations(
    state_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    return await get_optimizations_by_state(db_session, state_id, user_id=current_user.id)


@router.get(
    "/{simulation_id}",
    response_model=SimulationRead,
    summary="get_simulation",
    operation_id="get_simulation",
)
async def get_simulation_endpoint(
    simulation_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    sim = await get_simulation(db_session, simulation_id, user_id=current_user.id)
    if not sim:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Simulation not found")
    return sim


@router.patch(
    "/{simulation_id}",
    response_model=SimulationRead,
    summary="update_simulation",
    operation_id="update_simulation",
)
async def update_simulation_endpoint(
    simulation_id: int,
    update: SimulationUpdate,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    sim = await crud_update_simulation(db_session, simulation_id, update, user_id=current_user.id)
    if not sim:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Simulation not found")
    await db_session.commit()
    return sim


@router.delete(
    "/{simulation_id}",
    summary="delete_simulation",
    operation_id="delete_simulation",
)
async def delete_simulation(
    simulation_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    deleted = await crud_delete_simulation(db_session, simulation_id, user_id=current_user.id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Simulation not found or unauthorized")
    await db_session.commit()
    return {"status": "deleted"}


@router.post(
    "/{simulation_id}/cancel",
    response_model=SimulationRead,
    summary="cancel_simulation",
    operation_id="cancel_simulation",
)
async def cancel_simulation(
    simulation_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    sim = await get_simulation(db_session, simulation_id, user_id=current_user.id)
    if not sim:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Simulation not found")
    if sim.status not in ("pending", "running"):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Cannot cancel simulation with status '{sim.status}'")
    sim.status = "cancelled"
    sim.finished_at = datetime.now(timezone.utc)
    await db_session.commit()
    await db_session.refresh(sim)
    return sim