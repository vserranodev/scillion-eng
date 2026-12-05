import logging
import math

import numpy as np

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from backend.engine import Element as _EngineElement, State as _EngineState  # noqa: F401
from api.routers.simulation import _build_state_from_db


def _scalar_grad(gradient) -> float:
    arr = np.asarray(gradient, dtype=np.float64).ravel()
    finite = arr[np.isfinite(arr)]
    return float(finite.mean()) if finite.size > 0 else 0.0

from services.authentication.authentication import current_active_user
from backend.database import get_db
from models.crud.simulation import get_simulation
from models.crud.parameter import get_parameters_by_state, get_parameter, update_parameter
from models.user import User

from models.crud.calibration import (
    create_calibration,
    delete_calibration,
    get_calibrations_by_state,
    mark_calibration_applied,
)
from schemas.calibration import (
    AdjustmentSuggestion,
    ApplyCalibrationRequest,
    ApplyCalibrationResponse,
    CalibrationRecord,
    CalibrationRequest,
    CalibrationResponse,
    ComponentDrift,
    ObservedPoint,
    ParameterDrift,
)
from schemas.parameter import ParameterUpdate

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/states", tags=["calibration"])

_LARGE_DRIFT_HINT_THRESHOLD = 0.20  # show structural hint when overall drift exceeds this


@router.post(
    "/{state_id}/calibrate",
    response_model=CalibrationResponse,
    summary="calibrate_from_simulation",
    operation_id="calibrate_from_simulation",
)
async def calibrate_from_simulation(
    state_id: int,
    request: CalibrationRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    if not request.observed:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="observed must contain at least one parameter")

    # Load stored simulation — history and gradient_matrix are already there
    db_sim = await get_simulation(db_session, request.simulation_id, user_id=current_user.id)
    if db_sim is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Simulation not found")
    if db_sim.state_id != state_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Simulation does not belong to this state")
    if db_sim.status != "completed" or not db_sim.results:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Simulation has no stored results")

    results = db_sim.results
    history: dict[str, list] = results.get("history", {})
    gradient_matrix: dict[str, dict[str, float]] = results.get("gradient_matrix", {})

    if not history:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Simulation history is empty")

    # Load current state parameter values (for computing suggested adjustments)
    all_db_parameters = await get_parameters_by_state(db_session, state_id, user_id=current_user.id)
    parameter_by_name = {p.name: p for p in all_db_parameters}

    # ── Drift per observed parameter ──────────────────────────────────────────
    drift_by_name: dict[str, float] = {}       # signed fractional drift
    observed_final_by_name: dict[str, float] = {}
    predicted_final_by_name: dict[str, float] = {}

    for observed_name, observed_point in request.observed.items():
        pred_series: list | None = history.get(observed_name)
        if pred_series is None:
            logger.warning(f"Calibrate: '{observed_name}' not in simulation history, skipping")
            continue
        step_idx = observed_point.step if observed_point.step is not None else -1
        if step_idx >= len(pred_series) or step_idx < -len(pred_series):
            logger.warning(f"Calibrate: step {step_idx} out of range for '{observed_name}' (len={len(pred_series)}), skipping")
            continue
        predicted_at_step = _scalar(pred_series[step_idx])
        observed_value = observed_point.value
        drift = (predicted_at_step - observed_value) / (abs(observed_value) + 1e-8)
        drift_by_name[observed_name] = drift
        observed_final_by_name[observed_name] = observed_value
        predicted_final_by_name[observed_name] = predicted_at_step

    if not drift_by_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="None of the observed parameter names matched parameters in this simulation",
        )

    # ── Single-step path (default) ────────────────────────────────────────────
    if request.n_iterations == 1:
        # Always compute exact BPTT gradients at calibration time.
        # The stored gradient_matrix is a cheap 1-step local approximation;
        # here we run the full k-step graph per observation step so backprop
        # traces through every intermediate step → ∂parameter(k)/∂params exactly.
        n_steps_stored = max(len(v) for v in history.values()) - 1
        sim_state_bptt, _ = await _build_state_from_db(db_session, state_id, user_id=current_user.id)
        dt_bptt = float(getattr(db_sim, "dt", 1.0))
        exact_gm = _compute_bptt_gradients(sim_state_bptt, request.observed, n_steps_stored, dt_bptt)
        # Fall back to stored gradient_matrix for any parameter the BPTT run missed
        effective_gm = {**gradient_matrix, **exact_gm}

        result = _calibrate_pure(
            drift_by_name=drift_by_name,
            observed_final_by_name=observed_final_by_name,
            predicted_final_by_name=predicted_final_by_name,
            gradient_matrix=effective_gm,
            parameter_by_name=parameter_by_name,
        )
        vd_list = [
            ParameterDrift(
                name=d["name"], stateful=d["stateful"], rms_drift_pct=d["rms_drift_pct"],
                components=[ComponentDrift(
                    component_index=0,
                    predicted_final=d["predicted_final"],
                    observed_final=d["observed_final"],
                    drift_pct=d["drift_pct"],
                )],
            )
            for d in result["parameter_drifts"]
        ]
        sugg_list = [AdjustmentSuggestion(**s) for s in result["suggestions"]]
        cal_record = await create_calibration(
            db_session=db_session,
            state_id=state_id,
            simulation_id=request.simulation_id,
            overall_drift_pct=result["overall_drift_pct"],
            parameter_drifts=[v.model_dump() for v in vd_list],
            suggestions=[s.model_dump() for s in sugg_list],
            user_id=current_user.id,
        )
        await db_session.commit()
        return CalibrationResponse(
            calibration_id=cal_record.id,
            simulation_id=request.simulation_id,
            predicted={name: [_scalar(v) for v in series] for name, series in history.items()},
            overall_drift_pct=result["overall_drift_pct"],
            parameter_drifts=vd_list,
            suggestions=sugg_list,
            missing_equation_hint=result["missing_equation_hint"],
        )

    # ── Gauss-Newton iterative path (n_iterations > 1) ────────────────────────
    # Build the engine state once from DB. We mutate in-memory values across
    # iterations without touching the DB — the final suggestions are the
    # accumulated delta that the user can then apply in one shot.
    sim_state, engine_by_id = await _build_state_from_db(
        db_session, state_id, user_id=current_user.id
    )

    n_steps = max(len(v) for v in history.values()) - 1
    dt = float(getattr(db_sim, "dt", 1.0))
    damping = request.damping

    # Same tunability rule as the single-step path: free constants and free starting points.
    iter_candidates: list[tuple[str, int, bool, float, object]] = []  # (name, id, stateful, original, engine_obj)
    for db_parameter in all_db_parameters:
        if db_parameter.operation and not (db_parameter.stateful and db_parameter.name not in drift_by_name):
            continue
        engine_object = engine_by_id.get(db_parameter.id)
        if engine_object is not None:
            raw_value = db_parameter.value
            iter_candidates.append((
                db_parameter.name, db_parameter.id, db_parameter.stateful,
                float(raw_value[0] if isinstance(raw_value, list) else raw_value), engine_object,
            ))

    # Mutable current values — start from DB, accumulate deltas across iterations
    current_values: dict[str, float] = {
        name: orig for name, _, _, orig, _ in iter_candidates
    }

    iteration_history_pct: list[float] = []
    final_drift: dict[str, float] = drift_by_name.copy()
    final_predicted: dict[str, float] = predicted_final_by_name.copy()
    final_history: dict = history

    for _ in range(request.n_iterations):
        # 1. Push current values into the engine. initial_value is the knob for every parameter:
        #    the reset inside simulate copies it into value, and one without a formula keeps it.
        for name, _, _, _, engine_object in iter_candidates:
            engine_object.initial_value = _EngineElement(current_values[name], label=name)

        # 2. Run simulation with full graph so backprop traces through all steps
        new_history = sim_state.simulate(steps=n_steps, dt=dt, attach_graph=True)

        # 3. Compute drift for this iterationackend
        iter_drift_by_name: dict[str, float] = {}
        iter_predicted: dict[str, float] = {}
        for obs_name, obs_point in request.observed.items():
            pred_series = new_history.get(obs_name)
            if pred_series is None:
                continue
            step_idx = obs_point.step if obs_point.step is not None else -1
            if step_idx >= len(pred_series) or step_idx < -len(pred_series):
                step_idx = -1
            predicted_val = _scalar(pred_series[step_idx])
            drift = (predicted_val - obs_point.value) / (abs(obs_point.value) + 1e-8)
            iter_drift_by_name[obs_name] = drift
            iter_predicted[obs_name] = predicted_val

        if not iter_drift_by_name:
            break

        iter_overall = math.sqrt(
            sum(d ** 2 for d in iter_drift_by_name.values()) / len(iter_drift_by_name)
        ) * 100.0
        iteration_history_pct.append(round(iter_overall, 2))
        final_drift = iter_drift_by_name
        final_predicted = iter_predicted
        final_history = new_history

        if iter_overall < 0.5:  # converged
            break

        # 4. Backprop from each observed parameter — exact BPTT gradient at its starting value
        obs_list = list(iter_drift_by_name.keys())
        engine_by_name = {p.name: p for p in sim_state.parameters}
        iter_grad_matrix: dict[str, dict[str, float]] = {}
        for obs_name in obs_list:
            observed_parameter = engine_by_name.get(obs_name)
            if observed_parameter is not None:
                observed_parameter.value.backprop()
                iter_grad_matrix[obs_name] = {p.name: _scalar_grad(p.initial_value.gradient) for p in sim_state.parameters}

        # 5. Dimensionless lstsq solve — same scaling as _calibrate_pure
        n_obs = len(obs_list)
        n_cand = len(iter_candidates)
        theta_scale_iter = np.array([abs(current_values[name]) + 1e-8 for name, _, _, _, _ in iter_candidates])

        J = np.zeros((n_obs, n_cand))
        d_vec = np.zeros(n_obs)
        for i, obs in enumerate(obs_list):
            obs_scale = abs(observed_final_by_name[obs]) + 1e-8
            d_vec[i] = iter_drift_by_name[obs]
            for j, (name, _, _, _, _) in enumerate(iter_candidates):
                raw_grad = iter_grad_matrix.get(obs, {}).get(name, 0.0)
                J[i, j] = raw_grad * theta_scale_iter[j] / obs_scale

        # δ[j] is fractional change; clamp to ±80% per iteration before applying damping
        delta_frac_iter, _, _, _ = np.linalg.lstsq(J, -d_vec, rcond=None)
        delta_frac_iter = np.clip(delta_frac_iter, -0.8, 0.8)

        # 6. Apply damped update in parameter units
        for j, (name, _, _, _, _) in enumerate(iter_candidates):
            current_values[name] = current_values[name] + float(delta_frac_iter[j]) * theta_scale_iter[j] * damping

    # ── Build final suggestions from accumulated deltas ───────────────────────
    deltas = {name: current_values[name] - orig for name, _, _, orig, _ in iter_candidates}
    total_delta = sum(abs(d) for d in deltas.values()) or 1.0

    final_suggestions_raw = sorted(
        [(abs(deltas[name]), name, vid, stateful, orig) for name, vid, stateful, orig, _ in iter_candidates],
        reverse=True,
    )
    iter_suggestions: list[AdjustmentSuggestion] = []
    for rank, (abs_delta, name, vid, stateful, orig) in enumerate(final_suggestions_raw[:10]):
        if abs_delta < 1e-10:
            continue
        label: str = "high" if rank == 0 else ("medium" if rank < 3 else "low")
        iter_suggestions.append(AdjustmentSuggestion(
            parameter_name=name, parameter_id=vid, stateful=stateful,
            current_value=orig,
            suggested_value=round(current_values[name], 6),
            impact_score=round(abs_delta / total_delta, 4),
            impact_label=label,
        ))

    # Variable drifts from final iteration
    iter_parameter_drifts = []
    for obs_name, drift in final_drift.items():
        iter_parameter_drifts.append(ParameterDrift(
            name=obs_name, stateful=parameter_by_name[obs_name].stateful,
            rms_drift_pct=abs(drift) * 100.0,
            components=[ComponentDrift(
                component_index=0,
                predicted_final=final_predicted.get(obs_name, 0.0),
                observed_final=observed_final_by_name.get(obs_name, 0.0),
                drift_pct=drift * 100.0,
            )],
        ))
    iter_parameter_drifts.sort(key=lambda v: v.rms_drift_pct, reverse=True)

    final_overall = iteration_history_pct[-1] if iteration_history_pct else 0.0
    hint = None
    if final_overall / 100.0 > _LARGE_DRIFT_HINT_THRESHOLD:
        hint = (
            "Large residual detected. The model may be missing a structural relationship — "
            "consider reviewing whether all key interactions between parameters are captured."
        )

    return CalibrationResponse(
        simulation_id=request.simulation_id,
        predicted={name: [_scalar(v) for v in series] for name, series in final_history.items()},
        overall_drift_pct=round(final_overall, 2),
        parameter_drifts=iter_parameter_drifts,
        suggestions=iter_suggestions,
        missing_equation_hint=hint,
        iteration_history=iteration_history_pct,
    )


@router.post(
    "/{state_id}/apply_calibration",
    response_model=ApplyCalibrationResponse,
    summary="apply_calibration",
    operation_id="apply_calibration",
)
async def apply_calibration(
    state_id: int,
    request: ApplyCalibrationRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    applied = 0

    for update in request.updates:
        db_parameter = await get_parameter(db_session, update.parameter_id, user_id=current_user.id)
        if db_parameter is None or db_parameter.state_id != state_id:
            continue
        await update_parameter(
            db_session,
            update.parameter_id,
            ParameterUpdate(value=update.new_value),
            user_id=current_user.id,
        )
        applied += 1

    if request.calibration_id is not None:
        await mark_calibration_applied(
            db_session, request.calibration_id,
            [u.model_dump() for u in request.updates],
            user_id=current_user.id,
        )
    await db_session.commit()
    return ApplyCalibrationResponse(applied=applied)


@router.get(
    "/{state_id}/calibrations",
    response_model=list[CalibrationRecord],
    summary="list_calibrations",
    operation_id="list_calibrations",
)
async def list_calibrations(
    state_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    return await get_calibrations_by_state(db_session, state_id, user_id=current_user.id)


@router.delete(
    "/{state_id}/calibrations/{calibration_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="delete_calibration",
    operation_id="delete_calibration",
)
async def delete_calibration_endpoint(
    state_id: int,
    calibration_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    deleted = await delete_calibration(db_session, calibration_id, state_id=state_id, user_id=current_user.id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Calibration not found")
    await db_session.commit()


def _compute_bptt_gradients(
    sim_state: _EngineState,
    observed: dict[str, ObservedPoint],
    n_steps: int,
    dt: float,
) -> dict[str, dict[str, float]]:
    """Compute exact BPTT gradients for each observed parameter at its step.

    Runs the full k-step simulation with the computation graph kept in memory,
    then backprops directly from parameter(k) — giving the true ∂parameter(k)/∂params
    traced through every intermediate step, not just a 1-step local approximation.
    One simulation run per unique observation step.
    """
    step_groups: dict[int, list[str]] = {}
    for obs_name, obs_point in observed.items():
        step = obs_point.step if obs_point.step is not None else n_steps
        step_groups.setdefault(step, []).append(obs_name)

    result_gm: dict[str, dict[str, float]] = {}
    parameter_by_name = {p.name: p for p in sim_state.parameters}

    def _get_grads() -> dict[str, float]:
        # Read at the starting value, because that is the knob calibration turns. A parameter with
        # no formula never leaves it; one that accumulates leaves it at step 0 and the chain runs
        # from there, so this is ∂observed(k)/∂start for both.
        return {p.name: _scalar_grad(p.initial_value.gradient) for p in sim_state.parameters}

    for target_step, obs_names in step_groups.items():
        if target_step < 1:
            continue  # can't backprop at step 0
        # attach_graph keeps the reset undetached, so step 0 is the initial_value node itself.
        sim_state.simulate(steps=target_step, dt=dt, attach_graph=True)

        for obs_name in obs_names:
            observed_parameter = parameter_by_name.get(obs_name)
            if observed_parameter is not None:
                observed_parameter.value.backprop()
                result_gm[obs_name] = _get_grads()

    return result_gm


def _calibrate_pure(
    drift_by_name: dict[str, float],
    observed_final_by_name: dict[str, float],
    predicted_final_by_name: dict[str, float],
    gradient_matrix: dict[str, dict[str, float]],
    parameter_by_name: dict,
) -> dict:
    """Pure calibration math — no DB, no HTTP. Shared by the HTTP endpoint and the agent tool.

    Returns a plain dict with keys: overall_drift_pct, parameter_drifts, suggestions,
    missing_equation_hint. Each suggestion dict has the same fields as AdjustmentSuggestion.
    """
    # ── Variable drift summary ────────────────────────────────────────────────
    parameter_drifts = []
    for name, drift in drift_by_name.items():
        parameter_drifts.append({
            "name": name, "stateful": parameter_by_name[name].stateful,
            "rms_drift_pct": abs(drift) * 100.0,
            "predicted_final": predicted_final_by_name[name],
            "observed_final": observed_final_by_name[name],
            "drift_pct": drift * 100.0,
        })
    parameter_drifts.sort(key=lambda v: v["rms_drift_pct"], reverse=True)

    overall_drift_pct = math.sqrt(
        sum(d ** 2 for d in drift_by_name.values()) / len(drift_by_name)
    ) * 100.0

    # ── Joint least-squares solve across all candidates and all observed parameters ──
    # Build the Jacobian J (n_obs × n_cand) from gradient_matrix, normalised by
    # each observed parameter's magnitude so large-valued stateful parameters don't dominate.
    # Then solve:  Δv = argmin ‖J Δv + d‖²  via numpy lstsq (handles rank-deficiency).
    # This gives the jointly-optimal parameter shifts that minimise total squared
    # drift across ALL observed parameters simultaneously, accounting for cross-parameter
    # interactions (unlike the per-column independent solve used previously).

    obs_names = list(drift_by_name.keys())
    # What can be tuned: a parameter with no formula is a free constant, and one that accumulates
    # has a free starting point. A derived parameter is fully determined by the others, so moving
    # it means nothing. An accumulator that is itself observed is excluded — matching it by shifting
    # its own initial value is degenerate, not a fit.
    candidates: list[tuple[str, int, bool, float]] = []  # (name, id, stateful, current_value)
    for parameter in parameter_by_name.values():
        if parameter.operation and not (parameter.stateful and parameter.name not in drift_by_name):
            continue
        raw_value = parameter.value
        scalar_value = float(raw_value[0] if isinstance(raw_value, list) else raw_value)
        candidates.append((parameter.name, parameter.id, parameter.stateful, scalar_value))

    suggestions: list[dict] = []
    if candidates and obs_names:
        n_obs  = len(obs_names)
        n_cand = len(candidates)

        # Scale vectors — dimensionless formulation so small parameters (0.38)
        # and large ones (20 000 000) are treated as equally expensive to change.
        theta_scale = np.array([abs(cv) + 1e-8 for _, _, _, cv in candidates])

        J = np.zeros((n_obs, n_cand))
        d = np.zeros(n_obs)
        for i, obs in enumerate(obs_names):
            obs_scale = abs(observed_final_by_name[obs]) + 1e-8
            d[i] = drift_by_name[obs]  # fractional drift (dimensionless)
            for j, (name, _, _, _) in enumerate(candidates):
                raw_grad = gradient_matrix.get(obs, {}).get(name, 0.0)
                # J_scaled[i,j] = (∂ŷ_i/∂θ_j) * |θ_j| / |y*_i|  — fully dimensionless
                J[i, j] = raw_grad * theta_scale[j] / obs_scale

        # Solve for fractional parameter changes: δ[j] = Δθ_j / |θ_j|
        delta_frac, _, _, _ = np.linalg.lstsq(J, -d, rcond=None)

        # Trust-region scaling: the Gauss-Newton step is exact under the linear
        # approximation but overshoots badly in non-linear models with large residuals.
        # Cap the maximum fractional change per parameter inversely with residual size
        # so the step shrinks the further we are from the solution.
        rms_drift_frac = math.sqrt(sum(v ** 2 for v in drift_by_name.values()) / max(1, len(drift_by_name)))
        max_frac = min(0.05, 0.03 / (rms_drift_frac + 0.5))
        max_abs_frac = float(np.max(np.abs(delta_frac))) if len(delta_frac) else 0.0
        if max_abs_frac > max_frac:
            delta_frac = delta_frac * (max_frac / max_abs_frac)

        # Recover actual delta in parameter units (direction preserved, step bounded)
        delta_v = delta_frac * theta_scale

        # Impact: share of total correction attributed to each parameter
        impacts = np.array([float(np.linalg.norm(J[:, j] * delta_frac[j])) for j in range(n_cand)])
        total_impact = impacts.sum()

        order = np.argsort(impacts)[::-1]
        for rank, j in enumerate(order[:10]):
            name, parameter_id, stateful, current_value = candidates[j]
            if impacts[j] < 1e-12:
                continue  # zero-gradient parameter — skip
            norm_impact = float(impacts[j] / total_impact) if total_impact > 0 else 0.0
            label = "high" if rank == 0 else ("medium" if rank < 3 else "low")
            suggestions.append({
                "parameter_name": name,
                "parameter_id": parameter_id,
                "stateful": stateful,
                "current_value": current_value,
                "suggested_value": round(float(current_value + delta_v[j]), 6),
                "impact_score": norm_impact,
                "impact_label": label,
            })

    hint = None
    if overall_drift_pct / 100.0 > _LARGE_DRIFT_HINT_THRESHOLD:
        hint = (
            "Large residual detected. The model may be missing a structural relationship — "
            "consider reviewing whether all key interactions between parameters are captured."
        )

    return {
        "overall_drift_pct": round(overall_drift_pct, 2),
        "parameter_drifts": parameter_drifts,
        "suggestions": suggestions,
        "missing_equation_hint": hint,
    }


def _scalar(value) -> float:
    """Collapse a stored simulation value to a scalar mean.

    Scalar simulations store each step as a float; Monte Carlo runs store a
    list of N realizations. Averaging gives the expected value rather than
    picking an arbitrary sample.
    """
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, list):
        if not value:
            return 0.0
        means = [_scalar(v) for v in value]
        return sum(means) / len(means)
    return float(value)
