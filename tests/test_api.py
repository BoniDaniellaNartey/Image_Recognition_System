"""Automated API verification tests for the Facial Recognition System."""

from __future__ import annotations

import io
import os
import subprocess
import sys
import time
import unittest

import requests
from PIL import Image


class FacialRecognitionAPITests(unittest.TestCase):
    """End-to-end tests running against a local Uvicorn instance."""

    PORT = 8012
    BASE_URL = f"http://127.0.0.1:{PORT}"
    proc: subprocess.Popen | None = None

    @classmethod
    def setUpClass(cls) -> None:
        env = os.environ.copy()
        cls.proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app:app", "--host", "127.0.0.1", "--port", str(cls.PORT)],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            env=env,
        )
        for _ in range(30):
            try:
                r = requests.get(f"{cls.BASE_URL}/api/health", timeout=2)
                if r.status_code == 200:
                    return
            except requests.RequestException:
                time.sleep(0.4)
        raise RuntimeError("FastAPI test server failed to start.")

    @classmethod
    def tearDownClass(cls) -> None:
        if cls.proc is not None:
            cls.proc.terminate()
            cls.proc.wait(timeout=10)

    @staticmethod
    def _sample_jpeg_bytes() -> bytes:
        img = Image.new("RGB", (320, 240), color=(30, 70, 130))
        buf = io.BytesIO()
        img.save(buf, format="JPEG")
        return buf.getvalue()

    def test_frontend_and_health_endpoints(self) -> None:
        for path in ("/", "/static/style.css", "/static/config.js", "/static/app.js"):
            r = requests.get(f"{self.BASE_URL}{path}", timeout=5)
            self.assertEqual(r.status_code, 200, f"Failed fetching {path}")

        health = requests.get(f"{self.BASE_URL}/api/health", timeout=5)
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["status"], "ok")

        cfg = requests.get(f"{self.BASE_URL}/api/config", timeout=5)
        self.assertEqual(cfg.status_code, 200)
        self.assertEqual(cfg.json()["app_name"], "Facial Recognition System")

    def test_predict_validation_rejects_invalid_inputs(self) -> None:
        empty = requests.post(
            f"{self.BASE_URL}/api/predict",
            files={"file": ("empty.jpg", b"", "image/jpeg")},
            data={"source_type": "upload"},
            timeout=10,
        )
        self.assertEqual(empty.status_code, 400)

        bad_type = requests.post(
            f"{self.BASE_URL}/api/predict",
            files={"file": ("notes.txt", b"hello", "text/plain")},
            data={"source_type": "upload"},
            timeout=10,
        )
        self.assertEqual(bad_type.status_code, 400)

    def test_gallery_crud_lifecycle(self) -> None:
        jpg = self._sample_jpeg_bytes()
        created = requests.post(
            f"{self.BASE_URL}/api/gallery",
            files={"file": ("unit_gallery.jpg", jpg, "image/jpeg")},
            timeout=10,
        )
        self.assertEqual(created.status_code, 200)
        item = created.json()["image"]
        item_id = item["id"]

        listed = requests.get(f"{self.BASE_URL}/api/gallery?search=unit_gallery", timeout=5)
        self.assertEqual(listed.status_code, 200)
        self.assertTrue(any(entry["id"] == item_id for entry in listed.json()["images"]))

        img_resp = requests.get(f"{self.BASE_URL}{item['image_url']}", timeout=5)
        self.assertEqual(img_resp.status_code, 200)
        self.assertGreater(len(img_resp.content), 100)

        deleted = requests.delete(f"{self.BASE_URL}/api/gallery/{item_id}", timeout=5)
        self.assertEqual(deleted.status_code, 200)
        self.assertTrue(deleted.json()["deleted"])


if __name__ == "__main__":
    unittest.main()
