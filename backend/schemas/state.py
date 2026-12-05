from datetime import datetime
from typing import Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, model_validator


class Axis(BaseModel):
    """One axis of the model: how many components it has and what they are called.

    Described whole, so its size and its labels cannot drift apart. `size` is derived from `labels`
    when only those are given, and a mismatch between the two is refused rather than resized.
    """
    name: str
    size: int | None = None
    labels: list[str] | None = None

    @model_validator(mode="after")
    def _size(self) -> "Axis":
        if self.size is None and self.labels is None:
            raise ValueError(f"Axis '{self.name}' needs a size or its labels.")
        if self.labels is not None:
            if self.size is not None and self.size != len(self.labels):
                raise ValueError(f"Axis '{self.name}' declares size {self.size} but carries {len(self.labels)} labels.")
            self.size = len(self.labels)
        return self


class StateCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    axes: list[Axis] = Field(default_factory=list)

class StateRead(BaseModel):
    id: int
    user_id: int
    name: str
    description: str | None
    axes: list[Axis] = Field(default_factory=list)
    created_at: datetime
    last_opened_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)

class StateUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    axes: list[Axis] | None = None


class ExternalLoadRequest(BaseModel):
    name: str
    stateful: bool
    value: Optional[float]
    status: Literal["ok", "error"]
    error: Optional[str] = None
    coordinate: list[int] | None = None
