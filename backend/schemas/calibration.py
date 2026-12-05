from typing import Optional, Literal
from datetime import datetime
from pydantic import BaseModel, Field


class ObservedPoint(BaseModel):
    value: float
    # step: 0-indexed position in the simulation history to compare against.
    # None = last step (default).
    step: Optional[int] = None


class CalibrationRequest(BaseModel):
    simulation_id: int
    # key = parameter name
    # value = the observed measurement and the simulation step it corresponds to.
    # step=None means "compare against the last simulated step".
    observed: dict[str, ObservedPoint]
    # Gauss-Newton iterations. 1 = single-shot lstsq (default). >1 = iterative:
    # re-simulates with updated params after each step, converging toward the true optimum.
    n_iterations: int = Field(default=1, ge=1, le=10)
    # Step-size damping factor applied to each Δv update (0 < damping ≤ 1).
    # Values < 1 prevent overshoot in nonlinear models. Default 0.8.
    damping: float = Field(default=0.8, gt=0.0, le=1.0)


class ComponentDrift(BaseModel):
    component_index: int
    component_label: Optional[str] = None
    predicted_final: float
    observed_final: float
    drift_pct: float  # signed percentage


class ParameterDrift(BaseModel):
    name: str
    stateful: bool
    rms_drift_pct: float  # single number for sorting and colour-coding
    components: list[ComponentDrift]


class AdjustmentSuggestion(BaseModel):
    parameter_name: str
    parameter_id: int
    stateful: bool
    current_value: float
    suggested_value: float
    impact_score: float  # normalised [0, 1]
    impact_label: Literal["high", "medium", "low"]


class CalibrationRecord(BaseModel):
    id: int
    state_id: int
    simulation_id: Optional[int] = None
    overall_drift_pct: float
    parameter_drifts: Optional[list] = None
    suggestions: Optional[list] = None
    applied_updates: Optional[list] = None
    created_at: datetime

    model_config = {"from_attributes": True}


class CalibrationResponse(BaseModel):
    calibration_id: Optional[int] = None  # DB id of the saved calibration record
    simulation_id: int
    predicted: dict[str, list[float]]   # stored simulation history (or final-iteration history)
    overall_drift_pct: float            # RMS drift across all observed parameters
    parameter_drifts: list[ParameterDrift]  # sorted by rms_drift_pct desc
    suggestions: list[AdjustmentSuggestion]  # sorted by impact_score desc
    missing_equation_hint: Optional[str] = None
    # Drift % at each Gauss-Newton iteration. None when n_iterations=1.
    iteration_history: Optional[list[float]] = None


class ParameterAdjustment(BaseModel):
    parameter_id: int
    new_value: float


class ApplyCalibrationRequest(BaseModel):
    updates: list[ParameterAdjustment]
    calibration_id: Optional[int] = None  # link back to the calibration run that produced these


class ApplyCalibrationResponse(BaseModel):
    applied: int  # number of parameters successfully updated
