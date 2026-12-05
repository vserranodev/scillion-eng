from fastapi import Depends, HTTPException, Request, status
from fastapi_users import FastAPIUsers, IntegerIDMixin, BaseUserManager
from fastapi_users.authentication import AuthenticationBackend, BearerTransport, JWTStrategy
from fastapi_users.db import SQLAlchemyUserDatabase
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from backend.database import get_db
from backend.config import settings
from models.user import User

SECRET = settings.SECRET_KEY

async def get_user_db(session: AsyncSession = Depends(get_db)):
    yield SQLAlchemyUserDatabase(session, User)

class UserManager(IntegerIDMixin, BaseUserManager[User, int]):
    reset_password_token_secret = SECRET
    verification_token_secret = SECRET

async def get_user_manager(user_db=Depends(get_user_db)):
    yield UserManager(user_db)

bearer_transport = BearerTransport(tokenUrl="auth/login")

def get_jwt_strategy() -> JWTStrategy:
    return JWTStrategy(secret=SECRET, lifetime_seconds=3600 * 24) #

auth_backend = AuthenticationBackend(
    name="jwt",
    transport=bearer_transport,
    get_strategy=get_jwt_strategy,
)

fastapi_users = FastAPIUsers[User, int](get_user_manager, [auth_backend])

current_user = fastapi_users.current_user(active=True)
_optional_user = fastapi_users.current_user(active=True, optional=True)

async def current_active_user(
    request: Request,
    user_manager: UserManager = Depends(get_user_manager),
    jwt_user: User | None = Depends(_optional_user),
) -> User:
    auth_header = request.headers.get("Authorization", "")
    token = auth_header.removeprefix("Bearer ").strip() if auth_header.startswith("Bearer ") else ""

    if token and settings.MCP_TOKEN and token == settings.MCP_TOKEN:
        if not settings.SUPERUSER_EMAIL:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="SUPERUSER_EMAIL not configured")
        result = await user_manager.user_db.session.execute(select(User).where(User.email == settings.SUPERUSER_EMAIL))
        user = result.scalar_one_or_none()
        if user and user.is_active:
            return user
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Superuser not found")

    if jwt_user:
        return jwt_user
    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")
