"""One background job per camera (alignment or calibration), with progress and cancellation."""

import asyncio
import datetime as dt
import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import TypeVar

logger = logging.getLogger(__name__)
T = TypeVar("T")


# Cancel reasons that mean Frigate is taking the camera over: a job must not send any more moves.
MANUAL_CONTROL = "manual control from Frigate"
OTHER_PRESET = "Frigate requested another preset"
FRIGATE_TAKES_OVER = frozenset({MANUAL_CONTROL, OTHER_PRESET})


class JobCancelled(Exception):
    pass


class JobBusy(RuntimeError):
    pass


class CancelToken:
    """Cancellation is cooperative: a job stops at its next check() or interruptible wait().

    Camera commands are never interrupted half-way; waits (for a picture, or a pause) are, so a
    cancel request from Frigate does not sit behind a picture that takes seconds to arrive.
    """

    def __init__(self) -> None:
        self.reason: str | None = None
        self._event = asyncio.Event()

    @property
    def cancelled(self) -> bool:
        return self.reason is not None

    def cancel(self, reason: str) -> None:
        if self.reason is None:
            self.reason = reason
        self._event.set()

    async def wait(self, awaitable: Awaitable[T]) -> T:
        """Await something, but give up at once (raising JobCancelled) if the job is cancelled meanwhile."""
        self.check()
        work = asyncio.ensure_future(awaitable)
        stopper = asyncio.ensure_future(self._event.wait())
        try:
            await asyncio.wait({work, stopper}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            stopper.cancel()
        if work.done():
            return work.result()
        work.cancel()  # a picture still on its way is simply dropped
        raise JobCancelled(self.reason)

    def check(self) -> None:
        if self.reason is not None:
            raise JobCancelled(self.reason)


@dataclass
class Job:
    camera_id: str
    kind: str  # align | calibrate
    preset_id: str | None = None
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    state: str = "running"  # running | done | failed | cancelled
    progress: float = 0.0
    message: str = "Starting…"
    log: list[dict] = field(default_factory=list)
    result: dict = field(default_factory=dict)
    started_at: dt.datetime = field(default_factory=lambda: dt.datetime.now(dt.UTC))
    finished_at: dt.datetime | None = None
    cancel_token: CancelToken = field(default_factory=CancelToken)
    task: asyncio.Task | None = None

    def update(self, message: str, progress: float | None = None, level: str = "info") -> None:
        self.message = message
        if progress is not None:
            self.progress = max(0.0, min(1.0, progress))
        self.log.append({"t": dt.datetime.now(dt.UTC).isoformat(), "text": message, "level": level})
        del self.log[:-60]

    def as_dict(self) -> dict:
        return {
            "id": self.id, "camera_id": self.camera_id, "kind": self.kind, "preset_id": self.preset_id,
            "state": self.state, "progress": round(self.progress, 3), "message": self.message, "log": self.log,
            "result": self.result, "started_at": self.started_at.isoformat(),
            "finished_at": self.finished_at.isoformat() if self.finished_at else None,
        }


class JobManager:
    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}

    def current(self, camera_id: str) -> Job | None:
        return self._jobs.get(camera_id)

    def is_running(self, camera_id: str) -> bool:
        job = self._jobs.get(camera_id)
        return bool(job and job.state == "running")

    async def start(
        self,
        camera_id: str,
        kind: str,
        work: Callable[[Job], Awaitable[dict]],
        preset_id: str | None = None,
        replace: bool = False,
    ) -> Job:
        existing = self._jobs.get(camera_id)
        if existing and existing.state == "running":
            if not replace:
                raise JobBusy(f"a {existing.kind} job is already running for this camera")
            await self.cancel(camera_id, "replaced by a newer request", wait=True)
        job = Job(camera_id=camera_id, kind=kind, preset_id=preset_id)
        self._jobs[camera_id] = job
        job.task = asyncio.create_task(self._run(job, work), name=f"{kind}-{camera_id}")
        return job

    async def _run(self, job: Job, work: Callable[[Job], Awaitable[dict]]) -> None:
        try:
            job.result = await work(job) or {}
            job.state = "done" if job.result.get("ok", True) else "failed"
        except JobCancelled as exc:
            job.state = "cancelled"
            job.update(f"Stopped: {exc}", level="warning")
        except asyncio.CancelledError:
            # cancel() gave up waiting and cancelled the task (a camera command was still running).
            job.state = "cancelled"
            job.update(f"Stopped: {job.cancel_token.reason or 'cancelled'}", level="warning")
            raise
        except Exception as exc:
            logger.exception("Job failed", extra={"event": {"camera_id": job.camera_id, "kind": job.kind}})
            job.state = "failed"
            job.result = {"ok": False, "message": str(exc)}
            job.update(f"Failed: {exc}", level="error")
        finally:
            job.finished_at = dt.datetime.now(dt.UTC)
            if job.state != "running":
                job.progress = 1.0

    async def cancel(self, camera_id: str, reason: str, wait: bool = False, timeout: float = 8.0) -> bool:
        job = self._jobs.get(camera_id)
        if not job or job.state != "running":
            return False
        job.cancel_token.cancel(reason)
        if wait and job.task:
            try:
                await asyncio.wait_for(asyncio.shield(job.task), timeout=timeout)
            except (TimeoutError, asyncio.CancelledError):
                job.task.cancel()
        return True

    async def shutdown(self) -> None:
        for camera_id in list(self._jobs):
            await self.cancel(camera_id, "server shutting down", wait=True)
