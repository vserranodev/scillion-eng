import re
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from fastapi import HTTPException

from services.cryptography.crypto import encrypt_token
from services.data.data import assert_entity_name_unique
from models.state import State
from models.parameter import Parameter
from models.crud.operations_parsing.operations import (
    SUPPORTED_FUNCTIONS,
    compile_operation,
    referenced_names,
)
from schemas.parameter import ParameterCreate, ParameterUpdate

# The names an operation may use that are not parameters: the functions the grammar supports. Derived
# from that grammar, so this list cannot offer the user something the engine then fails to evaluate.
# They are equally refused as parameter names, so `max(a, b)` is never ambiguous with a reference.
RESERVED_PARAMETER_NAMES = frozenset(SUPPORTED_FUNCTIONS)


async def _validate_operation_references(
    db_session: AsyncSession,
    operation: str,
    state_id: int,
) -> None:
    """Raise HTTP 422 if the operation cannot be built for this state.

    Two failures are worth catching before the parameter is stored, because both would otherwise
    surface part-way through a simulation: a name that is not a parameter here (all parameters count
    — a stateful may reference itself, as in `stock = stock + net_flow`), and an expression the
    grammar does not accept, such as an unsupported function or bad syntax.
    """
    result = await db_session.execute(
        select(Parameter.name).where(Parameter.state_id == state_id)
    )
    existing_names = {row[0] for row in result.fetchall()}

    all_identifiers = set(re.findall(r"\b[a-zA-Z_][a-zA-Z0-9_]*\b", operation))
    unknown_names = all_identifiers - existing_names - RESERVED_PARAMETER_NAMES
    if unknown_names:
        raise HTTPException(
            status_code=422,
            detail=f"Operation references unknown parameter names: {sorted(unknown_names)}"
        )

    # Compile it exactly as the engine will, against the operands it refers to.
    try:
        compile_operation(operation, referenced_names(operation, existing_names))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _encrypt_data_source_credentials(data_source_raw) -> None:
    entries = data_source_raw if isinstance(data_source_raw, list) else ([data_source_raw] if isinstance(data_source_raw, dict) else [])
    for entry in entries:
        if isinstance(entry, dict):
            if entry.get("token"):
                entry["token"] = encrypt_token(entry["token"])
            if entry.get("api_key"):
                entry["api_key"] = encrypt_token(entry["api_key"])


async def create_parameter(db_session: AsyncSession, parameter_schema: ParameterCreate, user_id: int) -> Parameter:
    state_result = await db_session.execute(
        select(State).where(State.id == parameter_schema.state_id, State.user_id == user_id)
    )
    db_state = state_result.scalar_one_or_none()
    if not db_state:
        raise HTTPException(status_code=404, detail="Model not found")

    if parameter_schema.name in RESERVED_PARAMETER_NAMES:
        raise HTTPException(status_code=422, detail=f"'{parameter_schema.name}' is a reserved name and cannot be used as a parameter name")

    await assert_entity_name_unique(db_session, parameter_schema.name, state_id=parameter_schema.state_id, entity_label="parameter")

    parameter_data = parameter_schema.model_dump()

    if parameter_data.get("data_source"):
        _encrypt_data_source_credentials(parameter_data["data_source"])

    db_parameter = Parameter(**parameter_data)
    db_session.add(db_parameter)
    await db_session.flush()

    if parameter_data.get("operation"):
        await _validate_operation_references(db_session, parameter_data["operation"], parameter_schema.state_id)

    await db_session.refresh(db_parameter)
    return db_parameter


async def get_parameter(db_session: AsyncSession, parameter_id: int, user_id: int) -> Parameter | None:
    result = await db_session.execute(
        select(Parameter)
        .join(State, Parameter.state_id == State.id)
        .where(Parameter.id == parameter_id, State.user_id == user_id)
    )
    return result.scalar_one_or_none()


async def get_parameters_by_state(
    db_session: AsyncSession,
    state_id: int,
    user_id: int,
) -> list[Parameter]:
    # Filtered after the query, not in it: statefulness is read off the formula, so there is no
    # column to compare against.
    parameters_db = await db_session.execute(
        select(Parameter)
        .join(State, Parameter.state_id == State.id)
        .where(Parameter.state_id == state_id, State.user_id == user_id)
    )
    parameters = list(parameters_db.scalars().all())
    return parameters 

async def update_parameter(
    db_session: AsyncSession,
    parameter_id: int,
    parameter_schema: ParameterUpdate,
    user_id: int,
) -> Parameter | None:
    db_parameter = await get_parameter(db_session, parameter_id, user_id)
    if not db_parameter:
        return None

    update_data = parameter_schema.model_dump(exclude_unset=True)

    if "name" in update_data and update_data["name"] != db_parameter.name:
        if update_data["name"] in RESERVED_PARAMETER_NAMES:
            raise HTTPException(status_code=422, detail=f"'{update_data['name']}' is a reserved name")
        await assert_entity_name_unique(
            db_session, update_data["name"],
            state_id=db_parameter.state_id,
            exclude_id=parameter_id,
            entity_label="parameter"
        )
        # Cascade the rename into other parameters' operations that reference the OLD name, so a
        # rename never orphans a formula (which would otherwise fail to build later).
        old_name, new_name = db_parameter.name, update_data["name"]
        reference_pattern = re.compile(r"(?<![a-zA-Z0-9_])" + re.escape(old_name) + r"(?![a-zA-Z0-9_])")
        for other_parameter in await get_parameters_by_state(db_session, db_parameter.state_id, user_id):
            if other_parameter.id == parameter_id or not other_parameter.operation:
                continue
            if reference_pattern.search(other_parameter.operation):
                other_parameter.operation = reference_pattern.sub(new_name, other_parameter.operation)
                db_session.add(other_parameter)

    if "operation" in update_data and update_data["operation"]:
        await _validate_operation_references(db_session, update_data["operation"], db_parameter.state_id)

    if "data_source" in update_data and update_data["data_source"]:
        _encrypt_data_source_credentials(update_data["data_source"])

    for key, value in update_data.items():
        setattr(db_parameter, key, value)

    await db_session.flush()
    await db_session.refresh(db_parameter)
    return db_parameter


async def delete_parameter(db_session: AsyncSession, parameter_id: int, user_id: int) -> bool:
    db_parameter = await get_parameter(db_session, parameter_id, user_id)
    if not db_parameter:
        return False

    all_parameters = await get_parameters_by_state(db_session, db_parameter.state_id, user_id)
    for other_parameter in all_parameters:
        if other_parameter.id == parameter_id or not other_parameter.operation:
            continue
        pattern = r"(?<![a-zA-Z0-9_])" + re.escape(db_parameter.name) + r"(?![a-zA-Z0-9_])"
        if re.search(pattern, other_parameter.operation):
            raise HTTPException(
                status_code=409,
                detail=f"Cannot delete '{db_parameter.name}' — it is referenced in the formula of '{other_parameter.name}'"
            )

    await db_session.delete(db_parameter)
    return True
