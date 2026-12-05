from celery import Celery
from backend.config import settings

celery = Celery(
    "operations",
    broker=settings.REDIS_URL,
    backend=settings.REDIS_URL,
    include=["services.operations.simulation", "services.operations.actions"],
)

celery.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,
)

# Periodic safety net: every 5 minutes, resume any scheduled operation that fell behind its
# schedule (e.g. after a deploy/restart that lost the in-memory eta self-reschedule chain).
celery.conf.beat_schedule = {
    "reconcile-operations": {
        "task": "operations.simulation.reconcile",
        "schedule": 300.0,
    },
}
