from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from services.authentication.authentication import current_active_user
from backend.database import get_db
from models.crud.parameter import (
    create_parameter,
    delete_parameter,
    get_parameter,
    get_parameters_by_state,
    update_parameter,
)
from models.user import User
from schemas.parameter import ParameterCreate, ParameterRead, ParameterUnitInfo, ParameterUpdate

router = APIRouter(prefix="/parameters", tags=["parameters"])


@router.post(
    "",
    response_model=ParameterRead,
    status_code=status.HTTP_201_CREATED,
    summary="create_parameter",
    operation_id="create_parameter",
)
async def create_parameter_endpoint(
    parameter_schema: ParameterCreate,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    db_parameter = await create_parameter(db_session, parameter_schema, user_id=current_user.id)
    await db_session.commit()
    return db_parameter


@router.get(
    "",
    response_model=list[ParameterRead],
    summary="get_parameters",
    operation_id="get_parameters",
)
async def get_parameters_endpoint(
    state_id: int = Query(...),
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    return await get_parameters_by_state(db_session, state_id, user_id=current_user.id)


@router.get(
    "/units",
    response_model=list[ParameterUnitInfo],
    summary="get_parameter_units",
    operation_id="get_parameter_units",
)
async def get_parameter_units_endpoint():
    """Concrete display units (value + symbol) derived from the ParameterUnit enum."""
    return ParameterUnitInfo.registry()


@router.get(
    "/{parameter_id}",
    response_model=ParameterRead,
    summary="get_parameter",
    operation_id="get_parameter",
)
async def get_parameter_endpoint(
    parameter_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    db_parameter = await get_parameter(db_session, parameter_id, user_id=current_user.id)
    if not db_parameter:
        raise HTTPException(status_code=404, detail="Parameter not found")
    return db_parameter


@router.patch(
    "/{parameter_id}",
    response_model=ParameterRead,
    summary="update_parameter",
    operation_id="update_parameter",
)
async def update_parameter_endpoint(
    parameter_id: int,
    parameter_schema: ParameterUpdate,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    db_parameter = await update_parameter(db_session, parameter_id, parameter_schema, user_id=current_user.id)
    if not db_parameter:
        raise HTTPException(status_code=404, detail="Parameter not found")
    await db_session.commit()
    return db_parameter


@router.delete(
    "/{parameter_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="delete_parameter",
    operation_id="delete_parameter",
)
async def delete_parameter_endpoint(
    parameter_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    deleted = await delete_parameter(db_session, parameter_id, user_id=current_user.id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Parameter not found")
    await db_session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
