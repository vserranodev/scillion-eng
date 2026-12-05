from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from backend.database import Base


class SourceFile(Base):
    """A user-uploaded model file (Excel/CSV) attached to a state, for Prometheus "Source mode".

    Bytes live on disk under settings.SOURCE_FILES_DIRECTORY (pointer in `storage_path`), never in the
    DB. Files are interchangeable, not deletable: replacing one supersedes the old row (sets
    `superseded_at`), purges its bytes (`storage_path` → null), and inserts a new row — so the audit
    timeline (which file, when, what it built, verified to what) is kept forever even after the raw
    bytes are reclaimed. A user keeps at most settings.MAX_ACTIVE_SOURCE_FILES current rows.
    """

    __tablename__ = "source_files"

    id = Column(Integer, primary_key=True)
    state_id = Column(Integer, ForeignKey("states.id", ondelete="CASCADE"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)

    filename = Column(String(255), nullable=False)
    kind = Column(String(16), nullable=False)            # "excel" | "csv"
    storage_path = Column(String(512), nullable=True)    # under SOURCE_FILES_DIRECTORY; null once purged
    checksum = Column(String(64), nullable=False)        # sha256 — dedupe / integrity
    size_bytes = Column(Integer, nullable=True)

    # file<->model state machine (single source of truth for the UI badge):
    # attached | building | needs_review | verified | diverged | stale | failed
    status = Column(String(20), nullable=False, server_default="attached")
    is_reference = Column(Boolean, nullable=False, server_default="false")  # user-pinned ground truth
    superseded_at = Column(DateTime(timezone=True), nullable=True)          # null = CURRENT/active

    built_at = Column(DateTime(timezone=True), nullable=True)  # null = attached, not built
    build_session = Column(String, nullable=True)              # Prometheus run/thread that built it
    verification = Column(JSON, nullable=True)                 # {cells_checked, matched, max_rel_diff, r2, …}
    mapping = Column(JSON, nullable=True)                      # accepted approach/mapping (reproducible rebuild)
    error = Column(Text, nullable=True)

    created_at = Column(DateTime(timezone=True), server_default=func.now())

    state = relationship("State", back_populates="source_files")
