from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.orm import selectinload
from sqlalchemy.ext.asyncio import AsyncSession

from services.authentication.authentication import current_active_user
from services.notifications import NotificationEvent
from backend.database import get_db
from models.crud.state import create_state, delete_state, get_state, get_states, update_state
from services.data.data_sources import load_data_sources as load_external_values_service, test_data_source
from models.parameter import Parameter
from models.state import State
from models.user import User
from schemas.state import StateCreate, StateRead, StateUpdate, ExternalLoadRequest
from schemas.parameter import DataSourceTestRequest, DataSourceTestResult

router = APIRouter(prefix="/states", tags=["states"])


@router.post("", response_model=StateRead, status_code=status.HTTP_201_CREATED, summary="create_state", operation_id="create_state")
async def create_state_endpoint(schema: StateCreate, db_session: AsyncSession = Depends(get_db), current_user: User = Depends(current_active_user)):
    db_object = await create_state(db_session, schema, user_id=current_user.id)
    await db_session.commit()
    return db_object


@router.get("/{state_id}", response_model=StateRead, summary="get_state", operation_id="get_state")
async def get_state_endpoint(state_id: int, db_session: AsyncSession = Depends(get_db), current_user: User = Depends(current_active_user)):
    db_object = await get_state(db_session, state_id, user_id=current_user.id, touch=True)
    if not db_object:
        raise HTTPException(status_code=404, detail="Model not found")
    await db_session.commit()
    return db_object


@router.get("", response_model=list[StateRead], summary="get_states", operation_id="get_states")
async def get_states_endpoint(db_session: AsyncSession = Depends(get_db), current_user: User = Depends(current_active_user)):
    return await get_states(db_session, user_id=current_user.id)


@router.patch("/{state_id}", response_model=StateRead, summary="update_state", operation_id="update_state")
async def update_state_endpoint(state_id: int, schema: StateUpdate, db_session: AsyncSession = Depends(get_db), current_user: User = Depends(current_active_user)):
    db_object = await update_state(db_session, state_id, schema, user_id=current_user.id)
    if not db_object:
        raise HTTPException(status_code=404, detail="Model not found")
    await db_session.commit()
    return db_object


@router.delete("/{state_id}", status_code=status.HTTP_204_NO_CONTENT, summary="delete_state", operation_id="delete_state")
async def delete_state_endpoint(state_id: int, db_session: AsyncSession = Depends(get_db), current_user: User = Depends(current_active_user)):
    deleted = await delete_state(db_session, state_id, user_id=current_user.id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Model not found")
    await db_session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{state_id}/duplicate", response_model=StateRead, status_code=status.HTTP_201_CREATED, summary="duplicate_state", operation_id="duplicate_state")
async def duplicate_state_endpoint(state_id: int, db_session: AsyncSession = Depends(get_db), current_user: User = Depends(current_active_user)):
    src = await get_state(db_session, state_id, user_id=current_user.id)
    if not src:
        raise HTTPException(status_code=404, detail="Model not found")

    source_parameters = (await db_session.execute(
        select(Parameter).where(Parameter.state_id == state_id)
    )).scalars().all()

    existing_names = set((await db_session.execute(
        select(State.name).where(State.user_id == current_user.id)
    )).scalars().all())
    n = 1
    candidate = f"{src.name} (+{n})"
    while candidate in existing_names:
        n += 1
        candidate = f"{src.name} (+{n})"

    new_state = State(name=candidate, description=src.description, user_id=current_user.id, axes=src.axes)
    db_session.add(new_state)
    await db_session.flush()

    for source_parameter in source_parameters:
        db_session.add(Parameter(
            state_id=new_state.id,
            name=source_parameter.name,
            description=source_parameter.description,
            value=source_parameter.value,
            deviation=source_parameter.deviation,
            operation=source_parameter.operation,
            constraints=source_parameter.constraints,
            dt=source_parameter.dt,
            data_source=source_parameter.data_source,
        ))

    await db_session.commit()
    await db_session.refresh(new_state)
    return new_state


@router.post("/{state_id}/load_external_values", response_model=list[ExternalLoadRequest], summary="load_external_values", operation_id="load_external_values")
async def load_external_values_endpoint(state_id: int, parameter_id: int | None = None, db_session: AsyncSession = Depends(get_db), current_user: User = Depends(current_active_user)):
    results = await load_external_values_service(db_session, state_id, user_id=current_user.id, parameter_id=parameter_id)
    if results is None:
        raise HTTPException(status_code=404, detail="Model not found")
    # Record the manual sync as a checkpoint — a trace of when data was pulled for this model.
    if results:
        from services.operations.simulation import _write_notification
        ok = [r for r in results if r.status == "ok"]
        failed = [r for r in results if r.status != "ok"]
        summary = f"{len(ok)} synced" + (f", {len(failed)} failed" if failed else "")
        await _write_notification(
            db_session, state_id,
            event=NotificationEvent.SOURCE_SYNCED,
            message=f"Data sources refreshed — {summary}.",
            data={
                "parameters": {r.name: r.value for r in ok if r.value is not None},
                "synced": [{"name": r.name, "status": r.status, "value": r.value, "error": r.error} for r in results],
            },
        )
    return results


@router.post("/{state_id}/test_data_source", response_model=DataSourceTestResult, summary="test_data_source", operation_id="test_data_source")
async def test_data_source_endpoint(state_id: int, body: DataSourceTestRequest, db_session: AsyncSession = Depends(get_db), current_user: User = Depends(current_active_user)):
    state = await get_state(db_session, state_id, user_id=current_user.id)
    if not state:
        raise HTTPException(status_code=404, detail="Model not found")
    return await test_data_source(body)
