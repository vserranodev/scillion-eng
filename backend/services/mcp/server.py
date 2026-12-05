import json
import os
import sys
from contextvars import ContextVar
from typing import Any, List, Optional
from uuid import uuid4

import httpx
from mcp.server.fastmcp import FastMCP

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

base = os.getenv("FRONTEND_URL", "http://localhost:8000")
BASE_URL = base.rstrip("/") + "/api/v1"
SERVICE_TOKEN = os.getenv("MCP_TOKEN", "")

if not SERVICE_TOKEN:
    print("ERROR: MCP_TOKEN environment variable is not set.", file=sys.stderr)
    sys.exit(1)

mcp = FastMCP("scillion")

_user_token: ContextVar[str] = ContextVar("user_token", default="")

# ---------------------------------------------------------------------------
# HTTP helpers
# ---------------------------------------------------------------------------

def _headers() -> dict[str, str]:
    return {"Authorization": f"Bearer {SERVICE_TOKEN}", "Content-Type": "application/json"}


def _post(path: str, body: dict[str, Any]) -> Any:
    url = BASE_URL + path
    with httpx.Client(timeout=60) as client:
        response = client.post(url, headers=_headers(), json=body)
        response.raise_for_status()
        return response.json()


# ---------------------------------------------------------------------------
# Tools
# ---------------------------------------------------------------------------

@mcp.tool()
def chat(
    message: str,
    state_id: Optional[int] = None,
    session_id: Optional[str] = None,
    confirm_action_ids: Optional[List[str]] = None,
) -> str:
    """
    Send a message to Prometheus and get a response.

    ## How the agent works

    Prometheus runs a ReAct loop — it reasons, calls tools, observes results,
    and repeats until it has a complete answer.

    Read tools (get_states, get_parameters, run_simulation, etc.) execute
    immediately. Write tools (create/update/delete parameters, schedule
    operations, etc.) are bundled into a single propose_changes call and
    executed immediately. If the response includes `pending_confirmation: true`,
    call this tool again with the same `session_id` and pass the pending action
    IDs in `confirm_action_ids` to complete the write.

    Entity names in responses are wrapped as `§stateful:name`, `§stateless:name`,
    or `§param:name` for UI colour rendering. Formulas use readable entity names
    (e.g. `customers * churn_rate`).

    ## Important

    - Never mention internal numeric IDs (state_id, parameter_id, etc.) to
      the user. Use names only. IDs are for tool call parameters only.

    Args:
        message:             Your instruction or question (natural language).
        state_id:            ID of the model to work on. Omit to use the most
                             recently active model.
        session_id:          Conversation thread ID. Omit to start a new thread;
                             pass the same value across turns to continue it.
        confirm_action_ids:  List of action ID strings from a previous response's
                             proposed_actions to approve and execute.
    """
    sid = session_id or uuid4().hex
    body: dict[str, Any] = {
        "message": message,
        "session_id": sid,
        "mcp_token": _user_token.get(),
    }
    if state_id is not None:
        body["state_id"] = state_id
    if confirm_action_ids:
        body["confirm_action_ids"] = confirm_action_ids

    data = _post("/agent/chat", body)

    return json.dumps({
        "answer": data.get("answer", "") if isinstance(data, dict) else str(data),
        "session_id": data.get("session_id", sid) if isinstance(data, dict) else sid,
        "pending_confirmation": data.get("pending_confirmation", False) if isinstance(data, dict) else False,
        "proposed_actions": data.get("proposed_actions", []) if isinstance(data, dict) else [],
    }, indent=2)


# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    import uvicorn
    from starlette.middleware.base import BaseHTTPMiddleware
    from starlette.responses import Response as StarletteResponse

    class UserTokenMiddleware(BaseHTTPMiddleware):
        async def dispatch(self, request, call_next):
            token = request.query_params.get("token", "")
            if not token:
                return StarletteResponse("Unauthorized", status_code=401)
            _user_token.set(token)
            return await call_next(request)

    app = mcp.streamable_http_app()
    app.add_middleware(UserTokenMiddleware)
    uvicorn.run(app, host="0.0.0.0", port=8001)
