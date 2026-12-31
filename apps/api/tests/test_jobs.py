"""Durable ingestion: queue semantics, crash recovery and the worker, against real PostgreSQL."""

import asyncio
import io
import json
import time
from datetime import timedelta
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import UploadFile
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker
from starlette.datastructures import Headers

from app.core.config import Settings, get_settings
from app.core.database import get_session
from app.ingest.jobs import JobQueue, backoff_seconds, now
from app.main import app
from app.models.entities import Document, DocumentChunk, IngestJob, Workspace
from app.rag.chunking import WordChunker
from app.routers.api import get_provider
from app.services import ingestion
from app.services.embeddings import EmbeddingService
from app.services.ingestion import IngestionService, fail_interrupted, index_version
from app.services.storage import FileStorage
from app.worker import run_once
from tests.test_integration import db  # noqa: F401

pytestmark = pytest.mark.integration


def provider() -> AsyncMock:
    mock = AsyncMock()
    mock.embed.side_effect = lambda texts, purpose="document": [[1.0] + [0.0] * 1023 for _ in texts]
    return mock


def upload(data: bytes = b"Retention is thirty days.", name: str = "policy.txt") -> UploadFile:
    return UploadFile(
        io.BytesIO(data), filename=name, headers=Headers({"content-type": "text/plain"})
    )


async def queued_document(db, tmp_path, settings, data=b"Retention is thirty days."):  # type: ignore[no-untyped-def]  # noqa: F811
    workspace = Workspace(id=uuid4(), name="Jobs")
    db.add(workspace)
    await db.commit()
    db.info.setdefault("workspaces", []).append(workspace.id)
    service = IngestionService(
        db,
        FileStorage(tmp_path, 100000),
        WordChunker(),
        EmbeddingService(provider(), 1024),
        settings,
    )
    document, job = await service.enqueue(workspace.id, upload(data))
    return workspace, document, job


def test_backoff_doubles_and_caps() -> None:
    assert [backoff_seconds(n) for n in (1, 2, 3)] == [5.0, 10.0, 20.0]
    assert backoff_seconds(20) == 300.0


async def test_enqueue_is_idempotent_per_document(db, tmp_path):  # noqa: F811
    settings = Settings(storage_dir=tmp_path)
    _, document, job = await queued_document(db, tmp_path, settings)
    again = await JobQueue(db).enqueue(document.id, index_version(settings))
    assert again.id == job.id
    assert document.status == "processing" and job.status == "queued"


async def test_worker_ingests_a_queued_document(db, tmp_path):  # noqa: F811
    settings = Settings(storage_dir=tmp_path, worker_poll_seconds=0.1)
    _, document, job = await queued_document(db, tmp_path, settings)
    factory = async_sessionmaker(db.bind, expire_on_commit=False)
    assert await run_once(factory, provider(), settings, "worker-a")
    async with factory() as session:
        stored = await session.get(Document, document.id)
        finished = await session.get(IngestJob, job.id)
        chunks = await session.scalar(
            select(func.count())
            .select_from(DocumentChunk)
            .where(DocumentChunk.document_id == document.id)
        )
    assert stored is not None and stored.status == "ready"
    assert stored.index_version == index_version(settings)
    assert finished is not None and finished.status == "succeeded" and finished.progress == 100
    assert chunks == 1
    # Nothing left to do.
    assert not await run_once(factory, provider(), settings, "worker-a")


async def test_crashed_worker_lease_expires_and_job_is_reclaimed(db, tmp_path):  # noqa: F811
    settings = Settings(storage_dir=tmp_path)
    _, document, job = await queued_document(db, tmp_path, settings)
    factory = async_sessionmaker(db.bind, expire_on_commit=False)
    async with factory() as session:
        claimed = await JobQueue(session, lease_seconds=60).claim("crashing-worker")
        assert claimed is not None and claimed.id == job.id and claimed.attempts == 1
    # A second worker cannot take a job whose lease is still valid.
    async with factory() as session:
        assert await JobQueue(session).claim("worker-b") is None
    # The first worker "crashes": its lease runs out.
    async with factory() as session:
        await session.execute(
            update(IngestJob)
            .where(IngestJob.id == job.id)
            .values(lease_expires_at=now() - timedelta(seconds=1))
        )
        await session.commit()
    assert await run_once(factory, provider(), settings, "worker-b")
    async with factory() as session:
        recovered = await session.get(IngestJob, job.id)
        stored = await session.get(Document, document.id)
    assert recovered is not None and recovered.status == "succeeded" and recovered.attempts == 2
    assert stored is not None and stored.status == "ready"


async def test_transient_failures_retry_with_backoff_then_fail(db, tmp_path):  # noqa: F811
    settings = Settings(storage_dir=tmp_path, job_max_attempts=2)
    _, document, job = await queued_document(db, tmp_path, settings)
    factory = async_sessionmaker(db.bind, expire_on_commit=False)
    broken = AsyncMock()
    broken.embed.side_effect = RuntimeError("model not loaded")
    assert await run_once(factory, broken, settings, "w")
    async with factory() as session:
        waiting = await session.get(IngestJob, job.id)
        assert waiting is not None and waiting.status == "queued" and waiting.attempts == 1
        assert waiting.run_after > now()
        # Not due yet, so nothing is claimable.
        assert await JobQueue(session).claim("w") is None
        await session.execute(
            update(IngestJob).where(IngestJob.id == job.id).values(run_after=now())
        )
        await session.commit()
    assert await run_once(factory, broken, settings, "w")
    async with factory() as session:
        final = await session.get(IngestJob, job.id)
        stored = await session.get(Document, document.id)
    assert final is not None and final.status == "failed" and final.attempts == 2
    assert stored is not None and stored.status == "failed" and stored.error_message


async def test_unparseable_files_fail_without_retry(db, tmp_path):  # noqa: F811
    settings = Settings(storage_dir=tmp_path)
    _, document, job = await queued_document(db, tmp_path, settings, data=b"   ")
    factory = async_sessionmaker(db.bind, expire_on_commit=False)
    assert await run_once(factory, provider(), settings, "w")
    async with factory() as session:
        final = await session.get(IngestJob, job.id)
    assert final is not None and final.status == "failed" and final.attempts == 1


async def test_failed_reindex_keeps_the_document_searchable(db, tmp_path):  # noqa: F811
    """A model that is down during a reindex used to take a working document out of search."""
    settings = Settings(storage_dir=tmp_path, job_max_attempts=1)
    _, document, _ = await queued_document(db, tmp_path, settings)
    factory = async_sessionmaker(db.bind, expire_on_commit=False)
    assert await run_once(factory, provider(), settings, "w")
    changed = settings.model_copy(update={"chunking": "structure"})
    async with factory() as session:
        job = await JobQueue(session).enqueue(
            document.id, index_version(changed), kind="reindex", max_attempts=1
        )
        await session.commit()
    broken = AsyncMock()
    broken.embed.side_effect = RuntimeError("model not loaded")
    assert await run_once(factory, broken, changed, "w")
    async with factory() as session:
        failed = await session.get(IngestJob, job.id)
        stored = await session.get(Document, document.id)
        chunks = await session.scalar(
            select(func.count())
            .select_from(DocumentChunk)
            .where(DocumentChunk.document_id == document.id)
        )
    assert failed is not None and failed.status == "failed" and failed.last_error
    assert stored is not None and stored.status == "ready" and stored.error_message is None
    assert chunks == 1 and stored.index_version == index_version(settings)


async def test_a_worker_that_lost_its_lease_cannot_change_the_job(db, tmp_path):  # noqa: F811
    settings = Settings(storage_dir=tmp_path, job_max_attempts=2)
    _, document, job = await queued_document(db, tmp_path, settings)
    factory = async_sessionmaker(db.bind, expire_on_commit=False)
    async with factory() as slow, factory() as fast:
        held = await JobQueue(slow).claim("slow")
        assert held is not None
        await fast.execute(
            update(IngestJob)
            .where(IngestJob.id == job.id)
            .values(lease_expires_at=now() - timedelta(seconds=1))
        )
        await fast.commit()
        taken = await JobQueue(fast).claim("fast")
        assert taken is not None and taken.attempts == 2
        # Everything the slow worker still tries is ignored.
        assert not await JobQueue(slow).heartbeat(held, "embedding", 50)
        assert not await JobQueue(slow).renew(held)
        assert not await JobQueue(slow).fail(held, "too slow", retryable=False)
        assert not await JobQueue(slow).succeed(held)
        assert await JobQueue(fast).heartbeat(taken, "embedding", 60)
        assert await JobQueue(fast).succeed(taken)
    async with factory() as session:
        finished = await session.get(IngestJob, job.id)
        stored = await session.get(Document, document.id)
    assert finished is not None and finished.status == "succeeded" and finished.last_error is None
    assert stored is not None and stored.status == "processing"  # not marked failed


async def test_lease_is_renewed_during_a_long_step(db, tmp_path, monkeypatch):  # noqa: F811
    """Reading a long scan reports nothing for minutes. No other worker may start it again."""
    settings = Settings(storage_dir=tmp_path).model_copy(update={"job_lease_seconds": 0.6})
    _, document, job = await queued_document(db, tmp_path, settings)
    factory = async_sessionmaker(db.bind, expire_on_commit=False)
    split = ingestion.split_document

    def slow(*args):  # type: ignore[no-untyped-def]
        time.sleep(1.8)  # three times the lease
        return split(*args)

    monkeypatch.setattr(ingestion, "split_document", slow)
    first = asyncio.create_task(run_once(factory, provider(), settings, "first"))
    for _ in range(3):
        await asyncio.sleep(0.45)
        async with factory() as session:
            assert await JobQueue(session).claim("second") is None
    assert await first
    async with factory() as session:
        finished = await session.get(IngestJob, job.id)
    assert finished is not None and finished.status == "succeeded" and finished.attempts == 1


async def test_deleting_a_document_ends_its_job_quietly(db, tmp_path):  # noqa: F811
    settings = Settings(storage_dir=tmp_path)
    _, document, job = await queued_document(db, tmp_path, settings)
    factory = async_sessionmaker(db.bind, expire_on_commit=False)
    deleting = AsyncMock()

    async def embed(texts, purpose="document"):  # type: ignore[no-untyped-def]
        async with factory() as session:
            await session.delete(await session.get(Document, document.id))
            await session.commit()
        return [[1.0] + [0.0] * 1023 for _ in texts]

    deleting.embed.side_effect = embed
    assert await run_once(factory, deleting, settings, "w")
    async with factory() as session:
        assert await session.get(IngestJob, job.id) is None


async def test_uploads_cut_off_by_a_restart_are_marked_failed(db, tmp_path):  # noqa: F811
    settings = Settings(storage_dir=tmp_path)
    workspace, queued, _ = await queued_document(db, tmp_path, settings)
    stuck = Document(
        workspace_id=workspace.id,
        filename="cut-off.txt",
        storage_name="0" * 32 + ".txt",
        content_type="text/plain",
        file_size=1,
        sha256="0" * 64,
        status="processing",
    )
    db.add(stuck)
    await db.commit()
    assert await fail_interrupted(db) >= 1
    await db.refresh(stuck)
    await db.refresh(queued)
    assert stuck.status == "failed" and "upload it again" in stuck.error_message
    assert queued.status == "processing"  # the worker still has a job for this one


async def test_long_documents_are_embedded_in_batches(db, tmp_path):  # noqa: F811
    settings = Settings(storage_dir=tmp_path, chunk_words=20, chunk_overlap=0)
    workspace = Workspace(id=uuid4(), name="Batches")
    db.add(workspace)
    await db.commit()
    db.info.setdefault("workspaces", []).append(workspace.id)
    model = provider()
    service = IngestionService(
        db,
        FileStorage(tmp_path, 100000),
        WordChunker(20, 0),
        EmbeddingService(model, 1024),
        settings,
    )
    text = " ".join(f"word{n}" for n in range(20 * 70)).encode()
    document = await service.upload(workspace.id, upload(text))
    assert document.status == "ready" and document.chunk_count == 70
    # One request with every passage of a long document ran into the provider's time limit.
    assert [len(call.args[0]) for call in model.embed.call_args_list] == [32, 32, 6]


async def test_queue_mode_http_flow_and_reindex(db, tmp_path):  # noqa: F811
    factory = async_sessionmaker(db.bind, expire_on_commit=False)

    async def session_override():  # type: ignore[no-untyped-def]
        async with factory() as session:
            yield session

    settings = Settings(storage_dir=tmp_path, ingestion_mode="queue")
    app.dependency_overrides[get_session] = session_override
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_provider] = provider
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://localhost"
        ) as client:
            workspace_id = (await client.post("/workspaces", json={"name": "Q"})).json()["id"]
            db.info.setdefault("workspaces", []).append(UUID(workspace_id))
            response = await client.post(
                "/documents",
                data={"workspace_id": workspace_id},
                files={"file": ("p.txt", io.BytesIO(b"Thirty days."), "text/plain")},
            )
            assert response.status_code == 202
            body = response.json()
            assert body["document"]["status"] == "processing"
            assert body["job"]["status"] == "queued"
            document_id = body["document"]["id"]
            job_url = f"/documents/{document_id}/job?workspace_id={workspace_id}"
            assert (await client.get(job_url)).json()["stage"] == "queued"
            assert await run_once(factory, provider(), settings, "w")
            assert (await client.get(job_url)).json()["status"] == "succeeded"
            # Nothing to reindex while settings are unchanged ...
            reindex = await client.post(f"/workspaces/{workspace_id}/reindex")
            assert reindex.json()["queued"] == 0
            # ... but a chunker change makes the document stale.
            app.dependency_overrides[get_settings] = lambda: settings.model_copy(
                update={"chunking": "structure"}
            )
            stale = (await client.post(f"/workspaces/{workspace_id}/reindex")).json()
            assert stale["queued"] == 1 and stale["index_version"].startswith("structure_v1")
            job = (await client.get(job_url)).json()
            assert job["kind"] == "reindex" and job["status"] == "queued"
            assert json.dumps(job)  # serialisable
    finally:
        app.dependency_overrides.clear()
