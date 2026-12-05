import hashlib
import secrets

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, status
from fastapi.routing import APIRoute
from pydantic import BaseModel
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import update as _sql_update, select
from sqlalchemy.ext.asyncio import AsyncSession
from services.cryptography.crypto import encrypt_token, decrypt_token
from backend.config import settings

_limiter = Limiter(key_func=get_remote_address)
from fastapi_users.exceptions import UserAlreadyExists
from services.authentication.authentication import (
    current_active_user,
    fastapi_users,
    get_jwt_strategy,
    get_user_manager,
)
from backend.database import get_db
from models.user import User
from schemas.user import LoginRequest, LoginTokenResponse, UserCreate, UserRead, UserSettings, UserUpdate

router = APIRouter()

@router.post(
    "/auth/login",
    response_model=LoginTokenResponse,
    summary="login",
    operation_id="login",
)
@_limiter.limit("10/minute")
async def login_endpoint(
    request: Request,
    schema: LoginRequest,
    user_manager=Depends(get_user_manager),
):
    credentials = type("Credentials", (), {"username": str(schema.email), "password": schema.password})()
    user = await user_manager.authenticate(credentials)
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid credentials",
        )

    jwt_strategy = get_jwt_strategy()
    access_token = await jwt_strategy.write_token(user)
    return LoginTokenResponse(access_token=access_token, token_type="bearer")


@router.post(
    "/auth/logout",
    status_code=status.HTTP_200_OK,
    summary="logout",
    operation_id="logout",
)
async def logout_endpoint(
    _: User = Depends(current_active_user),
):
    return {"message": "Logged out"}


@router.get(
    "/users/settings",
    response_model=UserSettings,
    tags=["users"],
    operation_id="getUserSettings",
)
async def get_user_settings(
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    s = current_user.settings or {}
    return UserSettings(
        custom_instructions=s.get("custom_instructions", ""),
        preferred_domain=s.get("preferred_domain", ""),
        agent_autonomy_level=s.get("agent_autonomy_level", "supervised"),
        agent_memory=s.get("agent_memory", ""),
        block_action_execution=s.get("block_action_execution", False),
        sdg=s.get("sdg", False),
        spotlight=s.get("spotlight"),
    )


@router.patch(
    "/users/settings",
    response_model=UserSettings,
    tags=["users"],
    operation_id="updateUserSettings",
)
async def update_user_settings(
    payload: UserSettings,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    # Merge with existing settings so a partial update (only the fields the client
    # actually sent) never wipes untouched fields like sdg / spotlight / agent_memory.
    existing = dict(current_user.settings or {})
    existing.update(payload.model_dump(exclude_unset=True))
    await db_session.execute(
        _sql_update(User)
        .where(User.id == current_user.id)
        .values(settings=existing)
    )
    await db_session.commit()
    return payload


router.include_router(
    fastapi_users.get_users_router(UserRead, UserUpdate),
    prefix="/users",
    tags=["users"],
)


@router.post(
    "/auth/register",
    response_model=UserRead,
    status_code=status.HTTP_201_CREATED,
    summary="register_user",
    operation_id="register_user",
)
async def register_user_endpoint(
    schema: UserCreate,
    user_manager=Depends(get_user_manager),
):
    if settings.ACCESS_CODE and schema.registration_password != settings.ACCESS_CODE:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid registration password")
    try:
        return await user_manager.create(schema, safe=True)
    except UserAlreadyExists as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="User already exists",
        ) from exc


class McpTokenResponse(BaseModel):
    mcp_token: str
    mcp_url: str


def _issue_mcp_token(plaintext: str) -> tuple[str, str]:
    encrypted = encrypt_token(plaintext)
    token_hash = hashlib.sha256(plaintext.encode()).hexdigest()
    return encrypted, token_hash


@router.get("/users/me/mcp-token", response_model=McpTokenResponse, tags=["users"], operation_id="getMcpToken")
async def get_mcp_token(
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    if current_user.mcp_token:
        plaintext = decrypt_token(current_user.mcp_token)
    else:
        plaintext = secrets.token_urlsafe(32)
        encrypted, token_hash = _issue_mcp_token(plaintext)
        await db_session.execute(
            _sql_update(User).where(User.id == current_user.id)
            .values(mcp_token=encrypted, mcp_token_hash=token_hash)
        )
        await db_session.commit()
    return McpTokenResponse(mcp_token=plaintext, mcp_url=f"https://scillion.com/mcp?token={plaintext}")


@router.post("/users/me/mcp-token/regenerate", response_model=McpTokenResponse, tags=["users"], operation_id="regenerateMcpToken")
async def regenerate_mcp_token(
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    plaintext = secrets.token_urlsafe(32)
    encrypted, token_hash = _issue_mcp_token(plaintext)
    await db_session.execute(
        _sql_update(User).where(User.id == current_user.id)
        .values(mcp_token=encrypted, mcp_token_hash=token_hash)
    )
    await db_session.commit()
    return McpTokenResponse(mcp_token=plaintext, mcp_url=f"https://scillion.com/mcp?token={plaintext}")


def rename_user_routes(app: FastAPI, api_prefix: str = "/api/v1") -> None:
    """Override FastAPI Users operation IDs to keep generated SDK names clean."""
    operation_id_map = {
        ("GET", f"{api_prefix}/users/me"): "get_current_user",
        ("PATCH", f"{api_prefix}/users/me"): "update_current_user",
        ("GET", f"{api_prefix}/users/{{id}}"): "get_user_by_id",
        ("PATCH", f"{api_prefix}/users/{{id}}"): "update_user_by_id",
        ("DELETE", f"{api_prefix}/users/{{id}}"): "delete_user_by_id",
    }

    # FastAPI ≥ 0.141 includes routers lazily (`_IncludedRouter`), so the APIRoute objects are
    # not reachable (nor prefixed) when this runs — rename in the generated schema instead.
    original_openapi = app.openapi

    def openapi_with_renamed_operations() -> dict:
        schema = original_openapi()
        for (method, path), operation_id in operation_id_map.items():
            operation = schema.get("paths", {}).get(path, {}).get(method.lower())
            if operation is not None:
                operation["operationId"] = operation_id
        return schema

    app.openapi = openapi_with_renamed_operations