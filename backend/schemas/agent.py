from __future__ import annotations

from typing import Any, Literal, Annotated, TypedDict

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from langchain_core.messages import BaseMessage
from langgraph.graph.message import add_messages

from schemas.state import StateUpdate
from schemas.parameter import ParameterCreate, ParameterUpdate
import operator

class AgentState(TypedDict, total=False):
    # Always provided at graph invocation
    trace_id:  str
    messages:  Annotated[list[BaseMessage], add_messages]

    # Accumulated via dict-union reducer across nodes
    db_snapshot: Annotated[dict[str, Any], operator.ior]

    intent:            str           # default "write_plan"
    fetch_iteration:   int           # default 0
    read_tool_calls:   list[ToolCall]
    plan_iteration:    int           # default 0
    validation_errors: list[str]
    planned_actions:   list[AgentAction]
    proposed_actions:  list[AgentAction]
    direct_answer:     str | None


class ReasoningStep(BaseModel):
    type: Literal["reasoning", "tool_call"]
    text: str
    tool_name: str | None = None


class HermesDialogueRecord(BaseModel):
    task: str
    response: str


class ChatMessage(BaseModel):
    role: str
    content: str | None = None
    blocks: list[dict] | None = None
    executed_actions: list[dict] | None = None
    tool_calls: list[dict] | None = None
    tool_call_id: str | None = None
    name: str | None = None
    reasoning: list[ReasoningStep] | None = None
    hermes_dialogue: HermesDialogueRecord | None = None


class ToolCall(BaseModel):
    id: str
    name: str
    args: dict[str, Any] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# Simulation and optimization schemas
# ---------------------------------------------------------------------------

class SimulationContext(BaseModel):
    parameters: dict[str, float]
    optimization_history: dict[str, list[float]] = Field(default_factory=dict)
    target_value: float
    source: Literal["simulate", "optimize", "patterns"] = "optimize"


class AgentSuggestion(BaseModel):
    status: Literal["ok", "warning", "critical"]
    findings: list[str]
    actions: list[str]
    confidence: float = Field(ge=0.0, le=1.0)


# ---------------------------------------------------------------------------
# Tool execution schemas
# ---------------------------------------------------------------------------

class AgentToolResult(BaseModel):
    tool_name: str
    status: Literal["ok", "error"]
    payload: dict[str, Any] | list[dict[str, Any]] | None = None
    user_message: str


class AgentAction(BaseModel):
    action_id: str
    tool_name: str
    write_action: bool
    parameters: dict[str, Any]
    status: Literal["proposed", "executed", "failed", "cancelled"] = "proposed"
    result_message: str | None = None
    payload: dict[str, Any] | list[dict[str, Any]] | None = None


class CreateParameterInput(ParameterCreate):
    name: str = Field(min_length=1, max_length=120, description="REQUIRED. Descriptive snake_case name (e.g. 'birth_rate', 'inventory'). Never omit.")
    operation: str | None = Field(default=None, max_length=500, description="Use readable parameter names in operations (e.g. 'population * birth_rate'). Never use x0/x1 placeholders.")


class UpdateStateInput(StateUpdate):
    state_id: int


class UpdateParameterInput(ParameterUpdate):
    parameter_id: int
    name: str | None = Field(default=None, min_length=1, max_length=120, description="Only provide if renaming. NEVER pass null.")
    value: float | list | None = Field(default=None, description="Only provide if changing the value.")
    operation: str | None = Field(default=None, min_length=1, max_length=500, description="Use readable parameter names (e.g. 'population * birth_rate'). Omit if not changing.")


class DeleteParameterInput(BaseModel):
    parameter_id: int = Field(description="ID of the parameter to delete.")


class DeleteStateInput(BaseModel):
    state_id: int = Field(description="ID of the model to delete.")


class ScheduleOperationInput(BaseModel):
    steps: int = Field(ge=1, le=10000, description="Number of simulation steps to run.")
    start_time: str = Field(description="ISO 8601 datetime string for when to execute, e.g. '2026-06-01T09:00:00'.")
    timestep_unit: Literal["hour", "day", "week", "month", "quarter", "year"]
    delta_t: int = Field(default=1, ge=1, description="Number of time units per step.")
    name: str | None = Field(default=None, description="Optional human-readable name for this operation.")
    state_id: int | None = Field(default=None, description="Model ID to run. Omit to use the currently open model.")

# ---------------------------------------------------------------------------
# HTTP request / response
# ---------------------------------------------------------------------------

class AgentChatRequest(BaseModel):
    chat_id: int | None = None
    state_id: int | None = None
    session_id: str = "default"
    message: str = Field(min_length=1, max_length=4000)
    confirm_action_ids: list[str] | None = None
    cancel_pending: bool = False
    mcp_token: str | None = None  # per-user MCP identity token; resolved to user by agent router


class ChatBase(BaseModel):
    user_id: int | None = None
    name: str = "Untitled chat"
    description: str | None = None
    status: str = "active"


class ChatCreate(ChatBase):
    pass


class ChatRead(ChatBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    messages: list[ChatMessage] = Field(default_factory=list)
    chat_metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str
    updated_at: str

    @field_validator("created_at", "updated_at", mode="before")
    @classmethod
    def coerce_datetime(cls, v: Any) -> str:
        return v.isoformat() if hasattr(v, "isoformat") else (v or "")


class AgentChatResponse(BaseModel):
    chat_id: int | None = None
    session_id: str
    answer: str
    messages: list[ChatMessage]
    context: dict[str, Any]
    pending_confirmation: bool = False
    proposed_actions: list[AgentAction] = Field(default_factory=list)
    executed_actions: list[AgentAction] = Field(default_factory=list)
    trace_id: str
    langgraph_enabled: bool
    llm_enabled: bool
    llm_status_reason: str



AgentChatRequest.model_rebuild()