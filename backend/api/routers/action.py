from datetime import datetime, timezone

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from backend.database import get_db
from models.crud.action import (
    create_action,
    delete_action,
    get_action,
    get_actions,
    set_action_status,
    update_action,
    strip_config_credentials,
)
from models.simulation import Simulation
from models.state import State
from schemas.action import ActionCreate, ActionRead, ActionTestRequest, ActionTestResult, ActionUpdate
from services.authentication.authentication import current_active_user
from services.notifications import NotificationEvent
from services.operations.simulation import _write_notification
from sqlalchemy import select

router = APIRouter(tags=["actions"])


def _to_read(action) -> ActionRead:
    return ActionRead(
        id=action.id,
        operation_id=action.operation_id,
        name=action.name,
        description=action.description,
        config=strip_config_credentials(action.config or {}),
        status=action.status,
        trigger_condition=action.trigger_condition,
        trigger_snapshot=action.trigger_snapshot,
        trigger_note=action.trigger_note,
        executed_at=action.executed_at,
        response_status=action.response_status,
        response_body=action.response_body,
        created_at=action.created_at,
    )


async def _get_state_id(db_session: AsyncSession, operation_id: int) -> int:
    result = await db_session.execute(select(Simulation.state_id).where(Simulation.id == operation_id))
    return result.scalar_one_or_none() or 0


@router.post("/operations/{operation_id}/actions", response_model=ActionRead, status_code=status.HTTP_201_CREATED, operation_id="createAction")
async def create_action_endpoint(
    operation_id: int,
    schema: ActionCreate,
    db_session: AsyncSession = Depends(get_db),
    current_user=Depends(current_active_user),
):
    action = await create_action(db_session, operation_id, schema, current_user.id)
    await db_session.commit()
    state_id = await _get_state_id(db_session, operation_id)
    await _write_notification(db_session, state_id, NotificationEvent.ACTION_CREATED,
        f"Action '{action.name}' configured", {"action_id": action.id, "operation_id": operation_id})
    return _to_read(action)


@router.get("/operations/{operation_id}/actions", response_model=list[ActionRead], operation_id="getActions")
async def get_actions_endpoint(
    operation_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user=Depends(current_active_user),
):
    actions = await get_actions(db_session, operation_id, current_user.id)
    return [_to_read(a) for a in actions]


@router.get("/actions/{action_id}", response_model=ActionRead, operation_id="getAction")
async def get_action_endpoint(
    action_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user=Depends(current_active_user),
):
    action = await get_action(db_session, action_id, current_user.id)
    if not action:
        raise HTTPException(status_code=404, detail="Action not found")
    return _to_read(action)


@router.patch("/actions/{action_id}", response_model=ActionRead, operation_id="updateAction")
async def update_action_endpoint(
    action_id: int,
    schema: ActionUpdate,
    db_session: AsyncSession = Depends(get_db),
    current_user=Depends(current_active_user),
):
    action = await update_action(db_session, action_id, schema, current_user.id)
    if not action:
        raise HTTPException(status_code=404, detail="Action not found")
    await db_session.commit()
    return _to_read(action)


@router.delete("/actions/{action_id}", status_code=status.HTTP_204_NO_CONTENT, operation_id="deleteAction")
async def delete_action_endpoint(
    action_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user=Depends(current_active_user),
):
    deleted = await delete_action(db_session, action_id, current_user.id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Action not found")
    await db_session.commit()


@router.post("/actions/{action_id}/approve", response_model=ActionRead, operation_id="approveAction")
async def approve_action_endpoint(
    action_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user=Depends(current_active_user),
):
    action = await set_action_status(db_session, action_id, current_user.id, "approved")
    if not action:
        raise HTTPException(status_code=404, detail="Action not found")
    await db_session.commit()

    # Write checkpoint and fire Celery task
    state_id = await _get_state_id(db_session, action.operation_id)
    await _write_notification(db_session, state_id, NotificationEvent.ACTION_APPROVED,
        f"Action '{action.name}' approved, executing…",
        {"action_id": action_id, "operation_id": action.operation_id})

    from services.operations.actions import execute_action
    execute_action.apply_async(args=[action_id])
    return _to_read(action)


@router.post("/actions/{action_id}/reject", response_model=ActionRead, operation_id="rejectAction")
async def reject_action_endpoint(
    action_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user=Depends(current_active_user),
):
    action = await set_action_status(db_session, action_id, current_user.id, "rejected")
    if not action:
        raise HTTPException(status_code=404, detail="Action not found")
    await db_session.commit()

    state_id = await _get_state_id(db_session, action.operation_id)
    await _write_notification(db_session, state_id, NotificationEvent.ACTION_REJECTED,
        f"Action '{action.name}' rejected",
        {"action_id": action_id, "operation_id": action.operation_id})
    return _to_read(action)


@router.post("/actions/{action_id}/propose", response_model=ActionRead, operation_id="proposeAction")
async def propose_action_endpoint(
    action_id: int,
    trigger_note: str = "",
    db_session: AsyncSession = Depends(get_db),
    current_user=Depends(current_active_user),
):
    action = await set_action_status(db_session, action_id, current_user.id, "pending_approval", trigger_note)
    if not action:
        raise HTTPException(status_code=404, detail="Action not found")
    await db_session.commit()

    state_id = await _get_state_id(db_session, action.operation_id)
    await _write_notification(db_session, state_id, NotificationEvent.ACTION_PROPOSED,
        f"Action '{action.name}' proposed — waiting for approval",
        {"action_id": action_id, "operation_id": action.operation_id, "trigger_note": trigger_note})
    return _to_read(action)


@router.post("/actions/test", response_model=ActionTestResult, operation_id="testAction")
async def test_action_endpoint(
    request: ActionTestRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user=Depends(current_active_user),
):
    """Test an HTTP call without saving — returns status code and truncated response."""
    config = request.config
    url = config.url.strip()
    method = config.method.upper()
    headers: dict[str, str] = dict(config.headers or {})
    api_key_param = config.api_key_param or "api_key"

    if config.token:
        headers["Authorization"] = f"Bearer {config.token}"
    if config.api_key:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}{api_key_param}={config.api_key}"

    # Substitute {{param}} placeholders — use latest operation step values if available, else 0
    import json as _json, re as _re
    from models.simulation import Simulation as _Sim

    live_snapshot: dict = {}
    if request.operation_id:
        _op_result = await db_session.execute(
            select(_Sim).where(_Sim.id == request.operation_id)
        )
        _op = _op_result.scalars().first()
        if _op and isinstance(_op.results, dict):
            live_snapshot = dict(_op.results.get("parameters", {}))

    from services.operations.actions import _substitute_placeholders
    if config.body_template and live_snapshot:
        test_body = _substitute_placeholders(config.body_template, live_snapshot)
    elif config.body_template:
        # No live values — replace with 0 so body is structurally valid
        raw = _json.dumps(config.body_template)
        raw = _re.sub(r'"?\{\{[^}]+\}\}"?', "0", raw)
        try:
            test_body = _json.loads(raw)
        except Exception:
            test_body = config.body_template
    else:
        test_body = None

    try:
        async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
            response = await client.request(
                method=method,
                url=url,
                headers=headers,
                json=test_body,
            )
        return ActionTestResult(
            status_code=response.status_code,
            content_type=response.headers.get("content-type"),
            response_body=response.text[:4096],
        )
    except Exception as exc:
        return ActionTestResult(
            status_code=0,
            content_type=None,
            response_body="",
            error=str(exc),
        )