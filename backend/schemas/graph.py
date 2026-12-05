"""
Schema of the canonical model graph — the structure object assembled by `services/graph.py`.

Matrices travel as dense arrays indexed by `names`, the shared basis, rather than as nested
objects keyed by name: one stated index for every matrix, and a fraction of the payload. Records
(per-node behaviour, rankings, ranked pairs) stay keyed by name, because they are records.

Interiors of the analytical blocks stay permissive (`dict`/`Any`) on purpose — their shape depends
on the model and on what the run could compute — and the single source of truth for their meaning
is `services.graph.build_model_graph`.
"""
from typing import Any

from pydantic import BaseModel, Field


class ModelGraph(BaseModel):
    state_id: int
    names: list[str] = Field(description="The shared basis: every matrix below is indexed by this order.")
    levers: list[str] = Field(description="The subset of names that can be moved directly — constants and stateful initial values.")
    history: dict[str, list[Any]] | None = Field(default=None, description="Trajectories per parameter. Omitted when the caller already carries them (the simulate response does).")
    base_history: dict[str, list[Any]] | None = Field(default=None, description="Override-free trajectories, when trajectories are included and overrides were applied.")
    jacobian: list[list[float]] = Field(description="J[target][source] = ∂target/∂source at the final step, from the engine's reverse-mode autodiff. Every node is an output.")
    jacobian_midpoint: list[list[float]] | None = Field(default=None, description="The same partial derivatives at the run's midpoint — influence shift over time. Model-level, so omitted on what-if runs.")
    jacobian_series: list[dict[str, Any]] | None = Field(default=None, description="Influence as a trajectory: [{step, jacobian}] measured at several points along the run, so a lever that dominates early and fades can be told from one that never mattered. Model-level, so omitted on what-if runs.")
    jacobian_components: dict[str, dict[str, Any]] | None = Field(default=None, description="Un-collapsed per-component derivatives for n-dimensional entries, when reduce='components'.")
    jacobian_gram: dict[str, Any] = Field(description="G = JᵀJ over the levers — the Gram matrix of the Jacobian (Gauss-Newton), NOT a Hessian. Output-agnostic first-order alignment between levers.")
    hessian: dict[str, Any] = Field(description="The Hessian tensor H[output][i][j] = ∂²output/∂θᵢ∂θⱼ: Frobenius-contracted views plus the per-output Hessians, or a declared pending/skipped status.")
    edges: list[dict[str, Any]] = Field(description="Declared structure: source appears in target's operation, each edge carrying its partial derivative and Pearson correlation.")
    nodes: dict[str, dict[str, Any]] = Field(description="Per-parameter behaviour: final, mean, trend, volatility, what-if delta.")
    rankings: dict[str, list[dict[str, Any]]] = Field(description="Every lens ranked: sensitivity_out/in, degree, volatility, what_if_delta, curvature, alignment.")
    meta: dict[str, Any] = Field(description="Run parameters and honest declarations: Hessian status and output coverage, what was omitted and why.")
