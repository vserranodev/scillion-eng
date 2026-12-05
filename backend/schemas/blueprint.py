from __future__ import annotations

from pydantic import BaseModel, Field

from schemas.parameter import DataSourceConfig, ValueConstraints
from schemas.state import Axis


class BlueprintParameter(BaseModel):
    name:        str = Field(min_length=1, max_length=120)
    description: str | None = None
    value:       float | list = 0.0
    deviation:   float | list | None = None
    operation:   str | None = Field(default=None, max_length=500)
    constraints: ValueConstraints | None = Field(
        default=None,
        description="The bounds this quantity is held within on every run: {min, max}.",
    )
    dt:          bool = Field(
        default=False,
        description="Whether this value is per unit of time, and so scales with the run's resolution.",
    )
    data_source: DataSourceConfig | list[DataSourceConfig] | None = None


class Blueprint(BaseModel):
    id:                  str
    name:                str = Field(min_length=1, max_length=120)
    description:         str | None = None
    category:            str = "general"
    axes:                list[Axis] = Field(default_factory=list)
    parameters:          list[BlueprintParameter] = Field(default_factory=list)
    restricted:          bool = False
    inherit:             str | None = None


class BlueprintSummary(BaseModel):
    """Lightweight representation returned by the list endpoint."""
    id:              str
    name:            str
    description:     str | None
    category:        str
    parameter_count: int
    restricted:      bool = False
