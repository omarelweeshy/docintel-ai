"""Durable ingestion queue on PostgreSQL.

Claiming uses SELECT ... FOR UPDATE SKIP LOCKED, so several workers can poll the same table
without taking the same job. A claimed job carries a lease; a worker that crashes stops renewing
it, and once the lease expires another worker may claim the job again. Failed attempts are retried
with exponential backoff up to max_attempts, after which the job and its document are marked
failed. There is at most one unfinished job per document (partial unique index).

Only the worker that holds the lease may change a job. One that was too slow and lost it cannot
record a result over the worker that took over.
"""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.entities import Document, IngestJob


def now() -> datetime:
    return datetime.now(UTC)


def backoff_seconds(attempts: int, base: float = 5.0, cap: float = 300.0) -> float:
    """5 s, 10 s, 20 s, ... capped at 5 minutes."""
    return float(min(cap, base * 2 ** max(0, attempts - 1)))


class JobQueue:
    def __init__(self, session: AsyncSession, lease_seconds: float = 120.0):
        self.session = session
        self.lease_seconds = lease_seconds

    async def enqueue(
        self, document_id: UUID, index_version: str, kind: str = "ingest", max_attempts: int = 3
    ) -> IngestJob:
        """Queue work for a document, or return its unfinished job if one exists (idempotent)."""
        existing = await self.session.scalar(
            select(IngestJob).where(
                IngestJob.document_id == document_id,
                IngestJob.status.in_(("queued", "running")),
            )
        )
        if existing is not None:
            return existing
        job = IngestJob(
            document_id=document_id,
            kind=kind,
            status="queued",
            index_version=index_version,
            attempts=0,
            max_attempts=max_attempts,
            stage="queued",
            progress=0,
            run_after=now(),
        )
        self.session.add(job)
        await self.session.flush()
        return job

    async def claim(self, worker: str) -> IngestJob | None:
        """Take the oldest runnable job: queued and due, or running with an expired lease."""
        moment = now()
        job = await self.session.scalar(
            select(IngestJob)
            .where(
                or_(
                    (IngestJob.status == "queued") & (IngestJob.run_after <= moment),
                    (IngestJob.status == "running") & (IngestJob.lease_expires_at < moment),
                )
            )
            .order_by(IngestJob.run_after, IngestJob.created_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if job is None:
            await self.session.rollback()
            return None
        if job.status == "running" and job.attempts >= job.max_attempts:
            # Crashed on its last allowed attempt.
            await self._finish_failed(job, "Worker stopped during the final attempt.")
            await self.session.commit()
            return None
        job.status = "running"
        job.attempts += 1
        job.lease_owner = worker
        job.lease_expires_at = moment + timedelta(seconds=self.lease_seconds)
        job.stage = "starting"
        await self.session.commit()
        return job

    async def _update_held(self, job: IngestJob, **values: Any) -> bool:
        """Change a job this worker holds. False when the job is gone or was taken over."""
        result = await self.session.execute(
            update(IngestJob)
            .where(
                IngestJob.id == job.id,
                IngestJob.lease_owner == job.lease_owner,
                IngestJob.status == "running",
            )
            .values(**values, updated_at=now())
            .execution_options(synchronize_session=False)
        )
        return bool(result.rowcount)  # type: ignore[attr-defined]

    async def heartbeat(self, job: IngestJob, stage: str, progress: int) -> bool:
        """Record progress and extend the lease. False if another worker has taken the job."""
        held = await self._update_held(
            job,
            stage=stage,
            progress=max(0, min(100, progress)),
            lease_expires_at=now() + timedelta(seconds=self.lease_seconds),
        )
        await self.session.commit()
        return held

    async def renew(self, job: IngestJob) -> bool:
        """Extend the lease during a step that reports no progress, such as a long scan."""
        held = await self._update_held(
            job, lease_expires_at=now() + timedelta(seconds=self.lease_seconds)
        )
        await self.session.commit()
        return held

    async def succeed(self, job: IngestJob) -> bool:
        held = await self._update_held(
            job,
            status="succeeded",
            stage="done",
            progress=100,
            lease_owner=None,
            lease_expires_at=None,
            last_error=None,
            finished_at=now(),
        )
        await self.session.commit()
        return held

    async def fail(self, job: IngestJob, error: str, retryable: bool = True) -> bool:
        """Retry later with backoff, or give up and mark the document failed."""
        if retryable and job.attempts < job.max_attempts:
            held = await self._update_held(
                job,
                status="queued",
                stage="waiting to retry",
                last_error=error[:2000],
                lease_owner=None,
                lease_expires_at=None,
                run_after=now() + timedelta(seconds=backoff_seconds(job.attempts)),
            )
        else:
            held = await self._finish_failed(job, error)
        await self.session.commit()
        return held

    async def _finish_failed(self, job: IngestJob, error: str) -> bool:
        held = await self._update_held(
            job,
            status="failed",
            stage="failed",
            last_error=error[:2000],
            lease_owner=None,
            lease_expires_at=None,
            finished_at=now(),
        )
        if not held:
            return False
        # A failed reindex leaves the earlier index in place, so the document can still be
        # searched. Only a document that was never indexed is marked failed.
        await self.session.execute(
            update(Document)
            .where(Document.id == job.document_id, Document.status != "ready")
            .values(status="failed", error_message=error[:2000])
            .execution_options(synchronize_session=False)
        )
        return True

    async def latest(self, document_id: UUID) -> IngestJob | None:
        job: IngestJob | None = await self.session.scalar(
            select(IngestJob)
            .where(IngestJob.document_id == document_id)
            .order_by(IngestJob.created_at.desc())
            .limit(1)
        )
        return job
