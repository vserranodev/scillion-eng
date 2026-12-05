import logging

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from services.authentication.authentication import current_active_user
from services.blueprints.blueprints import BlueprintMapper
from backend.config import settings
from backend.database import get_db
from models.user import User
from schemas.blueprint import BlueprintSummary

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/blueprints", tags=["blueprints"])


@router.get("", summary="list_blueprints", operation_id="list_blueprints")
async def list_blueprints(current_user: User = Depends(current_active_user)) -> list[BlueprintSummary]:
    is_super = settings.is_superuser(current_user.email)
    return [
        BlueprintSummary(
            id=bp.id,
            name=bp.name,
            description=bp.description,
            category=bp.category,
            parameter_count=len(bp.parameters),
            restricted=bp.restricted,
        )
        for bp in BlueprintMapper.load_all_blueprints()
        if not bp.restricted or is_super
    ]


@router.post(
    "/{blueprint_id}/apply",
    status_code=status.HTTP_201_CREATED,
    summary="apply_blueprint",
    operation_id="apply_blueprint",
)
async def apply_blueprint(
    blueprint_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    bp = BlueprintMapper.load_blueprint(blueprint_id)
    if bp is None:
        raise HTTPException(status_code=404, detail=f"Blueprint '{blueprint_id}' not found")

    if bp.restricted and not settings.is_superuser(current_user.email):
        raise HTTPException(status_code=403, detail="This blueprint is restricted.")

    return await BlueprintMapper.execute_blueprint(db_session, bp, current_user.id)
