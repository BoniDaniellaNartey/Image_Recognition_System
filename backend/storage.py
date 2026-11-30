"""Image validation, safe naming, thumbnail generation, and storage management."""

from __future__ import annotations

import base64
import io
import re
import uuid
from pathlib import Path
from typing import Tuple

from PIL import Image, ImageOps, UnidentifiedImageError

from backend.config import MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, STORAGE_DIR

ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_MIMES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}
PIL_TO_MIME = {
    "JPEG": ("image/jpeg", ".jpg"),
    "MPO": ("image/jpeg", ".jpg"),
    "PNG": ("image/png", ".png"),
    "WEBP": ("image/webp", ".webp"),
}


class ImageValidationError(ValueError):
    """Raised when an uploaded image fails format or size checks."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def sanitize_filename(filename: str | None, fallback_ext: str = ".jpg") -> str:
    """Return a clean display filename without directory traversal characters."""
    raw = Path(filename or f"image{fallback_ext}").name
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", raw).strip("._")
    if not cleaned:
        return f"image{fallback_ext}"
    if Path(cleaned).suffix.lower() not in ALLOWED_EXTENSIONS:
        cleaned = f"{Path(cleaned).stem}{fallback_ext}"
    return cleaned[:120]


def validate_and_prepare_image(
    raw_bytes: bytes,
    filename: str | None,
    content_type: str | None,
) -> Tuple[bytes, str, str, str, str]:
    """Validate image bytes and return (raw_bytes, safe_display_name, storage_name, mime_type, web_b64)."""
    if not raw_bytes:
        raise ImageValidationError("No image data received. Please select a valid image.", 400)

    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise ImageValidationError(
            f"Image size exceeds the {MAX_UPLOAD_MB} MB upload limit. Please compress or choose a smaller file.",
            413,
        )

    suffix = Path(filename or "").suffix.lower()
    mime_hint = (content_type or "").lower().split(";")[0].strip()
    if mime_hint and mime_hint not in ALLOWED_MIMES and suffix not in ALLOWED_EXTENSIONS:
        raise ImageValidationError("Unsupported image format. Allowed formats: JPG, JPEG, PNG, WEBP.", 400)

    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img.verify()
        with Image.open(io.BytesIO(raw_bytes)) as img:
            fmt = (img.format or "").upper()
            if fmt not in PIL_TO_MIME:
                raise ImageValidationError("Unsupported image format. Allowed formats: JPG, JPEG, PNG, WEBP.", 400)
            mime_type, ext = PIL_TO_MIME[fmt]
            # Build a compact web-display JPEG copy so images remain available across restarts/DB storage.
            rgb = ImageOps.exif_transpose(img).convert("RGB")
            rgb.thumbnail((960, 960), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            rgb.save(buf, format="JPEG", quality=82, optimize=True)
            web_b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    except ImageValidationError:
        raise
    except (UnidentifiedImageError, OSError, ValueError):
        raise ImageValidationError("The uploaded file is corrupted or not a valid JPG, PNG, or WEBP image.", 400)

    display_name = sanitize_filename(filename, ext)
    storage_name = f"{uuid.uuid4().hex}{ext}"
    return raw_bytes, display_name, storage_name, mime_type, web_b64


def save_image_to_disk(storage_name: str, raw_bytes: bytes) -> None:
    """Persist image bytes safely inside STORAGE_DIR."""
    safe_name = Path(storage_name).name
    if safe_name != storage_name:
        raise ValueError("Invalid storage filename.")
    STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    target = (STORAGE_DIR / safe_name).resolve()
    if STORAGE_DIR.resolve() not in target.parents:
        raise ValueError("Unsafe storage path.")
    target.write_bytes(raw_bytes)


def read_image_bytes(storage_name: str | None, fallback_b64: str | None) -> bytes | None:
    """Read image bytes from disk if present, otherwise decode the persisted DB copy."""
    if storage_name:
        safe_name = Path(storage_name).name
        candidate = (STORAGE_DIR / safe_name).resolve()
        if STORAGE_DIR.resolve() in candidate.parents and candidate.is_file():
            return candidate.read_bytes()
    if fallback_b64:
        try:
            return base64.b64decode(fallback_b64)
        except Exception:
            return None
    return None


def delete_image_from_disk(storage_name: str | None) -> None:
    """Remove an image file from STORAGE_DIR if it exists."""
    if not storage_name:
        return
    safe_name = Path(storage_name).name
    if safe_name != storage_name:
        return
    candidate = (STORAGE_DIR / safe_name).resolve()
    if STORAGE_DIR.resolve() in candidate.parents and candidate.is_file():
        candidate.unlink(missing_ok=True)
