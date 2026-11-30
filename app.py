"""FastAPI backend for the Facial Recognition System web application."""

from __future__ import annotations

from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.config import (
    CORS_ORIGINS,
    MAX_UPLOAD_MB,
    STATIC_DIR,
    TARGET_OBJECT,
    ULTRALYTICS_API_KEY,
    ULTRALYTICS_ENDPOINT,
)
from backend.database import (
    clear_all_history,
    create_gallery_only_image,
    delete_gallery_by_id_or_name,
    delete_history_by_id,
    get_analytics_data,
    get_dashboard_data,
    get_gallery_by_id,
    get_history_by_id,
    get_image_record,
    get_storage_mode,
    init_db,
    query_gallery,
    query_history,
    save_prediction_record,
)
from backend.ml_client import InferenceServiceError, run_yolo_inference
from backend.storage import (
    ImageValidationError,
    read_image_bytes,
    save_image_to_disk,
    validate_and_prepare_image,
)

init_db()

app = FastAPI(
    title="Facial Recognition System API",
    description="Backend API for AI-powered facial and object recognition using Ultralytics YOLO.",
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

if STATIC_DIR.is_dir():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Return structured JSON errors without leaking internal details."""
    return JSONResponse(
        status_code=500,
        content={"detail": "An unexpected server error occurred. Please try again."},
    )


@app.get("/", include_in_schema=False)
async def serve_index() -> FileResponse:
    index_path = STATIC_DIR / "index.html"
    if not index_path.is_file():
        raise HTTPException(status_code=404, detail="Frontend entry point not found.")
    return FileResponse(index_path)


@app.get("/api/health")
async def health_check() -> dict:
    return {
        "status": "ok",
        "model_configured": bool(ULTRALYTICS_API_KEY and ULTRALYTICS_ENDPOINT),
        "storage": get_storage_mode(),
        "max_upload_mb": MAX_UPLOAD_MB,
    }


@app.get("/api/config")
async def public_config() -> dict:
    return {
        "app_name": "Facial Recognition System",
        "target_object": TARGET_OBJECT,
        "max_upload_mb": MAX_UPLOAD_MB,
        "allowed_formats": ["JPG", "JPEG", "PNG", "WEBP"],
        "model_configured": bool(ULTRALYTICS_API_KEY),
    }


@app.get("/api/dashboard")
async def dashboard_summary() -> dict:
    return get_dashboard_data()


@app.post("/api/predict")
async def predict_image(
    file: UploadFile = File(...),
    source_type: str = Form("upload"),
) -> dict:
    normalized_source = "webcam" if source_type.strip().lower() == "webcam" else "upload"
    raw_bytes = await file.read()

    try:
        raw_bytes, display_name, storage_name, mime_type, web_b64 = validate_and_prepare_image(
            raw_bytes=raw_bytes,
            filename=file.filename,
            content_type=file.content_type,
        )
    except ImageValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    try:
        inference = run_yolo_inference(raw_bytes, display_name, mime_type)
    except InferenceServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    save_image_to_disk(storage_name, raw_bytes)

    detections = inference["detections"]
    detected_classes = list(dict.fromkeys(item["name"] for item in detections if item.get("name")))
    detected = len(detections) > 0

    target_matches = [
        item for item in detections
        if item.get("name", "").strip().lower() == TARGET_OBJECT.lower()
    ]
    target_detected = len(target_matches) > 0

    conf_values = [
        float(item["confidence"])
        for item in (target_matches or detections)
        if item.get("confidence") is not None
    ]
    top_confidence = max(conf_values) if conf_values else None

    model_metadata = {
        "shape": inference.get("image_shape"),
        "speed": inference.get("speed"),
        **inference.get("metadata", {}),
    }

    history_id, gallery_id, created_at = save_prediction_record(
        filename=display_name,
        storage_ref=storage_name,
        source=normalized_source,
        status="completed",
        detected=detected,
        detected_classes=detected_classes,
        confidence=top_confidence,
        detections=detections,
        model_metadata=model_metadata,
        image_mime=mime_type,
        file_size=len(raw_bytes),
        image_data_b64=web_b64,
    )

    if detected:
        summary_label = f"Object detected ({', '.join(detected_classes)})"
    else:
        summary_label = "Object not detected"

    return {
        "id": history_id,
        "gallery_id": gallery_id,
        "status": "completed",
        "detected": detected,
        "target_detected": target_detected,
        "detected_classes": detected_classes,
        "confidence": top_confidence,
        "detections": detections,
        "image_shape": inference.get("image_shape"),
        "speed": inference.get("speed"),
        "model_metadata": model_metadata,
        "filename": display_name,
        "source": normalized_source,
        "image_url": f"/api/images/{storage_name}",
        "created_at": created_at,
        "message": summary_label,
    }


@app.get("/api/history")
async def list_history(
    search: str = Query("", max_length=100),
    result: str = Query("all"),
    source: str = Query("all"),
    date_from: str = Query(""),
    date_to: str = Query(""),
    page: int = Query(1, ge=1),
    page_size: int = Query(10, ge=1, le=50),
) -> dict:
    return query_history(
        search=search,
        result=result,
        source=source,
        date_from=date_from,
        date_to=date_to,
        page=page,
        page_size=page_size,
    )


@app.get("/api/history/{record_id}")
async def get_history_detail(record_id: int) -> dict:
    record = get_history_by_id(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="Prediction record not found.")
    return {"record": record}


@app.delete("/api/history/{record_id}")
async def remove_history_record(record_id: int) -> dict:
    deleted = delete_history_by_id(record_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Prediction record not found.")
    return {"deleted": True, "id": record_id}


@app.delete("/api/history")
async def clear_history_records(confirm: bool = Query(False)) -> dict:
    if not confirm:
        raise HTTPException(
            status_code=400,
            detail="Confirmation required to clear prediction history (?confirm=true).",
        )
    count = clear_all_history()
    return {"cleared": True, "deleted_count": count}


@app.get("/api/gallery")
async def list_gallery_items(
    search: str = Query("", max_length=100),
    result: str = Query("all"),
    source: str = Query("all"),
) -> dict:
    items = query_gallery(search=search, result=result, source=source)
    return {"images": items, "total": len(items)}


@app.get("/api/gallery/{item_id}")
async def get_gallery_detail(item_id: int) -> dict:
    item = get_gallery_by_id(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="Gallery image not found.")
    return {"image": item}


@app.post("/api/gallery")
async def upload_gallery_image(file: UploadFile = File(...)) -> dict:
    raw_bytes = await file.read()
    try:
        raw_bytes, display_name, storage_name, mime_type, web_b64 = validate_and_prepare_image(
            raw_bytes=raw_bytes,
            filename=file.filename,
            content_type=file.content_type,
        )
    except ImageValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    save_image_to_disk(storage_name, raw_bytes)
    item = create_gallery_only_image(
        filename=display_name,
        storage_name=storage_name,
        mime_type=mime_type,
        file_size=len(raw_bytes),
        image_data_b64=web_b64,
    )
    return {"image": item}


@app.delete("/api/gallery/{identifier}")
async def remove_gallery_image(identifier: str) -> dict:
    deleted = delete_gallery_by_id_or_name(identifier)
    if not deleted:
        raise HTTPException(status_code=404, detail="Gallery image not found.")
    return {"deleted": True, "identifier": identifier}


@app.get("/api/images/{storage_name}")
async def serve_stored_image(storage_name: str) -> Response:
    safe_name = Path(storage_name).name
    if safe_name != storage_name:
        raise HTTPException(status_code=400, detail="Invalid image reference.")

    record = get_image_record(safe_name)
    mime_type = record[0] if record else "image/jpeg"
    fallback_b64 = record[1] if record else None

    raw_bytes = read_image_bytes(safe_name, fallback_b64)
    if not raw_bytes:
        raise HTTPException(status_code=404, detail="Image not found.")

    return Response(
        content=raw_bytes,
        media_type=mime_type,
        headers={"Cache-Control": "public, max-age=3600"},
    )


@app.get("/api/analytics")
async def analytics_summary(period: str = Query("daily")) -> dict:
    normalized = period if period in ("daily", "weekly", "monthly") else "daily"
    return get_analytics_data(normalized)
