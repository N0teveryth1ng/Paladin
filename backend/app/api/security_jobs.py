"""In-memory security job registry: bounded history, server-side timeout.

Security analysis runs on a daemon thread so submission returns immediately.
Every state transition is made under one lock; the terminal state is written
once and any late worker result is discarded.
"""

from __future__ import annotations

import threading
import uuid
from dataclasses import dataclass
from typing import Any

from app.api.analysis import analyze_security
from app.api.models import SecurityRequest
from app.api.runs import Clock

ACTIVE_STATES = frozenset({"queued", "running"})
TERMINAL_STATES = frozenset({"succeeded", "failed", "timeout"})
MAX_RETAINED_SECURITY_JOBS = 10
SECURITY_JOB_TIMEOUT_SECONDS = 30

SECURITY_JOB_TIMEOUT_MESSAGE = (
    "The security scan exceeded its maximum time. The diagram was not changed."
)
SECURITY_JOB_FAILED_MESSAGE = "The security scan failed. The diagram was not changed."


@dataclass
class SecurityJobRecord:
    job_id: str
    request: SecurityRequest
    state: str
    started_at: str
    started_monotonic: float
    seq: int
    result: dict[str, Any] | None = None
    error: dict[str, str] | None = None
    finished_monotonic: float | None = None


class SecurityJobRegistry:
    def __init__(self, clock: Clock | None = None):
        self._clock = clock if clock is not None else Clock()
        self._lock = threading.Lock()
        self._jobs: dict[str, SecurityJobRecord] = {}
        self._next_seq = 0

    def create(self, request: SecurityRequest) -> dict[str, Any]:
        with self._lock:
            job_id = uuid.uuid4().hex
            seq = self._next_seq
            self._next_seq += 1
            record = SecurityJobRecord(
                job_id=job_id,
                request=request,
                state="queued",
                started_at=self._clock.now().isoformat(),
                started_monotonic=self._clock.monotonic(),
                seq=seq,
            )
            self._jobs[job_id] = record
            self._evict_locked()
            snapshot = self._snapshot(record)

        thread = threading.Thread(
            target=self._worker,
            args=(job_id,),
            name=f"paladin-security-{job_id[:8]}",
            daemon=True,
        )
        thread.start()
        return snapshot

    def get(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            record = self._jobs.get(job_id)
            if record is None:
                return None
            self._check_timeout_locked(record)
            return self._snapshot(record)

    def size(self) -> int:
        with self._lock:
            return len(self._jobs)

    # -- internals ------------------------------------------------------

    def _evict_locked(self) -> None:
        while len(self._jobs) > MAX_RETAINED_SECURITY_JOBS:
            terminal = [
                record for record in self._jobs.values() if record.state in TERMINAL_STATES
            ]
            if not terminal:
                break
            oldest = min(terminal, key=lambda record: record.seq)
            del self._jobs[oldest.job_id]

    def _elapsed_ms(self, record: SecurityJobRecord) -> int:
        end = (
            record.finished_monotonic
            if record.finished_monotonic is not None
            else self._clock.monotonic()
        )
        return max(0, int((end - record.started_monotonic) * 1000))

    def _finish_locked(
        self,
        record: SecurityJobRecord,
        state: str,
        *,
        result: dict[str, Any] | None = None,
        error: dict[str, str] | None = None,
    ) -> bool:
        """Write a terminal state once. Returns False if already terminal."""

        if record.state not in ACTIVE_STATES:
            return False
        record.state = state
        record.result = result
        record.error = error
        record.finished_monotonic = self._clock.monotonic()
        return True

    def _check_timeout_locked(self, record: SecurityJobRecord) -> None:
        if (
            record.state in ACTIVE_STATES
            and self._elapsed_ms(record) > SECURITY_JOB_TIMEOUT_SECONDS * 1000
        ):
            self._finish_locked(
                record,
                "timeout",
                error={
                    "code": "security_job_timeout",
                    "message": SECURITY_JOB_TIMEOUT_MESSAGE,
                },
            )

    def _snapshot(self, record: SecurityJobRecord) -> dict[str, Any]:
        return {
            "job_id": record.job_id,
            "state": record.state,
            "elapsed_ms": self._elapsed_ms(record),
            "max_wait_seconds": SECURITY_JOB_TIMEOUT_SECONDS,
            "started_at": record.started_at,
            "result": record.result,
            "error": dict(record.error) if record.error is not None else None,
        }

    def _worker(self, job_id: str) -> None:
        try:
            with self._lock:
                record = self._jobs.get(job_id)
                if record is None or record.state != "queued":
                    return
                record.state = "running"

            result = analyze_security(record.request)

            with self._lock:
                current = self._jobs.get(job_id)
                if current is None:
                    return
                self._finish_locked(
                    current,
                    "succeeded",
                    result=result.model_dump(mode="json"),
                )
        except Exception:
            with self._lock:
                current = self._jobs.get(job_id)
                if current is not None:
                    self._finish_locked(
                        current,
                        "failed",
                        error={
                            "code": "internal_error",
                            "message": SECURITY_JOB_FAILED_MESSAGE,
                        },
                    )
