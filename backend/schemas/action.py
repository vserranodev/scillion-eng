from __future__ import annotations
from datetime import datetime
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field
from schemas.parameter import DataSourceConfig


class ActionConfig(DataSourceConfig):
    """An action's effect. `kind="standard"` (default) is an outbound HTTP call. `kind="prometheus"`
    runs the agent with `prompt` using a restricted, read-only tool set (no human confirmation)."""
    kind: Literal["standard", "prometheus"] = "standard"
    method: Literal["GET", "POST", "PATCH", "PUT", "DELETE"] = "POST"
    headers: dict[str, str] | None = None      # custom request headers
    body_template: dict | None = None           # JSON body sent on execution
    prompt: str | None = None                   # kind="prometheus": the instruction given to the agent


class TriggerCondition(BaseModel):
    """Structured condition evaluated after each simulation step.
    `value` is either a fixed float or a parameter name string (dynamic comparison).
    """
    parameter: str
    operator: Literal[">", "<", ">=", "<=", "==", "!="]
    value: float | str                                          # float = fixed threshold; str = parameter name


class ActionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    config: ActionConfig
    trigger_condition: TriggerCondition | None = None           # auto-propose when condition is met


class ActionRead(BaseModel):
    id: int
    operation_id: int
    name: str
    description: str | None
    config: dict                  # credentials (token/api_key) stripped before returning
    status: str
    trigger_condition: dict | None
    trigger_snapshot: dict | None                               # parameter values at trigger time
    trigger_note: str | None
    executed_at: datetime | None
    response_status: int | None
    response_body: dict | None
    created_at: datetime
    model_config = ConfigDict(from_attributes=True)


class ActionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    config: ActionConfig | None = None
    trigger_condition: TriggerCondition | None = None


class ActionTestResult(BaseModel):
    status_code: int
    content_type: str | None
    response_body: str           # truncated to 4096 chars
    error: str | None = None


class ActionTestRequest(BaseModel):
    config: ActionConfig
    operation_id: int | None = None   # if provided, uses latest step's parameter values for {{param}} substitution


class CreateActionInput(BaseModel):
    """Agent write-tool schema for proposing an action — credentials are never included."""
    operation_id: int
    name: str = Field(min_length=1, max_length=120)
    url: str
    method: str = "POST"
    body_template: dict | None = None
    trigger_condition: dict | None = None   # {parameter, operator, value}
    description: str | None = None
