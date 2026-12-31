import hashlib
import re
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from fastapi import UploadFile

from app.core.errors import AppError

MIME_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".txt": "text/plain",
}


# Control characters, and the marks that make "fdp.exe" read backwards as part of a name.
UNSAFE_IN_NAMES = re.compile(r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]")


def clean_filename(name: str, limit: int = 255) -> str:
    """The name to show: no folders, no hidden characters, shortened before the extension."""
    name = UNSAFE_IN_NAMES.sub("", name.replace("\\", "/").split("/")[-1])
    if len(name) <= limit:
        return name
    extension = Path(name).suffix[:20]
    return name[: limit - len(extension)] + extension


@dataclass(frozen=True)
class StoredUpload:
    filename: str
    name: str
    content_type: str
    size: int
    sha256: str
    data: bytes


class FileStorage:
    def __init__(self, root: Path, max_bytes: int):
        self.root = root.resolve()
        self.max_bytes = max_bytes

    def path(self, name: str) -> Path:
        if not re.fullmatch(r"[0-9a-f]{32}\.(pdf|docx|txt)", name):
            raise AppError("invalid_storage_name", "Invalid storage reference.", 500)
        return self.root / name

    async def save(self, upload: UploadFile) -> StoredUpload:
        filename = clean_filename(upload.filename or "")
        extension = Path(filename).suffix.lower()
        mime = (upload.content_type or "").split(";")[0].lower()
        if extension not in MIME_TYPES or mime not in {
            MIME_TYPES[extension],
            "application/octet-stream",
        }:
            raise AppError(
                "invalid_file_type",
                "Upload a PDF, DOCX, or UTF-8 TXT with a matching MIME type.",
                415,
            )
        buffer = bytearray()
        while block := await upload.read(65536):
            buffer.extend(block)
            if len(buffer) > self.max_bytes:
                raise AppError("file_too_large", "This file is too large.", 413)
        data = bytes(buffer)
        if not data:
            raise AppError("empty_file", "This file is empty.", 422)
        if extension == ".pdf" and not data.startswith(b"%PDF-"):
            raise AppError("invalid_file", "This is not a valid PDF file.", 422)
        if extension == ".docx" and not data.startswith(b"PK"):
            raise AppError("invalid_file", "This is not a valid DOCX file.", 422)
        if extension == ".txt":
            try:
                data.decode("utf-8-sig")
                if b"\x00" in data:
                    raise ValueError("Binary text")
            except (UnicodeDecodeError, ValueError) as exc:
                raise AppError(
                    "invalid_file", "This text file could not be read. Save it as UTF-8.", 422
                ) from exc
        name = uuid4().hex + extension
        self.root.mkdir(parents=True, exist_ok=True)
        self.path(name).write_bytes(data)
        return StoredUpload(
            filename, name, MIME_TYPES[extension], len(data), hashlib.sha256(data).hexdigest(), data
        )

    def delete(self, name: str) -> None:
        self.path(name).unlink(missing_ok=True)
