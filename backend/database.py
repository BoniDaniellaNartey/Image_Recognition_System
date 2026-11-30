"""Database layer supporting SQLite (local/dev) and PostgreSQL (production)."""

from __future__ import annotations

import json
import sqlite3
from collections import Counter, defaultdict
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Dict, Iterator, List, Optional, Tuple

from backend.config import DATABASE_URL, IS_VERCEL, SQLITE_PATH
from backend.storage import delete_image_from_disk

USE_POSTGRES = DATABASE_URL.startswith(("postgres://", "postgresql://"))


def _utc_now_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def get_storage_mode() -> Dict[str, Any]:
    """Describe active database persistence mode for health/diagnostics."""
    if USE_POSTGRES:
        return {"database": "postgresql", "persistent": True}
    if IS_VERCEL:
        return {"database": "sqlite-tmp", "persistent": False}
    return {"database": "sqlite", "persistent": True}


class _DbCursor:
    """Thin wrapper normalizing SQLite and PostgreSQL cursor operations."""

    def __init__(self, conn: Any, is_pg: bool):
        self._conn = conn
        self._is_pg = is_pg

    def _adapt_sql(self, sql: str) -> str:
        if not self._is_pg:
            return sql
        return sql.replace("?", "%s")

    def execute(self, sql: str, params: Tuple[Any, ...] = ()) -> Any:
        cur = self._conn.cursor()
        cur.execute(self._adapt_sql(sql), params)
        return cur

    def fetchone(self, sql: str, params: Tuple[Any, ...] = ()) -> Optional[Dict[str, Any]]:
        cur = self.execute(sql, params)
        row = cur.fetchone()
        if row is None:
            return None
        if self._is_pg:
            cols = [desc[0] for desc in cur.description]
            return dict(zip(cols, row))
        return dict(row)

    def fetchall(self, sql: str, params: Tuple[Any, ...] = ()) -> List[Dict[str, Any]]:
        cur = self.execute(sql, params)
        rows = cur.fetchall()
        if self._is_pg:
            cols = [desc[0] for desc in cur.description]
            return [dict(zip(cols, r)) for r in rows]
        return [dict(r) for r in rows]

    def insert(self, sql: str, params: Tuple[Any, ...] = ()) -> int:
        if self._is_pg:
            cur = self.execute(f"{sql} RETURNING id", params)
            row = cur.fetchone()
            return int(row[0])
        cur = self.execute(sql, params)
        return int(cur.lastrowid)


@contextmanager
def get_db() -> Iterator[_DbCursor]:
    """Yield a transactional database cursor wrapper."""
    if USE_POSTGRES:
        try:
            import psycopg2
        except ImportError as exc:
            raise RuntimeError("psycopg2-binary is required when DATABASE_URL is configured.") from exc
        conn = psycopg2.connect(DATABASE_URL)
        try:
            yield _DbCursor(conn, is_pg=True)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
    else:
        SQLITE_PATH.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(SQLITE_PATH)
        conn.row_factory = sqlite3.Row
        try:
            yield _DbCursor(conn, is_pg=False)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


def init_db() -> None:
    """Create database tables and migrate missing columns if needed."""
    pk_type = "SERIAL PRIMARY KEY" if USE_POSTGRES else "INTEGER PRIMARY KEY AUTOINCREMENT"
    with get_db() as db:
        db.execute(
            f"""
            CREATE TABLE IF NOT EXISTS recognition_history (
                id {pk_type},
                created_at TEXT NOT NULL,
                filename TEXT NOT NULL,
                storage_ref TEXT,
                source TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'completed',
                detected INTEGER NOT NULL DEFAULT 0,
                detected_classes_json TEXT NOT NULL DEFAULT '[]',
                confidence REAL,
                detections_json TEXT NOT NULL DEFAULT '[]',
                model_metadata_json TEXT NOT NULL DEFAULT '{{}}',
                image_mime TEXT,
                image_data_b64 TEXT
            )
            """
        )
        db.execute(
            f"""
            CREATE TABLE IF NOT EXISTS gallery_images (
                id {pk_type},
                created_at TEXT NOT NULL,
                filename TEXT NOT NULL,
                storage_name TEXT NOT NULL UNIQUE,
                mime_type TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL DEFAULT 'gallery',
                history_id INTEGER,
                prediction_result TEXT NOT NULL DEFAULT 'unanalysed',
                detected_classes_json TEXT NOT NULL DEFAULT '[]',
                confidence REAL,
                detections_json TEXT NOT NULL DEFAULT '[]',
                image_data_b64 TEXT
            )
            """
        )
        # Ensure upgrades from older SQLite schema work seamlessly.
        if not USE_POSTGRES:
            cols = {row["name"] for row in db.fetchall("PRAGMA table_info(recognition_history)")}
            migrations = {
                "storage_ref": "ALTER TABLE recognition_history ADD COLUMN storage_ref TEXT",
                "status": "ALTER TABLE recognition_history ADD COLUMN status TEXT NOT NULL DEFAULT 'completed'",
                "detected_classes_json": "ALTER TABLE recognition_history ADD COLUMN detected_classes_json TEXT NOT NULL DEFAULT '[]'",
                "model_metadata_json": "ALTER TABLE recognition_history ADD COLUMN model_metadata_json TEXT NOT NULL DEFAULT '{}'",
                "image_mime": "ALTER TABLE recognition_history ADD COLUMN image_mime TEXT",
                "image_data_b64": "ALTER TABLE recognition_history ADD COLUMN image_data_b64 TEXT",
            }
            for col_name, stmt in migrations.items():
                if col_name not in cols:
                    db.execute(stmt)


def _deserialize_history(row: Dict[str, Any]) -> Dict[str, Any]:
    detections = json.loads(row.get("detections_json") or "[]")
    detected_classes = json.loads(row.get("detected_classes_json") or "[]")
    metadata = json.loads(row.get("model_metadata_json") or "{}")
    storage_ref = row.get("storage_ref")
    return {
        "id": row["id"],
        "created_at": row["created_at"],
        "filename": row["filename"],
        "storage_ref": storage_ref,
        "image_url": f"/api/images/{storage_ref}" if storage_ref else None,
        "source": row["source"],
        "status": row.get("status") or "completed",
        "detected": bool(row["detected"]),
        "detected_classes": detected_classes,
        "confidence": row["confidence"],
        "detections": detections,
        "model_metadata": metadata,
    }


def _deserialize_gallery(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "created_at": row["created_at"],
        "filename": row["filename"],
        "storage_name": row["storage_name"],
        "image_url": f"/api/images/{row['storage_name']}",
        "mime_type": row["mime_type"],
        "file_size": row["file_size"],
        "source": row["source"],
        "history_id": row.get("history_id"),
        "prediction_result": row["prediction_result"],
        "detected_classes": json.loads(row.get("detected_classes_json") or "[]"),
        "confidence": row.get("confidence"),
        "detections": json.loads(row.get("detections_json") or "[]"),
    }


def save_prediction_record(
    *,
    filename: str,
    storage_ref: str,
    source: str,
    status: str,
    detected: bool,
    detected_classes: List[str],
    confidence: Optional[float],
    detections: List[Dict[str, Any]],
    model_metadata: Dict[str, Any],
    image_mime: str,
    file_size: int,
    image_data_b64: str,
) -> Tuple[int, int, str]:
    """Persist prediction history and linked gallery image, returning (history_id, gallery_id, created_at)."""
    created_at = _utc_now_str()
    classes_json = json.dumps(detected_classes)
    detections_json = json.dumps(detections)
    metadata_json = json.dumps(model_metadata)
    result_label = "detected" if detected else "not_detected"

    with get_db() as db:
        history_id = db.insert(
            """
            INSERT INTO recognition_history (
                created_at, filename, storage_ref, source, status,
                detected, detected_classes_json, confidence, detections_json,
                model_metadata_json, image_mime, image_data_b64
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                created_at,
                filename,
                storage_ref,
                source,
                status,
                1 if detected else 0,
                classes_json,
                confidence,
                detections_json,
                metadata_json,
                image_mime,
                image_data_b64,
            ),
        )
        gallery_id = db.insert(
            """
            INSERT INTO gallery_images (
                created_at, filename, storage_name, mime_type, file_size,
                source, history_id, prediction_result, detected_classes_json,
                confidence, detections_json, image_data_b64
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                created_at,
                filename,
                storage_ref,
                image_mime,
                file_size,
                source,
                history_id,
                result_label,
                classes_json,
                confidence,
                detections_json,
                image_data_b64,
            ),
        )
    return history_id, gallery_id, created_at


def create_gallery_only_image(
    *,
    filename: str,
    storage_name: str,
    mime_type: str,
    file_size: int,
    image_data_b64: str,
) -> Dict[str, Any]:
    """Save an uploaded gallery image before or independent of prediction."""
    created_at = _utc_now_str()
    with get_db() as db:
        gallery_id = db.insert(
            """
            INSERT INTO gallery_images (
                created_at, filename, storage_name, mime_type, file_size,
                source, history_id, prediction_result, detected_classes_json,
                confidence, detections_json, image_data_b64
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                created_at,
                filename,
                storage_name,
                mime_type,
                file_size,
                "gallery",
                None,
                "unanalysed",
                "[]",
                None,
                "[]",
                image_data_b64,
            ),
        )
        row = db.fetchone("SELECT * FROM gallery_images WHERE id = ?", (gallery_id,))
    return _deserialize_gallery(row)


def get_dashboard_data() -> Dict[str, Any]:
    """Compute real-time dashboard KPIs and recent recognition activity."""
    with get_db() as db:
        stats_row = db.fetchone(
            """
            SELECT
                COUNT(*) AS total_predictions,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS successful_recognitions,
                SUM(CASE WHEN detected = 1 THEN 1 ELSE 0 END) AS objects_detected,
                SUM(CASE WHEN detected = 0 THEN 1 ELSE 0 END) AS objects_not_detected,
                SUM(CASE WHEN source = 'upload' THEN 1 ELSE 0 END) AS images_uploaded,
                SUM(CASE WHEN source = 'webcam' THEN 1 ELSE 0 END) AS webcam_recognitions
            FROM recognition_history
            """
        ) or {}
        recent_rows = db.fetchall(
            """
            SELECT id, created_at, filename, storage_ref, source, status,
                   detected, detected_classes_json, confidence, detections_json,
                   model_metadata_json
            FROM recognition_history
            ORDER BY id DESC
            LIMIT 6
            """
        )

    stats = {
        "total_predictions": int(stats_row.get("total_predictions") or 0),
        "successful_recognitions": int(stats_row.get("successful_recognitions") or 0),
        "objects_detected": int(stats_row.get("objects_detected") or 0),
        "objects_not_detected": int(stats_row.get("objects_not_detected") or 0),
        "images_uploaded": int(stats_row.get("images_uploaded") or 0),
        "webcam_recognitions": int(stats_row.get("webcam_recognitions") or 0),
    }
    return {
        "stats": stats,
        "recent_activity": [_deserialize_history(row) for row in recent_rows],
    }


def query_history(
    *,
    search: str = "",
    result: str = "all",
    source: str = "all",
    date_from: str = "",
    date_to: str = "",
    page: int = 1,
    page_size: int = 10,
) -> Dict[str, Any]:
    """Return filtered, paginated history records plus summary counts."""
    conditions: List[str] = []
    params: List[Any] = []

    if result == "detected":
        conditions.append("detected = 1")
    elif result == "not_detected":
        conditions.append("detected = 0")

    if source in ("upload", "webcam"):
        conditions.append("source = ?")
        params.append(source)

    if date_from:
        conditions.append("SUBSTR(created_at, 1, 10) >= ?")
        params.append(date_from)

    if date_to:
        conditions.append("SUBSTR(created_at, 1, 10) <= ?")
        params.append(date_to)

    if search:
        like = f"%{search.strip().lower()}%"
        conditions.append(
            "(LOWER(filename) LIKE ? OR LOWER(detected_classes_json) LIKE ? OR CAST(id AS TEXT) LIKE ?)"
        )
        params.extend([like, like, like])

    where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    safe_page = max(1, page)
    safe_size = max(1, min(50, page_size))
    offset = (safe_page - 1) * safe_size

    with get_db() as db:
        summary_row = db.fetchone(
            """
            SELECT
                COUNT(*) AS total_all,
                SUM(CASE WHEN detected = 1 THEN 1 ELSE 0 END) AS detected_count,
                SUM(CASE WHEN detected = 0 THEN 1 ELSE 0 END) AS not_detected_count
            FROM recognition_history
            """
        ) or {}
        count_row = db.fetchone(
            f"SELECT COUNT(*) AS filtered_total FROM recognition_history {where_clause}",
            tuple(params),
        ) or {}
        rows = db.fetchall(
            f"""
            SELECT id, created_at, filename, storage_ref, source, status,
                   detected, detected_classes_json, confidence, detections_json,
                   model_metadata_json
            FROM recognition_history
            {where_clause}
            ORDER BY id DESC
            LIMIT ? OFFSET ?
            """,
            tuple(params) + (safe_size, offset),
        )

    filtered_total = int(count_row.get("filtered_total") or 0)
    total_pages = max(1, (filtered_total + safe_size - 1) // safe_size)

    return {
        "records": [_deserialize_history(row) for row in rows],
        "pagination": {
            "page": safe_page,
            "page_size": safe_size,
            "total": filtered_total,
            "total_pages": total_pages,
        },
        "summary": {
            "total_all": int(summary_row.get("total_all") or 0),
            "detected_count": int(summary_row.get("detected_count") or 0),
            "not_detected_count": int(summary_row.get("not_detected_count") or 0),
        },
    }


def get_history_by_id(record_id: int) -> Optional[Dict[str, Any]]:
    """Fetch a single prediction history record."""
    with get_db() as db:
        row = db.fetchone(
            """
            SELECT id, created_at, filename, storage_ref, source, status,
                   detected, detected_classes_json, confidence, detections_json,
                   model_metadata_json
            FROM recognition_history
            WHERE id = ?
            """,
            (record_id,),
        )
    return _deserialize_history(row) if row else None


def _cleanup_unreferenced_file(db: _DbCursor, storage_ref: Optional[str]) -> None:
    if not storage_ref:
        return
    in_history = db.fetchone(
        "SELECT id FROM recognition_history WHERE storage_ref = ? LIMIT 1", (storage_ref,)
    )
    in_gallery = db.fetchone(
        "SELECT id FROM gallery_images WHERE storage_name = ? LIMIT 1", (storage_ref,)
    )
    if not in_history and not in_gallery:
        delete_image_from_disk(storage_ref)


def delete_history_by_id(record_id: int) -> bool:
    """Delete a history record and clean up its image file if unreferenced."""
    with get_db() as db:
        row = db.fetchone("SELECT storage_ref FROM recognition_history WHERE id = ?", (record_id,))
        if not row:
            return False
        storage_ref = row.get("storage_ref")
        db.execute("DELETE FROM recognition_history WHERE id = ?", (record_id,))
        db.execute("UPDATE gallery_images SET history_id = NULL WHERE history_id = ?", (record_id,))
        _cleanup_unreferenced_file(db, storage_ref)
    return True


def clear_all_history() -> int:
    """Delete all history records and remove orphaned image files."""
    with get_db() as db:
        rows = db.fetchall("SELECT storage_ref FROM recognition_history")
        count_row = db.fetchone("SELECT COUNT(*) AS cnt FROM recognition_history") or {}
        deleted_count = int(count_row.get("cnt") or 0)
        db.execute("DELETE FROM recognition_history")
        db.execute("UPDATE gallery_images SET history_id = NULL")
        for row in rows:
            _cleanup_unreferenced_file(db, row.get("storage_ref"))
    return deleted_count


def query_gallery(search: str = "", result: str = "all", source: str = "all") -> List[Dict[str, Any]]:
    """Return filtered gallery items."""
    conditions: List[str] = []
    params: List[Any] = []

    if result in ("detected", "not_detected", "unanalysed"):
        conditions.append("prediction_result = ?")
        params.append(result)

    if source in ("upload", "webcam", "gallery"):
        conditions.append("source = ?")
        params.append(source)

    if search:
        like = f"%{search.strip().lower()}%"
        conditions.append("(LOWER(filename) LIKE ? OR LOWER(detected_classes_json) LIKE ?)")
        params.extend([like, like])

    where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""

    with get_db() as db:
        rows = db.fetchall(
            f"""
            SELECT id, created_at, filename, storage_name, mime_type, file_size,
                   source, history_id, prediction_result, detected_classes_json,
                   confidence, detections_json
            FROM gallery_images
            {where_clause}
            ORDER BY id DESC
            """,
            tuple(params),
        )
    return [_deserialize_gallery(row) for row in rows]


def get_gallery_by_id(item_id: int) -> Optional[Dict[str, Any]]:
    """Fetch a single gallery item by ID."""
    with get_db() as db:
        row = db.fetchone(
            """
            SELECT id, created_at, filename, storage_name, mime_type, file_size,
                   source, history_id, prediction_result, detected_classes_json,
                   confidence, detections_json
            FROM gallery_images
            WHERE id = ?
            """,
            (item_id,),
        )
    return _deserialize_gallery(row) if row else None


def delete_gallery_by_id_or_name(identifier: str) -> bool:
    """Delete a gallery image by numeric ID or storage filename."""
    with get_db() as db:
        if identifier.isdigit():
            row = db.fetchone("SELECT id, storage_name FROM gallery_images WHERE id = ?", (int(identifier),))
        else:
            row = db.fetchone("SELECT id, storage_name FROM gallery_images WHERE storage_name = ?", (identifier,))
        if not row:
            return False
        db.execute("DELETE FROM gallery_images WHERE id = ?", (row["id"],))
        _cleanup_unreferenced_file(db, row["storage_name"])
    return True


def get_image_record(storage_name: str) -> Optional[Tuple[str, Optional[str]]]:
    """Fetch (mime_type, fallback_b64) for a stored image."""
    with get_db() as db:
        row = db.fetchone(
            "SELECT mime_type, image_data_b64 FROM gallery_images WHERE storage_name = ? LIMIT 1",
            (storage_name,),
        )
        if row:
            return (row["mime_type"] or "image/jpeg", row.get("image_data_b64"))
        hrow = db.fetchone(
            "SELECT image_mime, image_data_b64 FROM recognition_history WHERE storage_ref = ? LIMIT 1",
            (storage_name,),
        )
        if hrow:
            return (hrow.get("image_mime") or "image/jpeg", hrow.get("image_data_b64"))
    return None


def get_analytics_data(period: str = "daily") -> Dict[str, Any]:
    """Build real-time analytics metrics and time-series data from database records."""
    with get_db() as db:
        rows = db.fetchall(
            """
            SELECT created_at, status, detected, source, confidence, detections_json
            FROM recognition_history
            ORDER BY created_at ASC
            """
        )

    total = len(rows)
    successful = sum(1 for r in rows if (r.get("status") or "completed") == "completed")
    detected_count = sum(1 for r in rows if int(r.get("detected") or 0) == 1)
    not_detected_count = total - detected_count
    uploads = sum(1 for r in rows if r.get("source") == "upload")
    webcam = sum(1 for r in rows if r.get("source") == "webcam")

    confidences = [
        float(r["confidence"])
        for r in rows
        if int(r.get("detected") or 0) == 1 and r.get("confidence") is not None
    ]
    avg_confidence = (sum(confidences) / len(confidences)) if confidences else None
    detection_rate = (detected_count / total) if total > 0 else 0.0

    buckets: Dict[str, Dict[str, int]] = defaultdict(lambda: {"total": 0, "detected": 0, "not_detected": 0})
    class_counts: Counter[str] = Counter()
    class_confs: Dict[str, List[float]] = defaultdict(list)

    for row in rows:
        created_str = row.get("created_at") or ""
        try:
            dt = datetime.strptime(created_str[:19], "%Y-%m-%d %H:%M:%S")
        except ValueError:
            dt = datetime.now(timezone.utc)

        if period == "weekly":
            iso_year, iso_week, _ = dt.isocalendar()
            bucket_key = f"{iso_year}-W{iso_week:02d}"
        elif period == "monthly":
            bucket_key = dt.strftime("%Y-%m")
        else:
            bucket_key = dt.strftime("%Y-%m-%d")

        is_det = int(row.get("detected") or 0) == 1
        buckets[bucket_key]["total"] += 1
        if is_det:
            buckets[bucket_key]["detected"] += 1
        else:
            buckets[bucket_key]["not_detected"] += 1

        for det in json.loads(row.get("detections_json") or "[]"):
            name = det.get("name")
            if name:
                class_counts[name] += 1
                if det.get("confidence") is not None:
                    class_confs[name].append(float(det["confidence"]))

    limit = 12 if period in ("weekly", "monthly") else 14
    sorted_keys = sorted(buckets.keys())[-limit:]
    timeline = [
        {
            "label": key,
            "total": buckets[key]["total"],
            "detected": buckets[key]["detected"],
            "not_detected": buckets[key]["not_detected"],
        }
        for key in sorted_keys
    ]

    top_classes = [
        {
            "name": name,
            "count": count,
            "avg_confidence": (sum(class_confs[name]) / len(class_confs[name])) if class_confs[name] else None,
        }
        for name, count in class_counts.most_common(8)
    ]

    return {
        "period": period if period in ("daily", "weekly", "monthly") else "daily",
        "summary": {
            "total": total,
            "successful": successful,
            "detected": detected_count,
            "not_detected": not_detected_count,
            "uploads": uploads,
            "webcam": webcam,
            "average_confidence": avg_confidence,
            "detection_rate": detection_rate,
        },
        "timeline": timeline,
        "top_classes": top_classes,
    }
