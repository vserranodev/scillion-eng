from datetime import datetime
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from fastapi_users.schemas import BaseUser, BaseUserCreate, BaseUserUpdate


class UserRead(BaseUser[int]):
    name: str | None
    organization: str | None
    account_type: bool           # True = organization, False = personal
    created_at: datetime
    email: EmailStr

    model_config = ConfigDict(from_attributes=True)

class UserCreate(BaseUserCreate):
    name: str | None = None
    organization: str | None = None
    account_type: bool = True    # True = organization, False = personal
    email: EmailStr
    registration_password: str | None = None

    def create_update_dict(self):
        result = super().create_update_dict()
        result.pop("registration_password", None)
        return result

class UserUpdate(BaseUserUpdate):
    name: str | None = None
    organization: str | None = None
    is_organization: bool | None = None
    email: EmailStr | None = None


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class LoginTokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class SpotlightAttention(BaseModel):
    minimum: float | None = None
    maximum: float | None = None


class SpotlightSource(BaseModel):
    """Where a tile's value-per-step series comes from, plus which step(s) of it to show.

    A source produces a series; the step selection reads either one step (a single value) or a
    window (a trajectory) out of it. Fully generic — a run of an apple model or a wealth model
    binds identically.
    """
    kind: str = "auto"              # "auto" (latest run → else current) | "current" | "run" | "projection"
    run_id: int | None = None       # kind == "run": the specific operation/simulation to read history from
    horizon: int | None = None      # kind == "projection": steps to compute forward (t+1 .. t+horizon)
    step_from: int | None = None    # trajectory window start index (None = series start)
    step_to: int | None = None      # trajectory window end index (None = series end)
    value_step: int | None = None   # step index the displayed number reads (None = last visible step)


class SpotlightTile(BaseModel):
    state_id: int
    parameter_id: int                        # stable identity — survives renames
    parameter: str | None = None             # last-known name, for display fallback; resolved live from parameter_id
    source: SpotlightSource | None = None     # None → "auto"; where the value-per-step series comes from
    chart: bool = True                       # show the trajectory sparkline
    attention: SpotlightAttention | None = None


class SpotlightConfig(BaseModel):
    tiles: list[SpotlightTile] = Field(default_factory=list)
    group_by: str = Field(default="model")   # "model" | "none"
    attention_only: bool = Field(default=False)


class UserSettings(BaseModel):
    custom_instructions: str = Field(default="", max_length=8000)
    preferred_domain: str = Field(default="", max_length=100)
    agent_autonomy_level: str = Field(default="supervised")
    agent_memory: str = Field(default="", max_length=8000)

    block_action_execution: bool = Field(default=False)
    sdg: bool = Field(default=False)  # internal flag (set at register) — not shown in the settings UI
    spotlight: SpotlightConfig | None = None  # master-panel spotlight board — not shown in the settings UI