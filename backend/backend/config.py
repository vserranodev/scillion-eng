import sys
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict
from fastapi.middleware.cors import CORSMiddleware

ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT / ".env"


_backend_root = str(ROOT / "backend")
sys.path.insert(0, _backend_root)

class Settings(BaseSettings):
    DATABASE_URL: str
    SECRET_KEY: str
    DEBUG: bool
    NEXT_PUBLIC_API_BASE_URL: str
    FRONTEND_URL: str = "http://localhost:3000"
    OPENAI_API_KEY: str | None = None
    OPENAI_MODEL: str = "gpt-4o"
    ANTHROPIC_API_KEY: str | None = None
    ANTHROPIC_MODEL: str = "claude-sonnet-4-5"
    SUPERUSER_EMAIL: str | None = None  # kept for auth; also parsed as comma-separated superuser list

    @property
    def superuser_emails(self) -> list[str]:
        if not self.SUPERUSER_EMAIL:
            return []
        return [e.strip() for e in self.SUPERUSER_EMAIL.split(",") if e.strip()]

    def is_superuser(self, email: str) -> bool:
        return email in self.superuser_emails
    FERNET_KEY: str | None = None
    REDIS_URL: str = "redis://localhost:6379/0"
    MCP_TOKEN: str | None = None
    ACCESS_CODE: str | None = None
    LANGFUSE_PUBLIC_KEY: str | None = None
    LANGFUSE_SECRET_KEY: str | None = None
    LANGFUSE_HOST: str | None = None        # alias for LANGFUSE_BASE_URL
    LANGFUSE_BASE_URL: str | None = None
    HERMES_URL: str = "http://hermes_hermes_1:8642"
    HERMES_API_KEY: str | None = None

    # Source files (Prometheus "Source mode"): where uploaded model files are stored, and the max
    # number of CURRENT (non-superseded) files a user may keep. Bytes live on disk under this dir.
    # Repo-root-anchored so it's writable both in local dev (scillion/source_files_directory) and in
    # Docker (ROOT resolves to "/", i.e. /source_files_directory — which the Dockerfile mkdir creates).
    SOURCE_FILES_DIRECTORY: str = str(ROOT / "source_files_directory")
    MAX_ACTIVE_SOURCE_FILES: int = 3

    # Read the single .env file from the repository root.
    model_config = SettingsConfigDict(
        env_file=ENV_FILE,
        extra="ignore",
    )

settings = Settings()

_allowed_origins = list({
    settings.FRONTEND_URL,
    "http://localhost:3000",
    "http://127.0.0.1:3000",
})

middleware = {
    "CORSMiddleware": CORSMiddleware,
    "allow_origins": _allowed_origins,
    "allow_credentials": True,
    "allow_methods": ["*"],
    "allow_headers": ["*"],
}