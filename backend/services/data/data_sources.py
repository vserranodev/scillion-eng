import asyncio
import logging
import math
import os
from datetime import date as _date, datetime, timezone
import numpy as np
import httpx

logger = logging.getLogger(__name__)
from jsonpath_ng.ext import parse as jsonpath_parse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from models.parameter import Parameter
from models.crud.state import get_state
from schemas.state import ExternalLoadRequest
from schemas.parameter import DataSourceTestRequest, DataSourceTestResult
from services.cryptography.crypto import decrypt_token


async def test_data_source(request: DataSourceTestRequest) -> DataSourceTestResult:
    url = request.url.strip()
    api_key_param = request.api_key_param or "api_key"
    headers: dict[str, str] = {}
    raw_request_token = request.token
    if raw_request_token and raw_request_token.startswith("${") and raw_request_token.endswith("}"):
        token = os.environ.get(raw_request_token[2:-1])
    else:
        token = raw_request_token
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if request.api_key:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}{api_key_param}={request.api_key}"
    if request.headers:
        headers.update(request.headers)
    try:
        async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
            response = await client.get(url, headers=headers)
        content_type = response.headers.get("content-type", "")
        raw_body = response.text[:4096]
        parsed_json: dict | list | None = None
        try:
            parsed_json = response.json()
        except Exception:
            pass
        extracted_value: float | None = None
        extraction_error: str | None = None
        if request.json_path:
            if parsed_json is None:
                extraction_error = "Response is not valid JSON"
            else:
                normalized = request.json_path if request.json_path.startswith("$") else f"$.{request.json_path}"
                try:
                    matches = jsonpath_parse(normalized).find(parsed_json)
                    if not matches:
                        extraction_error = f"Path '{normalized}' matched nothing"
                    else:
                        try:
                            extracted_value = float(matches[0].value)
                        except (TypeError, ValueError):
                            extracted_value = float(len(matches))
                except Exception as exc:
                    extraction_error = str(exc)
        elif parsed_json is None:
            try:
                extracted_value = float(raw_body.strip())
            except ValueError:
                extraction_error = "Response is not a plain float and no JSON path was given"
        return DataSourceTestResult(
            status_code=response.status_code,
            content_type=content_type,
            raw_body=raw_body,
            parsed_json=parsed_json,
            extracted_value=extracted_value,
            extraction_error=extraction_error,
        )
    except httpx.TimeoutException:
        return DataSourceTestResult(status_code=0, content_type="", raw_body="", extraction_error="Request timed out after 10 s")
    except Exception as exc:
        return DataSourceTestResult(status_code=0, content_type="", raw_body="", extraction_error=str(exc))


async def fetch_data_sources(obj, cfg: dict) -> ExternalLoadRequest:
    url = cfg.get("url", "")
    json_path = cfg.get("json_path")
    raw_token = cfg.get("token")
    raw_api_key = cfg.get("api_key")
    api_key_param = cfg.get("api_key_param") or "api_key"
    coordinate = cfg.get("coordinate")
    if raw_token and raw_token.startswith("${") and raw_token.endswith("}"):
        token = os.environ.get(raw_token[2:-1])
    else:
        token = decrypt_token(raw_token) if raw_token else None
    if raw_api_key and raw_api_key.startswith("${") and raw_api_key.endswith("}"):
        api_key = os.environ.get(raw_api_key[2:-1])
    else:
        api_key = decrypt_token(raw_api_key) if raw_api_key else None
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    if api_key:
        sep = "&" if "?" in url else "?"
        url = f"{url}{sep}{api_key_param}={api_key}"
    extra_headers = cfg.get("headers") or {}
    headers.update(extra_headers)
    try:
        async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
            response = await client.get(url, headers=headers)
            response.raise_for_status()
        if json_path:
            normalized_json_path = json_path if json_path.startswith("$") else f"$.{json_path}"
            matches = jsonpath_parse(normalized_json_path).find(response.json())
            if not matches:
                if "[?(" in normalized_json_path:
                    value = 0.0
                else:
                    raise ValueError(f"json_path '{normalized_json_path}' matched nothing")
            else:
                try:
                    value = float(matches[0].value)
                except (TypeError, ValueError):
                    try:
                        value = float((_date.fromisoformat(matches[0].value) - _date.today()).days)
                    except Exception:
                        value = float(len(matches))
        else:
            value = float(response.text.strip())
        if coordinate is not None:
            # One index per axis. A short coordinate would select a whole sub-block and fill it, so
            # its length is checked here — numpy raises on an out-of-range index but not on a short
            # one. The value keeps its shape: a source feeds one cell, not a row.
            existing = np.asarray(obj.value, dtype=float)
            if len(coordinate) != existing.ndim:
                raise ValueError(f"Coordinate {coordinate} has {len(coordinate)} indices for a value of {existing.ndim} axes.")
            existing[tuple(coordinate)] = value
            obj.value = existing.tolist()
        else:
            obj.value = value
        return ExternalLoadRequest(name=obj.name, stateful=obj.stateful, value=value, status="ok", coordinate=coordinate)
    except Exception as exc:
        return ExternalLoadRequest(name=obj.name, stateful=obj.stateful, value=None, status="error", error=str(exc), coordinate=coordinate)


async def load_data_sources(
    db_session: AsyncSession,
    state_id: int,
    user_id: int,
    parameter_id: int | None = None,
) -> list[ExternalLoadRequest] | None:
    state = await get_state(db_session, state_id, user_id=user_id)
    if not state:
        return None

    conditions = [Parameter.state_id == state_id, Parameter.data_source.isnot(None)]
    if parameter_id is not None:
        # Sync a single parameter's source(s) instead of the whole model.
        conditions.append(Parameter.id == parameter_id)
    parameters = (
        await db_session.execute(select(Parameter).where(*conditions))
    ).scalars().all()

    targets: list[tuple] = []
    for parameter in parameters:
        configs = parameter.data_source if isinstance(parameter.data_source, list) else [parameter.data_source]
        for cfg in configs:
            if cfg is not None:
                targets.append((parameter, cfg))

    results = await asyncio.gather(*[fetch_data_sources(obj, cfg) for obj, cfg in targets])
    # Stamp the last successful fetch time onto each source config (JSONB) so tiles/UI can show it.
    now_iso = datetime.now(timezone.utc).isoformat()
    for (parameter, cfg), result in zip(targets, results):
        if result.status == "ok":
            cfg["last_synced"] = now_iso
            flag_modified(parameter, "data_source")
    await db_session.commit()
    return list(results)
