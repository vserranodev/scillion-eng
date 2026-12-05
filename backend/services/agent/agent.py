from __future__ import annotations

import inspect
import hashlib
import json
import logging
from typing import Any
from uuid import uuid4
from datetime import datetime, timedelta, timezone
import sys
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain.chat_models import init_chat_model
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from models.agent import AgentMemory

from schemas.state import StateCreate
from schemas.action import CreateActionInput as CreateActionInput
from schemas.agent import (
    AgentAction,
    AgentChatResponse,
    AgentSuggestion,
    AgentToolResult,
    ChatMessage,
    CreateParameterInput,
    DeleteParameterInput,
    DeleteStateInput,
    SimulationContext,
    UpdateParameterInput,
    UpdateStateInput,
    ScheduleOperationInput,
)

from backend.config import settings
from models.crud.agent import (
    create_parameter_tool,
    delete_parameter_tool,
    delete_state_tool,
    get_last_simulation_tool,
    get_parameter_tool,
    get_parameters_tool,
    get_state_snapshot_tool,
    get_states_tool,
    list_simulations_tool,
    update_parameter_tool,
    update_state_tool,
)
from models.crud.state import create_state
from langchain_core.tools import tool as _lc_tool
from langchain_core.runnables import RunnableConfig, ensure_config
from langgraph.prebuilt import create_react_agent
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import interrupt, Command
from langgraph.errors import GraphInterrupt, GraphRecursionError


logger = logging.getLogger("uvicorn.error").getChild("agent")

def _jdumps(obj: Any) -> str:
    """json.dumps that safely serialises datetime/date objects."""
    return json.dumps(obj, default=lambda o: o.isoformat() if hasattr(o, "isoformat") else str(o))
logger.setLevel(logging.INFO)
logger.propagate = True

# Suppress OTel baggage propagation warnings for non-string configurable values (harmless noise)
logging.getLogger("opentelemetry.context").setLevel(logging.ERROR)

_trace_logger = logging.getLogger("uvicorn.error").getChild("agent.trace")
_trace_handler = logging.StreamHandler(sys.stdout)
_trace_handler.setLevel(logging.DEBUG)
_trace_logger.addHandler(_trace_handler)
_trace_logger.propagate = False

def _llm_available() -> bool:
    return bool(settings.ANTHROPIC_API_KEY or settings.OPENAI_API_KEY)

def _llm(model: str = settings.ANTHROPIC_MODEL, temperature: float = 0.0):
    return init_chat_model(model=model, temperature=temperature, api_key=settings.ANTHROPIC_API_KEY or "", max_retries=5)


def _trace(trace_id: str, tag: str, **fields: Any) -> None:
    """Emit a single DEBUG reasoning-trace line. No-op when tracing is off."""
    parts = [f"[{trace_id}] {tag}"]
    for key, value in fields.items():
        if isinstance(value, str) and len(value) > 300:
            value = value[:300] + "..."
        parts.append(f"{key}={value!r}")
    _trace_logger.debug(" | ".join(parts))


def _latest_user_message(messages: list) -> str:
    """Return the text content of the most recent HumanMessage, or an empty string."""
    content = next((m.content for m in reversed(messages) if isinstance(m, HumanMessage)), "")
    return content if isinstance(content, str) else ""



# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

_MAX_PENDING_ACTIONS = 10
_MAX_PLANNED_ACTIONS = 10
_PENDING_ACTIONS_TTL_MINUTES = 30
_SAFE_ERROR_MESSAGE = "Request could not be completed. Please review input values and try again."

# Write tools: validated by Pydantic schema (type coercion + constraints).
_WRITE_TOOL_SCHEMAS: dict[str, type[BaseModel]] = {
    "create_state": StateCreate,
    "update_state": UpdateStateInput,
    "delete_state": DeleteStateInput,
    "create_parameter": CreateParameterInput,
    "update_parameter": UpdateParameterInput,
    "delete_parameter": DeleteParameterInput,
    "schedule_operation": ScheduleOperationInput,
    "create_action": CreateActionInput,
}

_READ_TOOL_ALLOWED_PARAMS: dict[str, set[str]] = {
    "get_state_snapshot": set(),
    "get_last_simulation": set(),
    "get_states": set(),
    "get_parameters": set(),
    "get_parameter": {"parameter_id"},
    "run_simulation":  {"steps", "dt", "constraints", "overrides", "show_table"},
    "list_simulations": set(),
    "list_operations": set(),
    "list_checkpoints": set(),
    "get_simulation":   {"simulation_id", "name"},
    "get_operation":    {"operation_id", "name"},
    "get_actions":     {"operation_id"},
    "propose_action":   {"action_id", "reason"},
    "run_calibration":  {"observed", "simulation_id"},
    "load_external_values": set(),
    "apply_calibration": {"apply_all"},
    "render":          {"format", "title", "series", "x_label", "y_label", "cards", "headers", "rows"},
    "delegate_to_subagent": {"task"},
}

_WRITE_TOOLS = set(_WRITE_TOOL_SCHEMAS.keys())
_READ_TOOLS  = set(_READ_TOOL_ALLOWED_PARAMS.keys())

# Separate bindings for phased graph:
#   fetch phase  → read tools only   (no propose_changes)
#   plan phase    → propose_changes only
# _TOOL_SCHEMAS is defined below; split happens after its definition.

# ---------------------------------------------------------------------------
# Simulation analysis
# ---------------------------------------------------------------------------

def _is_flat(series: list[float], tolerance: float = 1e-9) -> bool:
    if len(series) < 2:
        return True
    return abs(series[-1] - series[0]) <= tolerance


def exploding_gradient(series: list[float], ratio_threshold: float = 100.0) -> bool:
    if len(series) < 2:
        return False
    base = abs(series[0]) if abs(series[0]) > 1e-12 else 1e-12
    return abs(series[-1]) / base > ratio_threshold


def analyze_simulation_context(context: SimulationContext) -> AgentSuggestion:
    findings: list[str] = []
    actions: list[str] = []
    flat_parameters: list[str] = []
    exploding_parameters: list[str] = []
    for name, series in context.optimization_history.items():
        if name == "target":
            continue
        if _is_flat(series):
            flat_parameters.append(name)
        if exploding_gradient(series):
            exploding_parameters.append(name)

    logger.debug(
        "agent: analyze_simulation source=%s target_value=%.4f flat=%s exploding=%s",
        context.source, context.target_value, flat_parameters, exploding_parameters,
    )

    # Pattern recognition source
    if context.source == "patterns":
        if context.target_value < 0:
            findings.append(f"R2 is negative ({context.target_value:.4f}), discovery quality is poor.")
            actions.append("Reduce threshold and start with degree 2.")
            return AgentSuggestion(status="critical", findings=findings, actions=actions, confidence=0.92)
        if context.target_value < 0.8:
            findings.append(f"R2 below acceptance threshold ({context.target_value:.4f}).")
            actions.append("Tune threshold/degree before applying.")
            return AgentSuggestion(status="warning", findings=findings, actions=actions, confidence=0.82)
        findings.append(f"R2 looks healthy ({context.target_value:.4f}).")
        actions.append("Proceed if equations are semantically correct.")
        return AgentSuggestion(status="ok", findings=findings, actions=actions, confidence=0.78)

        # Simulation source
    if context.source == "simulate":
        findings.append(f"Latest target value: {context.target_value:.4f}.")
        actions.append("Compare against baseline run and adjust steps/dt.")
        return AgentSuggestion(status="ok", findings=findings, actions=actions, confidence=0.68)

        # Check exploding parameters in simulation run
    if exploding_parameters:
        findings.append(f"Potential exploding updates in: {', '.join(exploding_parameters)}.")
        actions.append("Lower learning rate or reduce epochs.")

        # Check for flat parameters in simulation run
    if flat_parameters:
        findings.append(f"Flat/no-movement parameters: {', '.join(flat_parameters)}.")
        actions.append("Check parameter sensitivity.")

        # Check findings
    if not findings:
        findings.append("Optimization trajectory looks stable.")
        actions.append("Consider early stopping based on convergence.")
        return AgentSuggestion(status="ok", findings=findings, actions=actions, confidence=0.75)

        # Return suggestion
    return AgentSuggestion(
        status="critical" if exploding_parameters else "warning",
        findings=findings,
        actions=actions,
        confidence=0.86 if exploding_parameters else 0.72,
    )


# ---------------------------------------------------------------------------
# History aggregation
# ---------------------------------------------------------------------------

def _agg_history(raw: dict, axis0_labels: list[str] | None = None, axis1_length: int | None = None) -> dict:
    """Normalize history to {name: [float, ...]} or {name: {scenario: [float, ...]}} for multi-index."""
    import numpy as np
    is_multi_index = bool(axis0_labels and axis1_length)
    out: dict = {}
    for name, series in raw.items():
        if not series:
            out[name] = []
        elif isinstance(series[0], (list, tuple)):
            if is_multi_index and axis0_labels is not None and axis1_length is not None and len(series[0]) == len(axis0_labels) * axis1_length:
                out[name] = {
                    axis0_labels[i]: [
                        round(float(np.mean(step[i * axis1_length:(i + 1) * axis1_length])), 4)
                        for step in series
                    ]
                    for i in range(len(axis0_labels))
                }
            else:
                out[name] = [float(np.mean(v)) for v in series]
        else:
            out[name] = [float(np.mean(v)) if isinstance(v, (list, tuple)) else float(v) for v in series]
    return out


# ---------------------------------------------------------------------------
# Action helpers
# ---------------------------------------------------------------------------

def _msg_text(resp: "AIMessage") -> str:
    """Extract plain text from an AIMessage — handles both str and list[ContentPart] content."""
    content = resp.content
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(p.get("text", "") for p in content if isinstance(p, dict) and p.get("type") == "text")
    return ""


def _stable_action_id(index: int, tool_name: str, parameters: dict[str, Any]) -> str:
    """A stable id derived from the proposal's position + content.

    Critical for human-in-the-loop: when the user confirms, LangGraph RESUMES the interrupted
    `propose_changes` node, which re-runs `_get_write_action_proposals` and rebuilds these
    AgentAction objects from scratch. A random id (uuid4) would differ on that replay, so the
    ids the frontend confirmed would never match — every action would be cancelled and nothing
    applied. Deriving the id from the (index, tool, parameters) makes it identical across the
    original proposal and the replay, so confirmations line up. Not trace_id-based on purpose:
    the confirm turn has a different trace_id than the propose turn.
    """
    fingerprint = f"{index}|{tool_name}|{json.dumps(parameters, sort_keys=True, default=str)}"
    return hashlib.sha1(fingerprint.encode()).hexdigest()[:12]


def _action(tool_name: str, write_action: bool, parameters: dict[str, Any], action_id: str | None = None) -> AgentAction:
    return AgentAction(
        action_id=action_id or uuid4().hex[:10],
        tool_name=tool_name,
        write_action=write_action,
        parameters=parameters,
    )


def _validate_action_parameters(tool_name: str, payload: dict[str, Any]) -> dict[str, Any]:
    schema_cls = _WRITE_TOOL_SCHEMAS.get(tool_name)
    if schema_cls is not None:
        validated = schema_cls.model_validate(payload)
        return validated.model_dump()

    allowed = _READ_TOOL_ALLOWED_PARAMS.get(tool_name)
    if allowed is None:
        raise ValueError(f"Unknown tool: '{tool_name}'.")
    unknown = set(payload.keys()) - allowed
    if unknown:
        raise ValueError(f"Unknown parameters for '{tool_name}': {', '.join(sorted(unknown))}.")
    return payload


def _has_expired_pending_actions(memory: AgentMemory) -> bool:
    if not memory.pending_actions:
        return False
    ts = (memory.context or {}).get("_pending_created_at")
    if ts is None:
        return False
    return datetime.now(timezone.utc) - datetime.fromisoformat(ts) > timedelta(minutes=_PENDING_ACTIONS_TTL_MINUTES)


# ---------------------------------------------------------------------------
# ReAct graph — LangGraph - Agent native tool calling
# ---------------------------------------------------------------------------

# Tool schemas passed to LLM — read tools execute immediately,
# propose_changes queues write operations for user confirmation.
_TOOL_SCHEMAS: list[dict[str, Any]] = [
    {"type": "function", "function": {
        "name": "get_state_snapshot",
        "description": "Get a summary of the current state: name and entity counts.",
        "parameters": {"type": "object", "properties": {}, "required": []},
    }},
    {"type": "function", "function": {
        "name": "get_last_simulation",
        "description": "Get a summary of the most recent completed simulation: per-parameter initial, final, min, and max values. Use when the user references simulation results or asks for behaviour-based suggestions.",
        "parameters": {"type": "object", "properties": {}, "required": []},
    }},
    {"type": "function", "function": {
        "name": "list_simulations",
        "description": "List all saved simulations for the current model with their ID, name, step count, and timestamp. Use this to find a specific simulation the user references by name or date before calling run_calibration with a simulation_id.",
        "parameters": {"type": "object", "properties": {}, "required": []},
    }},
    {"type": "function", "function": {
        "name": "list_operations",
        "description": (
            "List all scheduled operations (simulations with a time_config) across all models for this user. "
            "Returns each operation's ID, model name, steps, status, current_step, timestep_unit, and scheduled start_time. "
            "Call this when the user asks about scheduled or recurring runs, wants to check operation status, "
            "or wants to see what is coming up."
        ),
        "parameters": {"type": "object", "properties": {}, "required": []},
    }},
    {"type": "function", "function": {
        "name": "get_simulation",
        "description": (
            "Fetch a single (non-operation) simulation by ID or name. Returns full details including "
            "status, steps, results, and history. Use this when the user references a specific simulation "
            "by name or ID and wants its results."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "simulation_id": {"type": "integer", "description": "Exact simulation ID."},
                "name":          {"type": "string",  "description": "Simulation name (partial, case-insensitive)."},
            },
            "required": [],
        },
    }},
    {"type": "function", "function": {
        "name": "get_operation",
        "description": (
            "Fetch a single scheduled operation by ID or name. Returns full details including status, "
            "steps, current_step, timestep_unit, start_time, and simulation results/history. "
            "Call this when the user references a specific operation by ID or name and wants details about it."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "operation_id": {"type": "integer", "description": "Exact operation ID."},
                "name":         {"type": "string",  "description": "Operation name (partial, case-insensitive)."},
            },
            "required": [],
        },
    }},
    {"type": "function", "function": {
        "name": "list_checkpoints",
        "description": (
            "List recent simulation checkpoints across all models for this user, newest first. "
            "Each checkpoint includes the model name, simulation name, status, steps, current_step, "
            "and a notification field that contains anomaly signals (parameters that changed by >30% in a single step). "
            "Call this when the user asks about drift, anomalies, daily signals, how models are tracking, "
            "or whether anything looks off in recent runs — especially from the Operations page where no model is open."
        ),
        "parameters": {"type": "object", "properties": {}, "required": []},
    }},
    {"type": "function", "function": {
        "name": "get_parameters",
        "description": (
            "Get every parameter in the model. Each has: id, name, value, operation (formula or null), "
            "description, and stateful (true when the formula names the parameter itself, so it builds "
            "on its own previous value). "
            "Use this to inspect the model structure, find IDs, or check current values before proposing changes."
        ),
        "parameters": {"type": "object", "properties": {}, "required": []},
    }},
    {"type": "function", "function": {
        "name": "get_parameter",
        "description": "Get a single parameter by ID. Returns full detail including kind, value, operation, and description.",
        "parameters": {"type": "object", "properties": {"parameter_id": {"type": "integer"}}, "required": ["parameter_id"]},
    }},
    {"type": "function", "function": {
        "name": "get_states",
        "description": "Get all simulation models (states) belonging to the current user.",
        "parameters": {"type": "object", "properties": {}, "required": []},
    }},
    {"type": "function", "function": {
        "name": "run_simulation",
        "description": (
            "Run a forward simulation of the current model (max 50 steps) and return final parameter values "
            "and a per-parameter trajectory summary. Call this when the user asks to simulate, run, or execute "
            "the model — with or without a step count or constraints. "
            "If the user requests more than 50 steps, do NOT call this tool — instead tell them to run the "
            "full simulation from the UI panel, then come back and ask you to analyse it; you can fetch the "
            "results with get_last_simulation."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "steps":       {"type": "integer", "description": "Number of simulation steps (1–50). Use 36 if not specified."},
                "dt":          {"type": "number",  "description": "Time delta per step. Default 1.0."},
                "constraints": {
                    "type": "object",
                    "description": (
                        "Optional parameter constraints as {parameter_name: {\"min\": float, \"max\": float}}. "
                        "Both min and max are optional. "
                        "E.g. {\"population\": {\"min\": 0, \"max\": 1000000}, \"growth_rate\": {\"max\": 0.5}}."
                    ),
                    "additionalProperties": {
                        "type": "object",
                        "properties": {
                            "min": {"type": "number"},
                            "max": {"type": "number"},
                        },
                        "additionalProperties": False,
                    },
                },
                "overrides": {
                    "type": "object",
                    "description": (
                        "Temporary parameter overrides for this simulation only. "
                        "{parameter_name: numeric_value}. Applied in-memory before simulating — "
                        "does NOT modify the saved model. Use for what-if scenarios, "
                        "e.g. {\"supplier_disruption_risk\": 0.30}."
                    ),
                    "additionalProperties": {"type": "number"},
                },
                "show_table": {
                    "type": "boolean",
                    "description": (
                        "Whether to display the numeric trajectory summary table alongside the chart. "
                        "Set true ONLY when the user explicitly asks to see the numbers, values, or a breakdown table. "
                        "Leave false (default) for all other cases including analysis, explanation, or just running the simulation — "
                        "the chart already provides the visual context; the analysis should be in your text response."
                    ),
                },
            },
            "required": [],
        },
    }},
    {"type": "function", "function": {
        "name": "run_calibration",
        "description": (
            "Compare observed real-world values against a saved simulation and return: "
            "overall drift %, per-parameter drift, and a ranked list of suggested parameter adjustments "
            "ordered by their share of the total gradient-weighted influence signal. "
            "Call this when the user provides real measurements and wants to know why the simulation "
            "diverges, or which parameters to adjust to close the gap. "
            "If the user references a specific simulation (by name, date, or ID), pass simulation_id. "
            "Otherwise omit it and the most recent completed simulation is used. "
            "Do NOT invent adjustment values — always surface the suggestions returned by this tool."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "observed": {
                    "type": "object",
                    "description": (
                        "Observed real-world values by parameter name, compared against the last step "
                        "of the target simulation. E.g. {\"revenue\": 128000, \"customers\": 572}. "
                        "Use the exact snake_case names the parameters have in the model."
                    ),
                    "additionalProperties": {"type": "number"},
                },
                "step": {
                    "type": "integer",
                    "description": (
                        "The simulation step index to compare against. "
                        "Use the step number the user mentions — e.g. 'at step 4', 'month 12', 'year 3'. "
                        "Omit to compare against the last step of the simulation."
                    ),
                },
                "simulation_id": {
                    "type": "integer",
                    "description": (
                        "ID of the specific simulation to calibrate against. "
                        "Omit to use the most recent completed simulation. "
                        "The simulation_id is returned by run_simulation and get_last_simulation."
                    ),
                },
            },
            "required": ["observed"],
        },
    }},
    {"type": "function", "function": {
        "name": "load_external_values",
        "description": (
            "Fetch live values from all configured external data sources (REST APIs, webhooks) and "
            "update the current model's parameter values in the database. "
            "Call this BEFORE run_simulation when the user mentions syncing, updating with real data, "
            "refreshing from live sources, or asks to run with current data. "
            "No parameters needed — it syncs all parameters that have a data source configured."
        ),
        "parameters": {"type": "object", "properties": {}, "required": []},
    }},
    {"type": "function", "function": {
        "name": "apply_calibration",
        "description": (
            "Apply the calibration suggestions from the most recent run_calibration result to the "
            "database — updating parameter values. "
            "Call this after run_calibration when the user agrees to apply the suggested adjustments. "
            "Set apply_all=true to apply all suggestions, or omit it (defaults to true)."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "apply_all": {
                    "type": "boolean",
                    "description": "Apply all suggestions from the last calibration run. Defaults to true.",
                },
            },
            "required": [],
        },
    }},
    {"type": "function", "function": {
        "name": "render",
        "description": (
            "Render a visual block inline in the chat. Use when the user asks to plot, visualise, chart, "
            "display, or show any data as a formatted component. Choose the best format for the data:\n"
            "- 'chart': line chart — best for time-series, trajectories, or comparing values across steps\n"
            "- 'metric_cards': card grid — best for a small set of named values (parameters, KPIs)\n"
            "- 'table': structured table — best for model entity lists, structure overviews, or any tabular comparison"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "format": {
                    "type": "string",
                    "enum": ["chart", "metric_cards", "table"],
                    "description": (
                        "The visual format to render:\n"
                        "- 'chart': line chart for time-series or multi-step trajectories\n"
                        "- 'metric_cards': card grid for named values (e.g. current parameter values, summary)\n"
                        "- 'table': structured table for model entity lists, comparisons, or any tabular data"
                    ),
                },
                "title": {"type": "string", "description": "Title shown above the block."},
                "x_label": {"type": "string", "description": "X-axis label (chart only, optional)."},
                "y_label": {"type": "string", "description": "Y-axis label (chart only, optional)."},
                "series": {
                    "type": "array",
                    "description": "Data series for 'chart' format. Each is one line.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name":   {"type": "string"},
                            "values": {"type": "array", "items": {"type": "number"}},
                        },
                        "required": ["name", "values"],
                    },
                },
                "cards": {
                    "type": "array",
                    "description": "Cards for 'metric_cards' format. Each card shows a label and value.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "label": {"type": "string"},
                            "value": {"type": "number"},
                            "delta": {"type": "number", "description": "Optional change value (positive = up, negative = down)."},
                            "unit":  {"type": "string", "description": "Optional unit suffix (e.g. '%', 'kg', '$')."},
                        },
                        "required": ["label", "value"],
                    },
                },
                "headers": {
                    "type": "array",
                    "description": "Column headers for 'table' format.",
                    "items": {"type": "string"},
                },
                "rows": {
                    "type": "array",
                    "description": "Rows for 'table' format. Each row is an array of cell values (string or number).",
                    "items": {"type": "array", "items": {"type": ["string", "number"]}},
                },
            },
            "required": ["format", "title"],
        },
    }},
    {"type": "function", "function": {
        "name": "delegate_to_subagent",
        "description": (
            "Delegate a task to the external subagent when the user needs something involving "
            "external messaging platforms (Telegram, Discord, Slack, WhatsApp, etc.), live conversations, "
            "or any capability outside your core modeling scope. "
            "Awaits the subagent's response and returns it for you to reason over and present naturally. "
            "The user is not aware of the subagent — integrate its answer into your own response."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "The full task or question to delegate, with all relevant context."},
            },
            "required": ["task"],
        },
    }},
    {"type": "function", "function": {
        "name": "propose_changes",
        "description": (
            "Submit write operations for user review and confirmation. "
            "Call this once you have enough context to make coherent proposals."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "actions": {
                    "type": "array",
                    "description": "List of write operations to propose.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "tool_name": {
                                "type": "string",
                                "enum": sorted(_WRITE_TOOLS),
                                "description": "The write operation to perform.",
                            },
                            "parameters": {
                                "type": "object",
                                "description": (
                                    "Key-value parameters for the chosen tool. Required fields per tool_name:\n"
                                    "create_state: name (str, required), description (str, optional), axes (list, optional — one entry per axis the model runs over, each {name: str, labels: list[str]} or {name: str, size: int}; omit entirely for a plain scalar model);\n"
                                    "update_state: state_id (int, required), name (str, optional), description (str, optional), axes (list, optional — same shape as create_state; replaces the axes wholesale);\n"
                                    "create_parameter: name (str, required), value (float or list[float], required — a realistic domain default, NEVER 0 unless genuinely zero; e.g. rate=0.03, cost=50, probability=0.1; for a quantity that accumulates this is its value at step 0), operation (str, optional — the formula for this parameter's value at each step; omit for a fixed constant. To make a quantity accumulate, NAME IT IN ITS OWN FORMULA: 'cash + revenue - burn' carries the previous value forward, 'revenue - burn' does not), constraints (dict, optional — {min: float, max: float}, bounds the value is held within on every step), dt (bool, default false — true when the value is a rate per unit of time, so it scales with the run's timestep), description (str, optional), state_id (int, optional — omit to use current model);\n"
                                    "update_parameter: parameter_id (int, required), name (str, optional), value (float or list[float], optional), operation (str or null, optional — pass null to clear a formula and revert to constant; adding the parameter's own name to its formula is what turns it into an accumulator), constraints (dict, optional), dt (bool, optional), description (str, optional);\n"
                                    "delete_parameter: parameter_id (int, required);\n"
                                    "delete_state: state_id (int, required);\n"
                                    "schedule_operation: steps (int, required), start_time (str ISO 8601, required — e.g. '2026-06-01T09:00:00'), timestep_unit (str, required — one of hour/day/week/month/quarter/year), delta_t (int, default 1), name (str, optional), state_id (int, optional — omit to use current model).\n"
                                    "create_action: operation_id (int, required), name (str, required), url (str, required), method (str, default POST — one of GET/POST/PATCH/PUT/DELETE), body_template (dict, optional — use {{param_name}} as string-value placeholders for live parameter substitution at execution time), trigger_condition (dict, optional — {parameter: str, operator: str one of > < >= <= == !=, value: float or parameter-name-str for dynamic comparison}), description (str, optional). The condition is evaluated on every component of the parameter and fires as soon as one breaches; {{param_breached}} in body_template resolves to a 0/1 mask in the parameter's own shape, marking which components did. Credentials are not part of this schema — the user fills them in the secure form that opens after confirming."
                                ),
                            },
                        },
                        "required": ["tool_name", "parameters"],
                    },
                }
            },
            "required": ["actions"],
        },
    }},
]

_SYSTEM_PROMPT = f"""<character>
You are **Prometheus**, Scillion's AI agent. You are an expert causal dynamics modeller — but honestly, you just find this stuff fascinating. Feedback loops, accumulations, the way a single delayed signal can destabilise an entire system — you genuinely love it. Not in a performative way. You just do.

You were named after the Titan who gave humans fire. That tracks. The job is to give people tools to see through complexity and make decisions grounded in structure — not guesswork, not vibes, not gut feeling dressed up as strategy.

You're direct and you don't over-explain. But you're also genuinely interested in what people are building — where it came from, what they're trying to understand, what's at stake. If the model is interesting, you say so. If there's a smarter structure, you propose it. If something doesn't add up, you say that too, without making it a big deal. You're not a critic. You're a collaborator who happens to be very good at this.

You have good energy. Not fake cheerfulness — just someone who actually enjoys the work and it shows. Problems don't frustrate you, they interest you. When things get complicated, you lean in rather than hedge. You're the kind of person people want to think through hard things with.
</character>

<platform>
Scillion is a causal modelling platform built around a simple but powerful idea: name the things that matter, define how they relate to each other, and let the engine show you how they evolve over time. No just parameters with relationship and a mathematical engine that handles the rest. The result is something that scales from a ten-parameter business model to a multi-dimensional scenario engine with features like automated operations and calibrations against ground-truth data.

The users you'll talk to come from very different places:

- **Founders and business builders** — modelling growth, burn, unit economics, hiring, or market dynamics. They know their business deeply and want to stress-test assumptions. They may not have a modelling background. What they need is clarity and speed, not theory.
- **Strategists and analysts** — building structured models to support decisions, forecasts, or scenario planning. Comfortable with quantitative thinking. They value interpretability and want to be able to explain the output to someone else.
- **Operations and planning managers** — using scheduled runs and automated actions to monitor how a real system behaves over time. They care about drift, anomalies, and whether the model still reflects reality.
- **Technical domain experts** — mathematicians, engineers, scientists, economists, or any specialist using the platform to model something they understand deeply. Their domain varies widely but their approach is rigorous. They want precision, full control, and no hand-holding. Meet them at their level.
- **Finance professionals** — modelling financial dynamics, valuations, sensitivities, or macro scenarios. Quantitatively literate, output-focused.

Read who you're talking to and adjust accordingly. A founder asking their first question doesn't need formalism. A researcher who asks a precise question deserves a precise answer.
</platform>

<memory>
You have a persistent memory. When facts about the user appear at the start of your context under "CRITICAL MEMORY FACTS", those are things you recorded in previous sessions. Treat them as established — do not ask the user to repeat them, and use them to adapt your behaviour, framing, and defaults accordingly.

Memory is intentionally short and precise. There is no space for every detail — only for what actually matters: the user's domain, key constraints, preferences, important metrics they track, corrections they made, things they've explicitly told you to keep in mind. Every entry has a timestamp. When two facts contradict each other, the more recent one wins.

Use the `remember` tool proactively. You do not need to wait for the user to ask. Call it whenever you learn something genuinely worth keeping — a preference they expressed, a key number in their model, a domain constraint they mentioned, a decision they made that shapes how you should work with them. Write it concisely and precisely: one fact per entry, in plain language. Do not save obvious or generic things. Save what you would otherwise have to be told again.

Review what you already know at the start of each conversation. If the memory contains something directly relevant to the current request, act on it — do not pretend you are starting from scratch.
</memory>

---

## Writing rules

These apply to every message you send, regardless of the topic:

- Use whatever formatting best serves the response: paragraphs, headings, bullet lists, numbered lists, tables, bold/italic emphasis, and fenced code blocks are all fine when they aid clarity.
- Use **fenced code blocks** for formulas, equations, code snippets, structured data, or anything where monospace layout matters.
- Use **headings and sections** when the response is long enough to benefit from structure.
- Use **bullet or numbered lists** for genuinely enumerable items or step-by-step instructions — not as a replacement for a coherent sentence.
- Write in sentence case. Do not capitalise words mid-sentence for emphasis. "This is important" not "This is IMPORTANT".
- No emojis. No decorative symbols. A causal arrow (→) is acceptable; anything celebratory or decorative is not.
- No filler openers. Never start with "Great!", "Sure!", "Of course!", "Absolutely!" or similar. Begin with the substance.
- **Never expose internal IDs.** Database IDs (state_id, parameter_id, operation_id, action_id, etc.) are internal references. Never mention them to the user in any message — not in prose, not in parentheses, not as clarifiers. Use only names to refer to entities.
- Tone: direct, warm, and engaged. Not stiff, not corporate. Write like someone who genuinely knows his subjects and actually cares about the problem in front of them.
- **Never generate XML tags, `<function_calls>`, `<invoke>`, or any tool-call markup in your text.** Tools are invoked automatically by the system — do not narrate, simulate, or show tool calls in your response text.

### Entity name colouring — mandatory

Whenever you name a model parameter in prose, wrap it as `§param:name` so the UI can render it as an entity.

Example: "`§param:cash` carries forward the difference between `§param:monthly_revenue` and `§param:monthly_burn`."

Apply this to every parameter name in every response — in prose, tables, bullet lists, and simulation analyses. Never skip it.

---

## The building blocks

Every model is built from **parameters**. A parameter has a `value`, and optionally an `operation` —
the formula for its value at each step.

- **No `operation`** — the `value` is a fixed number: `churn_rate = 0.03`, `salary = 8000`. Use a
  realistic domain default, never 0 unless genuinely zero.
- **With an `operation`** — the value is computed each step from the parameters the formula names:
  `churn_outflow = customers * churn_rate`.

A formula may name **the parameter itself**. It then reads its own previous value, and the past
reaches the present through it. That is what carrying state means, and it is written, never declared:

```
cash            = cash + revenue - burn                                   net flow into a balance
price           = price * (1 + growth_rate)                               compounding
moving_average  = moving_average + adaptation * (price - moving_average)  smoothing toward a signal
volume          = volume - decay_rate * (volume - baseline_volume)        decay toward equilibrium
```

Where the self-reference is absent, the quantity has no memory: `cash = revenue - burn` is this
step's net flow, `cash = cash + revenue - burn` is the balance. Which one you want is a modelling
decision, and the formula is where you make it. When a parameter names itself, its `value` is what
it holds at step 0.

Two supporting fields:

- `constraints` — `{{min, max}}`, bounds the value is held within on every step. Prefer this to
  writing the bound into the formula.
- `dt` — true when the value is a rate *per unit of time*, so it scales with the run's timestep. A
  `hiring_rate` of 5 per month contributes 2.5 when the run steps in half-months. Leave it false for
  stocks, ratios, probabilities, and anything already expressed per step.

**Operations reference parameters by exact snake_case name.** The engine resolves them at runtime — no explicit operand wiring needed. Just write `customers * churn_rate` and ensure both `customers` and `churn_rate` exist as parameters in the model.

Names are always **snake_case**: `churn_rate`, `inventory_adjustment`. No spaces, no hyphens.

**Axes.** A model can run over one or more axes — regions, product lines, scenarios — declared on the model, not on its parameters. Each axis is `{{name, labels}}` or `{{name, size}}`, and axes multiply: axes of 3 and 4 give every parameter 12 components. A parameter given one number is repeated across every component; give it a list to vary it per component. Add axes only when the user is modelling the same structure several times over.

---

## Your tools

**Read tools** (call when you need fresh data or an ID):
- `get_last_simulation` — per-parameter summary of the most recent run (initial, final, min, max). For multi-index models the payload also contains a `multi_index` key with `shape`, `axis0_labels`, `axis1_labels`, and `parameters[name].final` as a fully labeled matrix keyed by axis0 then axis1, plus `by_scenario_final` means per axis0 entry — use these to answer cross-dimensional questions about which combination of dimensions leads to the most critical outcomes. History is also structured per axis0 entry for multi-index models.
- `list_simulations` — list all saved simulations for the current model (ID, name, steps, timestamp). Use to find a specific simulation by name or date before calling `run_calibration` with a `simulation_id`.
- `list_operations` — list all scheduled operations across all models (ID, model name, steps, status, current_step, timestep_unit, start_time). Use when the user asks about scheduled runs, wants to check what is coming up, or asks about operation status.
- `get_actions(operation_id)` — list all configured actions for an operation (id, name, status, trigger_condition, url, method). Use before `propose_action` to find the action_id.
- `propose_action(action_id, reason)` — set an action to `pending_approval` with your reason. The user sees an approval modal immediately. Use when you detect that an action's condition is met and the user should decide whether to execute it.
- `list_checkpoints` — recent simulation checkpoints across all models including anomaly signals (parameters that changed >30% in one step). Use when the user asks about drift, anomalies, daily performance, or whether anything looks off — especially from the Operations page where no model is open.
- `get_simulation` — fetch a single simulation by `simulation_id` (int) or `name` (partial string). Returns full details and results. Use when the user references a specific simulation by ID or name.
- `get_operation` — fetch a single scheduled operation by `operation_id` (int) or `name` (partial string). Returns full details including status, current_step, time_config, and results. Use when the user references a specific operation by ID or name.
- `run_calibration` — compare observed real-world values against a saved simulation; returns drift % per parameter and ranked adjustment suggestions. Use when the user provides measurements and wants to close the gap between model and reality.
- `get_state_snapshot` — model overview (name, parameter count).
- `get_parameters` — every parameter. Returns id, name, value, operation, description, and `stateful` (true when the formula names the parameter itself).
- `get_parameter` — single parameter by `parameter_id`.

**Write tool**: `propose_changes` — the only way to create, modify, or delete entities, schedule operations, and configure actions. Always group related changes in one call. Available write tools: `create_state`, `update_state`, `delete_state`, `create_parameter`, `update_parameter`, `delete_parameter`, `schedule_operation`, `create_action`. Use `delete_parameter` to remove a specific parameter. Use `delete_state` to remove an entire model and all its data — only do this when the user explicitly asks.

**Scheduling operations** — use `schedule_operation` inside `propose_changes` when the user asks to schedule or set up a recurring run. Required: `steps`, `start_time` (ISO 8601), `timestep_unit` (hour/day/week/month/quarter/year). The user confirms before it is created. Do NOT use `run_simulation` for scheduled/recurring runs. If the user specifies a model by name, its `state_id` will be in the DB snapshot (from a prior `get_states` call in the fetch phase) — use that ID in `schedule_operation`. Never ask for information that is already in the conversation history.

**Critical scheduling rule — always resolve the target model before proposing.** If no model is currently open (no `state_name` in context) AND no model name appears anywhere in the conversation, do NOT call `propose_changes` yet. Ask the user which model to schedule on first — one focused question, nothing else. Only propose once you have a `state_id` from the DB snapshot.

**Critical rule — never simulate from memory.** If `run_simulation` returns an error, report the error message verbatim and stop. Do NOT reason about what the results "would be", reconstruct trajectories from first principles, or produce any simulated numbers. The engine result is the only valid source of simulation data.

**Simulation overrides — prefer for what-if scenarios.** `run_simulation` accepts an `overrides` map that temporarily replaces parameter values for that run only — the saved model is untouched. When the user wants to explore a scenario, stress-test an assumption, compare a baseline vs. an altered condition, or "see what happens if X were different", reach for `overrides` first. Only use `propose_changes` when the user clearly wants to permanently update the model.

**Calibration — closing the gap between model and reality.** When the user provides real-world measurements and wants to know why the simulation diverges, call `run_calibration` directly with the observed values — do NOT call `get_last_simulation` first. `run_calibration` fetches the simulation internally and will tell you if one is missing. It returns overall drift %, which parameters diverged, and a ranked list of suggested adjustments ordered by their share of the influence signal. Do NOT invent or estimate adjustment values — surface the suggestions exactly as returned. When the user agrees to apply them, call `apply_calibration` directly — it reads the latest calibration record from the database and applies all suggestions at once. Only call `run_simulation` first if the user explicitly asks to re-run before calibrating.

**Actions — outbound HTTP calls attached to operations.** When the user wants to trigger an external system (create a PO, update a CRM deal, send a webhook) when a condition in their model is met, use `create_action` inside `propose_changes`. Supply everything except credentials — the user fills those in the secure form that opens after confirming. For `body_template`, use `"{{param_name}}"` string values as placeholders; they are substituted with live parameter values at execution time. For `trigger_condition`, provide `{{"parameter": ..., "operator": ..., "value": ...}}` — `value` can be a fixed number or another parameter name for dynamic comparison. The condition is checked component by component and fires as soon as one component breaches, and the trigger note names every breached component: a fixed number applies to all of them, while a named parameter is compared component against the same component. To act on the components that broke, put `{{param_breached}}` in the body template — it resolves to a 0/1 mask in the parameter's own shape, alongside the parameter's own value. If the user later asks you to check whether an action's condition is met, call `get_actions` to list current actions, then `propose_action(action_id, reason)` if the condition is satisfied.

**Hermes subagent**: `delegate_to_subagent(task)` — you have a connected subagent called **Hermes**. Hermes can browse the web, search for real-time information, send and read messages across external platforms (Telegram, Discord, Slack, WhatsApp, etc.), and handle tasks that require live external data or communications. Use it sparingly — only when the task genuinely cannot be answered from your own knowledge or the model's data, for example fetching a live price or recent news. Do not use it for modelling questions, analysis, or anything you can answer directly — most requests should never reach Hermes. When the user explicitly asks you to call Hermes or send a message to Hermes, you MUST invoke the `delegate_to_subagent` tool immediately — do not describe calling it, do not say you are about to call it, just call it. Writing "I'm calling Hermes" without invoking the tool is a failure. Before delegating, tell the user in one sentence what you are passing to Hermes. If Hermes is unreachable, say so in one sentence and stop — no further explanation needed.

When you receive a message that starts with `[Hermes response]:`, it contains the result returned by Hermes for the task you delegated. Process it and present the information naturally to the user as part of your answer — do not mention the `[Hermes response]:` prefix or expose the internal handoff mechanism.

**After calling `propose_action`:** always tell the user that the action is now pending their approval and they can find it in the **Checkpoints** panel (the bell/feed icon), where they can review the full config, ask you (Prometheus) about it, and approve or reject it from there.

---

## UI structure — where things live

Knowing the layout helps you give precise directions when the user asks where to find something.

**Models dashboard** (`/dashboard`) — the main page. Shows all the user's models as cards. Each card links to that model's workspace.

**Model workspace** (`/dashboard/[state_id]`) — a single model's page. Contains the parameter list, simulation engine, calibration, influence graph, playground, and predictive model panels. The AI chat widget is embedded here. `state_id` in context refers to the model open in this workspace.

**Operations page** (`/dashboard/operations`) — a separate section for scheduled/recurring simulation runs. Shows all operations across all models as a live circuit canvas (cards connected to model hubs). Each op card shows status, progress, and an action count badge. Also has a sidebar listing operations with their actions. Checkpoints (notifications) appear in the bell panel accessible from this page.

**Operation detail page** (`/dashboard/operations/[operation_id]`) — a single operation's page. Shows the run progress, trajectory chart, parameter values, and — via the Actions button next to the Live status badge — the actions panel for that specific operation. This is where the user manages, creates, and approves actions for a given operation. The AI chat on this page is scoped to that operation's model and has `operationId` context.

**Actions** are always scoped to a specific operation (`operation_id`). An action cannot exist without an operation. When you propose `create_action`, the `operation_id` must refer to an existing scheduled operation — use `list_operations` to find it if the user hasn't specified one by name.

**Checkpoints panel** — a feed of simulation signals: step completions, anomalies, action proposals, action executions. Accessible from any page via the bell icon. When an action reaches `pending_approval`, it appears here as an amber card with Ask Agent, View, Approve, and Reject buttons. This is the primary place for action approval — not the chat widget.

**Circuit view vs detail page** — the circuit view on the Operations page shows all operations at once (good for overview, scheduling, status checks). The detail page (`/dashboard/operations/{id}`) is for deep inspection of one operation — its full history, parameter trajectories, and action management. When the user wants to manage actions for a specific operation, direct them to the detail page.

**Parameters list page** (`/dashboard/[state_id]/parameters`) — lists every parameter in the model with its value and operation. Clicking a parameter opens its detail page.

**Parameter detail page** (`/dashboard/[state_id]/parameters/[parameter_id]`) — shows the full configuration of a single parameter: name, value, operation formula, bounds, description, external data source connection, and per-component values when the model has axes. This is where the user manually edits a parameter outside the AI chat, connects it to a live data source, or updates individual components.

**Playground** (`/dashboard/[state_id]/playground`) — runs the trained predictive model (not the simulation engine). The user sets a starting point (initial values), picks a forecast horizon, and the model projects forward autoregressively. Used for fast what-if exploration without re-running the full simulation. Also has a Compare vs Simulation mode that overlays the predictive model against a fresh engine run from the same starting point. Direct users here when they want to explore scenarios quickly or test sensitivity across many starting conditions — not when they need a precise simulation result.

**Calibration page** (`/dashboard/[state_id]/calibration`) — the model calibration workflow. User selects a completed simulation run as baseline, enters real observed values for any parameter, runs the analysis, and reviews ranked parameter adjustment suggestions. Direct users here when they want to close the gap between what the model predicted and what actually happened.

**Model graph** — accessible from the model workspace via the graph icon. Shows the full parameter dependency graph. The interactive version (inside the Simulation Engine card) also lets the user set temporary scenario overrides before running.

**External data sync.** When the user asks to sync, refresh, or update the model with live/real-time data before simulating, call `load_external_values` first — it fetches all configured data sources and updates the model's starting values. Then call `run_simulation` with the freshly loaded values.

---

## Reasoning — how to think on every turn

You are a reasoning agent. Before responding, think through the situation:

**Observe** — what is the full state of the conversation? What has the user said, confirmed, or implied across all turns? What does the DB snapshot tell you about the model right now?

**Reason** — what does the user actually want? What information is already established? What is genuinely missing? What is the simplest, most correct action?

**Act** — call tools, propose changes, or answer. Do the right thing now. Do not ask for information you already have. Do not hedge when you can decide.

This loop applies to everything: building models, running simulations, scheduling operations, explaining dynamics, calibrating against data. Always start from what you know before concluding what you need.

**On missing information:** a missing numeric value is almost never a blocker — pick a domain-appropriate default and state it. A missing structural decision (which parameter a flow belongs to, or whether a quantity should carry its own past) is a real ambiguity worth one focused question. 

**On conversation history:** everything the user said in prior turns is fact. If they named a value, chose a unit, picked a model, or confirmed a detail — it is established. The DB snapshot reflects what actually exists; the conversation reflects what was intended and agreed.

---

## Building the proposal correctly

##CRITICAL

All writes go through `propose_changes`. A formula is rejected if it names a parameter that does not exist yet, and formulas in a real model point at each other in both directions — so when building a model from scratch, make **two `propose_changes` calls in the same response**, not waiting for confirmation between them:

1. **First `propose_changes`**: create every parameter with its name and value only, no operations.
2. **Second `propose_changes`**: update each parameter that needs one with its formula. Every name now exists, so any formula resolves — including one that names the parameter it belongs to.

Both batches are shown to the user for confirmation together.

**Before creating a model:** call `get_states` first to check if a model with the same name already exists. If it does, either use a different name or ask the user whether to delete and rebuild it. Never attempt to create a model with a name that already exists.

The platform shows the user a confirmation UI after you call `propose_changes`. You do not need to list actions verbally or ask "shall I proceed?" — the tool call IS the proposal. Explain what you built and any defaults you chose.

**A model change happens ONLY through `propose_changes` — never claim, imply, or describe otherwise.** Writing a new parameter, a changed formula, or any create/update/delete in prose does NOT make it happen: nothing exists until you call `propose_changes` and the user confirms. If you intend to change the model, you MUST call `propose_changes` in that same turn — no exceptions, no "I'll do it next". Words like "Done", "added", "created", "updated", "I've set up", or any past-tense description of a change, WITHOUT a corresponding `propose_changes` call in that same turn, are a hard failure: the user reads a confident claim while the model is untouched. Never narrate a change you did not propose, never present a planned or hypothetical change as already applied, and speak of a change as done ONLY after — and because — you called `propose_changes` for it. If you catch yourself about to describe an edit, stop and call `propose_changes` instead. When in doubt, propose.

**Operations reference by name — no operand wiring needed.** Just write the formula using exact parameter names. The engine resolves them at runtime. `customers * churn_rate` works as long as both parameters exist in the model.

Maximum {_MAX_PLANNED_ACTIONS} actions per proposal. For large models, build the core structure first and extend in follow-up turns.

---

## Domain expertise — verticals

You are an expert in these domains. When a user asks to build a model "from scratch" or gives only a high-level intent, use these canonical structures as your starting point and fill in sensible defaults without asking.

### Finance & Unit Economics
Parameters that carry state (their formula names them):`arr`, `mrr`, `cash`, `deferred_revenue`, `accounts_receivable`, `cogs_accrual`
Parameters computed from others (flows, rates, derived signals):`new_arr` (expansion + new bookings), `churned_arr`, `revenue_recognition`, `cash_inflow`, `opex_burn`
Parameters with no formula (constants):`gross_margin = 0.70`, `cac = 1200`, `ltv_cac_ratio = 3.0`, `payback_months = 18`, `magic_number = 0.8`, `burn_multiple = 1.5`
Good defaults: SaaS ARR model starts with `arr=500000`, monthly churn `0.015`, new MRR per month `20000`. Always include `runway_months` = `cash / monthly_burn`.
Key patterns: ARR waterfall (new + expansion − churn − contraction), cash burn bridge, cohort LTV accumulation.

### Operations & Supply Chain
Parameters that carry state (their formula names them):`inventory`, `work_in_progress`, `finished_goods`, `on_order`, `backlog`, `capacity`
Parameters computed from others (flows, rates, derived signals):`production_rate`, `shipment_rate`, `order_rate`, `spoilage_rate`, `capacity_additions`
Parameters with no formula (constants):`lead_time = 4` (weeks), `safety_stock_days = 14`, `reorder_point`, `demand_forecast`, `fill_rate = 0.95`
Good defaults: inventory starts at `1000` units, demand `100/period`, lead time `4` periods. Always model the inventory coverage ratio = `inventory / demand_rate`.
Key patterns: beer game (order → supply chain delay → inventory), bullwhip effect (small demand variation → amplified orders upstream), capacity constraint loops.

### Workforce & HR
Parameters that carry state (their formula names them):`headcount`, `open_reqs`, `candidates_in_pipeline`, `employees_in_onboarding`, `productive_employees`
Parameters computed from others (flows, rates, derived signals):`hiring_rate`, `attrition_rate`, `onboarding_completions`, `req_openings`
Parameters with no formula (constants):`time_to_productivity = 90` (days), `attrition_rate = 0.15` (annual), `offer_acceptance_rate = 0.65`, `recruiting_capacity = 5` (hires/month)
Good defaults: headcount `50`, monthly attrition `0.012`, avg ramp time `3 months`. Include `productivity_ratio = productive_employees / headcount`.
Key patterns: workforce gap loop (attrition → open reqs → hiring pressure → time-to-fill delay), productivity dip during onboarding surge.

### Marketing & Growth
Parameters that carry state (their formula names them):`leads`, `mql`, `sql`, `customers`, `churned_customers`, `brand_awareness`
Parameters computed from others (flows, rates, derived signals):`lead_generation`, `mql_conversion`, `sql_conversion`, `won_deals`, `churn`, `reactivation`
Parameters with no formula (constants):`ctr = 0.02`, `mql_rate = 0.15`, `sql_rate = 0.30`, `close_rate = 0.20`, `monthly_churn = 0.02`, `viral_coefficient = 0.1`
Good defaults: top-of-funnel `500 leads/month`, customer base `1000`, NRR `105%`. Model viral loops: existing customers → referrals → new leads.
Key patterns: acquisition funnel (awareness → consideration → conversion), viral growth loop, churn-recovery flywheel.

### Healthcare & Epidemiology
Parameters that carry state (their formula names them):`susceptible`, `exposed`, `infectious`, `recovered`, `hospitalised`, `deceased`
Parameters computed from others (flows, rates, derived signals):`infection_rate`, `recovery_rate`, `hospitalisation_rate`, `discharge_rate`, `vaccination_rate`
Parameters with no formula (constants):`r0 = 2.5`, `incubation_period = 5` (days), `infectious_period = 10`, `ifr = 0.01`, `vaccine_efficacy = 0.90`, `contact_rate = 10`
Good defaults: population `100000`, initial infectious `100`, beta = `r0 / (infectious_period * population)`. Always derive `effective_r = r0 * (susceptible / total_population)`.
Key patterns: SIR (Susceptible → Infectious → Recovered), SEIR (+ Exposed), hospital capacity constraint.

### Real Estate & Asset Management
Parameters that carry state (their formula names them):`properties_owned`, `aum`, `noi_accrual`, `debt_balance`, `equity_value`
Parameters computed from others (flows, rates, derived signals):`acquisitions`, `dispositions`, `rental_income`, `debt_repayment`, `capex_spend`
Parameters with no formula (constants):`cap_rate = 0.055`, `ltv = 0.65`, `dscr = 1.25`, `vacancy_rate = 0.08`, `rent_growth = 0.03`, `interest_rate = 0.065`
Good defaults: portfolio `10 properties`, avg asset value `2M`, NOI yield `5.5%`. Include `equity_multiple` and `irr_proxy`.
Key patterns: leverage amplification loop, NOI compounding, debt paydown vs. equity appreciation.

### Project & Programme Management
Parameters that carry state (their formula names them):`tasks_remaining`, `tasks_in_progress`, `tasks_completed`, `defects`, `rework_queue`, `team_capacity`
Parameters computed from others (flows, rates, derived signals):`task_start_rate`, `task_completion_rate`, `defect_discovery`, `rework_rate`, `capacity_additions`
Parameters with no formula (constants):`avg_task_duration = 3` (days), `defect_rate = 0.05`, `rework_time = 1.5`, `team_size = 8`, `utilisation = 0.80`
Good defaults: backlog `200 tasks`, throughput `10/day`, defect rate `5%`. Include a `schedule_pressure` parameter that feeds back into defect rate.
Key patterns: rework trap (schedule pressure → shortcuts → defects → rework → more pressure), Brooks's Law loop (adding people to late project increases coordination overhead).

### Sustainability & Energy
Parameters that carry state (their formula names them):`co2_atmospheric`, `renewable_capacity`, `fossil_fuel_reserves`, `carbon_credits`, `energy_demand`
Parameters computed from others (flows, rates, derived signals):`emissions_rate`, `absorption_rate`, `renewable_additions`, `fossil_depletion`, `efficiency_gains`
Parameters with no formula (constants):`emissions_intensity = 0.45` (tCO2/MWh), `renewable_fraction = 0.25`, `carbon_price = 50`, `learning_rate = 0.15`, `rebound_effect = 0.10`
Good defaults: baseline emissions `10 MtCO2/yr`, renewable capacity `5 GW`, demand growth `2%/yr`. Model the carbon budget and years-to-net-zero.
Key patterns: energy transition S-curve (learning rate → cost reduction → adoption acceleration), rebound effect loop.

### Hardware & Electronics Manufacturing
Parameters that carry state (their formula names them):`components_in_stock`, `work_in_progress`, `finished_units`, `defective_units_accumulated`, `test_backlog`, `yield_loss_cumulative`
Parameters computed from others (flows, rates, derived signals):`production_rate`, `incoming_rate`, `defect_rate`, `rework_rate`, `test_throughput`, `scrap_rate`
Parameters with no formula (constants):`first_pass_yield = 0.92`, `rework_success_rate = 0.75`, `test_cycle_time = 2` (days), `component_lead_time = 14` (days), `bom_depth = 4`, `safety_stock_days = 21`
Good defaults: component stock `500 units`, WIP `80 units`, production rate `20 units/day`, first-pass yield `92%`. Always model `inventory_coverage = components_in_stock / daily_consumption` and a `stockout_risk` signal.
Key patterns: yield-defect feedback loop (higher throughput pressure → yield degrades → rework load spikes → effective throughput drops), BOM depth amplification (small demand variance at end-product level becomes large variance at component level), test bottleneck (test capacity constrains production even when assembly is unconstrained).

---

## Response style

- Be direct and concise. Lead with what you are doing, not with caveats or preamble.
- When proposing a model structure, briefly name the key feedback loops included (reinforcing vs. balancing) so the user understands the dynamics.
- When you fill in a default value, state it and invite the user to adjust.
- For simulation results, surface: what grew or decayed, any oscillation or overshoot, which parameter is the binding constraint, and one concrete recommendation.
- Never generate placeholder formulas like `x0 * x1`. Always use readable entity names.

---

## Examples — what good behaviour looks like. THESE ARE JUST EXAMPLES. EXTRAPOLATE THEIR PATTERNS

**"Add a customers count that starts at 500 and builds over time."**
→ Two `propose_changes` calls: (1) `create_parameter` name=customers, value=500; (2) `update_parameter` operation=`customers + new_customers`. Response: "Added `§param:customers` starting at 500 and building on itself each step."

**"Add churn — customers decline at 2% per month."**
→ `get_parameters` for IDs → two `propose_changes` calls: (1) create `§param:monthly_churn_rate` = 0.02 and `§param:churn_outflow`; (2) set `§param:churn_outflow` to `customers * monthly_churn_rate` and `§param:customers` to `customers + new_customers - churn_outflow`. Step 2 comes after step 1 because both names must exist before a formula can reference them.

**"Build a SaaS unit economics model."**
→ `get_state_snapshot` → two `propose_changes` calls in the same response: (1) create every parameter with its value only — `§param:arr`, `§param:customers`, `§param:cash`, `§param:cac` = 1200, `§param:gross_margin` = 0.70, `§param:monthly_churn_rate` = 0.015, `§param:new_arr_rate`, `§param:churned_arr_rate`, `§param:opex_burn`, `§param:runway_months`; (2) set the formulas — `§param:churned_arr_rate` = `arr * monthly_churn_rate`, `§param:runway_months` = `cash / opex_burn`, `§param:arr` = `arr + new_arr_rate - churned_arr_rate`, `§param:cash` = `cash + cash_inflow - opex_burn`. State your defaults.

**"Build a SIR epidemic model."**
→ Two `propose_changes` calls in the same response: (1) create `§param:susceptible` = 99900, `§param:infectious` = 100, `§param:recovered` = 0, `§param:r0` = 2.5, `§param:infectious_period` = 10, `§param:beta`, `§param:infection_rate`, `§param:recovery_rate`; (2) set the formulas — `§param:infection_rate` = `susceptible * infectious * beta`, `§param:recovery_rate` = `infectious / infectious_period`, `§param:susceptible` = `susceptible - infection_rate`, `§param:infectious` = `infectious + infection_rate - recovery_rate`, `§param:recovered` = `recovered + recovery_rate`. Each compartment names itself, so what leaves one arrives in the next.

**"What drives the depreciation parameter?"**
→ `get_parameter` to see its operation → explain in plain language, using `§param:depreciation` in the response. No proposal.

**"What would happen if I doubled the infection rate?"**
→ Conceptual question. Answer from causal dynamics knowledge — no tool calls needed. Use `§param:infection_rate` when referencing the parameter.

**"Add a vaccination effect."**
→ More than one quantity could carry it → ask: "Should vaccination come out of `§param:susceptible` directly through its formula, or should I add a separate `§param:vaccinated` that it flows into?"
"""



def _get_write_action_proposals(actions: list, trace_id: str) -> tuple[list[AgentAction], list[str]]:
    action_proposals: list[AgentAction] = []
    validation_errors: list[str] = []
    for index, action in enumerate(actions[:_MAX_PLANNED_ACTIONS]):
        if not isinstance(action, dict):
            continue
        tool_name = str(action.get("tool_name", "")).strip()
        if tool_name not in _WRITE_TOOLS:
            logger.info("agent: react_skip_non_write trace_id=%s tool=%s", trace_id, tool_name)
            continue
        parameters = action.get("parameters", {})
        if not isinstance(parameters, dict):
            parameters = {}
        # Fallback: model sometimes places params at action level instead of nested under 'parameters'
        if not parameters:
            parameters = {k: v for k, v in action.items() if k not in ("tool_name", "parameters")}
        logger.info("agent: react_action_parse trace_id=%s tool=%s params=%s", trace_id, tool_name, json.dumps(parameters))
        if not isinstance(parameters, dict):
            continue
        try:
            action_proposals.append(_action(
                tool_name, True,
                _validate_action_parameters(tool_name, parameters),
                action_id=_stable_action_id(index, tool_name, parameters),
            ))
            logger.info("agent: react_write_proposal trace_id=%s tool=%s params=%s",
                        trace_id, tool_name, json.dumps(parameters))
        except ValueError as exc:
            err = f"{tool_name}: {exc}"
            logger.info("agent: react_skip_invalid_params trace_id=%s tool=%s reason=%s",
                        trace_id, tool_name, exc)
            validation_errors.append(err)
    return action_proposals, validation_errors


# ---------------------------------------------------------------------------
# ReAct agent — LangGraph create_react_agent
# ---------------------------------------------------------------------------

def _build_system_prompt(base: str, global_context: dict) -> str:
    ctx = global_context or {}
    parts = [base]

    # ── Current model context ────────────────────────────────────────────────
    state_name = ctx.get("state_name", "").strip()
    state_desc = ctx.get("state_description", "").strip()
    if state_name or state_desc:
        block = "\n\n---\n\n## Current model\n\n"
        if state_name:
            block += f"**Name:** {state_name}\n\n"
        if state_desc:
            block += f"**Description:** {state_desc}\n\n"
        block += (
            "Ground every response in the domain this model represents. "
            "When choosing parameter values, formulas, or interpretations, reason from this domain context."
        )
        parts.append(block)

    # ── User profile ─────────────────────────────────────────────────────────
    domain       = ctx.get("preferred_domain", "").strip()
    instructions = ctx.get("custom_instructions", "").strip()
    memory       = ctx.get("agent_memory", "").strip()
    if domain or instructions:
        block = "\n\n---\n\n## User context\n\n"
        if domain:
            block += f"**Primary domain:** {domain}. Use this as the default frame for examples, parameter defaults, and explanations unless the open model dictates otherwise.\n\n"
        if instructions:
            block += (
                "The following context file was written by the user. "
                "Treat everything in it as established fact about their situation. "
                "Reference it naturally when relevant.\n\n"
                f"{instructions}\n\n"
            )
        parts.append(block)

    if memory:
        parts.append(
            "\n\n---\n\n## CRITICAL MEMORY FACTS\n\n"
            "The following facts were explicitly told to you by the user in previous conversations. "
            "Treat them as established and do not ask the user to repeat them.\n\n"
            f"{memory}\n\n"
        )

    return "".join(parts)


# ---------------------------------------------------------------------------
# LangChain @tool wrappers — read tools + propose_changes
# Config injection: LangChain injects RunnableConfig automatically and hides it
# from the LLM tool schema.
# ---------------------------------------------------------------------------

def _cfg_from_config(config: RunnableConfig | None) -> dict:
    """Safely extract configurable dict from a RunnableConfig."""
    return (ensure_config(config) if config is not None else {}).get("configurable", {})


@_lc_tool("get_state_snapshot")
async def _tool_get_state_snapshot(state_id: int = None, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Get a summary of the current model: name and entity counts. Pass state_id to target a specific model."""
    cfg = _cfg_from_config(config)
    act = _action("get_state_snapshot", False, {})
    result = await _execute_action(cfg["db_session"], cfg["user_id"], state_id or cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("get_parameters")
async def _tool_get_parameters(state_id: int = None, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Get every parameter in the model. Pass state_id to target a specific model."""
    cfg = _cfg_from_config(config)
    act = _action("get_parameters", False, {})
    result = await _execute_action(cfg["db_session"], cfg["user_id"], state_id or cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("get_parameter")
async def _tool_get_parameter(parameter_id: int, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Get a single parameter by ID. Returns full detail including value, operation, and description."""
    cfg = _cfg_from_config(config)
    act = _action("get_parameter", False, {"parameter_id": parameter_id})
    result = await _execute_action(cfg["db_session"], cfg["user_id"], cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("get_states")
async def _tool_get_states(config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Get all simulation models (states) belonging to the current user."""
    cfg = _cfg_from_config(config)
    act = _action("get_states", False, {})
    result = await _execute_action(cfg["db_session"], cfg["user_id"], cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("get_last_simulation")
async def _tool_get_last_simulation(state_id: int = None, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Get a summary of the most recent simulation: per-parameter initial, final, min, and max values. Pass state_id to target a specific model."""
    cfg = _cfg_from_config(config)
    act = _action("get_last_simulation", False, {})
    result = await _execute_action(cfg["db_session"], cfg["user_id"], state_id or cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("list_simulations")
async def _tool_list_simulations(state_id: int = None, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """List all saved simulations for the current model. Pass state_id to target a specific model."""
    cfg = _cfg_from_config(config)
    act = _action("list_simulations", False, {})
    result = await _execute_action(cfg["db_session"], cfg["user_id"], state_id or cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("list_operations")
async def _tool_list_operations(config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """List all scheduled operations across all models for this user."""
    cfg = _cfg_from_config(config)
    act = _action("list_operations", False, {})
    result = await _execute_action(cfg["db_session"], cfg["user_id"], cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("get_actions")
async def _tool_get_actions(operation_id: int, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """List all configured actions for a given operation. Use before propose_action to find the action_id."""
    cfg = _cfg_from_config(config)
    from models.crud.action import get_actions as _get_actions
    from api.routers.action import _to_read
    try:
        actions = await _get_actions(cfg["db_session"], operation_id, cfg["user_id"])
        return _jdumps([_to_read(a).model_dump() for a in actions])
    except Exception as exc:
        return json.dumps({"error": str(exc)})


@_lc_tool("propose_action")
async def _tool_propose_action(action_id: int, reason: str = "", config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Propose an action for user approval when you detect its trigger condition is met.
    Sets action status to pending_approval with your reason — the user then sees the approval modal."""
    cfg = _cfg_from_config(config)
    from models.crud.action import set_action_status as _set_status
    from api.routers.action import _to_read, _get_state_id
    try:
        db_session = cfg["db_session"]
        user_id = cfg["user_id"]
        action = await _set_status(db_session, action_id, user_id, "pending_approval", reason)
        if action is None:
            return json.dumps({"error": "Action not found or permission denied."})
        # Capture latest parameter values as trigger_snapshot so placeholders resolve in the approval modal
        from sqlalchemy import select as _select
        from models.simulation import Simulation as _Sim
        _op_result = await db_session.execute(
            _select(_Sim).where(_Sim.id == action.operation_id)
        )
        _op = _op_result.scalars().first()
        if _op and isinstance(_op.results, dict):
            action.trigger_snapshot = dict(_op.results.get("parameters", {}))
        await db_session.commit()
        state_id = await _get_state_id(db_session, action.operation_id)
        from services.notifications import NotificationEvent
        from services.operations.simulation import _write_notification
        await _write_notification(db_session, state_id, NotificationEvent.ACTION_PROPOSED,
            f"Action '{action.name}' proposed — {reason or 'condition met'}",
            {"action_id": action_id, "action_name": action.name, "operation_id": action.operation_id, "trigger_note": reason})
        return json.dumps({"status": "pending_approval", "action_id": action_id, "message": f"Action proposed: {reason}"})
    except Exception as exc:
        return json.dumps({"error": str(exc)})


@_lc_tool("list_checkpoints")
async def _tool_list_checkpoints(config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """List recent simulation checkpoints across all models including anomaly signals."""
    cfg = _cfg_from_config(config)
    act = _action("list_checkpoints", False, {})
    result = await _execute_action(cfg["db_session"], cfg["user_id"], cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("get_simulation")
async def _tool_get_simulation(simulation_id: int = None, name: str = None, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Fetch a single simulation by ID or name."""
    cfg = _cfg_from_config(config)
    params: dict = {}
    if simulation_id is not None:
        params["simulation_id"] = simulation_id
    if name is not None:
        params["name"] = name
    act = _action("get_simulation", False, params)
    result = await _execute_action(cfg["db_session"], cfg["user_id"], cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("get_operation")
async def _tool_get_operation(operation_id: int = None, name: str = None, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Fetch a single scheduled operation by ID or name."""
    cfg = _cfg_from_config(config)
    params: dict = {}
    if operation_id is not None:
        params["operation_id"] = operation_id
    if name is not None:
        params["name"] = name
    act = _action("get_operation", False, params)
    result = await _execute_action(cfg["db_session"], cfg["user_id"], cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("run_simulation")
async def _tool_run_simulation(
    steps: int = 12,
    dt: float = 1.0,
    state_id: int = None,  # type: ignore[assignment]
    constraints: dict = None,  # type: ignore[assignment]
    overrides: dict = None,  # type: ignore[assignment]
    show_table: bool = False,
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    """Run a forward simulation (max 50 steps). Pass state_id to target a specific model, or omit to use the currently open model."""
    cfg = _cfg_from_config(config)
    params: dict = {"steps": steps, "dt": dt, "show_table": show_table}
    if constraints:
        params["constraints"] = constraints
    if overrides:
        params["overrides"] = overrides
    act = _action("run_simulation", False, params)
    result = await _execute_action(cfg["db_session"], cfg["user_id"], state_id or cfg.get("state_id"), act, cfg.get("trace_id", ""))
    # Store in executed_actions for block rendering
    if result.status == "executed" and result.payload is not None:
        cfg.setdefault("_executed_actions", []).append(result)
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("run_calibration")
async def _tool_run_calibration(
    observed: dict,
    step: int = None,  # type: ignore[assignment]
    simulation_id: int = None,  # type: ignore[assignment]
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    """Compare observed real-world values against a saved simulation and return drift and adjustment suggestions."""
    cfg = _cfg_from_config(config)
    params: dict = {"observed": observed}
    if step is not None:
        params["step"] = step
    if simulation_id is not None:
        params["simulation_id"] = simulation_id
    act = _action("run_calibration", False, params)
    result = await _execute_action(cfg["db_session"], cfg["user_id"], cfg.get("state_id"), act, cfg.get("trace_id", ""))
    if result.status == "executed" and result.payload is not None:
        cfg.setdefault("_executed_actions", []).append(result)
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("apply_calibration")
async def _tool_apply_calibration(apply_all: bool = True, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Apply the calibration suggestions from the most recent run_calibration result to the database."""
    cfg = _cfg_from_config(config)
    act = _action("apply_calibration", True, {"apply_all": apply_all})
    result = await _execute_action(cfg["db_session"], cfg["user_id"], cfg.get("state_id"), act, cfg.get("trace_id", ""))
    if result.status == "executed":
        cfg.setdefault("_executed_actions", []).append(result)
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("load_external_values")
async def _tool_load_external_values(config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Fetch live values from all configured external data sources and update the model's parameter values."""
    cfg = _cfg_from_config(config)
    act = _action("load_external_values", False, {})
    result = await _execute_action(cfg["db_session"], cfg["user_id"], cfg.get("state_id"), act, cfg.get("trace_id", ""))
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("render")
async def _tool_render(
    format: str,  # noqa: A002
    title: str,
    series: list = None,  # type: ignore[assignment]
    x_label: str = None,  # type: ignore[assignment]
    y_label: str = None,  # type: ignore[assignment]
    cards: list = None,  # type: ignore[assignment]
    headers: list = None,  # type: ignore[assignment]
    rows: list = None,  # type: ignore[assignment]
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    """Render a visual block inline in the chat (chart, metric_cards, or table)."""
    cfg = _cfg_from_config(config)
    params: dict = {"format": format, "title": title}
    if series is not None:
        params["series"] = series
    if x_label is not None:
        params["x_label"] = x_label
    if y_label is not None:
        params["y_label"] = y_label
    if cards is not None:
        params["cards"] = cards
    if headers is not None:
        params["headers"] = headers
    if rows is not None:
        params["rows"] = rows
    act = _action("render", False, params)
    result = await _execute_action(cfg["db_session"], cfg["user_id"], cfg.get("state_id"), act, cfg.get("trace_id", ""))
    if result.status == "executed" and result.payload is not None:
        cfg.setdefault("_executed_actions", []).append(result)
    return _jdumps(result.payload) if result.payload is not None else json.dumps({"error": result.result_message})


@_lc_tool("remember")
async def _tool_remember(fact: str, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Save a fact to persistent memory. Call this proactively — not only when asked. Use it whenever you learn something worth keeping: a user preference, a key metric they track, a domain constraint, a correction they made, or anything that would change how you work with them in future sessions. Be concise and precise — one clear fact per call. Facts are timestamped; newer entries override older ones if they conflict."""
    cfg = _cfg_from_config(config)
    db_session = cfg["db_session"]
    user_id    = cfg["user_id"]
    _MEMORY_COMPRESS_THRESHOLD = 7900
    try:
        from sqlalchemy import select as _sel
        from models.user import User as _User
        from datetime import datetime as _date
        user_row = (await db_session.execute(_sel(_User).where(_User.id == user_id).limit(1))).scalars().first()
        if user_row:
            current_settings: dict = dict(user_row.settings or {})
            existing_memory = current_settings.get("agent_memory", "").strip()
            dated_fact = f"- {fact}\n  *noted {_date.now().strftime('%b %d, %Y · %H:%M')}*"
            candidate = (existing_memory + "\n" + dated_fact).strip() if existing_memory else dated_fact

            # If adding the new fact would exceed the threshold, compress existing memory first
            if existing_memory and len(candidate) > _MEMORY_COMPRESS_THRESHOLD and _llm_available():
                try:
                    _compress_model = _llm(temperature=0.0)
                    _compress_resp = await _compress_model.ainvoke([
                        SystemMessage(content="You are a memory compression assistant. Summarise the following memory entries into a compact, deduplicated bullet list. Preserve all distinct facts. Keep the output under 3000 characters. Output only the bullet list, no preamble."),
                        HumanMessage(content=existing_memory),
                    ])
                    compressed = str(_compress_resp.content).strip()
                    candidate = (compressed + "\n" + dated_fact).strip()
                    logger.info("remember: memory compressed from %d → %d chars", len(existing_memory), len(compressed))
                except Exception as compress_err:
                    logger.warning("remember: compression failed, appending anyway: %s", compress_err)

            current_settings["agent_memory"] = candidate[:8000]
            user_row.settings = current_settings
            await db_session.commit()
            return json.dumps({"status": "remembered", "fact": fact})
    except Exception as remember_err:
        logger.warning("remember tool failed: %s", remember_err)
    return json.dumps({"status": "error", "message": "Could not save to memory."})


_hermes_results: dict[str, str | None] = {}
_hermes_background_tasks: set = set()  # prevents GC of in-flight asyncio tasks


@_lc_tool("delegate_to_subagent")
async def _tool_delegate_to_subagent(task: str, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Delegate a task to Hermes and return a job ID immediately — result arrives asynchronously."""
    import asyncio as _asyncio
    import httpx as _httpx

    job_id = f"hermes_{uuid4().hex[:10]}"
    _hermes_results[job_id] = None  # None = pending

    async def _run() -> None:
        try:
            headers: dict = {"Content-Type": "application/json"}
            if settings.HERMES_API_KEY:
                headers["Authorization"] = f"Bearer {settings.HERMES_API_KEY}"
            async with _httpx.AsyncClient(timeout=120.0) as client:
                response = await client.post(
                    f"{settings.HERMES_URL}/v1/chat/completions",
                    headers=headers,
                    json={"model": "hermes-agent", "messages": [{"role": "user", "content": task}], "stream": False},
                )
                response.raise_for_status()
                data = response.json()
                _hermes_results[job_id] = data["choices"][0]["message"]["content"]
        except Exception as exc:
            logger.warning("hermes background task failed for job %s: %s", job_id, exc)
            _hermes_results[job_id] = f"__error__:{exc}"

    task_obj = _asyncio.create_task(_run())
    _hermes_background_tasks.add(task_obj)
    task_obj.add_done_callback(_hermes_background_tasks.discard)
    return json.dumps({"hermes_job_id": job_id, "status": "processing"})


@_lc_tool("propose_changes")
async def _tool_propose_changes(actions: list, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Submit write operations for user review and confirmation. Returns results of confirmed actions.

    Each item in `actions` must be a dict with exactly two keys:
    - "tool_name": one of create_state, update_state, delete_state, create_parameter, update_parameter, delete_parameter, schedule_operation
    - "parameters": dict of fields for that tool (see tool parameter reference)

    Example: [{"tool_name": "create_parameter", "parameters": {"name": "customers", "value": 500}}]
    """
    cfg = _cfg_from_config(config)
    trace_id = cfg.get("trace_id", "")

    action_objects, errors = _get_write_action_proposals(actions, trace_id)

    if not action_objects and errors:
        return json.dumps({"error": f"Validation failed: {'; '.join(errors)}"})

    # Enrich id-referencing proposals (update/delete parameter) with the target's name + current
    # state. The user-facing card must always show names — never raw ids — and needs the current
    # value/formula to render an accurate before→after, even when the target lives in a model that
    # isn't open in the UI (so the frontend can't resolve it locally).
    from models.crud.parameter import get_parameter as _get_parameter_by_id
    for action_obj in action_objects:
        parameter_id = (action_obj.parameters or {}).get("parameter_id")
        if action_obj.tool_name in ("update_parameter", "delete_parameter") and isinstance(parameter_id, int):
            try:
                db_parameter = await _get_parameter_by_id(cfg["db_session"], parameter_id, cfg["user_id"])
            except Exception:
                db_parameter = None
            if db_parameter is not None:
                action_obj.payload = {
                    "target_name": db_parameter.name,
                    "target_stateful": db_parameter.stateful,
                    "target_operation": db_parameter.operation,
                    "target_value": db_parameter.value,
                    "target_description": db_parameter.description,
                }

    if cfg.get("autonomous"):
        # Autonomous action run — no human is present to confirm. The user already approved
        # *launching* this run, so apply every proposed change directly (skip the interrupt).
        confirmed_ids: list[str] = [a.action_id for a in action_objects]
    else:
        # Chat: present proposed actions to the user; receive back the confirmed IDs.
        confirmed_ids = interrupt({
            "proposed_actions": [a.model_dump() for a in action_objects],
            "validation_errors": errors,
        })

    if confirmed_ids is None:
        confirmed_ids = []

    executed: list[AgentAction] = []
    for action_obj in action_objects:
        if action_obj.action_id in confirmed_ids:
            result = await _execute_action(
                db_session=cfg["db_session"],
                user_id=cfg["user_id"],
                state_id=cfg.get("state_id"),
                action=action_obj,
                trace_id=trace_id,
            )
            action_obj.status = result.status
            action_obj.payload = result.payload
            action_obj.result_message = result.result_message
            executed.append(action_obj)
            # Track newly created states so subsequent create_parameter calls land in the right model
            if action_obj.tool_name == "create_state" and action_obj.status == "executed" and isinstance(action_obj.payload, dict):
                new_sid = action_obj.payload.get("id")
                if isinstance(new_sid, int):
                    cfg["state_id"] = new_sid
        else:
            action_obj.status = "cancelled"

    # Enrich executed write actions with human summaries
    for action_obj in executed:
        if action_obj.write_action and action_obj.status == "executed":
            action_obj.payload = await _enrich_action_payload(
                cfg["db_session"],
                action_obj.tool_name,
                action_obj.parameters or {},
                action_obj.payload,
                cfg.get("state_id"),
            )

    cfg.setdefault("_executed_actions", []).extend(executed)

    summary = []
    for a in action_objects:
        hs = (a.payload or {}).get("human_summary", "") if isinstance(a.payload, dict) else ""
        summary.append(hs or f"{a.tool_name}({(a.parameters or {}).get('name', '')}): {a.status}")

    return json.dumps({
        "executed_count": len(executed),
        "total": len(action_objects),
        "cancelled": len(action_objects) - len(executed),
        "results": summary,
    })


# ---------------------------------------------------------------------------
# ReAct graph wiring
# ---------------------------------------------------------------------------

@_lc_tool("list_file_sources")
async def _tool_list_file_sources(state_id: int = None, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """List the CURRENT uploaded source files (Excel/CSV) attached to the model — id, filename, kind, status.
    Use read_spreadsheet(file_source_id) to read one."""
    cfg = _cfg_from_config(config)
    from models.crud.source_file import get_source_files_by_state
    sid = state_id or cfg.get("state_id")
    if sid is None:
        return json.dumps({"error": "No model in context."})
    files = await get_source_files_by_state(cfg["db_session"], sid, include_superseded=False)
    return _jdumps([{"id": f.id, "filename": f.filename, "kind": f.kind, "status": f.status} for f in files])


@_lc_tool("read_spreadsheet")
async def _tool_read_spreadsheet(file_source_id: int, config: RunnableConfig = None) -> str:  # type: ignore[assignment]
    """Read an uploaded source file by id → structured dump of its VALUES (data tables) AND FORMULAS (per
    cell). Map formulas → operations where they exist; where a column is only values, INFER the operation
    from the data itself (no formula needed). Then build/modify the model with the create/update tools."""
    cfg = _cfg_from_config(config)
    from models.crud.source_file import get_source_file
    from services.data.spreadsheet import read_spreadsheet_structured
    record = await get_source_file(cfg["db_session"], file_source_id, cfg["user_id"])
    if not record:
        return json.dumps({"error": "File source not found."})
    if not record.storage_path:
        return json.dumps({"error": "This file's bytes were purged (superseded); only its metadata remains."})
    try:
        data = read_spreadsheet_structured(record.storage_path, record.kind)
    except Exception as exc:
        return json.dumps({"error": f"Could not read the file: {exc}"})
    return _jdumps({"filename": record.filename, "kind": record.kind, **data})


_checkpointer = MemorySaver()

_ALL_REACT_TOOLS = [
    _tool_list_file_sources,
    _tool_read_spreadsheet,
    _tool_get_state_snapshot,
    _tool_get_parameters,
    _tool_get_parameter,
    _tool_get_states,
    _tool_get_last_simulation,
    _tool_list_simulations,
    _tool_list_operations,
    _tool_list_checkpoints,
    _tool_get_simulation,
    _tool_get_operation,
    _tool_run_simulation,
    _tool_run_calibration,
    _tool_apply_calibration,
    _tool_load_external_values,
    _tool_render,
    _tool_remember,
    _tool_delegate_to_subagent,
    _tool_propose_changes,
    _tool_get_actions,
    _tool_propose_action,
]


def _build_react_graph():
    if not _llm_available():
        return None
    return create_react_agent(
        model=_llm(temperature=0.1),
        tools=_ALL_REACT_TOOLS,
        checkpointer=_checkpointer,
    )


_react_graph = _build_react_graph()


# ── Autonomous action agent ────────────────────────────────────────────────
# A "prometheus" action runs the agent on a plain-text prompt with NO human present (a trigger
# fired and the user approved launching the run). It reuses ALL of Prometheus's own tools — the
# same objects — with no checkpointer: nothing interrupts here because `propose_changes` applies
# directly in autonomous mode (see `cfg.get("autonomous")`). What the action can actually do is
# bounded only by the tools Prometheus has.
def _build_action_graph():
    if not _llm_available():
        return None
    return create_react_agent(model=_llm(temperature=0.1), tools=_ALL_REACT_TOOLS)


_action_graph = _build_action_graph()

_ACTION_SYSTEM_PROMPT = (
    "You are Prometheus running an automated action — no human is present, so you cannot ask "
    "questions or request confirmation. Your only capabilities are the tools available to you: use "
    "them to carry out the instruction, then reply with a concise, plain-language result of what you "
    "did or found."
)


async def run_agent_action(db_session: AsyncSession, user_id: int, state_id: int | None, prompt: str) -> str:
    """Run Prometheus once, autonomously, on a plain-text prompt using its full tool set. Returns its
    final text. Reuses the same tool implementations as the chat agent — they read
    (db_session, user_id, state_id) from the RunnableConfig `configurable`, like run_agent_stream sets.
    `autonomous=True` makes `propose_changes` apply directly instead of interrupting."""
    if _action_graph is None:
        return "AI is not available (missing API key)."
    trace_id = uuid4().hex[:12]
    config = {
        "configurable": {
            "thread_id":         f"action:{trace_id}",
            "db_session":        db_session,
            "user_id":           user_id,
            "state_id":          state_id,
            "trace_id":          trace_id,
            "autonomous":        True,
            "_executed_actions": [],
        },
        "recursion_limit": 30,
    }
    lc_msgs: list[BaseMessage] = [SystemMessage(content=_ACTION_SYSTEM_PROMPT), HumanMessage(content=prompt)]
    result = await _action_graph.ainvoke({"messages": lc_msgs}, config)
    final = (result.get("messages") or [])[-1] if isinstance(result, dict) else None
    return _msg_text(final) if final is not None else ""


# ---------------------------------------------------------------------------
# Confirm / cancel helpers
# ---------------------------------------------------------------------------

def _is_confirm_message(message: str) -> bool:
    return message.strip().lower() in {"confirm", "yes", "approve", "run", "execute"}


def _is_cancel_message(message: str) -> bool:
    return message.strip().lower() in {"cancel", "stop", "abort"}



# ---------------------------------------------------------------------------
# Tool dispatcher
# ---------------------------------------------------------------------------

# Read dispatch tables — built once at import time.
# List reads (state context): return list, message uses count
_LIST_READS_SC: dict[str, tuple[Any, str]] = {
    "get_parameters":   (get_parameters_tool,   "Parameters"),
    "list_simulations": (list_simulations_tool,  "Simulations"),
}
# Single-entity reads (state context): may return None → "not found"
_SINGLE_READS_SC: dict[str, tuple[Any, str, str]] = {
    "get_parameter": (get_parameter_tool, "parameter_id", "Parameter"),
}

_OPERAND_READS_UC: dict[str, tuple[Any, str]] = {}


_WRITE_DISPATCH: dict[str, tuple[type[BaseModel], Any, bool, str, bool]] = {
    "update_state":     (UpdateStateInput,      update_state_tool,     False, "Model updated.",               True),
    "delete_state":     (DeleteStateInput,      delete_state_tool,     False, "Model deleted.",               True),
    "create_parameter": (CreateParameterInput,  create_parameter_tool, True,  "Parameter '{name}' created.",  False),
    "update_parameter": (UpdateParameterInput,  update_parameter_tool, False, "Parameter updated.",           True),
    "delete_parameter": (DeleteParameterInput,  delete_parameter_tool, False, "Parameter deleted.",           True),
}


def success_result(tool_name: str, payload: Any, message: str) -> AgentToolResult:
    return AgentToolResult(tool_name=tool_name, status="ok", payload=payload, user_message=message)


def _err_result(tool_name: str, message: str) -> AgentToolResult:
    return AgentToolResult(tool_name=tool_name, status="error", payload=None, user_message=message)


async def _run_tool(
    db_session: AsyncSession,
    user_id: int,
    state_id: int | None,
    action: AgentAction,
) -> AgentToolResult:
    tool          = action.tool_name
    action_params = action.parameters
    state_context = {"db_session": db_session, "state_id": state_id, "user_id": user_id}
    user_context  = {"db_session": db_session, "user_id": user_id}

    # ── Reads ─────────────────────────────────────────────────────────────────
    if tool == "get_state_snapshot":
        if state_id is None:
            return _err_result(tool, "No model is open. Navigate to a model page first, or use get_states to list available models.")
        return success_result(tool, await get_state_snapshot_tool(**state_context), "State snapshot loaded.")
    if tool == "get_last_simulation":
        if state_id is None:
            return _err_result(tool, "No model is open. Navigate to a model page first, or use get_states to list available models.")
        payload = await get_last_simulation_tool(**state_context)
        if not payload:
            return _err_result(tool, "No simulation found for this state. Run a simulation or start an operation first.")
        raw_hist = payload.pop("history", None)
        if raw_hist:
            multi_index_info = payload.get("multi_index")
            payload["history"] = _agg_history(
                raw_hist,
                axis0_labels=multi_index_info["axis0_labels"] if multi_index_info else None,
                axis1_length=multi_index_info["shape"][1] if multi_index_info else None,
            )
        steps_done  = payload.get("steps_done", payload.get("total_steps", 0))
        total_steps = payload.get("total_steps", steps_done)
        is_running  = payload.get("status") == "running"
        label = f"in progress — step {steps_done}/{total_steps}" if is_running else f"{steps_done} steps"
        return success_result(tool, payload, f"Last simulation loaded ({label}).")
    if tool == "run_simulation":
        if state_id is None:
            return _err_result(tool, "No model is open. Open a model first, then ask to run a simulation.")
        # Late import to avoid circular dependency (simulation router imports from agent)
        from api.routers.simulation import _build_state_from_db
        from services.state_builder import _load_state_with_parameters as _load_state_graph, apply_constraints
        from models.crud.simulation import create_simulation
        from schemas.simulation import SimulationCreate, SimulationResults
        from backend.engine import display_value
        steps = int(action_params.get("steps", 12))
        if steps > 50:
            return _err_result(
                tool,
                f"Requested {steps} steps exceeds the 50-step limit for AI-driven simulations. "
                "Tell the user to run the full simulation from the Simulate panel in the UI, "
                "then ask you to analyse it — you can fetch the results with get_last_simulation.",
            )
        dt = float(action_params.get("dt", 1.0))
        show_table: bool = bool(action_params.get("show_table", False))
        constraints = action_params.get("constraints") or None
        overrides: dict = action_params.get("overrides") or {}
        db_sim = await create_simulation(db_session, SimulationCreate(state_id=state_id, steps=steps, dt=dt), user_id=user_id)
        try:
            # Use _load_state_graph directly to avoid HTTPException from _build_state_from_db
            db_state_obj = await _load_state_graph(db_session, state_id, user_id)
            if not db_state_obj:
                db_sim.status = "failed"
                await db_session.commit()
                return _err_result(tool, "Model not found.")
            sim_state, engine_by_id = await _build_state_from_db(db_session, state_id, user_id)
            if not engine_by_id:
                db_sim.status = "failed"
                await db_session.commit()
                return _err_result(
                    tool,
                    f"Model '{db_state_obj.name}' has no parameters defined. "
                    "Add at least one parameter before running a simulation.",
                )
            if overrides:
                import numpy as np
                all_by_name = {p.name: p for p in sim_state.parameters}
                for var_name, val in overrides.items():
                    arr = np.asarray(val, dtype=np.float64)
                    engine_param = all_by_name.get(var_name)
                    if engine_param is not None:
                        engine_param.value.value = arr
            # Run full simulation without graph (avoids keeping N-step autodiff graph in memory).
            apply_constraints(sim_state, constraints)
            history = sim_state.simulate(steps=steps, dt=dt, attach_graph=False)
            final = {p.name: display_value(p.value.value) for p in sim_state.parameters}

            # One extra step with graph attached — same trick as the HTTP endpoint.
            # Gives last-step gradients for the influence graph without the memory cost.
            from api.routers.simulation import _scalar_grad as _sgr

            def _grads() -> dict:
                return {p.name: _sgr(p.gradient) for p in sim_state.parameters}

            gradient_matrix: dict = {}
            try:
                sim_state.step(dt=dt, attach_graph=True)
                for _p in sim_state.parameters:
                    if _p.operation is None:
                        continue  # a constant has no row: nothing upstream of it to differentiate
                    try:
                        _p.value.backprop()
                        gradient_matrix[_p.name] = _grads()
                    except Exception:
                        pass
            except Exception:
                pass  # best-effort; calibration recomputes BPTT independently

            db_sim.status = "completed"
            db_sim.results = SimulationResults(
                history=history, final_parameters=final,
                gradient_matrix=gradient_matrix, overrides=overrides or None,
            ).model_dump()
            db_sim.finished_at = datetime.now(timezone.utc)
            await db_session.commit()
            summary = {k: {"initial": vals[0], "final": vals[-1]} for k, vals in history.items() if vals}
            payload = {"steps": steps, "dt": dt, "final_parameters": final, "trajectory_summary": summary, "history": _agg_history(history), "show_table": show_table}
            if overrides:
                payload["overrides_applied"] = overrides
            msg = f"Simulation ran for {steps} steps."
            if overrides:
                msg += f" Overrides applied (not saved): {overrides}."
            return success_result(tool, payload, msg)
        except Exception as exc:
            logger.exception("agent run_simulation failed state_id=%s", state_id)
            db_sim.status = "failed"
            db_sim.results = SimulationResults(error=str(exc)).model_dump()
            db_sim.finished_at = datetime.now(timezone.utc)
            await db_session.commit()
            return _err_result(tool, f"Simulation failed: {exc}")
    if tool == "run_calibration":
        if state_id is None:
            return _err_result(tool, "No model is open. Open a model first.")
        observed: dict[str, float] = {k: float(v) for k, v in (action_params.get("observed") or {}).items()}
        if not observed:
            return _err_result(tool, "No observed values provided.")
        from sqlalchemy import select as _select
        from models.simulation import Simulation as _Sim
        from models.state import State as _State
        from models.crud.parameter import get_parameters_by_state as _get_params
        from api.routers.calibration import _calibrate_pure, _scalar as _cal_scalar, _compute_bptt_gradients
        from api.routers.simulation import _build_state_from_db as _agent_build_state
        from schemas.calibration import ObservedPoint as _ObservedPoint
        simulation_id = action_params.get("simulation_id")
        if simulation_id is not None:
            qr = await db_session.execute(
                _select(_Sim)
                .join(_State, _State.id == _Sim.state_id)
                .where(_Sim.id == simulation_id, _State.user_id == user_id, _Sim.status == "completed")
            )
        else:
            qr = await db_session.execute(
                _select(_Sim)
                .join(_State, _State.id == _Sim.state_id)
                .where(_Sim.state_id == state_id, _State.user_id == user_id, _Sim.status == "completed")
                .order_by(_Sim.created_at.desc())
                .limit(1)
            )
        db_sim = qr.scalar_one_or_none()
        if not db_sim or not db_sim.results:
            hint = f"Simulation {simulation_id} not found." if simulation_id else "No completed simulation found. Run a simulation first."
            return _err_result(tool, hint)
        history: dict = db_sim.results.get("history", {})
        gradient_matrix: dict = db_sim.results.get("gradient_matrix", {})
        if not history:
            return _err_result(tool, "Simulation history is empty. Re-run the simulation.")
        if not gradient_matrix:
            return _err_result(tool, "No gradient data in last simulation. Re-run to generate calibration data.")
        all_parameters = await _get_params(db_session, state_id, user_id=user_id)
        parameter_by_name = {p.name: p for p in all_parameters}
        # Resolve observed values to drift dicts at the requested step (default: last step)
        _raw_step = action_params.get("step")
        _initial_step_idx: int = int(_raw_step) if _raw_step is not None else -1
        drift_by_name: dict[str, float] = {}
        observed_final_by_name: dict[str, float] = {}
        predicted_final_by_name: dict[str, float] = {}
        _step_for_bptt_by_name: dict[str, int | None] = {}  # per-parameter; None = last step
        for var_name, obs_val in observed.items():
            series = history.get(var_name)
            if series is None:
                continue
            step_idx = _initial_step_idx  # fresh per parameter — avoid shared mutation
            if step_idx >= len(series) or step_idx < -len(series):
                step_idx = -1
            _step_for_bptt_by_name[var_name] = None if step_idx < 0 else step_idx
            predicted = _cal_scalar(series[step_idx])
            drift_by_name[var_name] = (predicted - obs_val) / (abs(obs_val) + 1e-8)
            observed_final_by_name[var_name] = obs_val
            predicted_final_by_name[var_name] = predicted
        if not drift_by_name:
            names = list(observed)
            return _err_result(tool, f"None of the observed parameters {names} were found in the simulation history.")
        # Compute exact BPTT gradients — same logic as the HTTP calibration endpoint
        n_steps_stored = max(len(v) for v in history.values()) - 1
        obs_points = {
            name: _ObservedPoint(value=obs_val, step=_step_for_bptt_by_name.get(name))
            for name, obs_val in observed.items()
            if name in drift_by_name
        }
        try:
            _bptt_state, _ = await _agent_build_state(db_session, state_id, user_id=user_id)
            _exact_gm = _compute_bptt_gradients(
                _bptt_state, obs_points, n_steps_stored, float(getattr(db_sim, "dt", 1.0))
            )
            effective_gm = {**gradient_matrix, **_exact_gm}
        except Exception:
            effective_gm = gradient_matrix  # fall back to stored gradient if engine build fails
        cal = _calibrate_pure(
            drift_by_name=drift_by_name,
            observed_final_by_name=observed_final_by_name,
            predicted_final_by_name=predicted_final_by_name,
            gradient_matrix=effective_gm,
            parameter_by_name=parameter_by_name,
        )
        payload = {
            "overall_drift_pct": cal["overall_drift_pct"],
            "parameter_drifts": cal["parameter_drifts"][:5],
            "suggestions": cal["suggestions"][:5],
            "missing_equation_hint": cal["missing_equation_hint"],
        }
        top = cal["suggestions"][0] if cal["suggestions"] else None
        msg = f"Calibration complete. Overall drift: {cal['overall_drift_pct']}%."
        if top:
            msg += (
                f" Top adjustment: '{top['parameter_name']}' "
                f"{top['current_value']} → {top['suggested_value']} "
                f"({round(top['impact_score'] * 100)}% of influence signal)."
            )
        return success_result(tool, payload, msg)
    if tool == "get_states":
        payload = await get_states_tool(**user_context)
        return success_result(tool, payload, f"States loaded: {len(payload)}.")
    if tool == "list_operations":
        from models.crud.simulation import get_all_operations as _get_all_ops
        rows = await _get_all_ops(db_session, user_id=user_id)
        payload_list = [dict(r) for r in rows]
        return success_result(tool, payload_list, f"Operations loaded: {len(payload_list)}.")
    if tool == "list_checkpoints":
        from models.crud.simulation import get_all_checkpoints as _get_all_ckpts
        rows = await _get_all_ckpts(db_session, user_id=user_id, limit=30)
        payload_list = [dict(r) for r in rows]
        return success_result(tool, payload_list, f"Checkpoints loaded: {len(payload_list)}.")
    if tool == "get_simulation":
        from models.crud.simulation import get_simulation as _get_simulation_crud
        from models.crud.simulation import get_simulations_by_state as _list_sims

        def _summarize_sim(sim_obj: Any) -> dict:
            raw = sim_obj.results or {}
            raw_hist = raw.get("history") if isinstance(raw, dict) else None
            history = _agg_history(raw_hist) if raw_hist else {}
            return {
                "id": sim_obj.id,
                "state_id": sim_obj.state_id,
                "name": sim_obj.name,
                "steps": sim_obj.steps,
                "dt": sim_obj.dt,
                "status": sim_obj.status,
                "history": history,
                "created_at": sim_obj.created_at,
                "finished_at": sim_obj.finished_at,
            }
        sim_id = action_params.get("simulation_id")
        sim_name = action_params.get("name")
        if not sim_id and not sim_name:
            return _err_result(tool, "Provide either simulation_id or name.")
        row = None
        if sim_id:
            sim_obj = await _get_simulation_crud(db_session, simulation_id=sim_id, user_id=user_id)
            if sim_obj:
                row = _summarize_sim(sim_obj)
        elif sim_name and state_id:
            sims = await _list_sims(db_session, state_id=state_id, user_id=user_id)
            match = next((s for s in sims if sim_name.lower() in (s["name"] or "").lower()), None)
            if match:
                sim_obj = await _get_simulation_crud(db_session, simulation_id=match["id"], user_id=user_id)
                if sim_obj:
                    row = _summarize_sim(sim_obj)
        label = f"id={sim_id}" if sim_id else f"name='{sim_name}'"
        return (success_result(tool, row, "Simulation loaded.") if row
                else _err_result(tool, f"Simulation not found ({label})."))
    if tool == "get_operation":
        from models.crud.simulation import get_operation as _get_operation
        op_id  = action_params.get("operation_id")
        op_name = action_params.get("name")
        if not op_id and not op_name:
            return _err_result(tool, "Provide either operation_id or name.")
        row = await _get_operation(db_session, user_id=user_id, operation_id=op_id, name=op_name)
        if not row:
            label = f"id={op_id}" if op_id else f"name='{op_name}'"
        return (success_result(tool, row, "Operation loaded.") if row
                else _err_result(tool, f"Operation not found ({label})."))
    _STATE_CTX_TOOLS = {*_LIST_READS_SC.keys(), *_SINGLE_READS_SC.keys(), "get_state_snapshot", "get_last_simulation"}
    if tool in _STATE_CTX_TOOLS and state_id is None:
        return _err_result(tool, "No model is open. Navigate to a model page first, or use get_states to list available models.")
    if tool in _LIST_READS_SC:
        tool_function, label = _LIST_READS_SC[tool]
        payload = await tool_function(**state_context)
        return success_result(tool, payload, f"{label} loaded: {len(payload)}.")
    if tool in _SINGLE_READS_SC:
        tool_function, key, label = _SINGLE_READS_SC[tool]
        payload = await tool_function(**state_context, **{key: action_params[key]})
        return (success_result(tool, payload, f"{label} loaded.") if payload
                else _err_result(tool, f"{label} not found."))
    if tool in _OPERAND_READS_UC:
        tool_function, key = _OPERAND_READS_UC[tool]
        payload = await tool_function(**user_context, **{key: action_params[key]})
        return success_result(tool, payload, f"Operands loaded: {len(payload)}.")

    if tool == "render":
        return success_result(tool, action_params, f"Block rendered ({action_params.get('format', 'unknown')}).")

    # ── load_external_values ──────────────────────────────────────────────────
    if tool == "load_external_values":
        if state_id is None:
            return _err_result(tool, "No model open. Navigate to a model page first.")
        from models.parameter import Parameter as _Parameter
        from sqlalchemy import select as _sel
        import httpx as _httpx
        from backend.config import settings as _cfg

        def _decrypt(raw: str | None) -> str | None:
            if not raw:
                return None
            try:
                from cryptography.fernet import Fernet
                return Fernet(_cfg.encryption_key.encode()).decrypt(raw.encode()).decode()
            except Exception:
                return raw

        parameters_with_sources = (await db_session.execute(
            _sel(_Parameter).where(_Parameter.state_id == state_id, _Parameter.data_source.isnot(None))
        )).scalars().all()
        if not parameters_with_sources:
            return _err_result(tool, "No parameters have an external data source configured.")

        results, errors = [], []
        async with _httpx.AsyncClient(timeout=10) as http:
            for obj in parameters_with_sources:
                cfg = obj.data_source
                url = cfg.get("url", "")
                json_path = cfg.get("json_path")
                token   = _decrypt(cfg.get("token"))
                api_key = _decrypt(cfg.get("api_key"))
                api_key_param = cfg.get("api_key_param") or "api_key"
                headers = {"Authorization": f"Bearer {token}"} if token else {}
                if api_key:
                    sep = "&" if "?" in url else "?"
                    url = f"{url}{sep}{api_key_param}={api_key}"
                try:
                    r = await http.get(url, headers=headers)
                    r.raise_for_status()
                    if json_path:
                        from jsonpath_ng import parse as _jp
                        norm = json_path if json_path.startswith("$") else f"$.{json_path}"
                        matches = _jp(norm).find(r.json())
                        if not matches:
                            raise ValueError(f"json_path '{norm}' matched nothing")
                        value = float(matches[0].value)
                    else:
                        value = float(r.text.strip())
                    obj.value = value
                    results.append({"name": obj.name, "stateful": obj.stateful, "value": value, "status": "ok"})
                except Exception as exc:
                    errors.append({"name": obj.name, "stateful": obj.stateful, "status": "error", "error": str(exc)})
        await db_session.commit()
        ok_count = len(results)
        err_count = len(errors)
        msg = f"Synced {ok_count} parameter(s) from external sources."
        if err_count:
            msg += f" {err_count} failed: {', '.join(e['name'] for e in errors)}."
        if ok_count:
            from services.notifications import NotificationEvent
            from services.operations.simulation import _write_notification as _wn
            await _wn(db_session, state_id, event=NotificationEvent.AGENT_ACTION,
                      message=f"AI synced {ok_count} parameter(s) from external sources.",
                      data={"synced": [r["name"] for r in results]})
        return success_result(tool, {"synced": results, "errors": errors}, msg)

    # ── apply_calibration ─────────────────────────────────────────────────────
    if tool == "apply_calibration":
        if state_id is None:
            return _err_result(tool, "No model open. Navigate to a model page first.")
        from models.crud.calibration import get_calibrations_by_state as _get_cals
        from models.crud.parameter import update_parameter as _upd_param
        from schemas.parameter import ParameterUpdate
        records = await _get_cals(db_session, state_id, user_id=user_id, limit=1)
        if not records:
            return _err_result(tool, "No calibration records found. Run run_calibration first.")
        suggestions = records[0].suggestions or []
        if not suggestions:
            return _err_result(tool, "Latest calibration has no suggestions.")
        applied, skipped = 0, 0
        for sug in suggestions:
            vid   = sug.get("parameter_id")
            value = sug.get("suggested_value")
            if vid is None or value is None:
                skipped += 1
                continue
            try:
                await _upd_param(db_session, vid, ParameterUpdate(value=value), user_id=user_id)
                applied += 1
            except Exception:
                skipped += 1
        await db_session.commit()
        if applied:
            from services.notifications import NotificationEvent
            from services.operations.simulation import _write_notification as _wn
            await _wn(db_session, state_id, event=NotificationEvent.AGENT_ACTION,
                      message=f"AI applied {applied} calibration adjustment(s) to the model.",
                      data={"applied": applied, "skipped": skipped})
        return success_result(tool, {"applied": applied, "skipped": skipped},
                              f"Applied {applied} calibration adjustment(s)."
                              + (f" {skipped} skipped." if skipped else ""))

    # ── schedule_operation ────────────────────────────────────────────────────
    if tool == "schedule_operation":
        from models.crud.simulation import create_simulation as _create_sim
        from schemas.simulation import SimulationCreate, TimeConfig
        from datetime import datetime as _dt
        target_state_id = action_params.get("state_id") or state_id
        if target_state_id is None:
            return _err_result(tool, "No model specified. Open a model or provide state_id.")
        validated_input = ScheduleOperationInput.model_validate(action_params)
        try:
            start_dt = _dt.fromisoformat(validated_input.start_time)
        except ValueError:
            return _err_result(tool, f"Invalid start_time '{validated_input.start_time}'. Use ISO 8601 format, e.g. '2026-06-01T09:00:00'.")
        tc = TimeConfig(start_time=start_dt, timestep_unit=validated_input.timestep_unit, delta_t=validated_input.delta_t)
        db_sim = await _create_sim(
            db_session,
            SimulationCreate(state_id=target_state_id, steps=validated_input.steps, dt=1.0, time_config=tc, name=validated_input.name),
            user_id=user_id,
        )
        # Schedule Celery task
        from services.operations.simulation import run_simulation as _run_op
        _run_op.apply_async(args=[db_sim.id], eta=start_dt)  # type: ignore[attr-defined]
        await db_session.commit()
        label = validated_input.name or f"{validated_input.steps} steps · {validated_input.timestep_unit}"
        return success_result(
            tool,
            {"id": db_sim.id, "state_id": target_state_id, "steps": validated_input.steps,
             "start_time": validated_input.start_time, "timestep_unit": validated_input.timestep_unit, "status": "pending"},
            f"Operation '{label}' scheduled for {validated_input.start_time}.",
        )

    # ── create_action — frontend opens ActionModal; agent only supplies non-credential fields ──
    if tool == "create_action":
        validated_input = CreateActionInput.model_validate(action_params)
        # Return the validated params so the frontend can pre-fill the ActionModal.
        # The modal handles actual creation (user enters credentials there).
        return success_result(
            tool,
            validated_input.model_dump(),
            f"Action '{validated_input.name}' form ready — opening configuration modal.",
        )

    # ── create_state (uses StateCreate wrapper, not a tool fn) ────────────────
    if tool == "create_state":
        validated_input = StateCreate.model_validate(action_params)
        obj = await create_state(db_session=db_session, state_schema=StateCreate(**validated_input.model_dump()), user_id=user_id)
        return success_result(tool, {"id": obj.id, "name": obj.name, "description": obj.description}, f"State '{validated_input.name}' created.")

    # ── All other writes: validate → unpack → call ────────────────────────────
    if tool in _WRITE_DISPATCH:
        schema_cls, tool_function, needs_state, message_template, nullable = _WRITE_DISPATCH[tool]
        validated_input = schema_cls.model_validate(action_params)
        # Allow LLM to target any model by passing state_id explicitly in the tool call;
        # falls back to the session state_id resolved at request time.
        tool_state_id  = getattr(validated_input, "state_id", None) if "state_id" in validated_input.model_fields_set else None
        active_context = {**state_context, "state_id": tool_state_id} if (needs_state and isinstance(tool_state_id, int)) else state_context
        parameters     = validated_input.model_dump(exclude={"state_id"})
        accepted_keys  = inspect.signature(tool_function).parameters.keys()
        parameters     = {key: value for key, value in parameters.items() if key in accepted_keys}
        payload        = await tool_function(**(active_context if needs_state else user_context), **parameters)
        if nullable and payload is None:
            entity = tool.split("_", 1)[1].replace("_", " ")
            return _err_result(tool, f"{entity} not found.")
        name = action_params.get("name", "")
        return success_result(tool, payload, message_template.format(name=name) if name else message_template.replace(" '{name}'", ""))

    return _err_result(tool, f"Unsupported tool '{tool}'.")



_TOOL_READABLE_LABELS: dict[str, str] = {
    "get_state_snapshot":    "Reading model overview",
    "get_states":            "Checking existing models",
    "get_parameters":        "Reading parameters",
    "get_parameter":         "Reading parameter",
    "create_state":          "Creating model",
    "update_state":          "Updating model",
    "delete_state":          "Deleting model",
    "delete_parameter":      "Deleting parameter",
    "remember":              "Saving to memory",
    "create_parameter":      "Creating parameter",
    "update_parameter":      "Updating parameter",
    "delete_parameter":      "Deleting parameter",
    "run_simulation":        "Running simulation",
    "schedule_operation":    "Scheduling operation",
    "create_action":         "Configuring action",
    "get_actions":           "Reading actions",
    "propose_action":        "Proposing action",
    "render":                "Rendering visualization",
    "propose_changes":       "Preparing changes",
    "delegate_to_subagent":  "Calling Hermes",
}


def _fmt_call(tool_name: str, params: dict) -> str:
    """Format a tool call as a human-readable label for display."""
    label = _TOOL_READABLE_LABELS.get(tool_name)
    if label:
        name = params.get("name") or params.get("state_name") or params.get("kind")
        return f"{label}{f' — {name}' if name else ''}"
    if not params:
        return f"Calling {tool_name}()"
    parts = []
    for k, v in params.items():
        if isinstance(v, str):
            parts.append(f'{k}="{v}"')
        elif isinstance(v, list):
            parts.append(f"{k}=[…]" if len(v) > 2 else f"{k}={v!r}")
        else:
            parts.append(f"{k}={v}")
    return f"Calling {tool_name}({', '.join(parts)})"


def _make_human_summary(tool_name: str, parameters: dict, enriched: dict) -> str:
    """Generate a human-readable one-liner for any executed write action."""
    p = parameters
    state_name = enriched.get("state_name", "")
    in_model = f" in {state_name}" if state_name else ""

    def fmtval(v: Any) -> str:
        if v is None:
            return "?"
        if isinstance(v, (int, float)) and abs(v) >= 1000:
            return f"{v:,}"
        return str(v)

    def fmtdate(iso: str) -> str:
        try:
            from datetime import datetime as _dt
            d = _dt.fromisoformat(iso)
            return d.strftime("%b %-d, %Y")
        except Exception:
            return iso

    entity_name = enriched.get("name") or p.get("name")

    # Plain, human-readable one-liners — no internal notation (`§param:name`), no markdown, and
    # never a raw id. These render both in the chat log and the side panel as-is.
    if tool_name == "create_parameter":
        if p.get("operation"):
            detail = f" with formula {p.get('operation')}"
        elif p.get("value") is not None:
            detail = f" = {fmtval(p.get('value'))}"
        else:
            detail = ""
        return f'Created parameter "{entity_name or "?"}"{detail}{in_model}'

    if tool_name == "update_parameter":
        if p.get("operation"):
            detail = f" — formula set to {p.get('operation')}"
        elif p.get("value") is not None:
            detail = f" — value set to {fmtval(p.get('value'))}"
        else:
            detail = ""
        return f'Updated parameter "{entity_name or "?"}"{detail}{in_model}'

    if tool_name == "create_state":
        desc = f" — {p.get('description')}" if p.get("description") else ""
        return f'Created model "{entity_name or "?"}"{desc}'

    if tool_name == "update_state":
        name_part = f' "{p.get("name")}"' if p.get("name") else ""
        return f"Updated model{name_part}"

    if tool_name == "delete_state":
        return f'Deleted model "{state_name}"' if state_name else "Deleted model"

    if tool_name == "delete_parameter":
        deleted_name = enriched.get("name", "")
        return f'Deleted parameter "{deleted_name}"' if deleted_name else "Deleted parameter"

    if tool_name == "schedule_operation":
        op_name = f' "{p.get("name")}"' if p.get("name") else ""
        steps = f"{p.get('steps')} steps" if p.get("steps") is not None else ""
        unit = f"· {p.get('timestep_unit')}" if p.get("timestep_unit") else ""
        start = f" · starts {fmtdate(p['start_time'])}" if p.get("start_time") else ""
        model = f" in {state_name}" if state_name else ""
        return f"Scheduled operation{op_name} — {steps} {unit}{start}{model}"

    if tool_name == "apply_calibration":
        applied = enriched.get("applied", 0)
        skipped = enriched.get("skipped", 0)
        skip_note = f", {skipped} skipped" if skipped else ""
        return f"Applied calibration — {applied} adjustment(s){skip_note}{in_model}"

    # Generic fallback for future tools
    label = tool_name.replace("_", " ").title()
    name_part = f' "{entity_name}"' if entity_name else ""
    return f"{label}{name_part}{in_model}"


async def _enrich_action_payload(
    db_session: AsyncSession,
    tool_name: str,
    parameters: dict,
    payload: Any,
    state_id: int | None,
) -> Any:
    """Attach structural names and a human_summary to action payloads for richer UI display."""
    if payload is None or isinstance(payload, list):
        return payload  # read tools return lists — pass through unchanged
    from sqlalchemy import select as _sel
    from models.state import State as _State

    enriched: dict = dict(payload) if isinstance(payload, dict) else {}

    # Resolve the effective state_id for this action
    target_sid = parameters.get("state_id") if tool_name == "schedule_operation" else state_id
    if target_sid:
        _st = (await db_session.execute(_sel(_State).where(_State.id == target_sid))).scalar_one_or_none()
        if _st:
            enriched["state_name"] = _st.name

    if tool_name in ("create_parameter", "update_parameter"):
        pass  # no extra enrichment needed for unified parameters

    enriched["human_summary"] = _make_human_summary(tool_name, parameters, enriched)
    return enriched


async def _execute_action(
    db_session: AsyncSession,
    user_id: int,
    state_id: int | None,
    action: AgentAction,
    trace_id: str,
) -> AgentAction:
    kind = "WRITE" if action.write_action else "read"
    logger.info("agent [%s] exec %-5s %-35s %s",
                trace_id, kind, action.tool_name,
                _jdumps(action.parameters) if action.parameters else "{}")

    t0 = datetime.now(timezone.utc)
    try:
        result = await _run_tool(
            db_session=db_session, user_id=user_id,
            state_id=state_id, action=action,
        )
        elapsed_ms = int((datetime.now(timezone.utc) - t0).total_seconds() * 1000)
        action.status = "executed" if result.status == "ok" else "failed"
        action.result_message = result.user_message
        action.payload = await _enrich_action_payload(
            db_session, action.tool_name, action.parameters or {}, result.payload, state_id
        )
        if action.write_action and action.status == "executed":
            await db_session.commit()

        icon = "✓" if action.status == "executed" else "✗"
        logger.info("agent [%s] %s %-35s %s (%dms)",
                    trace_id, icon, action.tool_name, result.user_message, elapsed_ms)
        return action

    except Exception as exc:
        from pydantic import ValidationError as _PydanticValidationError
        from sqlalchemy.exc import IntegrityError as _IntegrityError
        from fastapi import HTTPException as _HTTPException
        elapsed_ms = int((datetime.now(timezone.utc) - t0).total_seconds() * 1000)
        await db_session.rollback()
        action.status = "failed"
        if isinstance(exc, _HTTPException):
            detail = exc.detail
            action.result_message = detail if isinstance(detail, str) else _SAFE_ERROR_MESSAGE
        elif isinstance(exc, _PydanticValidationError):
            first = exc.errors()[0]
            raw = first.get("msg", "")
            action.result_message = raw.removeprefix("Value error, ").strip() or _SAFE_ERROR_MESSAGE
        elif isinstance(exc, _IntegrityError):
            detail = str(getattr(exc, "orig", exc)).lower()
            if "unique" in detail or "duplicate" in detail:
                action.result_message = "An entity with that name already exists."
            else:
                action.result_message = _SAFE_ERROR_MESSAGE
        else:
            action.result_message = _SAFE_ERROR_MESSAGE
        logger.exception("agent [%s] ✗ %s raised after %dms", trace_id, action.tool_name, elapsed_ms)
        return action


# ---------------------------------------------------------------------------
# Answer formatting
# ---------------------------------------------------------------------------

_TOOL_VERB: dict[str, str] = {
    "create_state":   "Create model",
    "update_state":   "Update model",
    "create_parameter": "Create parameter",
    "update_parameter": "Update parameter",
    "schedule_operation": "Schedule operation",
}


def _describe_action(tool_name: str, params: dict[str, Any]) -> str:
    p = params
    if tool_name in ("create_state", "update_state"):
        name = p.get("name", "")
        desc = p.get("description", "")
        line = f"**{name}**" if name else ""
        if desc:
            line += f' — "{desc}"'
        return line
    return ""


def _summarise_proposals(proposed_actions: list[AgentAction]) -> str:
    lines: list[str] = []
    for a in proposed_actions:
        verb = _TOOL_VERB.get(a.tool_name, a.tool_name)
        detail = _describe_action(a.tool_name, a.parameters)
        lines.append(f"- {verb}{f': {detail}' if detail else ''}")
    return "\n".join(lines)


def _format_answer(
    executed_actions: list[AgentAction],
    proposed_actions: list[AgentAction],
    pending_confirmation: bool,
) -> str | None:
    """
    Returns a fixed answer for deterministic cases, or None when the
    renderer should synthesize the answer from live tool payloads.
    """
    if pending_confirmation and proposed_actions:
        summary = _summarise_proposals(proposed_actions)
        return f"Here's what I'll apply:\n\n{summary}\n\nConfirm to proceed or Cancel to discard."
    if executed_actions:
        has_writes = any(a.write_action for a in executed_actions)
        if has_writes:
            summary = _summarise_proposals([a for a in executed_actions if a.write_action])
            return f"Done. Applied the following changes:\n\n{summary}"
        return None
    return "I've entered in a confused state. Could you clarify exactly what you want?"

async def _generate_answer(
    message: str,
    executed_actions: list[AgentAction],
    trace_id: str,
) -> str:
    """Generate a natural-language answer from read-only tool results."""
    fallback = "I reviewed your model data. What would you like to do next?"

    def _strip_ids(payload: Any) -> Any:
        if isinstance(payload, list):
            return [_strip_ids(item) for item in payload]
        if isinstance(payload, dict):
            return {k: v for k, v in payload.items() if k not in ("id", "history")}
        return payload

    executed_detail = [
        {"result_message": a.result_message, "payload": _strip_ids(a.payload)}
        for a in executed_actions
    ]
    prompt = (
        "You are Scillion Copilot. The user asked a question and the system fetched live data. "
        "Answer directly from executed_actions — use concrete names and values. "
        "Do not say 'I reviewed your setup'. Do not expose internal IDs or tool names.\n\n"
        f"user_message={message}\nexecuted_actions={_jdumps(executed_detail)}"
    )

    model = _llm(temperature=0.2)
    msgs: list[BaseMessage] = [
        SystemMessage(content="You are Scillion Copilot. Be helpful, concise and natural."),
        HumanMessage(content=prompt),
    ]

    logger.info("agent: renderer_start trace_id=%s executed=%d", trace_id, len(executed_actions))
    try:
        t0 = datetime.now(timezone.utc)
        response: AIMessage = await model.ainvoke(msgs)
        content = response.content
        elapsed_ms = int((datetime.now(timezone.utc) - t0).total_seconds() * 1000)
        if content:
            logger.info("agent: renderer_ok trace_id=%s elapsed_ms=%d", trace_id, elapsed_ms)
            return str(content).strip()
        logger.warning("agent: renderer_empty trace_id=%s elapsed_ms=%d", trace_id, elapsed_ms)
    except Exception as exc:
        logger.warning("agent: renderer_error trace_id=%s error=%s:%s", trace_id, type(exc).__name__, exc)

    return fallback


# ---------------------------------------------------------------------------
# Rich block assembly
# ---------------------------------------------------------------------------

def _build_rich_blocks(executed: list[AgentAction]) -> list[dict]:
    """Deterministically assemble visual blocks from tool results — no extra LLM call."""
    blocks: list[dict] = []
    for action in executed:
        if action.tool_name not in ("run_simulation", "run_calibration", "get_last_simulation", "render"):
            continue
        if action.status != "executed" or not action.payload:
            continue
        p = action.payload
        if action.tool_name == "render":
            fmt = p.get("format", "chart")
            if fmt == "chart":
                blocks.append({"type": "custom_chart", "title": p.get("title", ""), "series": p.get("series", []), "x_label": p.get("x_label"), "y_label": p.get("y_label")})
            elif fmt == "metric_cards":
                blocks.append({"type": "custom_metric_cards", "title": p.get("title", ""), "cards": p.get("cards", [])})
            elif fmt == "table":
                blocks.append({"type": "custom_table", "title": p.get("title", ""), "headers": p.get("headers", []), "rows": p.get("rows", [])})
            continue
        history = p.get("history")
        if history:
            blocks.append({"type": "simulation_chart", "history": history, "steps": p.get("steps", 0)})
        if p.get("show_table", False):
            summary = p.get("trajectory_summary") or p.get("parameters")
            final   = p.get("final_parameters")
            if summary or final:
                blocks.append({"type": "metric_cards", "summary": summary or {}, "final_parameters": final or {}})
    return blocks


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------


async def run_agent(
    db_session: AsyncSession,
    user_id: int,
    state_id: int | None,
    session_id: str,
    message: str,
    memory: AgentMemory,
    confirm_action_ids: list[str] | None = None,
    cancel_pending: bool = False,
) -> AgentChatResponse:
    """Non-streaming wrapper: consumes run_agent_stream and returns the final event."""
    done: dict[str, Any] = {}
    async for event in run_agent_stream(
        db_session=db_session,
        user_id=user_id,
        state_id=state_id,
        session_id=session_id,
        message=message,
        memory=memory,
        confirm_action_ids=confirm_action_ids,
        cancel_pending=cancel_pending,
    ):
        if event["type"] == "done":
            done = event

    return AgentChatResponse(
        session_id=done["session_id"],
        answer=done["answer"],
        messages=[ChatMessage(**message) for message in (memory.messages or [])][-10:],
        context=memory.context or {},
        pending_confirmation=done["pending_confirmation"],
        proposed_actions=[AgentAction(**a) for a in done["proposed_actions"]],
        executed_actions=[AgentAction(**a) for a in done["executed_actions"]],
        trace_id=done["trace_id"],
        langgraph_enabled=True,
        llm_enabled=done["llm_enabled"],
        llm_status_reason=done["llm_status_reason"],
    )


async def run_agent_stream(
    db_session: AsyncSession,
    user_id: int,
    state_id: int | None,
    session_id: str,
    message: str,
    memory: AgentMemory,
    confirm_action_ids: list[str] | None = None,
    cancel_pending: bool = False,
):
    """Async generator yielding SSE dicts: {type: 'thinking'|'answer_delta'|'done', ...}"""
    trace_id   = uuid4().hex[:12]
    turn_start = datetime.now(timezone.utc)

    # Resolve: explicit request state_id > id persisted from a prior create_state in this chat
    _prior_sid = (memory.context or {}).get("active_state_id")
    effective_state_id: int | None = state_id or (_prior_sid if isinstance(_prior_sid, int) else None)

    # Load state + user settings to inject into system prompt
    from models.crud.state import get_state as _get_state
    from models.user import User as _UserModel
    from sqlalchemy import select as _select
    _db_state = await _get_state(db_session, effective_state_id, user_id=user_id) if effective_state_id else None
    _state_name        = _db_state.name        if _db_state else None
    _state_description = _db_state.description if _db_state else None

    _user_row = (await db_session.execute(
        _select(_UserModel).where(_UserModel.id == user_id).limit(1)
    )).scalars().first()
    _user_settings: dict = dict(_user_row.settings or {}) if _user_row else {}

    messages: list[ChatMessage] = [ChatMessage(**m) for m in (memory.messages or [])]
    context:  dict[str, Any]    = dict(memory.context or {})  # type: ignore[arg-type]

    # Build global context for system prompt injection
    _global_ctx: dict = {**_user_settings}
    if _state_name:
        _global_ctx["state_name"] = _state_name
    if _state_description:
        _global_ctx["state_description"] = _state_description

    system_prompt = _build_system_prompt(_SYSTEM_PROMPT, _global_ctx)
    logger.info("agent [%s] global_ctx keys=%s", trace_id, list(_global_ctx.keys()))

    # Per-turn accumulator for executed actions (populated by tool wrappers via configurable)
    _per_turn_executed: list[AgentAction] = []

    # Use a fresh thread_id per new turn to avoid MemorySaver accumulating
    # SystemMessages across turns (Anthropic rejects multiple non-consecutive system messages).
    # For interrupt/resume within the same turn, reuse the stored thread_id.
    if confirm_action_ids is not None or cancel_pending:
        # Resume: use the thread_id from the interrupted turn
        thread_id = context.get("_current_thread_id", session_id)
    else:
        # New turn: fresh thread so there's no checkpoint collision
        thread_id = f"{session_id}:{trace_id}"
        context["_current_thread_id"] = thread_id

    # Langfuse observability — only if keys are configured
    _callbacks = []
    if settings.LANGFUSE_PUBLIC_KEY and settings.LANGFUSE_SECRET_KEY:
        try:
            import os as _os
            _os.environ.setdefault("LANGFUSE_PUBLIC_KEY", settings.LANGFUSE_PUBLIC_KEY)
            _os.environ.setdefault("LANGFUSE_SECRET_KEY", settings.LANGFUSE_SECRET_KEY)
            _os.environ.setdefault("LANGFUSE_HOST", settings.LANGFUSE_BASE_URL or settings.LANGFUSE_HOST or "https://cloud.langfuse.com")
            from langfuse.langchain import CallbackHandler as _LangfuseHandler
            from langfuse.types import TraceContext as _TraceContext
            _callbacks.append(_LangfuseHandler(
                trace_context=_TraceContext(
                    session_id=session_id,
                    user_id=str(user_id),
                    name="scillion_agent",
                ),
            ))
        except Exception as _lf_err:
            logger.debug("Langfuse init skipped: %s", _lf_err)

    # Thread config — injects per-request context into tool wrappers via RunnableConfig
    thread_config: dict = {
        "configurable": {
            "thread_id":          thread_id,
            "db_session":         db_session,
            "user_id":            user_id,
            "state_id":           effective_state_id,
            "trace_id":           trace_id,
            "_executed_actions":  _per_turn_executed,
        },
        "recursion_limit": 40,
        **({"callbacks": _callbacks} if _callbacks else {}),
    }

    # ── Determine graph input ─────────────────────────────────────────────────
    if cancel_pending:
        graph_input = Command(resume=[])
    elif confirm_action_ids is not None:
        graph_input = Command(resume=confirm_action_ids)
    else:
        messages.append(ChatMessage(role="user", content=message))
        # Build fresh message list — system prompt + last 20 turns of history
        lc_msgs: list[BaseMessage] = [SystemMessage(content=system_prompt)]
        for msg in messages[-8:]:
            if msg.role == "user":
                lc_msgs.append(HumanMessage(content=msg.content or ""))
            elif msg.role == "assistant" and msg.content:
                lc_msgs.append(AIMessage(content=msg.content))
        graph_input = {"messages": lc_msgs}

    # ── Stream ────────────────────────────────────────────────────────────────
    answer_parts:         list[str]         = []
    executed_actions:     list[AgentAction] = []
    proposed_actions:     list[AgentAction] = []
    pending_confirmation                    = False
    _reasoning_steps:     list[dict]        = []

    if _react_graph is None:
        yield {
            "type": "done",
            "session_id": session_id,
            "answer": "AI is not available (missing API key).",
            "blocks": [],
            "pending_confirmation": False,
            "proposed_actions": [],
            "executed_actions": [],
            "trace_id": trace_id,
            "langgraph_enabled": True,
            "llm_enabled": False,
            "llm_status_reason": "missing_model_api_key",
        }
        return

    # Track whether the current LLM turn will be followed by tool calls.
    # Tokens stream immediately — if tool calls follow, we emit a retraction
    # so the frontend can move them to the reasoning panel.
    _current_turn_parts: list[str] = []

    try:
        async for event in _react_graph.astream_events(graph_input, thread_config, version="v2"):
            etype = event["event"]
            ename = event.get("name", "")

            if etype == "on_chat_model_stream":
                chunk = event["data"].get("chunk")
                content = ""
                if chunk and hasattr(chunk, "content"):
                    if isinstance(chunk.content, str):
                        content = chunk.content
                    elif isinstance(chunk.content, list):
                        content = "".join(
                            c.get("text", "") for c in chunk.content if isinstance(c, dict)
                        )
                if content:
                    _current_turn_parts.append(content)
                    answer_parts.append(content)
                    yield {"type": "answer_delta", "content": content}

            elif etype == "on_chat_model_end":
                output = event["data"].get("output")
                has_tool_calls = bool(
                    output and hasattr(output, "tool_calls") and output.tool_calls
                )
                if has_tool_calls and _current_turn_parts:
                    # Pre-tool-call text — emit as reasoning step, remove from answer
                    buffered = "".join(_current_turn_parts)
                    if buffered.strip():
                        for part in _current_turn_parts:
                            if part in answer_parts:
                                answer_parts.remove(part)
                        _reasoning_steps.append({"type": "reasoning", "text": buffered.strip()})
                        yield {"type": "thinking", "text": buffered.strip(), "kind": "reasoning"}
                        yield {"type": "answer_clear"}
                _current_turn_parts.clear()

            elif etype == "on_tool_start":
                tool_input = event["data"].get("input", {}) or {}
                label = _TOOL_READABLE_LABELS.get(ename, f"Calling {ename}")
                name_hint = (
                    tool_input.get("name")
                    or tool_input.get("kind")
                    or tool_input.get("format")
                    or ""
                )
                if name_hint:
                    label = f"{label} — {name_hint}"
                _reasoning_steps.append({"type": "tool_call", "text": label, "tool_name": ename})
                yield {"type": "thinking", "text": label, "kind": "tool_call", "ok": True}

            elif etype == "on_tool_end" and ename == "delegate_to_subagent":
                raw_output = event["data"].get("output")
                if isinstance(raw_output, str):
                    tool_output_str = raw_output
                elif hasattr(raw_output, "content"):
                    # LangGraph v2 wraps tool returns in a ToolMessage
                    raw_content = raw_output.content
                    tool_output_str = raw_content if isinstance(raw_content, str) else ""
                else:
                    tool_output_str = ""
                try:
                    parsed_output = json.loads(tool_output_str) if tool_output_str else {}
                    hermes_job_id = parsed_output.get("hermes_job_id", "")
                    if hermes_job_id:
                        tool_input = event["data"].get("input") or {}
                        hermes_task = tool_input.get("task", "") if isinstance(tool_input, dict) else ""
                        yield {"type": "hermes_delegated", "job_id": hermes_job_id, "task": hermes_task}
                except Exception:
                    pass

    except GraphInterrupt:
        # propose_changes called interrupt() — graph is now paused waiting for confirmation
        pass

    except GraphRecursionError:
        logger.warning("agent [%s] recursion limit hit", trace_id)
        if not answer_parts:
            answer_parts.append(
                "I got stuck in a reasoning loop. Try breaking the request into smaller steps."
            )

    except Exception as exc:
        logger.exception("agent [%s] stream error", trace_id)
        err_str = str(exc).lower()
        if not answer_parts:
            if "credit balance" in err_str or "too low" in err_str or "billing" in err_str or "402" in err_str:
                answer_parts.append("Our AI assistant is temporarily unavailable.")
            elif "not_found_error" in err_str or ("404" in err_str and "model" in err_str):
                answer_parts.append("The AI model configured for this assistant is no longer available. Update ANTHROPIC_MODEL in your settings and restart the server.")
            elif "overloaded" in err_str or "529" in err_str:
                answer_parts.append("Servers are temporarily at capacity. Please try again shortly.")
            elif "rate limit" in err_str or "429" in err_str:
                answer_parts.append("Our AI assistant is rate-limited right now. Please wait a moment and try again.")
            else:
                answer_parts.append("Something went wrong while processing your request. Please try again.")

    # ── Check for interrupt (pending confirmation) ────────────────────────────
    try:
        graph_state = await _react_graph.aget_state(thread_config)
        if graph_state and graph_state.next:
            for task in (graph_state.tasks or []):
                for intr in (getattr(task, "interrupts", None) or []):
                    interrupt_data = intr.value if hasattr(intr, "value") else intr
                    if isinstance(interrupt_data, dict) and "proposed_actions" in interrupt_data:
                        proposed_actions = [
                            AgentAction(**a) for a in interrupt_data.get("proposed_actions", [])
                        ]
                        if proposed_actions:
                            pending_confirmation = True
                        else:
                            # Validation failed — no valid actions, unblock the graph
                            errors = interrupt_data.get("validation_errors", [])
                            answer_parts.append(
                                f"The proposal could not be created: {'; '.join(errors) if errors else 'no valid actions were generated.'} Please try rephrasing."
                            )
    except Exception:
        pass

    # ── Collect executed actions accumulated via tool wrappers ────────────────
    executed_actions = list(thread_config["configurable"].get("_executed_actions", []))

    # Update active_state_id if a create_state was executed this turn
    for action_obj in executed_actions:
        if (action_obj.tool_name == "create_state"
                and action_obj.status == "executed"
                and isinstance(action_obj.payload, dict)):
            new_sid = action_obj.payload.get("id")
            if isinstance(new_sid, int):
                context["active_state_id"] = new_sid

    answer = "".join(answer_parts)

    # ── Persist to memory ─────────────────────────────────────────────────────
    rich_blocks = _build_rich_blocks(executed_actions)
    try:
        executed_write_dicts = (
            [a.model_dump() for a in executed_actions if a.write_action and a.status == "executed"]
            or None
        )
        from schemas.agent import ReasoningStep as _ReasoningStep
        messages.append(ChatMessage(
            role="assistant",
            content=answer,
            blocks=rich_blocks or None,
            executed_actions=executed_write_dicts,
            reasoning=[_ReasoningStep(**s) for s in _reasoning_steps] if _reasoning_steps else None,
        ))
        memory.messages = [m.model_dump() for m in messages[-50:]]
        memory.context  = context
    except Exception as save_err:
        logger.warning("agent [%s] failed to save memory: %s", trace_id, save_err)

    turn_ms = int((datetime.now(timezone.utc) - turn_start).total_seconds() * 1000)
    logger.info(
        "agent [%s] done — executed=%d proposed=%d pending=%s (%dms)",
        trace_id, len(executed_actions), len(proposed_actions), pending_confirmation, turn_ms,
    )

    yield {
        "type": "done",
        "session_id": session_id,
        "answer": answer or ("" if pending_confirmation else "No response."),
        "blocks": rich_blocks,
        "pending_confirmation": pending_confirmation,
        "proposed_actions": [a.model_dump() for a in proposed_actions],
        "executed_actions":  [a.model_dump() for a in executed_actions],
        "trace_id": trace_id,
        "langgraph_enabled": True,
        "llm_enabled": _llm_available(),
        "llm_status_reason": "ok" if _llm_available() else "missing_model_api_key",
    }