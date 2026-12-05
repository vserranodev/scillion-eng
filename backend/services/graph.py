"""
Model graph — the single source of truth for a model's STRUCTURE.

A model is, in the last instance, a graph: named nodes and the matrices a simulation produces
over them. This module is the one place in the backend that assembles that structure; every
surface (the master graph UI, the agent, exports) reads this object and none re-derives it.
It only COMPOSES what already exists — the engine's simulate / backprop / gradient, the state
builder, and the torch bridge in `prometheus/m.py` — it anchors nothing and owns no engine
semantics.

Mathematical objects, named as what they are:

  jacobian        J[target, source] = ∂target/∂source — exact first-order partial derivatives
                  from the engine's reverse-mode autodiff, at the final step. Every node is an
                  output: one row each, none privileged.
  jacobian_midpoint
                  the same partial derivatives taken halfway through the run, so influence can be
                  compared against its own earlier self — how the model's sensitivities shift as it
                  evolves. A property of the base model, so what-if runs omit it.
  jacobian_gram   G = JᵀJ over the model's levers, G[i, j] = Σ over every output of
                  (∂output/∂θᵢ)(∂output/∂θⱼ). Built from first derivatives only — it is NOT a
                  Hessian; it is the Gram matrix of the Jacobian (the Gauss-Newton matrix).
                  Output-agnostic by construction and positive semi-definite, so it cannot cancel.
  hessian         The Hessian TENSOR: H[output, i, j] = ∂²output/∂θᵢ∂θⱼ, one Hessian per output —
                  equivalently the gradient of the Jacobian. Contracted along the output axis by
                  Frobenius norm for the output-agnostic view, and kept per output so a node can
                  be asked about its own interactions.
  edges           the declared structure (source appears in target's operation), each carrying its
                  partial derivative and its Pearson correlation — the co-movement of the two
                  trajectories over the whole horizon.
  nodes           per-parameter behaviour: final, mean, trend, volatility, what-if delta.
  rankings        every lens ranked here: sensitivity exerted/received, degree, volatility,
                  what-if delta, curvature, alignment.

And the rest of the object, so this list is the whole contract rather than the interesting half:

  names           the shared basis — the model's parameters in a fixed order. Every matrix above
                  is indexed by it.
  levers          the subset of names that can be moved directly: constants and stateful initial
                  values. The Gram matrix and the Hessian tensor are expressed over these.
  history         trajectories per parameter, and `base_history` the override-free run beside it.
                  Both omitted when the caller already carries them — the simulate response does.
  jacobian_components
                  un-collapsed per-component derivatives for n-dimensional entries, present only
                  when reduce="components", so dimensionality is never silently averaged away.
  meta            the run's parameters and its honest declarations: Hessian status and output
                  coverage, which fields were omitted and why, what the midpoint Jacobian is
                  measured against.

Representation
--------------
Every matrix here lives in ONE basis: `names`, the model's parameters in a fixed order, with
`index_of` mapping a name to its position. A matrix is a dense NumPy array indexed by that basis —
never a dict of dicts, which repeats every key string once per row, costs several times the memory
and the payload, and leaves the shared index implicit instead of stated. Records (per-node
behaviour, rankings, ranked pairs) stay keyed by name, because they are records and not matrices.
Arrays become nested lists only at the very edge, on the wire.

Parameters are always named in user-facing fields — never ids.
"""
import logging
from typing import Any

import numpy as np
from sqlalchemy.ext.asyncio import AsyncSession

from models.crud.operations_parsing.operations import referenced_names
from services.state_builder import build_state_from_db, display_value

logger = logging.getLogger(__name__)

# The Hessian tensor runs in a background thread and is cached per model fingerprint, so the guard
# is a measured TIME budget rather than a blind size cap: the first output's Hessian is timed, then
# as many further ones as fit. Coverage is always declared in the result — never silently truncated.
# (A blind lever cap was wrong: a 52-lever model measures 0.4s per Hessian.)
HESSIAN_TIME_BUDGET_SECONDS = 60.0
HESSIAN_MAX_LEVERS = 160       # beyond this a single Hessian is already too heavy to attempt
HESSIAN_PAIRS_KEPT = 12        # strongest interacting pairs kept, globally and per output
HESSIAN_STEPS_CAP = 8
TREND_THRESHOLD = 0.02

# ── in-process caches ────────────────────────────────────────────────────────
# Keyed by a fingerprint of the model itself (names + operations + values), so any edit to the
# model invalidates naturally. What-if overrides do NOT enter the base/hessian keys: the base run
# and the second-order structure describe the MODEL, so slider exploration reuses them — that is
# what keeps a drag at the cost of a single simulation.
_CACHE_MAX_ENTRIES = 64
_base_run_cache: dict[tuple, tuple[dict, np.ndarray]] = {}
_hessian_cache: dict[tuple, Any] = {}


def _model_fingerprint(database_parameters) -> str:
    import hashlib
    import json
    payload = sorted(
        (parameter.name, parameter.operation or "", json.dumps(parameter.value, sort_keys=True, default=str))
        for parameter in database_parameters
    )
    return hashlib.sha1(json.dumps(payload).encode()).hexdigest()[:16]


def _cache_put(cache: dict, key: tuple, value) -> None:
    if len(cache) >= _CACHE_MAX_ENTRIES:
        cache.pop(next(iter(cache)))  # drop the oldest entry (insertion order)
    cache[key] = value


def _scalar(value) -> float:
    """Collapse a gradient (scalar, array, or Monte Carlo realizations) to one finite number."""
    flattened = np.asarray(value, dtype=np.float64).ravel()
    finite = flattened[np.isfinite(flattened)]
    return float(finite.mean()) if finite.size > 0 else 0.0


def _history_to_wire(history: dict[str, Any], digits: int = 6) -> dict[str, list]:
    """Trajectories at display precision, JSON-safe.

    Two things happen here, both necessary. Values are cut to six significant digits — no chart or
    reader resolves anywhere near float64's seventeen, and trajectories are by far the largest part
    of this payload. And any non-finite value becomes null: a compounding model can overflow to
    infinity, which `json` would happily emit as the bare token `Infinity` — not valid JSON, and a
    parse error in the browser. A value that overflowed is not a number, so it is reported as
    absent rather than as a token no standard parser accepts.
    """
    def clean(value):
        if isinstance(value, list):
            return [clean(item) for item in value]
        if isinstance(value, (int, float)):
            return float(f"{value:.{digits}g}") if np.isfinite(value) else None
        return value
    return {name: [clean(display_value(step)) for step in steps] for name, steps in history.items()}


def _matrix_to_list(matrix: np.ndarray, digits: int = 6) -> list[list[float]]:
    """Serialize a matrix at display precision. Six significant digits is far past what any reader
    or chart resolves, and it keeps the payload a fraction of full float64 repr — which matters
    because these matrices travel on every graph fetch."""
    return [[float(f"{value:.{digits}g}") for value in row]
            for row in np.nan_to_num(np.asarray(matrix, dtype=np.float64), nan=0.0, posinf=0.0, neginf=0.0)]


def _trajectory(history: dict[str, Any], name: str) -> np.ndarray:
    """One parameter's trajectory as a 1-D float series (n-dimensional steps collapse via mean)."""
    steps = history.get(name) or []
    values = [np.nanmean(np.asarray(step, dtype=np.float64)) for step in steps]
    return np.asarray([value for value in values if np.isfinite(value)], dtype=np.float64)


def _pearson_correlation(first: np.ndarray, second: np.ndarray) -> float:
    length = min(first.size, second.size)
    if length < 2:
        return 0.0
    deviations = (first[:length].std(), second[:length].std())
    # A diverging trajectory can overflow to an infinite spread; correlation is meaningless there,
    # and letting it through would only produce a NaN downstream.
    if not all(np.isfinite(deviation) and deviation > 1e-12 for deviation in deviations):
        return 0.0
    coefficient = float(np.corrcoef(first[:length], second[:length])[0, 1])
    return coefficient if np.isfinite(coefficient) else 0.0


def _apply_parameter_overrides(engine_by_id: dict, overrides: dict) -> None:
    """Inject one-shot value overrides (keyed by parameter DB id) through the engine's own
    interfaces — the same semantics the simulate endpoint applies."""
    from backend.engine import Element
    for parameter_id, override_value in (overrides or {}).items():
        engine_parameter = engine_by_id.get(int(parameter_id))
        if engine_parameter is None:
            continue
        # Both branches here used to say the same thing — set the value at t=0 — and only differed
        # in which field each class kept the seed in. One class, one statement.
        engine_parameter.initial_value = Element(float(override_value), label=engine_parameter.name)
        engine_parameter.reset()


def _jacobian(simulation_state, names: list[str], index_of: dict[str, int], dt: float,
              components: bool = False) -> tuple[np.ndarray, dict]:
    """The Jacobian at the state's current point, read from the engine — one graph-attached step,
    then the engine's own backprop per output.

    Returns the dense matrix J[target, source] in the shared basis. `components` additionally
    returns the un-collapsed gradient for entries that are not scalar: an n-dimensional model's
    per-component partial derivatives are a richer object than any single number, so they are kept
    verbatim rather than averaged away — sparsely, only where a component structure exists.
    """
    simulation_state.step(dt=dt, attach_graph=True)
    size = len(names)
    matrix = np.zeros((size, size), dtype=np.float64)
    component_entries: dict[str, dict[str, Any]] = {}

    def read_row(row: int, target_name: str) -> None:
        for parameter in simulation_state.parameters:
            column = index_of.get(parameter.name)
            if column is None:
                continue
            gradient = parameter.gradient
            matrix[row, column] = _scalar(gradient)
            if components and np.asarray(gradient, dtype=np.float64).size > 1:
                component_entries.setdefault(target_name, {})[parameter.name] = display_value(gradient)

    # One row per computed parameter. A constant has nothing upstream of it, so it never gets a row
    # — only a column in everyone else's.
    for parameter in simulation_state.parameters:
        row = index_of.get(parameter.name)
        if parameter.operation is None or row is None:
            continue
        try:
            parameter.value.backprop()
            read_row(row, parameter.name)
        except Exception:
            pass
    return matrix, component_entries


def _matrix_from_mapping(mapping: dict, names: list[str], index_of: dict[str, int]) -> np.ndarray:
    """Lift a caller's {target: {source: value}} gradient mapping into the shared basis, so a run
    already computed elsewhere (the simulate endpoint) can be reused without recomputing it."""
    matrix = np.zeros((len(names), len(names)), dtype=np.float64)
    for target, row in (mapping or {}).items():
        row_index = index_of.get(target)
        if row_index is None or not isinstance(row, dict):
            continue
        for source, value in row.items():
            column = index_of.get(source)
            if column is not None:
                matrix[row_index, column] = _scalar(value)
    return matrix


async def _simulate_with_jacobian(
    db_session: AsyncSession, state_id: int, user_id: int, names: list[str], index_of: dict[str, int],
    steps: int, dt: float, overrides: dict | None, components: bool,
) -> tuple[dict, np.ndarray, dict, object]:
    """One fresh build + full-horizon run. Returns (history, jacobian, component entries, state)."""
    simulation_state, engine_by_id = await build_state_from_db(db_session, state_id, user_id)
    if overrides:
        _apply_parameter_overrides(engine_by_id, overrides)
    history = simulation_state.simulate(steps=steps, dt=dt, attach_graph=False)
    jacobian, component_entries = _jacobian(simulation_state, names, index_of, dt, components)
    return history, jacobian, component_entries, simulation_state


async def _jacobian_at(
    db_session: AsyncSession, state_id: int, user_id: int, names: list[str], index_of: dict[str, int],
    step: int, dt: float,
) -> np.ndarray:
    """The Jacobian as the model stands at `step` — an independent short run, so no step bookkeeping.

    A fresh build each time rather than one long attached run: keeping the whole horizon's autodiff
    graph in memory is what grinds a large model to a halt, and each sample only needs the state it
    starts from.
    """
    simulation_state, _ = await build_state_from_db(db_session, state_id, user_id)
    if step > 0:
        simulation_state.simulate(steps=step, dt=dt, attach_graph=False)
    matrix, _ = _jacobian(simulation_state, names, index_of, dt)
    return matrix


# How many points along a run influence is measured at. Each costs a build plus a run to that step,
# so this is a sampling budget, not a resolution: the reader interpolates between them.
INFLUENCE_SAMPLES = 8


def _influence_steps(steps: int) -> list[int]:
    """The steps influence is sampled at — evenly spread, always including the first and the last."""
    if steps < 2:
        return [max(0, steps)]
    count = min(INFLUENCE_SAMPLES, steps + 1)
    return sorted({round(i * steps / (count - 1)) for i in range(count)})


async def _jacobian_series(
    db_session: AsyncSession, state_id: int, user_id: int, names: list[str], index_of: dict[str, int],
    steps: int, dt: float,
) -> list[dict[str, Any]] | None:
    """How influence moves over the run: the Jacobian measured at several points along it.

    A single Jacobian says which parameters matter at one instant. A model's dynamics are exactly
    that changing — a lever that dominates early and stops mattering is invisible in one matrix and
    obvious across several.
    """
    if steps < 2:
        return None
    samples = []
    for step in _influence_steps(steps):
        matrix = await _jacobian_at(db_session, state_id, user_id, names, index_of, step, dt)
        samples.append({"step": step, "jacobian": _matrix_to_list(matrix)})
    return samples


def _jacobian_gram(jacobian: np.ndarray, names: list[str], lever_indices: list[int]) -> dict[str, Any]:
    """G = JᵀJ restricted to the model's levers: G[i, j] = Σ over every output of
    (∂output/∂θᵢ)(∂output/∂θⱼ).

    Built from first derivatives only — this is the Gram matrix of the Jacobian (the Gauss-Newton
    matrix), NOT a Hessian. Output-agnostic by construction, since it sums over every output rather
    than picking one, and positive semi-definite, so unlike a signed sum it cannot cancel itself
    out. Read as: do these two levers push the system along the same directions? Reported as the
    cosine of that alignment (+1 same direction, −1 opposed), which is scale-free and therefore
    comparable across pairs.

    Free: the Jacobian is already computed, and this is the principled first-order stand-in for
    interaction structure whenever the Hessian tensor is unavailable.
    """
    if not lever_indices:
        return {"status": "skipped", "reason": "model has no levers"}

    lever_names = [names[index] for index in lever_indices]
    columns = np.nan_to_num(jacobian[:, lever_indices], nan=0.0, posinf=0.0, neginf=0.0)
    gram = columns.T @ columns
    magnitude = np.sqrt(np.clip(np.nan_to_num(np.diag(gram), nan=0.0, posinf=0.0), 0.0, None))

    alignment: list[dict[str, Any]] = []
    for first in range(len(lever_indices)):
        for second in range(first + 1, len(lever_indices)):
            denominator = magnitude[first] * magnitude[second]
            if not np.isfinite(denominator) or denominator <= 1e-12:
                continue
            cosine = float(gram[first, second] / denominator)
            if np.isfinite(cosine) and abs(cosine) > 1e-6:
                alignment.append({"a": lever_names[first], "b": lever_names[second],
                                  "cosine": cosine, "value": float(gram[first, second])})
    alignment.sort(key=lambda pair: abs(pair["cosine"]), reverse=True)

    return {
        "status": "computed",
        "levers": lever_names,
        "matrix": _matrix_to_list(gram),
        "sensitivity_magnitude": {lever_names[index]: float(magnitude[index])
                                  for index in range(len(lever_names)) if magnitude[index] > 1e-12},
        "top_aligned": alignment[:HESSIAN_PAIRS_KEPT],
    }


def _hessian_tensor(simulation_state, steps: int, dt: float, jacobian: np.ndarray,
                    names: list[str], index_of: dict[str, int]) -> dict[str, Any]:
    """The Hessian TENSOR — H[output, i, j] = ∂²output/∂θᵢ∂θⱼ, with EVERY node as an output.

    First order already treats every node as an output: the Jacobian has a row per node. Second
    order must too. Curvature and interaction are properties OF a quantity, so one Hessian taken
    against a fixed aggregate answers a question nobody asked — and worse, it cancels: two outputs
    curving oppositely against the same pair of levers sum to nothing, and a real interaction
    disappears from view.

    So the object is one Hessian per output, stacked. Two views come out of it, neither privileging
    any output:

      frobenius / curvature / mixed_partials
          the stack contracted along the output axis by Frobenius norm,
          √(Σ over outputs of H[output, i, j]²) — "how strongly do these two levers interact
          ANYWHERE in the system". A norm cannot cancel. Each ranked pair also names the output
          through which it acts most strongly, and its signed value there.
      by_output
          the individual Hessians, so a node's card answers the question its click already asked:
          interactions with respect to THAT node.

    The old aggregate view is not lost — it is implied. The aggregate is linear in the outputs, so
    H_aggregate = Σ over statefuls of (1/scale)·H[stateful]. `aggregate_residual` reports how far
    that identity holds numerically: the two views are one object seen from different angles, and
    this is the proof.
    """
    import time

    import torch

    from services.agent.prometheus.m import Embeddings

    # The same leaves, in the same order, that Embeddings.to_torch builds theta from: a constant, or
    # anything reading its own past, is where a gradient can reach. The Hessian's rows and columns
    # are indexed by that order, so building it any other way mislabels every entry.
    lever_parameters = [parameter for parameter in simulation_state.parameters
                        if parameter.operation is None or parameter.stateful]
    lever_names = [parameter.name for parameter in lever_parameters]
    if not lever_names:
        return {"status": "skipped", "reason": "model has no levers"}
    if len(lever_names) > HESSIAN_MAX_LEVERS:
        return {"status": "skipped", "reason": f"model has {len(lever_names)} levers (limit {HESSIAN_MAX_LEVERS})"}

    # Every computed quantity is a candidate output; the most sensitive go first so that a budget
    # cut-off keeps what matters most.
    computed_names = {parameter.name for parameter in simulation_state.parameters
                      if parameter.operation is not None}
    def total_sensitivity(name: str) -> float:
        row = index_of.get(name)
        return float(np.abs(jacobian[row]).sum()) if row is not None else 0.0
    candidate_outputs = sorted(
        (name for name in computed_names if "_coefficient_" not in name),
        key=lambda name: (-total_sensitivity(name), name),
    )

    unrolled_steps = min(steps, HESSIAN_STEPS_CAP)
    hessians: dict[str, np.ndarray] = {}
    started = time.monotonic()
    for name in candidate_outputs:
        if hessians and time.monotonic() - started > HESSIAN_TIME_BUDGET_SECONDS:
            break
        try:
            forward, theta = Embeddings.to_torch(simulation_state, steps=unrolled_steps, dt=dt, output=name)
            matrix = torch.autograd.functional.hessian(forward, theta).detach().cpu().numpy()
        except Exception:
            continue  # an output that cannot be differentiated twice is skipped, never fatal
        hessians[name] = np.nan_to_num(np.asarray(matrix, dtype=np.float64), nan=0.0, posinf=0.0, neginf=0.0)

    if not hessians:
        return {"status": "skipped", "reason": "no output could be differentiated twice"}

    covered = list(hessians.keys())
    stacked = np.stack([hessians[name] for name in covered])   # (outputs, levers, levers)
    frobenius = np.sqrt((stacked ** 2).sum(axis=0))            # (levers, levers)
    dominant = np.argmax(np.abs(stacked), axis=0)              # which output drives each entry

    curvature = {lever_names[index]: float(frobenius[index, index])
                 for index in range(len(lever_names)) if frobenius[index, index] > 1e-12}

    mixed_partials: list[dict[str, Any]] = []
    for first in range(len(lever_names)):
        for second in range(first + 1, len(lever_names)):
            strength = float(frobenius[first, second])
            if strength <= 1e-12:
                continue
            through = covered[int(dominant[first, second])]
            mixed_partials.append({
                "a": lever_names[first], "b": lever_names[second], "value": strength,
                "through": through, "signed_value": float(hessians[through][first, second]),
            })
    mixed_partials.sort(key=lambda pair: pair["value"], reverse=True)

    def one_output_view(matrix: np.ndarray) -> dict[str, Any]:
        diagonal = {lever_names[index]: float(matrix[index, index])
                    for index in range(len(lever_names)) if abs(matrix[index, index]) > 1e-12}
        pairs = [{"a": lever_names[first], "b": lever_names[second], "value": float(matrix[first, second])}
                 for first in range(len(lever_names))
                 for second in range(first + 1, len(lever_names))
                 if abs(matrix[first, second]) > 1e-12]
        pairs.sort(key=lambda pair: abs(pair["value"]), reverse=True)
        return {"curvature": diagonal, "mixed_partials": pairs[:HESSIAN_PAIRS_KEPT]}

    # The invariant: the aggregate Hessian this used to report is the scale-weighted sum of the
    # stateful Hessians. Reported RELATIVE to the magnitude of the aggregate — second derivatives
    # of a compounding model reach 1e13, where an absolute residual of 1e4 is pure float64 noise
    # and would read as a failure. Checked only when every stateful was covered.
    aggregate_residual: float | None = None
    accumulators = [parameter for parameter in simulation_state.parameters if parameter.stateful]
    stateful_names = [parameter.name for parameter in accumulators]
    if stateful_names and all(name in hessians for name in stateful_names):
        try:
            forward, theta = Embeddings.to_torch(simulation_state, steps=unrolled_steps, dt=dt)
            aggregate = np.nan_to_num(Embeddings.compute_hessian(forward, theta).detach().cpu().numpy(), nan=0.0)
            reconstructed = np.zeros_like(aggregate)
            for parameter in accumulators:
                base = float(np.ravel(parameter.initial_value.value)[0])
                reconstructed += hessians[parameter.name] / max(abs(base), 1.0)
            scale = float(np.abs(aggregate).max())
            aggregate_residual = float(np.abs(aggregate - reconstructed).max() / scale) if scale > 0 else 0.0
        except Exception:
            aggregate_residual = None

    return {
        "status": "computed",
        "levers": lever_names,
        "frobenius": _matrix_to_list(frobenius),
        "curvature": curvature,
        "mixed_partials": mixed_partials[:HESSIAN_PAIRS_KEPT],
        "by_output": {name: one_output_view(hessians[name]) for name in covered},
        "outputs_covered": covered,
        "outputs_total": len(candidate_outputs),
        "seconds": round(time.monotonic() - started, 2),
        "aggregate_residual": aggregate_residual,
    }


async def build_model_graph(
    db_session: AsyncSession,
    state_id: int,
    user_id: int,
    *,
    steps: int = 20,
    dt: float = 1.0,
    parameter_overrides: dict | None = None,
    reduce: str = "mean",
    include_trajectories: bool = True,
    active_run: tuple[dict, dict, object] | None = None,
) -> dict[str, Any]:
    """Assemble the canonical model graph from what the engine builds. With `parameter_overrides`
    the base run is computed too, server-side, and every node carries its what-if delta — one
    call, one truth.

    `active_run` lets the simulate endpoint hand over the (history, gradient mapping, state) it JUST
    computed, so the graph never repeats that work. The override-free base run and the Hessian
    tensor are cached per model fingerprint — a what-if slider drag therefore costs one simulation.

    `reduce` governs how n-dimensional gradients are reported: "mean" gives the dense scalar matrix
    alone, "components" additionally keeps the un-collapsed per-component derivatives where they
    exist, so dimensionality is never silently averaged away.

    `include_trajectories` carries the raw per-step values. The simulate endpoint passes False,
    because its own response already carries exactly that history and duplicating it doubles the
    payload for nothing; standalone callers (the agent, exports) leave it on.
    """
    from models.crud.parameter import get_parameters_by_state

    database_parameters = await get_parameters_by_state(db_session, state_id, user_id)
    operations_by_name = {parameter.name: parameter.operation for parameter in database_parameters}
    known_names = set(operations_by_name.keys())

    # The shared basis — one fixed order every matrix below is indexed by.
    names = sorted(known_names)
    index_of = {name: index for index, name in enumerate(names)}
    want_components = reduce == "components"

    fingerprint = _model_fingerprint(database_parameters)
    cache_key = (state_id, fingerprint, steps, dt, reduce)

    # Active run: what the caller just simulated (with overrides when a what-if is live).
    if active_run is not None:
        history, gradient_mapping, active_state = active_run
        jacobian = _matrix_from_mapping(gradient_mapping, names, index_of)
        component_entries: dict = {}
    else:
        history, jacobian, component_entries, active_state = await _simulate_with_jacobian(
            db_session, state_id, user_id, names, index_of, steps, dt,
            overrides=parameter_overrides, components=want_components,
        )

    # Base run: identical to the active run when no overrides; otherwise cached per model, so
    # slider exploration never re-computes it.
    if not parameter_overrides:
        base_history, base_jacobian = history, jacobian
        _cache_put(_base_run_cache, cache_key, (base_history, base_jacobian))
    elif cache_key in _base_run_cache:
        base_history, base_jacobian = _base_run_cache[cache_key]
    else:
        base_history, base_jacobian, _, _ = await _simulate_with_jacobian(
            db_session, state_id, user_id, names, index_of, steps, dt, overrides=None, components=False,
        )
        _cache_put(_base_run_cache, cache_key, (base_history, base_jacobian))

    # Influence over the run describes the MODEL (base trajectory) — computed once and cached; on
    # what-if runs it is reused from cache or skipped (meta declares the basis). The midpoint matrix
    # is the middle sample of the same series, kept as its own field for readers that only want one.
    series_key = (*cache_key, "influence_series")
    if series_key in _hessian_cache:
        jacobian_series = _hessian_cache[series_key]
    elif not parameter_overrides:
        jacobian_series = await _jacobian_series(db_session, state_id, user_id, names, index_of, steps, dt)
        _cache_put(_hessian_cache, series_key, jacobian_series)
    else:
        jacobian_series = None

    jacobian_midpoint = (
        np.asarray(jacobian_series[len(jacobian_series) // 2]["jacobian"], dtype=np.float64)
        if jacobian_series else None
    )

    trajectories = {name: _trajectory(history, name) for name in history.keys()}

    # ── Edges: declared structure + partial derivatives (midpoint & final) + correlation ──
    edges: list[dict[str, Any]] = []
    for target, operation in operations_by_name.items():
        if not operation:
            continue
        target_index = index_of.get(target)
        for source in referenced_names(operation, known_names):
            source_index = index_of.get(source)
            if source == target or target_index is None or source_index is None:
                continue
            partial_derivative = float(jacobian[target_index, source_index])
            correlation = _pearson_correlation(
                trajectories.get(source, np.empty(0)), trajectories.get(target, np.empty(0)),
            )
            direction = (
                "pos" if partial_derivative > 0 else "neg" if partial_derivative < 0
                else ("pos" if correlation > 0.05 else "neg" if correlation < -0.05 else "neutral")
            )
            edges.append({
                "source": source,
                "target": target,
                "partial_derivative": partial_derivative,
                "partial_derivative_midpoint": (
                    float(jacobian_midpoint[target_index, source_index]) if jacobian_midpoint is not None else None
                ),
                "correlation": correlation,
                "direction": direction,
            })

    # ── Per-node behaviour over the full trajectory ──
    nodes: dict[str, dict[str, Any]] = {}
    for name in known_names:
        trajectory = trajectories.get(name, np.empty(0))
        entry: dict[str, Any] = {"final": None, "mean": None, "trend": "flat", "volatility": None, "delta": None}
        if trajectory.size >= 1:
            entry["final"] = float(trajectory[-1])
            entry["mean"] = float(trajectory.mean())
        if trajectory.size >= 2:
            reference = abs(trajectory[0]) if abs(trajectory[0]) > 1e-12 else 1.0
            change = (trajectory[-1] - trajectory[0]) / reference
            entry["trend"] = "up" if change > TREND_THRESHOLD else "down" if change < -TREND_THRESHOLD else "flat"
            mean_magnitude = abs(trajectory.mean()) if abs(trajectory.mean()) > 1e-12 else 1.0
            entry["volatility"] = float((trajectory.max() - trajectory.min()) / mean_magnitude)
        if parameter_overrides:
            base_trajectory = _trajectory(base_history, name)
            if trajectory.size >= 1 and base_trajectory.size >= 1 and abs(base_trajectory[-1]) > 1e-12:
                entry["delta"] = float((trajectory[-1] - base_trajectory[-1]) / abs(base_trajectory[-1]))
        nodes[name] = entry

    # ── First-order interaction structure: free, output-agnostic, always available ──
    lever_names = [parameter.name for parameter in database_parameters
                   if parameter.operation is None or getattr(parameter, "kind", None) == "stateful"]
    lever_indices = [index_of[name] for name in sorted(set(lever_names)) if name in index_of]
    jacobian_gram = _jacobian_gram(jacobian, names, lever_indices)

    # ── The Hessian tensor — describes the MODEL, so it is computed once per fingerprint and
    # reused across what-if exploration (the dominant cost, paid a single time). ──
    hessian_key = (*cache_key, "hessian")
    cached_hessian = _hessian_cache.get(hessian_key)
    if cached_hessian is not None:
        hessian = cached_hessian
    else:
        # The tensor is the heavy part (the torch import alone costs ~2s cold, and the double
        # backwards would block the event loop) — so it NEVER runs on the request path. It is
        # scheduled once in a worker thread; until it lands, the graph reports "pending" and the
        # client re-fetches to hydrate. The pending marker prevents duplicate scheduling.
        import asyncio

        hessian = {"status": "pending"}
        _cache_put(_hessian_cache, hessian_key, hessian)
        if parameter_overrides:
            # Second-order structure is a property of the MODEL — evaluate it override-free.
            hessian_state, _ = await build_state_from_db(db_session, state_id, user_id)
        else:
            hessian_state = active_state
        base_jacobian_for_hessian = base_jacobian

        async def _compute_hessian_in_background() -> None:
            try:
                result = await asyncio.to_thread(
                    _hessian_tensor, hessian_state, steps, dt, base_jacobian_for_hessian, names, index_of,
                )
            except Exception as exception:
                logger.info("model graph: background hessian tensor failed: %s", exception)
                result = {"status": "skipped", "reason": "hessian computation failed"}
            _cache_put(_hessian_cache, hessian_key, result)

        asyncio.create_task(_compute_hessian_in_background())

    # The tensor's bulky views — the contracted matrix and the per-output Hessians — are properties
    # of the MODEL, computed override-free. During what-if exploration they cannot have changed, and
    # the client already holds them from its base fetch, so re-sending roughly a megabyte on every
    # debounced slider drag would be pure waste. Trimmed, and declared as trimmed.
    if parameter_overrides and hessian.get("status") == "computed":
        hessian = {key: value for key, value in hessian.items() if key not in ("frobenius", "by_output")}
        hessian["trimmed"] = "frobenius and by_output unchanged by overrides — kept from the base fetch"

    # ── Rankings: every lens, ranked here — the canonical answer to "top by what?" ──
    absolute = np.abs(jacobian)
    structural = np.zeros_like(absolute, dtype=bool)
    for edge in edges:
        structural[index_of[edge["target"]], index_of[edge["source"]]] = True
    sensitivity_out = dict(zip(names, (absolute * structural).sum(axis=0)))
    sensitivity_in = dict(zip(names, (absolute * structural).sum(axis=1)))
    degree: dict[str, int] = {}
    for edge in edges:
        degree[edge["source"]] = degree.get(edge["source"], 0) + 1
        degree[edge["target"]] = degree.get(edge["target"], 0) + 1

    def ranked(entries: dict[str, float], count: int = 5) -> list[dict[str, Any]]:
        ordered = sorted(entries.items(), key=lambda item: abs(item[1]), reverse=True)
        return [{"name": name, "value": float(value)} for name, value in ordered[:count] if abs(value) > 1e-12]

    rankings: dict[str, list[dict[str, Any]]] = {
        "sensitivity_out": ranked(sensitivity_out),
        "sensitivity_in": ranked(sensitivity_in),
        "degree": [
            {"name": name, "value": float(count)}
            for name, count in sorted(degree.items(), key=lambda item: item[1], reverse=True)[:5]
        ],
        "volatility": ranked({name: entry["volatility"] for name, entry in nodes.items() if entry["volatility"] is not None}),
        "what_if_delta": ranked({name: entry["delta"] for name, entry in nodes.items() if entry["delta"] is not None}) if parameter_overrides else [],
        "curvature": ranked(hessian.get("curvature", {})) if hessian.get("status") == "computed" else [],
        "alignment": ranked(jacobian_gram.get("sensitivity_magnitude", {})) if jacobian_gram.get("status") == "computed" else [],
    }

    return {
        "state_id": state_id,
        "names": names,
        "levers": [names[index] for index in lever_indices],
        "history": _history_to_wire(history) if include_trajectories else None,
        "base_history": (
            _history_to_wire(base_history) if include_trajectories and parameter_overrides else None
        ),
        "jacobian": _matrix_to_list(jacobian),
        # Midpoint influence is a property of the BASE model, so during what-if exploration it is
        # unchanged and the client already holds it — omitted rather than re-sent on every drag.
        "jacobian_midpoint": (
            _matrix_to_list(jacobian_midpoint)
            if jacobian_midpoint is not None and not parameter_overrides else None
        ),
        # The same measurement at several points along the run, so influence can be read as a
        # trajectory rather than a verdict. Omitted on what-if runs for the reason above.
        "jacobian_series": jacobian_series if not parameter_overrides else None,
        "jacobian_components": component_entries or None,
        "jacobian_gram": jacobian_gram,
        "hessian": hessian,
        "edges": edges,
        "nodes": nodes,
        "rankings": rankings,
        "meta": {
            "steps": steps,
            "dt": dt,
            "reduce": reduce,
            "overrides_applied": bool(parameter_overrides),
            "hessian": hessian.get("status"),
            "hessian_outputs_covered": len(hessian.get("outputs_covered", []) or []),
            "hessian_outputs_total": hessian.get("outputs_total"),
            # What travels and what does not — stated, so an absent field is never mistaken for a
            # missing computation. Everything omitted here is model-level and already in the
            # client's hands from its override-free fetch.
            "trajectories_included": include_trajectories,
            "model_level_fields_omitted": (
                ["jacobian_midpoint", "hessian.frobenius", "hessian.by_output"]
                if parameter_overrides else []
            ),
            # Midpoint influence and the Hessian tensor describe the BASE model; on what-if runs they
            # are served from cache (or the midpoint is absent) rather than recomputed per drag.
            "jacobian_midpoint_basis": "base" if jacobian_midpoint is not None else "absent",
        },
    }
