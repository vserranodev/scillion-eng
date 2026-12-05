from enum import Enum
from datetime import datetime
from pydantic import BaseModel, ConfigDict, Field, model_validator


class DataSourceConfig(BaseModel):
    url: str
    token: str | None = None
    api_key: str | None = None
    api_key_param: str | None = None
    json_path: str | None = None
    # Which cell of a shaped parameter this source feeds: one index per axis, so [0, 4] is the first
    # team's fifth part. It was a single index into the flattened value, which stopped meaning
    # anything once a model could be 5 × 35 rather than 175 in a row.
    coordinate: list[int] | None = None
    headers: dict[str, str] | None = None
    refresh: bool = False  # when true, re-fetched at the start of every operation step (live source)
    last_synced: str | None = None  # ISO timestamp of the last successful fetch — stamped on sync


class DataSourceTestRequest(BaseModel):
    url: str
    token: str | None = None
    api_key: str | None = None
    api_key_param: str | None = None
    json_path: str | None = None
    headers: dict[str, str] | None = None


class DataSourceTestResult(BaseModel):
    status_code: int
    content_type: str
    raw_body: str
    parsed_json: dict | list | None = None
    extracted_value: float | None = None
    extraction_error: str | None = None


class ParameterUnit(str, Enum):
    """Concrete display units — each carries its symbol, always rendered as a suffix
    (110.4M $, 12.4%, 35 bps). None (unset) renders a plain number."""
    def __new__(cls, value: str, symbol: str):
        obj = str.__new__(cls, value)
        obj._value_ = value
        obj.symbol = symbol
        return obj

    usd      = ("usd", "$")
    eur      = ("eur", "€")
    chf      = ("chf", "CHF")
    percent  = ("percent", "%")
    bps      = ("bps", "bps")
    multiple = ("multiple", "×")
    quantity = ("quantity", "")
    unit     = ("unit", "u")


class ParameterUnitInfo(BaseModel):
    """One unit's display metadata, derived from the ParameterUnit enum — the single source of truth
    the frontend consumes (no duplicated symbol map)."""
    value:  str
    symbol: str

    @staticmethod
    def registry() -> "list[ParameterUnitInfo]":
        return [ParameterUnitInfo(value=u.value, symbol=u.symbol) for u in ParameterUnit]


class ValueConstraints(BaseModel):

    min: float | None = Field(default=None, description="Lower bound (inclusive).")
    max: float | None = Field(default=None, description="Upper bound (inclusive).")

    @model_validator(mode="after")
    def validate_bounds(self) -> "ValueConstraints":
        if self.min is not None and self.max is not None and self.min > self.max:
            raise ValueError(f"min ({self.min}) must be <= max ({self.max})")
        return self

    def model_dump(self, **kwargs):
        kwargs.setdefault("exclude_none", True)
        return super().model_dump(**kwargs)


class ParameterCreate(BaseModel):
    state_id:    int | None = None
    name:        str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    value:       float | list = 0.0
    deviation:   float | list | None = None
    operation:     str | None = Field(default=None, max_length=500)
    constraints: ValueConstraints | None = None
    dt:          bool = False
    data_source: DataSourceConfig | list[DataSourceConfig] | None = None
    unit:        ParameterUnit | None = None


class ParameterRead(BaseModel):
    id:          int
    state_id:    int
    name:        str
    description: str | None
    stateful:    bool
    value:       float | list
    deviation:   float | list | None
    operation:     str | None
    constraints: ValueConstraints | None = None
    dt:          bool = False
    data_source: DataSourceConfig | list[DataSourceConfig] | None
    unit:        ParameterUnit | None = None
    created_at:  datetime

    model_config = ConfigDict(from_attributes=True)


class ParameterUpdate(BaseModel):
    name:        str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    value:       float | list | None = None
    deviation:   float | list | None = None
    operation:     str | None = None
    constraints: ValueConstraints | None = None
    dt:          bool | None = None
    data_source: DataSourceConfig | list[DataSourceConfig] | None = None
    unit:        ParameterUnit | None = None
