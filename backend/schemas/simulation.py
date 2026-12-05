from datetime import datetime
from typing import Literal, TypeAlias
from pydantic import BaseModel, ConfigDict, Field, model_validator

from services.notifications import NotificationData
from schemas.graph import ModelGraph
from schemas.parameter import ValueConstraints


class TimeConfig(BaseModel):
    start_time: datetime
    timestep_unit: Literal["hour", "day", "week", "month", "quarter", "year"]
    delta_t: int = Field(default=1, ge=1)

# A parameter's value: one number, or an array of them nesting one level per axis of the model.
ParameterValue: TypeAlias = float | list
# One list of component labels per axis. A run over a single axis was stored flat before axes were
# described whole, and those rows still have to read back, so both shapes are accepted.
Labels: TypeAlias = list[str] | list[list[str]]


class SimulationCreate(BaseModel):
    state_id: int
    steps: int = Field(default=10, ge=1)
    dt: float = Field(default=1.0, gt=0)
    time_config: TimeConfig | None = None
    name: str | None = None
    constraints: dict[str, ValueConstraints] | None = Field(
        default=None,
        description="Per-parameter bounds applied during simulation: {'parameter_name': {'min': 0, 'max': 1000}}"
    )


class SimulationResults(BaseModel):
    """What a Simulation row keeps in `results`.

    Four writers fill the parts they own, which is why every field is optional: the HTTP simulate
    endpoint persists its SimulationExecutionResponse, the operation runner accumulates step state
    across firings, the agent records its what-if runs, and a notification checkpoint carries only
    `notification`. A failed run carries only `error`. extra='allow' so rows written before this
    schema existed still read back."""
    model_config = ConfigDict(extra="allow")

    # ── the run itself ────────────────────────────────────────────────────────
    parameters: dict[str, ParameterValue] | None = None       # value per parameter at the last step
    history: dict[str, list[ParameterValue]] | None = None    # trajectory per parameter, step 0..n
    labels: Labels | None = None                     # names of the components in those values
    units: dict[str, str] | None = None                       # parameter name → unit tag
    constraints: dict[str, ValueConstraints] | None = None
    gradients: dict[str, ParameterValue] | None = None
    gradient_matrix: dict[str, dict[str, float]] | None = None

    # ── operation progress, accumulated across firings ────────────────────────
    current_step: int | None = None
    timestamps: list[str] | None = None                       # ISO instant per completed step
    last_run_at: datetime | None = None                       # heartbeat the reconcile safety net reads

    # ── agent what-if runs ────────────────────────────────────────────────────
    final_parameters: dict[str, ParameterValue] | None = None
    overrides: dict[str, ParameterValue] | None = None

    # ── checkpoints and failures ──────────────────────────────────────────────
    notification: NotificationData | None = None
    error: str | None = None

    def model_dump(self, **kwargs):
        """Defaults for the JSONB column this lands in: `mode="json"` so a datetime becomes the ISO
        string the column can hold, and `exclude_none` so a writer's unset fields stay out of the
        column instead of arriving there as nulls."""
        kwargs.setdefault("mode", "json")
        kwargs.setdefault("exclude_none", True)
        return super().model_dump(**kwargs)


class SimulationRead(BaseModel):
    id: int
    state_id: int
    bulk_simulation_id: int | None = None
    name: str | None = None
    steps: int
    dt: float
    status: str
    results: SimulationResults | None = None
    time_config: TimeConfig | None = None
    created_at: datetime | None = None
    finished_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class SimulationSummary(BaseModel):
    """Lightweight list response — excludes the results/history payload."""
    id: int
    state_id: int
    bulk_simulation_id: int | None = None
    name: str | None = None
    steps: int
    dt: float
    status: str
    current_step: int = 0
    time_config: TimeConfig | None = None
    created_at: datetime | None = None
    finished_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class CheckpointItem(BaseModel):
    """Single checkpoint entry for the timeline panel."""
    id: int
    state_id: int
    state_name: str
    name: str | None = None
    steps: int
    status: str
    current_step: int = 0
    kind: str  # "operation" | "simulation" | "notification"
    time_config: TimeConfig | None = None
    notification_data: NotificationData | None = None
    parameters: dict[str, ParameterValue] | None = None
    labels: Labels | None = None
    units: dict[str, str] | None = None  # parameter name → unit tag, for rendering values with symbols
    created_at: datetime | None = None
    finished_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class SimulationUpdate(BaseModel):
    name: str | None = None


class OptimizationCreate(BaseModel):
    state_id: int
    target_parameter_id: int
    steps: int = Field(default=12, ge=1)
    dt: float = Field(default=1.0, gt=0)
    mode: Literal["maximize", "minimize"] = "maximize"
    learning_rate: float = Field(default=0.01, gt=0)
    epochs: int = Field(default=20, ge=1)


class OptimizationRead(BaseModel):
    id: int
    state_id: int
    target_parameter_id: int
    simulation_id: int | None
    steps: int
    dt: float
    mode: str
    learning_rate: float
    epochs: int
    status: str
    optimized_values: dict | None = None
    created_at: datetime | None = None
    finished_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class OptimizationParameterCreate(BaseModel):
    optimization_id: int
    optimization_parameter_id: int


class OptimizationParameterRead(BaseModel):
    id: int
    optimization_id: int
    optimization_parameter_id: int

    model_config = ConfigDict(from_attributes=True)

class SimulationExecutionRequest(BaseModel):
    state_id: int
    name: str | None = None
    steps: int = Field(default=10, ge=1)
    dt: float = Field(default=1.0, gt=0)
    attach_graph: bool = Field(default=False)
    with_agent: bool = False
    time_config: TimeConfig | None = Field(default=None, description="When set, schedules execution at start_time instead of running immediately.")
    save: bool = Field(default=True, description="Persist the simulation to the database. Pass false for ephemeral runs (e.g. model comparison).")
    constraints: dict[str, ValueConstraints] | None = Field(
        default=None,
        description="Per-parameter bounds applied during simulation: {'parameter_name': {'min': 0, 'max': 1000}}"
    )
    parameter_overrides: dict[int, ParameterValue] | None = Field(
        default=None,
        description="Temporary value overrides keyed by parameter DB id. Scalar or N-dim list. Not persisted."
    )


class SimulationExecutionResponse(BaseModel):
    state_id: int
    parameters: dict[str, ParameterValue] = Field(default_factory=dict)
    history: dict[str, list[ParameterValue]]
    gradients: dict[str, ParameterValue]
    gradient_matrix: dict[str, dict[str, float]] = Field(default_factory=dict)
    agent_suggestion: dict | None = None
    constraints: dict[str, ValueConstraints] | None = None
    scheduled_at: str | None = None
    labels: Labels | None = None
    graph: ModelGraph | None = None


class BulkSimulationRequest(BaseModel):
    state_ids: list[int] = Field(min_length=2, max_length=5)
    steps: int = Field(default=10, ge=1)
    dt: float = Field(default=1.0, gt=0)
    constraints: dict[int, dict[str, ValueConstraints]] | None = Field(
        default=None,
        description="Per-state constraints keyed by state_id: {state_id: {'parameter_name': {'min': 0, 'max': 1000}}}",
    )

class BulkSimulationResponse(BaseModel):
    bulk_simulation_id: int | None = None
    simulation_ids: list[int] | None = None  # parallel to runs; only populated by GET /bulk-group/{id}
    runs: list[SimulationExecutionResponse]
    state_names: dict[int, str]
    errors: dict[int, str] | None = None


class OptimizationExecutionRequest(BaseModel):
    state_id: int
    target_parameter_id: int
    tunable_parameter_ids: list[int] = Field(min_length=1)
    steps: int = Field(default=12, ge=1)
    dt: float = Field(default=1.0, gt=0)
    learning_rate: float = Field(default=0.01, gt=0)
    epochs: int = Field(default=20, ge=1)
    mode: Literal["maximize", "minimize"] = "maximize"
    with_agent: bool = False


class OptimizationExecutionResponse(BaseModel):
    state_id: int
    target_parameter_id: int
    target_parameter_name: str
    target_value: ParameterValue
    optimized_parameters: dict[str, ParameterValue]
    epoch_history: dict[str, list[ParameterValue]]
    agent_suggestion: dict | None = None

