import json
import logging
import time
from collections.abc import Collection
from uuid import uuid4

from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        return json.dumps(
            {
                "level": record.levelname,
                "event": record.getMessage(),
                **{
                    k: getattr(record, k)
                    for k in (
                        "request_id",
                        "status",
                        "duration_ms",
                        "document_id",
                        "trace",
                        "job_id",
                        "attempt",
                        "code",
                        "worker",
                        "count",
                    )
                    if hasattr(record, k)
                },
            }
        )


def from_other_site(scope: Scope, allowed_origins: Collection[str]) -> bool:
    """True for a change requested by a page on another site.

    There is no sign-in, and CORS only stops such a page from reading the answer: a plain form post
    would still arrive. Browsers always name the page's origin on these requests. Programs such as
    curl send no origin and are not affected.
    """
    if scope["method"] in ("GET", "HEAD", "OPTIONS"):
        return False
    headers = Headers(scope=scope)
    origin = headers.get("origin")
    if origin is None or origin in allowed_origins:
        return False
    # The API's own pages (/docs).
    return origin.split("://", 1)[-1] != headers.get("host")


class RequestMiddleware:
    """Refuse changes from other sites, and limit the entire multipart body before Starlette
    writes an oversized spool."""

    def __init__(self, app: ASGIApp, max_body_bytes: int, allowed_origins: Collection[str] = ()):
        self.app = app
        self.max_body_bytes = max_body_bytes
        self.allowed_origins = frozenset(allowed_origins)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request_id = str(uuid4())
        scope.setdefault("state", {})["request_id"] = request_id
        start = time.monotonic()

        async def refuse(status: int, code: str, message: str) -> None:
            error = {"code": code, "message": message, "request_id": request_id}
            headers = [
                (b"content-type", b"application/json"),
                (b"x-request-id", request_id.encode()),
            ]
            await send({"type": "http.response.start", "status": status, "headers": headers})
            await send(
                {"type": "http.response.body", "body": json.dumps({"error": error}).encode()}
            )

        if from_other_site(scope, self.allowed_origins):
            await refuse(403, "origin_not_allowed", "Requests from this site are not allowed.")
            return
        total = 0
        status = 500
        # Buffer a bounded request before passing it to multipart parsing.
        body: list[Message] = []
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            total += len(message.get("body", b""))
            if total > self.max_body_bytes:
                await refuse(413, "request_too_large", "Request exceeds upload limit.")
                return
            body.append(message)
            if not message.get("more_body", False):
                break
        position = 0

        async def bounded_receive() -> Message:
            nonlocal position
            if position < len(body):
                message = body[position]
                position += 1
                return message
            return await receive()

        async def wrapped_send(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                message.setdefault("headers", []).extend(
                    [
                        (b"x-request-id", request_id.encode()),
                        (b"x-content-type-options", b"nosniff"),
                    ]
                )
            await send(message)

        try:
            await self.app(scope, bounded_receive, wrapped_send)
        finally:
            logging.getLogger("requests").info(
                "request_completed",
                extra={
                    "request_id": request_id,
                    "status": status,
                    "duration_ms": round((time.monotonic() - start) * 1000),
                },
            )
