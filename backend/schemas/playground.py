from datetime import datetime
from pydantic import BaseModel, Field


class PredictiveModelCreate(BaseModel):
    """Internal schema — carries all data produced by training to be persisted."""
    name:                      str
    model_weights:             str
    dynamics_jacobian_matrix:  list[list[float]]
    x_min:                     list[float]
    x_range:                   list[float]
    parameter_names:            list[str]
    n_vars:                    int
    steps_trained_on:          int
    epochs:                    int
    lr:                        float
    final_loss:                float
    # Constraints used during the training simulation run — [[min|None, max|None]] per parameter
    parameter_bounds:           list[list[float | None]] | None = None
    # Simulation run IDs used for training — null for legacy single-sim models
    simulation_ids:            list[int] | None = None


class PlaygroundModelRead(BaseModel):
    id:               int
    state_id:         int
    name:             str
    parameter_names:   list[str]
    n_vars:           int
    steps_trained_on: int
    epochs:           int
    lr:               float
    final_loss:       float
    trained_at:       datetime
    simulation_ids:   list[int] | None = None
    parameter_bounds:  list[list[float | None]] | None = None


class UpdatePredictiveModel(BaseModel):
    name: str


class PlaygroundStepPrediction(BaseModel):
    step:       int
    prediction: list[float]   # [n_vars] real-world units


class PlaygroundTrainRequest(BaseModel):
    state_id:       int
    name:           str
    simulation_ids: list[int]   # one or more completed simulation run IDs


class PlaygroundPredictRequest(BaseModel):
    predictive_model_id: int
    input_vector:        list[list[float]]     # [T, n_vars] last T steps, real-world units (T >= 1)
    n_steps:             int = Field(default=12, ge=1, le=100)


class PlaygroundPredictResponse(BaseModel):
    predictive_model_id: int
    state_id:            int
    parameter_names:      list[str]
    n_steps:             int
    sequence:            list[PlaygroundStepPrediction]
