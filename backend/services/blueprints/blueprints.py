import json
import logging
from pathlib import Path
from typing import Optional

from sqlalchemy.ext.asyncio import AsyncSession

from models.crud.state import create_state
from models.parameter import Parameter
from schemas.blueprint import Blueprint
from schemas.state import StateCreate

logger = logging.getLogger(__name__)

BLUEPRINTS_DIR = Path(__file__).parent.parent.parent / "blueprints"


class BlueprintMapper:
    """Maps between Blueprint templates (JSON) and database objects."""

    @staticmethod
    def load_blueprint(blueprint_id: str) -> Optional[Blueprint]:
        """Load a blueprint from JSON file by ID, resolving inheritance if present."""
        path = BLUEPRINTS_DIR / f"{blueprint_id}.json"
        if not path.exists():
            return None
        try:
            with open(path) as blueprint_file:
                data = json.load(blueprint_file)
            if "inherit" in data:
                parent_blueprint = BlueprintMapper.load_blueprint(data["inherit"])
                if parent_blueprint is None:
                    raise ValueError(f"Parent blueprint '{data['inherit']}' not found")
                data = BlueprintMapper._merge(parent_blueprint.model_dump(), data)
            return Blueprint.model_validate(data)
        except Exception as exc:
            logger.error(f"Error loading blueprint {blueprint_id}: {exc}")
            raise

    @staticmethod
    def _merge(parent: dict, child: dict) -> dict:
        """Merge a child blueprint dict on top of a parent, with child overriding by name."""
        merged = {**parent}
        for field in ["id", "name", "description", "category", "axes", "restricted"]:
            if field in child:
                merged[field] = child[field]
        # Merge parameters by name: child overrides parent entries. Bounds ride along inside each
        # parameter now, so overriding a parameter overrides its bounds with it.
        parent_parameters = {item["name"]: item for item in parent.get("parameters", [])}
        parent_parameters.update({item["name"]: item for item in child.get("parameters", [])})
        merged["parameters"] = list(parent_parameters.values())
        merged.pop("inherit", None)
        return merged

    @staticmethod
    def load_all_blueprints() -> list[Blueprint]:
        """Load all blueprints from the blueprints directory."""
        loaded_blueprints = []
        for path in sorted(BLUEPRINTS_DIR.glob("*.json")):
            try:
                with open(path) as blueprint_file:
                    data = json.load(blueprint_file)
                loaded_blueprints.append(Blueprint.model_validate(data))
                logger.info(f"[BLUEPRINTS] Loaded {path.name}")
            except Exception as exc:
                logger.error(f"[BLUEPRINTS] Failed to load {path.name}: {exc}")
        return loaded_blueprints

    @staticmethod
    async def execute_blueprint(
        db_session: AsyncSession,
        blueprint: Blueprint,
        user_id: int,
    ) -> dict:
        """Execute a blueprint to create a State with all its parameters."""
        try:
            logger.info(f"[APPLY] Creating state from blueprint {blueprint.id}")

            db_state = await create_state(
                db_session,
                StateCreate(
                    name=blueprint.name,
                    description=blueprint.description,
                    axes=blueprint.axes,
                ),
                user_id=user_id,
            )

            # Pass 1: create all parameters without operations so all names are established in DB
            db_parameters_by_name: dict[str, Parameter] = {}
            for blueprint_parameter in blueprint.parameters:
                db_parameter = Parameter(
                    state_id=db_state.id,
                    name=blueprint_parameter.name,
                    description=blueprint_parameter.description,
                    value=blueprint_parameter.value,
                    deviation=blueprint_parameter.deviation,
                    constraints=blueprint_parameter.constraints.model_dump() if blueprint_parameter.constraints else None,
                    dt=blueprint_parameter.dt,
                    operation=None,
                    data_source=(
                        [ds.model_dump(exclude_none=True) for ds in blueprint_parameter.data_source]
                        if isinstance(blueprint_parameter.data_source, list)
                        else blueprint_parameter.data_source.model_dump(exclude_none=True)
                        if blueprint_parameter.data_source is not None
                        else None
                    ),
                )
                db_session.add(db_parameter)
                db_parameters_by_name[blueprint_parameter.name] = db_parameter
            await db_session.flush()

            # Pass 2: set operations — all names now exist in DB so validation passes
            for blueprint_parameter in blueprint.parameters:
                if blueprint_parameter.operation:
                    db_parameters_by_name[blueprint_parameter.name].operation = blueprint_parameter.operation
            await db_session.flush()

            await db_session.commit()
            await db_session.refresh(db_state)

            return {
                "state_id": db_state.id,
                "state_name": db_state.name,
                "parameters": len(db_parameters_by_name),
            }
        except Exception as exc:
            logger.error(f"[ERROR] Exception in execute_blueprint: {type(exc).__name__}: {exc}")
            raise
