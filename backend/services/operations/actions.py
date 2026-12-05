"""
Action execution — runs the HTTP call for an approved OperationAction.
"""
import asyncio
import logging
from datetime import datetime, timezone

import httpx

import models  # registers all ORM models
from backend.database import Session as db_session_factory
from models.crud.action import get_action_by_id_internal, get_decrypted_config
from services.operations.celery_app import celery
from services.notifications import NotificationEvent
from services.operations.simulation import _write_notification

logger = logging.getLogger(__name__)


def _substitute_placeholders(body: dict | None, snapshot: dict) -> dict | None:
    """Recursively replace {{parameter_name}} string values with live numeric values from snapshot."""
    if not body:
        return body
    import re, json as _json
    raw = _json.dumps(body)
    def replacer(match: re.Match) -> str:
        name = match.group(1).strip()
        value = snapshot.get(name)
        if value is None:
            return match.group(0)          # leave unchanged if not found
        if isinstance(value, (int, float)):
            return str(value)
        return _json.dumps(value)          # arrays / objects pass through as JSON
    substituted = re.sub(r'"?\{\{([^}]+)\}\}"?', replacer, raw)
    try:
        return _json.loads(substituted)
    except _json.JSONDecodeError:
        return body                        # fallback: send original if substitution broke JSON


@celery.task(name="operations.action.execute", bind=True, max_retries=3)
def execute_action(self, action_id: int) -> dict:
    from backend.database import engine
    engine.sync_engine.dispose(close=False)
    try:
        return asyncio.run(_execute_action_async(action_id))
    except Exception as exc:
        logger.exception("Action %s failed on attempt %d", action_id, self.request.retries)
        raise self.retry(exc=exc, countdown=60 * (self.request.retries + 1))


async def _execute_action_async(action_id: int) -> dict:
    async with db_session_factory() as db:
        action = await get_action_by_id_internal(db, action_id)
        if not action:
            return {"status": "error", "message": "Action not found"}

        # ── Kill-switch ──────────────────────────────────────────────────────
        # Actions are the only writes Scillion makes OUTSIDE itself (outbound HTTP
        # to external systems). If the owning user has blocked action execution,
        # refuse to fire — no matter what triggered it (agent, manual approval, or
        # an automatic trigger condition). Reads from data sources are unaffected.
        state_id = await _get_state_id(db, action.operation_id)
        if await _block_action_execution(db, state_id):
            action.status = "blocked"
            await db.commit()
            await _write_notification(
                db,
                state_id=state_id,
                event=NotificationEvent.ACTION_BLOCKED,
                message=f"Action '{action.name}' blocked — action execution is disabled in your AI settings.",
                data={"action_id": action_id, "operation_id": action.operation_id},
            )
            logger.warning("Action %s blocked — block_action_execution enabled for owner", action_id)
            return {"status": "blocked", "message": "Action execution is disabled in the user's settings."}

        action.status = "executing"
        await db.commit()

        config   = get_decrypted_config(action)

        # kind="prometheus": the effect is a plain-text prompt run through the agent, not an HTTP call.
        if config.get("kind") == "prometheus":
            return await _execute_prometheus_action(db, action, state_id, config)

        method   = config.get("method", "POST").upper()
        url      = config.get("url", "")
        headers  = dict(config.get("headers") or {})
        body_raw = config.get("body_template")

        # Substitute {{parameter_name}} placeholders with live values from trigger_snapshot
        snapshot = dict(action.trigger_snapshot or {})
        body = _substitute_placeholders(body_raw, snapshot) if body_raw and snapshot else body_raw

        # Inject auth
        token   = config.get("token")
        api_key = config.get("api_key")
        api_key_param = config.get("api_key_param") or "api_key"
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if api_key:
            sep = "&" if "?" in url else "?"
            url = f"{url}{sep}{api_key_param}={api_key}"

        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                response = await client.request(
                    method=method,
                    url=url,
                    headers=headers,
                    json=body if body else None,
                )
            response_body_raw = response.text[:4096]
            try:
                import json
                response_body = json.loads(response_body_raw)
            except Exception:
                response_body = {"raw": response_body_raw}

            action.status = "executed"
            action.executed_at = datetime.now(timezone.utc)
            action.response_status = response.status_code
            action.response_body = response_body
            await db.commit()

            # Write checkpoint notification
            await _write_notification(
                db,
                state_id=(await _get_state_id(db, action.operation_id)),
                event=NotificationEvent.ACTION_EXECUTED,
                message=f"Action '{action.name}' executed → HTTP {response.status_code}",
                data={"action_id": action_id, "operation_id": action.operation_id, "response_status": response.status_code},
            )
            return {"status": "executed", "response_status": response.status_code}

        except Exception as exc:
            action.status = "failed"
            action.executed_at = datetime.now(timezone.utc)
            action.response_body = {"error": str(exc)}
            await db.commit()

            await _write_notification(
                db,
                state_id=(await _get_state_id(db, action.operation_id)),
                event=NotificationEvent.ACTION_FAILED,
                message=f"Action '{action.name}' failed: {exc}",
                data={"action_id": action_id, "operation_id": action.operation_id, "error": str(exc)},
            )
            raise


async def _get_state_id(db, operation_id: int) -> int:
    from sqlalchemy import select
    from models.simulation import Simulation
    result = await db.execute(select(Simulation.state_id).where(Simulation.id == operation_id))
    return result.scalar_one_or_none() or 0


async def _block_action_execution(db, state_id: int) -> bool:
    """True if the user owning this state has the action-execution kill-switch on."""
    from sqlalchemy import select
    from models.state import State
    from models.user import User
    result = await db.execute(
        select(User.settings).join(State, State.user_id == User.id).where(State.id == state_id)
    )
    settings = result.scalar_one_or_none() or {}
    return bool(settings.get("block_action_execution", False))


async def _get_owner_user_id(db, state_id: int) -> int:
    from sqlalchemy import select
    from models.state import State
    result = await db.execute(select(State.user_id).where(State.id == state_id))
    return result.scalar_one_or_none() or 0


async def _execute_prometheus_action(db, action, state_id: int, config: dict) -> dict:
    """kind='prometheus' action: run the agent on the (placeholder-substituted) prompt and record the
    result. Reuses run_agent_action — the agent acts autonomously with its own tools."""

    def _substitute_text(text: str, snapshot: dict) -> str:
        """Replace {{parameter_name}} in a plain-text prompt with live values from the trigger snapshot."""
        import re
        def replacer(match: "re.Match") -> str:
            value = snapshot.get(match.group(1).strip())
            return str(value) if value is not None else match.group(0)
        return re.sub(r"\{\{([^}]+)\}\}", replacer, text or "")


    from services.agent.agent import run_agent_action
    user_id = await _get_owner_user_id(db, state_id)
    prompt = _substitute_text(config.get("prompt") or "", dict(action.trigger_snapshot or {}))
    try:
        answer = await run_agent_action(db, user_id, state_id, prompt)
        action.status = "executed"
        action.executed_at = datetime.now(timezone.utc)
        action.response_status = 200
        action.response_body = {"result": answer}
        await db.commit()
        await _write_notification(
            db, state_id=state_id, event=NotificationEvent.ACTION_EXECUTED,
            message=f"Action '{action.name}' ran: {(answer or '').strip()[:200]}",
            data={"action_id": action.id, "operation_id": action.operation_id},
        )
        return {"status": "executed"}
    except Exception as exc:
        action.status = "failed"
        action.executed_at = datetime.now(timezone.utc)
        action.response_body = {"error": str(exc)}
        await db.commit()
        await _write_notification(
            db, state_id=state_id, event=NotificationEvent.ACTION_FAILED,
            message=f"Action '{action.name}' failed: {exc}",
            data={"action_id": action.id, "operation_id": action.operation_id},
        )
        return {"status": "failed", "message": str(exc)}
