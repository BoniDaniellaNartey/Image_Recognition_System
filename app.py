
import os
import json
import sqlite3
import uuid
from datetime import datetime
from pathlib import Path

import requests
from fastapi import FastAPI, UploadFile, File, HTTPException, Form
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles


BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
GALLERY_DIR = STATIC_DIR / "gallery"
GALLERY_DIR.mkdir(parents=True, exist_ok=True)
DATABASE = BASE_DIR / "recognition_history.db"

API_URL = (
    "https://predict-6b098f2a019e5dccba7136a2-"
    "dproatj77a-no.a.run.app/predict"
)

TARGET_PERSON = "Daniella Boni"

app = FastAPI(title="Image Recognition System")

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def get_connection():
    connection = sqlite3.connect(DATABASE)
    connection.row_factory = sqlite3.Row
    return connection


def initialise_database():
    with get_connection() as connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS recognition_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at TEXT NOT NULL,
                filename TEXT,
                source TEXT,
                detected INTEGER,
                confidence REAL,
                detections_json TEXT
            )
        """)
        connection.commit()


initialise_database()


@app.get("/")
async def home():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/gallery")
async def get_gallery():
    allowed = {".jpg", ".jpeg", ".png", ".webp"}
    images = [
        {"name": path.name, "url": f"/static/gallery/{path.name}"}
        for path in sorted(GALLERY_DIR.iterdir())
        if path.is_file() and path.suffix.lower() in allowed
    ]
    return {"images": images}


@app.post("/api/gallery")
async def add_gallery_image(file: UploadFile = File(...)):
    allowed = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
    extension = allowed.get(file.content_type)
    if not extension:
        raise HTTPException(status_code=400, detail="Choose a JPG, PNG or WEBP image.")
    content = await file.read()
    if not content or len(content) > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Image must be non-empty and no larger than 20 MB.")
    safe_name = f"{uuid.uuid4().hex}{extension}"
    (GALLERY_DIR / safe_name).write_bytes(content)
    return {"name": safe_name, "url": f"/static/gallery/{safe_name}"}


@app.delete("/api/gallery/{filename}")
async def delete_gallery_image(filename: str):
    # Only allow deleting a single image file from the gallery directory.
    safe_name = Path(filename).name
    if safe_name != filename or Path(safe_name).suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
        raise HTTPException(status_code=400, detail="Invalid photo name.")
    image_path = GALLERY_DIR / safe_name
    if not image_path.is_file():
        raise HTTPException(status_code=404, detail="Saved photo was not found.")
    image_path.unlink()
    return {"deleted": True, "name": safe_name}


def extract_detections(data):
    """Extract class, confidence and bounding-box coordinates from common YOLO JSON shapes."""
    detections = []

    def parse_box(item):
        # Common Ultralytics formats: box={x1,y1,x2,y2}, bbox=[x1,y1,x2,y2],
        # or xyxy=[x1,y1,x2,y2].
        for key in ("box", "bbox", "xyxy"):
            value = item.get(key)
            if isinstance(value, dict):
                coords = [value.get(k) for k in ("x1", "y1", "x2", "y2")]
                if all(v is not None for v in coords):
                    return [float(v) for v in coords]
                # Some APIs use x/y/width/height.
                if all(value.get(k) is not None for k in ("x", "y", "width", "height")):
                    x, y, w, h = (float(value[k]) for k in ("x", "y", "width", "height"))
                    return [x, y, x + w, y + h]
            elif isinstance(value, (list, tuple)) and len(value) >= 4:
                return [float(v) for v in value[:4]]
        return None

    def walk(item):
        if isinstance(item, dict):
            name = item.get("name") or item.get("class_name") or item.get("label")
            confidence = item.get("confidence", item.get("conf", item.get("score", 0)))
            if name is not None:
                try:
                    score = float(confidence or 0)
                    if score > 1:
                        score /= 100
                except (TypeError, ValueError):
                    score = 0
                detection = {"name": str(name), "confidence": score}
                try:
                    box = parse_box(item)
                except (TypeError, ValueError):
                    box = None
                if box:
                    detection["box"] = box
                detections.append(detection)
            for value in item.values():
                if isinstance(value, (dict, list)):
                    walk(value)
        elif isinstance(item, list):
            for value in item:
                walk(value)

    walk(data)
    unique, seen = [], set()
    for item in detections:
        key = (item["name"].lower(), round(item["confidence"], 4), tuple(item.get("box", [])))
        if key not in seen:
            seen.add(key)
            unique.append(item)
    return unique


@app.post("/api/predict")
async def predict(
    file: UploadFile = File(...),
    source_type: str = Form("upload")
):
    api_key = os.getenv("ULTRALYTICS_API_KEY")

    if not api_key:
        raise HTTPException(
            status_code=500,
            detail="Ultralytics API key is not configured."
        )

    allowed_types = [
        "image/jpeg",
        "image/png",
        "image/webp",
        "image/jpg"
    ]

    if file.content_type not in allowed_types:
        raise HTTPException(
            status_code=400,
            detail="Please upload a JPG, JPEG, PNG or WEBP image."
        )

    image_bytes = await file.read()

    if not image_bytes:
        raise HTTPException(status_code=400, detail="The image is empty.")

    if len(image_bytes) > 20 * 1024 * 1024:
        raise HTTPException(
            status_code=400,
            detail="The image must not exceed 20 MB."
        )

    try:
        response = requests.post(
            API_URL,
            headers={
                "Authorization": f"Bearer {api_key}"
            },
            files={
                "file": (
                    file.filename or "image.jpg",
                    image_bytes,
                    file.content_type
                )
            },
            data={
                "conf": 0.25,
                "names": "true"
            },
            timeout=90
        )

        response.raise_for_status()
        result = response.json()

    except requests.exceptions.RequestException as error:
        raise HTTPException(
            status_code=502,
            detail=f"Recognition service error: {str(error)}"
        )

    detections = extract_detections(result)

    matches = [
        item for item in detections
        if item["name"].strip().lower() == TARGET_PERSON.lower()
    ]

    detected = len(matches) > 0

    confidence = (
        max(item["confidence"] for item in matches)
        if matches else 0
    )

    created_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    with get_connection() as connection:
        cursor = connection.execute("""
            INSERT INTO recognition_history
            (created_at, filename, source, detected, confidence, detections_json)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (
            created_at,
            file.filename or "captured-image.jpg",
            source_type,
            1 if detected else 0,
            confidence,
            json.dumps(detections)
        ))
        record_id = cursor.lastrowid
        connection.commit()

    return {
        "id": record_id,
        "detected": detected,
        "person": TARGET_PERSON if detected else None,
        "confidence": confidence,
        "detections": detections,
        "message": (
            f"{TARGET_PERSON} detected."
            if detected else
            f"{TARGET_PERSON} was not detected."
        ),
        "created_at": created_at
    }


@app.get("/api/history")
async def history():
    with get_connection() as connection:
        rows = connection.execute("""
            SELECT * FROM recognition_history
            ORDER BY id DESC
        """).fetchall()

    records = []

    for row in rows:
        record = dict(row)
        record["detections"] = json.loads(
            record.pop("detections_json") or "[]"
        )
        records.append(record)

    return {"records": records}


@app.get("/api/analytics")
async def analytics():
    with get_connection() as connection:
        totals = connection.execute("""
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN detected = 1 THEN 1 ELSE 0 END) AS matches,
                SUM(CASE WHEN detected = 0 THEN 1 ELSE 0 END) AS misses,
                SUM(CASE WHEN source = 'upload' THEN 1 ELSE 0 END) AS uploads,
                SUM(CASE WHEN source = 'webcam' THEN 1 ELSE 0 END) AS webcam,
                AVG(CASE WHEN detected = 1 THEN confidence END) AS average_confidence
            FROM recognition_history
        """).fetchone()

        daily = connection.execute("""
            SELECT
                DATE(created_at) AS day,
                COUNT(*) AS total,
                SUM(CASE WHEN detected = 1 THEN 1 ELSE 0 END) AS matches,
                SUM(CASE WHEN detected = 0 THEN 1 ELSE 0 END) AS misses
            FROM recognition_history
            GROUP BY DATE(created_at)
            ORDER BY day DESC
            LIMIT 7
        """).fetchall()

    summary = dict(totals)

    for key in ["total", "matches", "misses", "uploads", "webcam"]:
        summary[key] = summary[key] or 0

    summary["average_confidence"] = (
        summary["average_confidence"] or 0
    )

    return {
        "summary": summary,
        "daily": [dict(row) for row in reversed(daily)]
    }
