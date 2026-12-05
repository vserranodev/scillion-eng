from datetime import datetime
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict


class SourceFileRead(BaseModel):
    """What the Sources panel shows. `storage_path` is internal and never exposed."""
    id: int
    state_id: int
    filename: str
    kind: str
    checksum: str
    size_bytes: Optional[int] = None
    status: str
    is_reference: bool
    superseded_at: Optional[datetime] = None    # null = current/active
    built_at: Optional[datetime] = None
    verification: Optional[dict[str, Any]] = None
    error: Optional[str] = None
    created_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)
