"""
Simulation operation — executes one step of a persisted operation record per firing.

For time_config operations the task reschedules itself at each interval until all
steps complete. Plain (non-operation) simulations run all steps in a single firing.
"""
import asyncio
import logging
from datetime import datetime, timedelta, timezone
from functools import lru_cache

import numpy as np
from celery.signals import worker_ready
from pydantic import ValidationError

import models  # registers all ORM models in SQLAlchemy's mapper registry
from backend.database import Session as db_session_factory
from models.crud.simulation import get_running_operations, get_simulation_by_id
from models.crud.parameter import get_parameters_by_state
from models.crud.operations_parsing.operations import compile_operation
from schemas.action import TriggerCondition
from schemas.simulation import Labels, ParameterValue, SimulationResults
from services.notifications import NotificationData, NotificationEvent
from services.operations.celery_app import celery
from services.state_builder import display_value

logger = logging.getLogger(__name__)

UNIT_SECONDS = {
    "hour": 3600,
    "day": 86400,
    "week": 604800,
    "month": 2592000,
    "quarter": 7776000,
    "year": 31536000,
}

# How long an operation must go without progress before reconcile treats its chain as dead and
# resumes it. Catch-up steps fire within seconds, so a fresh `last_run_at` means a chain is alive
# and reconcile must NOT add a second one (that double-firing is what duplicated step events).
RESUME_GRACE = timedelta(seconds=90)


@celery.task(name="operations.simulation.run", bind=True, max_retries=3)
def run_simulation(self, simulation_id: int) -> dict:
    """
    Run one step of an operation and reschedule the next step when needed.
    For operations without time_config, falls back to running all steps at once.
    """
    # Dispose the async engine before each run so asyncpg creates fresh connections
    # in the new event loop created by asyncio.run(). Without this, subsequent task
    # invocations in the same worker process get a "Future attached to a different loop"
    # error because the connection pool is bound to the previous loop.
    from backend.database import engine
    engine.sync_engine.dispose(close=False)

    result = asyncio.run(_run_simulation_async(simulation_id))
    next_eta = result.pop("next_eta", None)
    if next_eta is not None:
        run_simulation.apply_async(args=[simulation_id], eta=next_eta)  # type: ignore[attr-defined]
    return result


@celery.task(name="operations.simulation.reconcile")
def reconcile_operations() -> None:
    """Resume operations that fell behind their schedule — the durable safety net for when the
    eta self-reschedule chain is lost. Those pending etas live in the worker's memory, so every
    docker down/up, deploy or broker flush loses them and the operation freezes. Progress
    (current_step) is durable in the DB, so we re-derive who is overdue and re-fire only those
    (re-firing an on-schedule operation would advance it a step early); their past etas then fire
    back-to-back until they catch up. Runs on a beat schedule and once on worker startup."""
    async def _overdue_operation_ids() -> list[int]:
        from backend.database import engine
        engine.sync_engine.dispose(close=False)
        try:
            async with db_session_factory() as db:
                now = datetime.now(timezone.utc)
                overdue = []
                for operation in await get_running_operations(db):
                    time_config = operation.time_config
                    start_time = datetime.fromisoformat(time_config["start_time"])
                    if start_time.tzinfo is None:
                        start_time = start_time.replace(tzinfo=timezone.utc)
                    seconds_per_step = UNIT_SECONDS[time_config["timestep_unit"]] * time_config.get("delta_t", 1)
                    expected_steps = 0 if now < start_time else int((now - start_time).total_seconds() // seconds_per_step) + 1
                    results = SimulationResults.model_validate(operation.results or {})
                    if (results.current_step or 0) >= min(expected_steps, operation.steps):
                        continue  # on schedule — nothing to resume
                    last_run_at = results.last_run_at
                    if last_run_at:
                        if last_run_at.tzinfo is None:
                            last_run_at = last_run_at.replace(tzinfo=timezone.utc)
                        if now - last_run_at < RESUME_GRACE:
                            continue  # a live chain is already catching this op up — don't duplicate it
                    # Overdue and stalled: resume once. Stamp last_run_at now so a concurrent
                    # reconcile (startup + beat together) sees it fresh and won't double-fire.
                    results.last_run_at = now
                    operation.results = results.model_dump()
                    overdue.append(operation.id)
                if overdue:
                    await db.commit()
                return overdue
        finally:
            await engine.dispose()

    try:
        operation_ids = asyncio.run(_overdue_operation_ids())
    except Exception as exc:
        logger.warning(f"Could not check for overdue operations: {exc}")
        return
    for operation_id in operation_ids:
        run_simulation.apply_async(args=[operation_id])  # type: ignore[attr-defined]
    if operation_ids:
        logger.info(f"Resumed {len(operation_ids)} overdue operation(s): {operation_ids}")


@worker_ready.connect
def _reconcile_on_startup(**_kwargs):
    """Reconcile immediately on worker boot so a deploy resumes overdue operations at once."""
    reconcile_operations.apply_async()  # type: ignore[attr-defined]


async def _run_simulation_async(simulation_id: int) -> dict:
    from backend.database import engine

    try:
        return await _run_simulation_step(simulation_id)
    finally:
        # Close all idle pool connections while the event loop is still alive.
        # Without this, asyncpg connections linger and SQLAlchemy tries to close
        # them after the loop exits, causing MissingGreenlet errors.
        await engine.dispose()


_ANOMALY_THRESHOLD = 0.50  # 50% change in one step triggers a notification


@lru_cache(maxsize=None)
def _comparison(operator_symbol: str):
    """Callable for a written comparison operator, compiled through the shared formula grammar in
    operations_parsing — the same comparison table the engine uses for `>`/`<`/`>=`/`<=`/`==`/`!=`
    inside a parameter operation. That grammar is also the validation boundary: a stored trigger
    condition holding anything outside it raises ValueError instead of being evaluated. Parsed once
    per symbol per process."""
    return compile_operation(f"x0 {operator_symbol} x1")


def _detect_anomalies(
    curr_parameters: dict[str, ParameterValue],
    prev_parameters: dict[str, ParameterValue],
) -> list[dict]:
    """Return list of anomalous parameters (>=50% single-step change).

    Every component is compared against the same component of the previous step, and the reported
    values go back out through `display_value`, so they keep the parameter's own shape: a scalar
    reports numbers, a multi-component parameter reports one number per component, and a reader
    renders them through `labels` exactly like any other parameter value."""
    anomalies = []
    for parameter, curr in curr_parameters.items():
        if parameter not in prev_parameters:
            continue
        try:
            curr_values = np.asarray(curr, dtype=np.float64).reshape(-1)
            prev_values = np.asarray(prev_parameters[parameter], dtype=np.float64).reshape(-1)
        except (TypeError, ValueError):
            continue  # not numeric — nothing to compare
        if curr_values.shape != prev_values.shape or not curr_values.size:
            continue  # the number of components changed between steps

        # A component that started at zero has no defined percentage change; it stays at 0 rather
        # than reporting an infinite move.
        divisor = np.abs(prev_values)
        changes = np.zeros_like(curr_values)
        np.divide(curr_values - prev_values, divisor, out=changes, where=divisor >= 1e-10)
        if not np.any(np.abs(changes) >= _ANOMALY_THRESHOLD):
            continue

        anomalies.append({
            "parameter":  parameter,
            "prev_value": display_value(np.round(prev_values, 4)),
            "value":      display_value(np.round(curr_values, 4)),
            "change_pct": display_value(np.round(changes * 100, 1)),
        })
    return anomalies


def _anomaly_summary(anomaly: dict) -> str:
    """One line for the checkpoint feed naming each component that crossed the threshold by index,
    e.g. `stock[3] ↓90%, stock[17] ↑67%` — or `cash ↓60%` for a single-component parameter. Consumers
    resolve indices to names through the `labels` carried in the payload."""
    parameter = anomaly["parameter"]
    changes = anomaly["change_pct"]
    changes = changes if isinstance(changes, list) else [changes]
    crossed = []
    for index, change in enumerate(changes):
        if abs(change) < _ANOMALY_THRESHOLD * 100:
            continue
        name = f"{parameter}[{index}]" if len(changes) > 1 else parameter
        crossed.append(f"{name} {'↑' if change > 0 else '↓'}{abs(change)}%")
    return ", ".join(crossed)


def _condition_mask(values: np.ndarray, thresholds: np.ndarray, operator: str) -> np.ndarray | None:
    """The 0/1 mask over a parameter's components where a trigger condition holds, or None when the
    two sides cannot be compared.

    The comparison runs through the formula grammar in operations_parsing — the same table the engine
    uses for `>`/`<`/`>=`/`<=`/`==`/`!=` inside an operation, so a condition and an operation compare
    identically — and it evaluates every component in one call because those operators are numpy
    elementwise. A fixed threshold broadcasts over the components; a threshold naming another
    parameter is compared component against the same component, which is well defined because the
    engine broadcasts every parameter to the model's shape."""
    if not values.size or not thresholds.size:
        return None
    if thresholds.size not in (1, values.size):
        logger.warning(
            "Trigger condition compares %d component(s) against %d — skipped",
            values.size, thresholds.size,
        )
        return None
    try:
        compare = _comparison(operator)
    except ValueError:
        logger.warning("Trigger condition uses unsupported operator '%s' — skipped", operator)
        return None
    return np.asarray(compare(values, thresholds), dtype=np.float64).reshape(-1)


def _trigger_note(condition: TriggerCondition, values: np.ndarray, mask: np.ndarray) -> str:
    """The record of why an action was proposed, stored on the action and shown in the checkpoint
    feed. Every breached component is listed by index with the value that breached — whoever approves
    an outbound call needs the full set, not a preview of it."""
    breached = np.flatnonzero(mask)
    threshold = condition.value if isinstance(condition.value, str) else f"{condition.value:g}"
    condition_text = f"{condition.parameter} {condition.operator} {threshold}"
    if not breached.size:
        # The caller only writes a note once the mask has fired, so this is unreachable there — but a
        # note that claims "met" while naming no component would be a lie if anything else calls it.
        return f"Condition not met: {condition_text}"
    breached_text = ", ".join(f"[{index}]={values[index]:.4g}" for index in breached)
    return (
        f"Condition met: {condition_text} — "
        f"{breached.size} of {values.size} component(s): {breached_text}"
    )


async def _evaluate_action_triggers(
    db,
    operation_id: int,
    state_id: int,
    current_parameters: dict[str, ParameterValue],
    labels: Labels | None = None,
) -> None:
    """Check all draft actions with trigger conditions — propose any whose condition is met.

    A condition is evaluated on every component of its parameter and fires as soon as one of them
    breaches: one component running dry is not cancelled out by the others being healthy."""
    from sqlalchemy import select as _select
    from models.simulation import OperationAction

    result = await db.execute(
        _select(OperationAction).where(
            OperationAction.operation_id == operation_id,
            OperationAction.status == "ready",
            OperationAction.trigger_condition.isnot(None),
        )
    )
    actions = result.scalars().all()

    for action in actions:
        try:
            condition = TriggerCondition.model_validate(action.trigger_condition)
        except ValidationError:
            logger.warning("Action %s has a malformed trigger condition — skipped", action.id)
            continue

        if condition.parameter not in current_parameters:
            continue
        # `value` is either a fixed threshold or the name of another parameter to compare against,
        # which carries its own components.
        threshold = (
            current_parameters.get(condition.value, condition.value)
            if isinstance(condition.value, str) else condition.value
        )
        try:
            values = np.asarray(current_parameters[condition.parameter], dtype=np.float64).reshape(-1)
            thresholds = np.asarray(threshold, dtype=np.float64).reshape(-1)
        except (TypeError, ValueError):
            logger.warning(
                "Action %s compares '%s' against '%s', which is not numeric — skipped",
                action.id, condition.parameter, condition.value,
            )
            continue

        mask = _condition_mask(values, thresholds, condition.operator)
        if mask is None or not mask.any():
            continue

        action.status = "pending_approval"
        # A copy: current_parameters is also persisted as this step's results and read back as the
        # resume state on the next step, so it must not acquire the derived key. setdefault so a real
        # parameter already owning that name is never shadowed.
        snapshot = dict(current_parameters)
        snapshot.setdefault(f"{condition.parameter}_breached", display_value(mask))
        action.trigger_snapshot = snapshot
        action.trigger_note = _trigger_note(condition, values, mask)
        await db.flush()
        await _write_notification(
            db, state_id,
            event=NotificationEvent.ACTION_PROPOSED,
            message=f"Action '{action.name}' proposed — {action.trigger_note}",
            data={
                "action_id": action.id,
                "action_name": action.name,
                "operation_id": operation_id,
                "trigger_note": action.trigger_note,
                "parameters": current_parameters,
                "labels": labels,
            },
        )


async def _write_notification(
    db,
    state_id: int,
    event: NotificationEvent,
    message: str,
    data: dict,
) -> None:
    """Create a slim Simulation row that surfaces as a notification checkpoint.

    Every notification in the product is written through here, and it goes out as NotificationData:
    the event has to be one the taxonomy declares, and the event-specific keys ride along as that
    model's extras. Nothing reaches the column unvalidated."""
    from models.simulation import Simulation
    notif = Simulation(
        state_id=state_id,
        steps=0,
        dt=1.0,
        status="completed",
        finished_at=datetime.now(timezone.utc),
        results=SimulationResults(
            notification=NotificationData(event=event, message=message, **data)
        ).model_dump(),
    )
    db.add(notif)
    await db.commit()


async def _run_simulation_step(simulation_id: int) -> dict:
    from services.state_builder import build_state_from_db
    from services.data.data_sources import fetch_data_sources
    from types import SimpleNamespace

    async with db_session_factory() as db:
        sim, user_id = await get_simulation_by_id(db, simulation_id)
        if sim is None:
            logger.error(f"Simulation {simulation_id} not found")
            return {"error": "not found"}

        if sim.status in ("completed", "cancelled", "failed"):
            logger.info(f"Simulation {simulation_id} already {sim.status}, skipping")
            return {"status": sim.status}

        current_results = SimulationResults.model_validate(sim.results or {})
        current_step = current_results.current_step or 0
        prev_parameters = current_results.parameters or {}
        is_operation = sim.time_config is not None

        sim.status = "running"
        await db.commit()

        try:
            simulation_state, engine_by_id = await build_state_from_db(
                db, sim.state_id, user_id
            )

            # Latest parameter metadata (units + which sources are live). One fetch, reused below.
            state_parameters = await get_parameters_by_state(db, sim.state_id, user_id=user_id)

            # Live sources flagged `refresh` are re-fetched at the start of every operation step. The
            # fresh value overrides the parameter's value for this step (for a stateful it becomes the
            # resumed value the formula builds on). Not persisted — only used for this step.
            refreshed_values: dict = {}
            stale_sources: list = []
            if is_operation:
                refresh_targets = [
                    (parameter, config)
                    for parameter in state_parameters
                    for config in (parameter.data_source if isinstance(parameter.data_source, list) else [parameter.data_source])
                    if config and config.get("refresh")
                ]
                for parameter, config in refresh_targets:
                    # A probe, not the ORM row: the fetched value is for this step only and must not
                    # be written back to the database.
                    probe = SimpleNamespace(
                        name=parameter.name,
                        value=prev_parameters.get(parameter.name, parameter.value),
                        stateful=parameter.stateful,
                    )
                    fetched = await fetch_data_sources(probe, config)
                    if fetched.status == "ok":
                        refreshed_values[parameter.name] = probe.value
                    else:
                        stale_sources.append({"name": parameter.name, "error": fetched.error or "fetch failed"})

            # For subsequent steps: resume the accumulating parameters from where the previous step
            # ended. This must be written to initial_value, not value. simulate() resets every
            # parameter to its initial_value before stepping, so a resumed value written to .value is
            # discarded a moment later and the firing silently recomputes the first step again — the
            # step counter, history and checkpoints all still advance, so it looks like progress.
            # initial_value is also the right target for a vectorised run: per-axis deviations are
            # sampled into it once at build time, and resuming through it does not re-roll that noise.
            if is_operation and current_step > 0 and prev_parameters:
                for engine_parameter in engine_by_id.values():
                    if engine_parameter.stateful and engine_parameter.name in prev_parameters:
                        engine_parameter.initial_value.value = np.asarray(prev_parameters[engine_parameter.name], dtype=np.float64)

            # Freshly-refreshed source values override the current value for this step — an
            # accumulator then builds its next value on top of the refreshed one.
            if refreshed_values:
                for engine_parameter in engine_by_id.values():
                    if engine_parameter.name in refreshed_values:
                        engine_parameter.value.value = np.asarray(refreshed_values[engine_parameter.name], dtype=np.float64)

            steps_to_run = 1 if is_operation else sim.steps
            history_batch = simulation_state.simulate(
                steps=steps_to_run, dt=sim.dt, attach_graph=False
            )

            # Accumulate history across steps.
            # First batch stores everything; subsequent batches skip index 0 (already stored).
            accumulated_history = dict(current_results.history or {})
            for var_name, values in history_batch.items():
                vals = list(values)
                if var_name not in accumulated_history:
                    accumulated_history[var_name] = vals
                else:
                    accumulated_history[var_name] = list(accumulated_history[var_name]) + vals[1:]

            new_step = current_step + steps_to_run
            curr_parameters = {
                p.name: display_value(p.value.value)
                for p in engine_by_id.values() if "_coefficient_" not in p.name
            }
            # Per-parameter display units (name → unit tag) so values can render with their symbols.
            parameter_units = {p.name: p.unit for p in state_parameters if p.unit}

            results = SimulationResults(
                current_step=new_step,
                parameters=curr_parameters,
                history=accumulated_history,
                gradients={},
                gradient_matrix={},
                labels=simulation_state.labels,
                units=parameter_units,
                # Heartbeat for the reconcile safety net: marks that this chain is alive so a
                # concurrent reconcile won't spawn a duplicate one.
                last_run_at=datetime.now(timezone.utc),
                timestamps=_compute_timestamps(sim, new_step),
            ).model_dump()

            await db.refresh(sim)
            if sim.status == "cancelled":
                return {"simulation_id": simulation_id, "status": "cancelled"}

            sim.results = results

            # Evaluate trigger conditions on draft actions for this operation
            if is_operation:
                await _evaluate_action_triggers(
                    db, simulation_id, sim.state_id, curr_parameters, simulation_state.labels
                )

            # A live data source failed to refresh this step → surface as an anomaly checkpoint so the
            # stale (carried-forward) value is visible. The operation keeps running with the last value.
            if is_operation and stale_sources:
                stale_names = ", ".join(s["name"] for s in stale_sources)
                label = sim.name or f"operation #{simulation_id}"
                await _write_notification(
                    db, sim.state_id,
                    event=NotificationEvent.ANOMALY,
                    message=f"{label} — data source(s) unavailable at step {new_step}: {stale_names}. Using previous value.",
                    data={"operation_id": simulation_id, "step": new_step, "stale_sources": stale_sources,
                          "parameters": curr_parameters, "labels": simulation_state.labels, "units": parameter_units},
                )

            if new_step >= sim.steps:
                sim.status = "completed"
                sim.finished_at = datetime.now(timezone.utc)
                await db.commit()

                # Completion notification — summarise top parameters
                if is_operation:
                    top = sorted(curr_parameters.items(), key=lambda kv: abs(kv[1]) if isinstance(kv[1], (int, float)) else 0, reverse=True)[:3]
                    top_str = ", ".join(f"{k} = {v:,.2f}" if isinstance(v, float) else f"{k} = {v}" for k, v in top)
                    label = sim.name or f"operation #{simulation_id}"
                    await _write_notification(
                        db, sim.state_id,
                        event=NotificationEvent.OPERATION_COMPLETED,
                        message=f"{label} completed at step {new_step}. {top_str}.",
                        data={"operation_id": simulation_id, "step": new_step, "parameters": curr_parameters, "labels": simulation_state.labels, "units": parameter_units},
                    )

                return {"simulation_id": simulation_id, "step": new_step, "status": "completed"}

            # Step completion notification for every operation step
            if is_operation:
                label = sim.name or f"operation #{simulation_id}"
                await _write_notification(
                    db, sim.state_id,
                    event=NotificationEvent.STEP_COMPLETED,
                    message=f"{label} — step {new_step}/{sim.steps} done.",
                    data={"operation_id": simulation_id, "step": new_step, "total_steps": sim.steps,
                          "parameters": curr_parameters, "labels": simulation_state.labels, "units": parameter_units},
                )

            # Anomaly detection on each operation step (skip first step — no baseline yet)
            if is_operation and current_step > 0 and prev_parameters:
                anomalies = _detect_anomalies(curr_parameters, prev_parameters)
                if anomalies:
                    label = sim.name or f"operation #{simulation_id}"
                    summary = _anomaly_summary(anomalies[0])
                    await _write_notification(
                        db, sim.state_id,
                        event=NotificationEvent.ANOMALY,
                        message=f"Anomaly detected in {label} at step {new_step}: {summary}.",
                        data={"operation_id": simulation_id, "step": new_step, "anomalies": anomalies,
                              "parameters": curr_parameters, "labels": simulation_state.labels, "units": parameter_units},
                    )

            # Operation not yet complete — stay running and signal next fire time.
            sim.status = "running"
            await db.commit()
            return {
                "simulation_id": simulation_id,
                "step": new_step,
                "status": "running",
                "next_eta": _next_step_eta(sim, new_step),
            }

        except Exception as exc:
            logger.exception(f"Simulation {simulation_id} step {current_step} failed: {exc}")
            sim.status = "failed"
            # Read the row again rather than reusing the pre-step snapshot: a failure after the step
            # results were written must keep them and only add the error.
            failed_results = SimulationResults.model_validate(sim.results or {})
            failed_results.error = str(exc)
            sim.results = failed_results.model_dump()
            sim.finished_at = datetime.now(timezone.utc)
            await db.commit()
            raise


def _next_step_eta(sim, steps_done: int) -> datetime:
    """Return the UTC datetime when the next step should fire."""
    tc = sim.time_config
    start = datetime.fromisoformat(tc["start_time"])
    step_seconds = UNIT_SECONDS[tc["timestep_unit"]] * tc.get("delta_t", 1)
    return start + timedelta(seconds=step_seconds * steps_done)


def _compute_timestamps(sim, steps_completed: int) -> list[str] | None:
    """Return ISO timestamps from step 0 through steps_completed, or None if no time_config."""
    tc = sim.time_config
    if not tc:
        return None
    start = datetime.fromisoformat(tc["start_time"])
    step_seconds = UNIT_SECONDS[tc["timestep_unit"]] * tc.get("delta_t", 1)
    return [
        (start + timedelta(seconds=step_seconds * i)).isoformat()
        for i in range(steps_completed + 1)
    ]
