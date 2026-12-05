import logging
import math
from typing import cast

import torch
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from fastapi.responses import Response
import json

from services.authentication.authentication import current_active_user
from backend.database import get_db
from backend.scillion_net import Embedding, ScillionNet, ScillionNetAnalyticEDMD
from api.routers.simulation import _build_state_from_db

from models.crud.predictive_model import (
    get_predictive_models_by_state,
    get_predictive_model_by_id,
    save_predictive_model,
    update_predictive_model,
    delete_predictive_model,
)
from models.simulation import Simulation
from models.state import State
from models.user import User

from schemas.playground import (
    PlaygroundModelRead,
    PlaygroundTrainRequest,
    PlaygroundPredictRequest,
    PlaygroundPredictResponse,
    PlaygroundStepPrediction,
    PredictiveModelCreate,
    UpdatePredictiveModel,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/playground", tags=["playground"])


@router.get(
    "/{state_id}",
    response_model=list[PlaygroundModelRead],
    summary="get_predictive_models",
    operation_id="get_predictive_models",
)
async def get_predictive_models(
    state_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    return await get_predictive_models_by_state(db_session, state_id, current_user.id)


@router.post(
    "/train",
    response_model=list[PlaygroundModelRead],
    summary="train_predictive_model",
    operation_id="train_predictive_model",
)
async def train_predictive_model(
    request: PlaygroundTrainRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    # 1. Validate state belongs to user
    state_result = await db_session.execute(
        select(State).where(State.id == request.state_id, State.user_id == current_user.id)
    )
    state = state_result.scalar_one_or_none()
    if not state:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model not found")

    # ScillionNet trains on a flat realization axis, so the model's axes are multiplied out here —
    # a 5 × 35 model is 175 columns to it. The shape stays intact in the model itself.
    dimensionality = math.prod(axis["size"] for axis in (state.axes or [])) or 1

    # 2. Load requested simulations — must belong to this state and user
    sim_result = await db_session.execute(
        select(Simulation)
        .join(State, Simulation.state_id == State.id)
        .where(
            Simulation.id.in_(request.simulation_ids),
            Simulation.state_id == request.state_id,
            State.user_id == current_user.id,
            Simulation.status == "completed",
        )
    )
    simulations = sim_result.scalars().all()

    if not simulations:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="No completed simulations found for the given IDs and state.",
        )

    # 3. Build an Embedding from each simulation's stored history
    embeddings: list[Embedding] = []
    parameter_names: list[str] | None = None

    for sim in simulations:
        if not sim.results or "history" not in sim.results:
            logger.warning(f"[TRAIN] Simulation {sim.id} has no history — skipping")
            continue
        history = cast(dict, sim.results)["history"]
        sim_vars = list(history.keys())
        if parameter_names is None:
            parameter_names = sim_vars
        elif set(sim_vars) != set(parameter_names):
            added   = sorted(set(sim_vars) - set(parameter_names))
            removed = sorted(set(parameter_names) - set(sim_vars))
            detail  = (
                f"Simulation {sim.id} was run with a different parameter configuration. "
                + (f"Added since then: {added}. " if added else "")
                + (f"Removed since then: {removed}. " if removed else "")
                + "Only select simulations run with the same model parameters."
            )
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=detail)
        emb = Embedding.builder(history, parameter_names, dimensionality=dimensionality)
        embeddings.append(emb)

    if not embeddings or not parameter_names:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Could not extract any usable trajectories from the selected simulations.",
        )

    n_vars      = len(parameter_names)
    total_steps = sum(emb.steps for emb in embeddings)
    sim_ids     = [sim.id for sim in simulations]
    logger.info(f"[TRAIN] {len(embeddings)} sim(s), {total_steps} steps, {n_vars} vars")

    # 4. Build engine state — needed to tell derived parameters from the rest for bounds
    engine_state, _ = await _build_state_from_db(db_session, request.state_id, current_user.id)

    # 4b. Build parameter bounds for prediction-time clipping.
    # Accumulators and constants default to min=0 — physically non-negative. A derived parameter is
    # unconstrained, since a computed quantity may legitimately go negative.
    # User-set constraints stored on each simulation override the defaults.
    floored_names = {p.name for p in engine_state.parameters if p.stateful or p.operation is None}
    # Merge user-set constraints across all training simulations
    merged: dict[str, dict[str, float]] = {}
    for sim in simulations:
        for var_name, bounds in (cast(dict, sim.results or {}).get("constraints") or {}).items():
            entry = merged.setdefault(var_name, {})
            if "min" in bounds and bounds["min"] is not None:
                entry["min"] = min(bounds["min"], entry.get("min", bounds["min"]))
            if "max" in bounds and bounds["max"] is not None:
                entry["max"] = max(bounds["max"], entry.get("max", bounds["max"]))

    parameter_bounds: list[list[float | None]] = []
    for name in parameter_names:
        if name in floored_names:
            c = merged.get(name, {})
            parameter_bounds.append([c.get("min", 0.0), c.get("max", None)])
        else:
            parameter_bounds.append([None, None])

    logger.info(
        f"[TRAIN] parameter_bounds: "
        f"{sum(1 for b in parameter_bounds if b[0] is not None)}/{n_vars} vars clipped ≥0"
    )

    # 5. Train EDMD and persist
    network = ScillionNetAnalyticEDMD(n_vars=n_vars)
    result  = network.fit(embeddings)
    logger.info(f"[TRAIN] loss={result.training_log[0]['loss']:.6f}")

    final_loss = result.training_log[0]["loss"]
    final_loss = final_loss if math.isfinite(final_loss) else 0.0
    db_model = await save_predictive_model(
        db_session,
        request.state_id,
        PredictiveModelCreate(
            name                     = request.name,
            model_weights            = network.to_base64(),
            dynamics_jacobian_matrix = result.dynamics_jacobian_matrix.tolist(),
            x_min                    = [0.0] * n_vars,
            x_range                  = result.rms_scale.tolist(),
            parameter_names           = parameter_names,
            n_vars                   = n_vars,
            steps_trained_on         = total_steps,
            epochs                   = 1,
            lr                       = 0.0,
            final_loss               = final_loss,
            simulation_ids           = sim_ids,
            parameter_bounds          = parameter_bounds,
        ),
    )

    await db_session.commit()
    logger.info(f"[TRAIN] Saved model — id={db_model.id}")
    return [PlaygroundModelRead.model_validate(db_model, from_attributes=True)]


@router.post(
    "/predict",
    response_model=PlaygroundPredictResponse,
    summary="predict_playground",
    operation_id="predict_playground",
)
async def predict_playground(
    request: PlaygroundPredictRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    db_object = await get_predictive_model_by_id(db_session, request.predictive_model_id, current_user.id)
    if not db_object:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Predictive model not found.")

    n_vars = db_object.n_vars
    logger.info(f"[PREDICT] model_id={db_object.id}, n_vars={n_vars}, context_steps={len(request.input_vector)}, n_steps={request.n_steps}")

    if any(len(row) != n_vars for row in request.input_vector):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Each row in input_vector must have length {n_vars}",
        )

    network = ScillionNet.from_base64(
        db_object.model_weights,
        n_vars = n_vars,
    )
    logger.info(f"[PREDICT] Network loaded from base64 — n_vars={network.n_vars}")

    x_range      = torch.tensor(db_object.x_range, dtype=torch.float32).clamp(min=1e-6)
    input_tensor = torch.tensor(request.input_vector[-1], dtype=torch.float32)

    step_predictions = network.predict_n_steps(
        input_vector    = input_tensor,
        n_steps         = request.n_steps,
        x_range         = x_range,
        parameter_bounds = db_object.parameter_bounds,
    )

    logger.info(f"[PREDICT] Done — {len(step_predictions)} steps returned")
    return PlaygroundPredictResponse(
        predictive_model_id = request.predictive_model_id,
        state_id            = db_object.state_id,
        parameter_names      = db_object.parameter_names,
        n_steps             = request.n_steps,
        sequence            = [PlaygroundStepPrediction(**s) for s in step_predictions],
    )


@router.get(
    "/{model_id}/download",
    summary="download_predictive_model",
    operation_id="download_predictive_model",
)
async def download_predictive_model(
    model_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    db_object = await get_predictive_model_by_id(db_session, model_id, current_user.id)
    if not db_object:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Predictive model not found.")

    bundle = {
        "schema_version":           1,
        "model_weights":            db_object.model_weights,
        "parameter_names":           db_object.parameter_names,
        "parameter_bounds":          db_object.parameter_bounds,
        "n_vars":                   db_object.n_vars,
        "x_min":                    db_object.x_min,
        "x_range":                  db_object.x_range,
        "dynamics_jacobian_matrix": db_object.dynamics_jacobian_matrix,
        "steps_trained_on":         db_object.steps_trained_on,
        "final_loss":               db_object.final_loss,
        "simulation_ids":           db_object.simulation_ids,
    }

    filename = f"scillion_state{db_object.state_id}_model{model_id}.json"
    logger.info(f"[DOWNLOAD] model_id={model_id}, state_id={db_object.state_id}")
    return Response(
        content=json.dumps(bundle, separators=(",", ":")),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.patch(
    "/{model_id}",
    response_model=PlaygroundModelRead,
    summary="update_predictive_model",
    operation_id="update_predictive_model",
)
async def update_predictive_model_route(
    model_id: int,
    request: UpdatePredictiveModel,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    db_object = await update_predictive_model(db_session, model_id, current_user.id, request.name)
    if not db_object:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Predictive model not found.")
    await db_session.commit()
    logger.info(f"[UPDATE] model_id={model_id} name='{request.name}'")
    return PlaygroundModelRead.model_validate(db_object, from_attributes=True)


@router.delete(
    "/{model_id}",
    summary="delete_predictive_model",
    operation_id="delete_predictive_model",
)
async def delete_predictive_model_route(
    model_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    deleted = await delete_predictive_model(db_session, model_id, current_user.id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Predictive model not found.")
    await db_session.commit()
    logger.info(f"[DELETE] model_id={model_id}")
    return {"deleted": True}
