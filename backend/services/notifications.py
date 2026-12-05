"""Notification checkpoints — the canonical taxonomy of events surfaced on the timeline.

Single source of truth for what a notification checkpoint can be. The enum is exported to the
frontend through the generated SDK (it is referenced by `NotificationData`, which types
`CheckpointItem.notification_data`), so the UI never hardcodes the event list.

Events are emitted across the app: services/operations/{simulation,actions}.py,
api/routers/action.py and services/agent/agent.py.
"""
from enum import Enum

from pydantic import BaseModel, ConfigDict


class NotificationEvent(str, Enum):
    ANOMALY = "anomaly"
    OPERATION_COMPLETED = "operation_completed"
    STEP_COMPLETED = "step_completed"
    ACTION_PROPOSED = "action_proposed"
    ACTION_CREATED = "action_created"
    # Approved/rejected are written by api/routers/action.py. They were emitted for a long time
    # without being declared here, because nothing validated a notification on the way out.
    ACTION_APPROVED = "action_approved"
    ACTION_REJECTED = "action_rejected"
    ACTION_EXECUTED = "action_executed"
    ACTION_BLOCKED = "action_blocked"
    ACTION_FAILED = "action_failed"
    AGENT_ACTION = "agent_action"
    SOURCE_SYNCED = "source_synced"
    SOURCE_FILE_ADDED = "source_file_added"


class NotificationData(BaseModel):
    """Payload stored under a notification checkpoint. The typed fields are common to every event;
    extra event-specific keys (e.g. action_id) are preserved via extra='allow'."""
    model_config = ConfigDict(extra="allow")

    event: NotificationEvent
    message: str
