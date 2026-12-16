import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Optional


@dataclass
class Job:
    job_id: str
    url: str
    start: int
    end: int
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    status: str = "queued"
    phase: str = "queued"
    progress: float = 0
    error_message: Optional[str] = None
    filename: Optional[str] = None
    download_name: Optional[str] = None
    source_path: Optional[str] = None
    source_title: Optional[str] = None


class JobStore:
    def __init__(self):
        self._jobs: dict[str, Job] = {}
        self._lock = threading.RLock()

    def create(self, url: str, start: int, end: int, *, max_active: int | None = None) -> Job:
        job = Job(uuid.uuid4().hex, url, start, end)
        with self._lock:
            if max_active and sum(j.finished_at is None for j in self._jobs.values()) >= max_active:
                raise OverflowError("The trim queue is full. Try again in a few minutes.")
            self._jobs[job.job_id] = job
        return job

    def get(self, job_id: str) -> Job | None:
        with self._lock:
            return self._jobs.get(job_id)

    def update(self, job_id: str, **values) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job:
                for key, value in values.items():
                    setattr(job, key, value)
                if job.status in ("done", "error") and job.finished_at is None:
                    job.finished_at = time.time()

    def remove_expired(self, ttl: int) -> list[Job]:
        now = time.time()
        with self._lock:
            expired = [job for job in self._jobs.values()
                       if job.finished_at is not None and now - job.finished_at > ttl]
            for job in expired:
                del self._jobs[job.job_id]
            return expired


job_store = JobStore()
