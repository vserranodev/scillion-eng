from datetime import datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from models.source_file import SourceFile


async def create_source_file(
    db_session: AsyncSession,
    state_id: int,
    user_id: int,
    filename: str,
    kind: str,
    storage_path: str,
    checksum: str,
    size_bytes: int,
) -> SourceFile:
    record = SourceFile(
        state_id=state_id,
        user_id=user_id,
        filename=filename,
        kind=kind,
        storage_path=storage_path,
        checksum=checksum,
        size_bytes=size_bytes,
        status="attached",
    )
    db_session.add(record)
    await db_session.flush()
    await db_session.refresh(record)
    return record


async def get_source_files_by_state(
    db_session: AsyncSession,
    state_id: int,
    include_superseded: bool = True,
) -> list[SourceFile]:
    """Current files first (by newest), then the superseded timeline."""
    stmt = select(SourceFile).where(SourceFile.state_id == state_id)
    if not include_superseded:
        stmt = stmt.where(SourceFile.superseded_at.is_(None))
    stmt = stmt.order_by(SourceFile.superseded_at.is_(None).desc(), SourceFile.created_at.desc())
    return list((await db_session.execute(stmt)).scalars().all())


async def get_source_file(db_session: AsyncSession, file_id: int, user_id: int) -> SourceFile | None:
    stmt = select(SourceFile).where(SourceFile.id == file_id, SourceFile.user_id == user_id)
    return (await db_session.execute(stmt)).scalar_one_or_none()


async def count_active_by_user(db_session: AsyncSession, user_id: int) -> int:
    """How many CURRENT (non-superseded) files this user has across all their models."""
    stmt = select(func.count()).select_from(SourceFile).where(
        SourceFile.user_id == user_id,
        SourceFile.superseded_at.is_(None),
    )
    return int((await db_session.execute(stmt)).scalar_one())


async def supersede_source_file(db_session: AsyncSession, record: SourceFile) -> SourceFile:
    """Mark a file superseded and drop its byte pointer. The row is kept for lineage; the caller
    purges the actual bytes on disk."""
    record.superseded_at = datetime.now(timezone.utc)
    record.storage_path = None
    db_session.add(record)
    await db_session.flush()
    await db_session.refresh(record)
    return record
