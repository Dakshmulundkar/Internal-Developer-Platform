"""Run APScheduler on its own event loop, once per Docker container."""

import asyncio
import logging
import os
import threading
from pathlib import Path

from services import scheduler_service as jobs

logger = logging.getLogger(__name__)


def _lock_path() -> Path | None:
    path = os.environ.get("AETHER_SCHEDULER_LOCK")
    return Path(path) if path and os.name == "posix" else None


def _acquire(handle) -> bool:
    import fcntl

    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False


def get_scheduler_status() -> dict:
    status = jobs.get_scheduler_status()
    path = _lock_path()
    if path and not status["running"]:
        try:
            with path.open("r") as handle:
                if not _acquire(handle):
                    # Only the job count is shared. A crashed worker loses
                    # the OS lock, so stale content alone never implies health.
                    count = int(handle.read())
                    return {"available": True, "running": True, "jobs": count}
        except (OSError, ValueError):
            pass
    return status


class SchedulerRuntime:
    def __init__(self):
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="aether-scheduler", daemon=True)

    def start(self):
        self._thread.start()

    def stop(self):
        self._stop.set()
        self._thread.join(timeout=3)

    def _run(self):
        if not jobs.APS_AVAILABLE:
            return
        path = _lock_path()
        while not self._stop.is_set():
            try:
                if path is None:  # single-worker development
                    asyncio.run(self._serve(None))
                else:
                    with path.open("a+") as handle:
                        if _acquire(handle):
                            handle.truncate(0)
                            asyncio.run(self._serve(handle))
            except Exception:
                logger.exception("Scheduler worker failed, retrying")
            self._stop.wait(10)

    async def _serve(self, handle):
        if not jobs.start_scheduler():
            return
        try:
            while not self._stop.is_set():
                if handle is not None:
                    handle.truncate(0)
                    handle.write(str(jobs.get_scheduler_status()["jobs"]))
                    handle.flush()
                for _ in range(30):
                    if self._stop.is_set():
                        return
                    await asyncio.sleep(1)
                try:
                    await asyncio.to_thread(jobs.refresh_schedules)
                except Exception as exc:
                    logger.warning("Schedule refresh failed: %s", exc)
        finally:
            jobs.stop_scheduler()
            await asyncio.sleep(0)  # let APScheduler process shutdown on this loop
