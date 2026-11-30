"""Client for the deployed Ultralytics YOLO inference API."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

import requests

from backend.config import ULTRALYTICS_API_KEY, ULTRALYTICS_CONF, ULTRALYTICS_ENDPOINT


class InferenceServiceError(RuntimeError):
    """Raised when the remote AI inference API cannot complete a request."""

    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


def _parse_box(item: Dict[str, Any]) -> Optional[List[float]]:
    """Extract [x1, y1, x2, y2] coordinates when returned by the model."""
    for key in ("box", "bbox", "xyxy"):
        value = item.get(key)
        if isinstance(value, dict):
            coords = [value.get(k) for k in ("x1", "y1", "x2", "y2")]
            if all(v is not None for v in coords):
                return [float(v) for v in coords]
            if all(value.get(k) is not None for k in ("x", "y", "width", "height")):
                x, y, w, h = (float(value[k]) for k in ("x", "y", "width", "height"))
                return [x, y, x + w, y + h]
        elif isinstance(value, (list, tuple)) and len(value) >= 4:
            return [float(v) for v in value[:4]]
    return None


def parse_yolo_response(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Normalize Ultralytics /predict JSON output without inventing missing fields."""
    images = raw.get("images")
    first_image = images[0] if isinstance(images, list) and images else {}
    image_shape = first_image.get("shape") if isinstance(first_image, dict) else None
    speed = first_image.get("speed") if isinstance(first_image, dict) else None
    raw_results = first_image.get("results") if isinstance(first_image, dict) else None

    detections: List[Dict[str, Any]] = []
    items = raw_results if isinstance(raw_results, list) else []

    for item in items:
        if not isinstance(item, dict):
            continue
        name = item.get("name") or item.get("class_name") or item.get("label")
        if name is None:
            continue

        raw_conf = item.get("confidence", item.get("conf", item.get("score")))
        confidence: Optional[float] = None
        if raw_conf is not None:
            try:
                confidence = float(raw_conf)
                if confidence > 1.0:
                    confidence = confidence / 100.0
            except (TypeError, ValueError):
                confidence = None

        entry: Dict[str, Any] = {
            "name": str(name),
            "class_id": item.get("class"),
            "confidence": confidence,
        }
        try:
            box = _parse_box(item)
        except (TypeError, ValueError):
            box = None
        if box is not None:
            entry["box"] = box
        detections.append(entry)

    metadata = raw.get("metadata") if isinstance(raw.get("metadata"), dict) else {}

    return {
        "detections": detections,
        "image_shape": image_shape if isinstance(image_shape, list) else None,
        "speed": speed if isinstance(speed, dict) else None,
        "metadata": {
            "task": metadata.get("task"),
            "classNames": metadata.get("classNames"),
            "functionTimeCall": metadata.get("functionTimeCall"),
        },
    }


def run_yolo_inference(image_bytes: bytes, filename: str, mime_type: str) -> Dict[str, Any]:
    """Send image bytes to the deployed Ultralytics inference endpoint and parse its response."""
    if not ULTRALYTICS_API_KEY:
        raise InferenceServiceError(
            "AI model API key is not configured on the server (ULTRALYTICS_API_KEY).",
            status_code=503,
        )

    try:
        response = requests.post(
            ULTRALYTICS_ENDPOINT,
            headers={"Authorization": f"Bearer {ULTRALYTICS_API_KEY}"},
            files={"file": (filename, image_bytes, mime_type)},
            data={"conf": str(ULTRALYTICS_CONF), "names": "true"},
            timeout=90,
        )
    except requests.exceptions.Timeout as exc:
        raise InferenceServiceError(
            "The AI model inference service timed out. Please try again.",
            status_code=504,
        ) from exc
    except requests.exceptions.RequestException as exc:
        raise InferenceServiceError(
            "Unable to reach the AI inference service. Please check connectivity and try again.",
            status_code=502,
        ) from exc

    if response.status_code == 401:
        raise InferenceServiceError("AI model authentication failed. Check server API key configuration.", 502)
    if response.status_code == 413:
        raise InferenceServiceError("Image is too large for the AI inference endpoint.", 413)
    if response.status_code == 429:
        raise InferenceServiceError("AI inference service is currently busy. Please retry shortly.", 429)
    if response.status_code >= 400:
        raise InferenceServiceError(
            f"AI inference service rejected the request (HTTP {response.status_code}).",
            status_code=502,
        )

    try:
        payload = response.json()
    except ValueError as exc:
        raise InferenceServiceError("AI inference service returned an invalid JSON response.", 502) from exc

    if not isinstance(payload, dict) or "images" not in payload:
        raise InferenceServiceError("AI inference service returned an unexpected response structure.", 502)

    return parse_yolo_response(payload)
