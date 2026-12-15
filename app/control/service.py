"""Starts alignment and calibration jobs and records their outcome."""

import datetime as dt
import logging

from app.camera.drivers import get_driver
from app.camera.registry import get_client
from app.control.aligner import AlignOutcome, align
from app.control.calibration import CalibrationError, calibrate
from app.control.jobs import Job, JobCancelled, JobManager
from app.control.references import MAX_SAMPLES_PER_STATE, build_target, capture_pair, save_reference
from app.control.settle import wait_until_still
from app.core.credentials import CredentialService
from app.core.events import record_event
from app.database import SessionLocal
from app.models import Camera, Preset, Reference
from app.vision.lighting import describe, similarity, state_of

logger = logging.getLogger(__name__)

LEVELS = {"aligned": "success", "improved": "success", "no_reference": "warning", "not_calibrated": "warning",
          "not_configured": "info", "too_far": "warning", "reverted": "error", "lost": "error"}


class AlignmentService:
    def __init__(self, credentials: CredentialService, jobs: JobManager) -> None:
        self.credentials = credentials
        self.jobs = jobs

    # -- alignment ------------------------------------------------------------------------------
    async def start_alignment(self, camera_id: str, preset_id: str, *, skip_goto: bool = False, source: str = "ui") -> Job:
        """source='frigate' replaces a running job (the newest preset request wins)."""

        async def work(job: Job) -> dict:
            return await self._align(job, camera_id, preset_id, skip_goto, source)

        return await self.jobs.start(camera_id, "align", work, preset_id=preset_id, replace=source == "frigate")

    async def _align(self, job: Job, camera_id: str, preset_id: str, skip_goto: bool, source: str) -> dict:
        db = SessionLocal()
        try:
            camera, preset = db.get(Camera, camera_id), db.get(Preset, preset_id)
            if not camera or not preset:
                raise RuntimeError("camera or preset no longer exists")
            client = get_client(camera, self.credentials)
            target = build_target(preset)
            if source == "frigate":
                job.update(f"Frigate asked for preset “{preset.name}”")
            try:
                outcome = await align(client, target, job, skip_goto=skip_goto)
            except JobCancelled as exc:
                record_event(camera.id, "align_cancelled", f"{preset.name}: stopped ({exc})", preset_id=preset.id)
                raise
            except Exception as exc:
                if job.cancel_token.cancelled:
                    # The request that cancelled the job also interrupted its camera command.
                    record_event(camera.id, "align_cancelled", f"{preset.name}: stopped ({job.cancel_token.reason})",
                                 preset_id=preset.id)
                    raise JobCancelled(job.cancel_token.reason) from exc
                preset.last_status, preset.last_run_at = "failed", dt.datetime.now(dt.UTC)
                preset.last_result = {"ok": False, "status": "failed", "message": str(exc), "source": source}
                db.commit()
                record_event(camera.id, "align_failed", f"{preset.name}: alignment failed: {exc}", preset_id=preset.id, level="error")
                raise
            job.update(outcome.message, 1.0, level=LEVELS.get(outcome.status, "info"))
            preset.last_status = outcome.status
            preset.last_result = {**outcome.as_dict(), "source": source}
            preset.last_run_at = dt.datetime.now(dt.UTC)
            if outcome.final_match:
                ref = db.get(Reference, outcome.final_match.ref.id)
                if ref:
                    ref.use_count += 1
                    ref.last_used_at = dt.datetime.now(dt.UTC)
            db.commit()
            if outcome.ok and preset.kind == "virtual" and preset.pose_pan is not None and hasattr(client, "set_pose"):
                # The view matches the preset again, so the camera is where the preset was saved: this
                # corrects the drift of the dead-reckoned position.
                client.set_pose(preset.pose_pan, preset.pose_tilt)
            record_event(camera.id, f"align_{outcome.status}", f"{preset.name}: {outcome.message}", preset_id=preset.id,
                         level=LEVELS.get(outcome.status, "info"),
                         details={**outcome.as_dict(), "source": source, **lighting_details(outcome)})
            if outcome.ok:
                await self._maybe_suggest_reference(db, client, preset, outcome, job)
            return outcome.as_dict()
        finally:
            db.close()

    async def _maybe_suggest_reference(self, db, client, preset: Preset, outcome: AlignOutcome, job: Job) -> None:
        """After a good alignment in unfamiliar lighting, keep the view as a suggested reference."""
        frame = outcome.final_frame
        if frame is None or outcome.final_match is None:
            return
        lighting = describe(frame)
        state = lighting["state"]
        active = [r for r in preset.references if r.status == "active"]
        suggested = [r for r in preset.references if r.status == "suggested"]
        same_state = [r for r in active if state_of(r.lighting) == state]
        closest = max((similarity(lighting, r.lighting) for r in active), default=0.0)
        # A lighting state with no saved view of its own always deserves one, even when another state matched.
        if same_state and closest >= 0.6 and outcome.confidence >= 0.7:
            return
        if len(same_state) >= MAX_SAMPLES_PER_STATE:
            return
        # At most one waiting suggestion per state (three in total).
        if len(suggested) >= 3 or any(state_of(r.lighting) == state for r in suggested):
            return
        try:
            first, stable = await capture_pair(client, cancel=job.cancel_token)
        except JobCancelled:
            raise
        except Exception:
            logger.warning("Could not capture a suggested reference", exc_info=True)
            return
        offset = outcome.offset_px
        save_reference(db, preset, first, stable, (offset[0], offset[1]), status="suggested")
        job.update(f"New lighting seen ({lighting['label']}); saved it as a suggested reference for you to approve.")
        record_event(preset.camera_id, "reference_suggested",
                     f"{preset.name}: new lighting ({lighting['label']}) seen; a suggested reference is waiting for approval.",
                     preset_id=preset.id)

    # -- calibration ----------------------------------------------------------------------------
    async def start_calibration(self, camera_id: str, preset_id: str | None = None) -> Job:
        async def work(job: Job) -> dict:
            return await self._calibrate(job, camera_id, preset_id)

        return await self.jobs.start(camera_id, "calibrate", work, preset_id=preset_id)

    async def _calibrate(self, job: Job, camera_id: str, preset_id: str | None) -> dict:
        db = SessionLocal()
        try:
            camera = db.get(Camera, camera_id)
            preset = db.get(Preset, preset_id) if preset_id else None
            client = get_client(camera, self.credentials)
            if preset:
                job.update(f"Moving to preset “{preset.name}” to calibrate there…", 0.01)
                await client.goto_preset(preset.token)
                await wait_until_still(client, camera.settle_min_seconds, camera.settle_timeout_seconds, job.cancel_token)
            job.update("Calibrating: the camera will make a series of small moves (a few minutes; up to about 25 when pictures arrive several seconds late or an axis is at the end of its range)…", 0.02)
            try:
                result = await calibrate(client, camera.settle_min_seconds, camera.settle_timeout_seconds, job,
                                         get_driver(camera.adapter_type).capabilities.min_backlash)
            except CalibrationError as exc:
                record_event(camera.id, "calibration_failed", f"Calibration failed: {exc}", level="error")
                job.update(str(exc), 1.0, level="error")
                if preset:
                    await client.goto_preset(preset.token)
                return {"ok": False, "message": str(exc)}
            camera.calibration = result.to_dict()
            db.commit()
            summary = result.summary()
            message = (f"Calibrated: {summary['directions']}, about {summary['pan_px_per_unit']:.0f} px per pan unit; "
                       f"expected precision ±{summary['expected_precision_px']} px.")
            if preset:
                await client.goto_preset(preset.token)
            job.update(message, 1.0, level="success")
            record_event(camera.id, "calibrated", message, details=summary, level="success")
            return {"ok": True, "message": message, "summary": summary}
        finally:
            db.close()


def lighting_details(outcome: AlignOutcome) -> dict:
    """Lighting of the last frame and of the view it matched, for the per-state statistics."""
    details: dict = {}
    if outcome.final_frame is not None:
        details["lighting_state"] = describe(outcome.final_frame)["state"]
    if outcome.final_match is not None:
        details["reference_state"] = state_of(outcome.final_match.ref.lighting)
    return details
