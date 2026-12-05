"""Disk storage for uploaded source files (Prometheus "Source mode").

Bytes live under settings.SOURCE_FILES_DIRECTORY, never in the DB. Superseded files have their bytes
purged; the DB row (lineage) is kept. No encryption in v1.
"""
import hashlib
import os
import uuid

from backend.config import settings


def _base_dir() -> str:
    path = settings.SOURCE_FILES_DIRECTORY
    os.makedirs(path, exist_ok=True)
    return path


def save_source_file(state_id: int, filename: str, content: bytes) -> tuple[str, str, int]:
    """Write bytes to disk under SOURCE_FILES_DIRECTORY/<state_id>/. Returns (storage_path, sha256, size)."""
    checksum = hashlib.sha256(content).hexdigest()
    state_dir = os.path.join(_base_dir(), str(state_id))
    os.makedirs(state_dir, exist_ok=True)
    safe_name = os.path.basename(filename) or "upload"
    storage_path = os.path.join(state_dir, f"{uuid.uuid4().hex}_{safe_name}")
    with open(storage_path, "wb") as handle:
        handle.write(content)
    return storage_path, checksum, len(content)


def purge_source_file(storage_path: str | None) -> None:
    """Delete the bytes of a superseded file. Idempotent; never raises on a missing file."""
    if not storage_path:
        return
    try:
        os.remove(storage_path)
    except FileNotFoundError:
        pass
