import logging

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.config import settings
from backend.database import get_db
from services.authentication.authentication import current_active_user
from models.state import State
from models.user import User
from models.crud.source_file import (
    count_active_by_user,
    create_source_file,
    get_source_file,
    get_source_files_by_state,
    supersede_source_file,
)
from schemas.source_file import SourceFileRead
from services.data.file_storage import purge_source_file, save_source_file
from services.notifications import NotificationEvent
from services.operations.simulation import _write_notification

logger = logging.getLogger(__name__)

router = APIRouter(tags=["source_files"])

_KINDS = {".xlsx": "excel", ".xls": "excel", ".csv": "csv"}


async def _verify_state(db_session: AsyncSession, state_id: int, user_id: int) -> None:
    state = (
        await db_session.execute(select(State).where(State.id == state_id, State.user_id == user_id))
    ).scalar_one_or_none()
    if not state:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model not found")


def _kind_from_name(filename: str) -> str:
    lower = (filename or "").lower()
    for ext, kind in _KINDS.items():
        if lower.endswith(ext):
            return kind
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail="Unsupported file type — upload an .xlsx, .xls or .csv file.",
    )


@router.post(
    "/states/{state_id}/source-files",
    response_model=SourceFileRead,
    status_code=status.HTTP_201_CREATED,
    operation_id="upload_source_file",
)
async def upload_source_file(
    state_id: int,
    file: UploadFile = File(...),
    replace_id: int | None = Query(default=None, description="Supersede this current file instead of adding a new slot."),
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    await _verify_state(db_session, state_id, current_user.id)
    kind = _kind_from_name(file.filename or "")
    content = await file.read()
    if not content:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Empty file.")

    # Swap, don't delete: superseding the replaced file frees a slot and purges its bytes (row kept).
    if replace_id is not None:
        target = await get_source_file(db_session, replace_id, current_user.id)
        if not target or target.superseded_at is not None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File to replace not found.")
        purge_source_file(target.storage_path)
        await supersede_source_file(db_session, target)

    if await count_active_by_user(db_session, current_user.id) >= settings.MAX_ACTIVE_SOURCE_FILES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"You can keep at most {settings.MAX_ACTIVE_SOURCE_FILES} current source files. "
                "Replace one instead (its history is preserved)."
            ),
        )

    storage_path, checksum, size_bytes = save_source_file(state_id, file.filename or "upload", content)
    record = await create_source_file(
        db_session, state_id, current_user.id, file.filename or "upload", kind, storage_path, checksum, size_bytes,
    )
    # Surface the attach as a filterable checkpoint on this model (this also commits the session).
    await _write_notification(
        db_session,
        state_id,
        event=NotificationEvent.SOURCE_FILE_ADDED,
        message=f"Source file attached — {record.filename}",
        data={"source_file_id": record.id, "filename": record.filename, "kind": kind},
    )
    await db_session.refresh(record)
    logger.info("source_file uploaded id=%s state=%s user=%s kind=%s", record.id, state_id, current_user.id, kind)
    return SourceFileRead.model_validate(record, from_attributes=True)


@router.get(
    "/states/{state_id}/source-files",
    response_model=list[SourceFileRead],
    operation_id="get_source_files",
)
async def get_source_files(
    state_id: int,
    include_history: bool = Query(default=True, description="Include superseded files (the timeline)."),
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    await _verify_state(db_session, state_id, current_user.id)
    files = await get_source_files_by_state(db_session, state_id, include_superseded=include_history)
    return [SourceFileRead.model_validate(f, from_attributes=True) for f in files]


@router.delete(
    "/source-files/{file_id}",
    response_model=SourceFileRead,
    operation_id="detach_source_file",
)
async def detach_source_file(
    file_id: int,
    db_session: AsyncSession = Depends(get_db),
    current_user: User = Depends(current_active_user),
):
    """Detach = supersede: purge the bytes but keep the row (permanent lineage). Not a hard delete."""
    record = await get_source_file(db_session, file_id, current_user.id)
    if not record:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source file not found.")
    if record.superseded_at is None:
        purge_source_file(record.storage_path)
        await supersede_source_file(db_session, record)
        await db_session.commit()
        await db_session.refresh(record)
    return SourceFileRead.model_validate(record, from_attributes=True)
