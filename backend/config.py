"""Application configuration loaded from environment variables."""

from __future__ import annotations

import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

IS_VERCEL = bool(os.getenv("VERCEL") or os.getenv("VERCEL_ENV"))

def _resolve_writable_dir(preferred: Path, tmp_fallback: Path) -> Path:
    """Use preferred directory locally, or /tmp fallback in read-only serverless runtimes."""
    if not IS_VERCEL:
        try:
            preferred.mkdir(parents=True, exist_ok=True)
            probe = preferred / ".write_test"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink(missing_ok=True)
            return preferred
        except OSError:
            pass
    tmp_fallback.mkdir(parents=True, exist_ok=True)
    return tmp_fallback


DATA_DIR = _resolve_writable_dir(BASE_DIR / "data", Path("/tmp/frs_data"))
STORAGE_DIR = _resolve_writable_dir(BASE_DIR / "storage" / "images", Path("/tmp/frs_images"))
STATIC_DIR = BASE_DIR / "static"

DEFAULT_ENDPOINT = "https://predict-6b098f2a019e5dccba7136a2-dproatj77a-no.a.run.app/predict"
raw_endpoint = (os.getenv("ULTRALYTICS_ENDPOINT") or DEFAULT_ENDPOINT).strip().rstrip("/")
ULTRALYTICS_ENDPOINT = raw_endpoint if raw_endpoint.endswith("/predict") else f"{raw_endpoint}/predict"

ULTRALYTICS_API_KEY = (os.getenv("ULTRALYTICS_API_KEY") or "").strip()

try:
    ULTRALYTICS_CONF = min(1.0, max(0.01, float(os.getenv("ULTRALYTICS_CONF", "0.25"))))
except ValueError:
    ULTRALYTICS_CONF = 0.25

TARGET_OBJECT = (os.getenv("TARGET_OBJECT") or "Daniella Boni").strip()

try:
    MAX_UPLOAD_MB = max(1, min(50, int(os.getenv("MAX_UPLOAD_MB", "10"))))
except ValueError:
    MAX_UPLOAD_MB = 10

MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024

DATABASE_URL = (os.getenv("DATABASE_URL") or "").strip()
SQLITE_PATH = DATA_DIR / "recognition_history.db"

raw_cors = (os.getenv("CORS_ORIGINS") or "*").strip()
CORS_ORIGINS = ["*"] if raw_cors == "*" else [origin.strip() for origin in raw_cors.split(",") if origin.strip()]
