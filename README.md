# Facial Recognition System

An academic & production-ready **Facial Recognition System** web application powered by **FastAPI**, **Ultralytics YOLO**, **SQLite / PostgreSQL**, and an installable **Android WebView APK** wrapper.

---

## Features

- **Dashboard**: Real-time statistics from the database (total predictions, successful recognitions, objects detected, objects not detected, images uploaded, webcam recognitions), quick actions, and recent activity feed.
- **Predict (Image Recognition)**:
  - **Image Upload**: Drag-and-drop or file picker (`JPG`, `JPEG`, `PNG`, `WEBP`), preview, change/remove controls, client-side validation and automatic image optimisation to avoid HTTP 413 payload errors.
  - **Webcam / Camera**: Live camera preview, front/rear camera switch, still image capture with preview before submission, continuous recognition mode, and automatic camera stream cleanup when navigating away.
  - **Results Visualisation**: Bounding-box canvas overlays, confidence scores (when returned by the model), detected class names, and inference timing.
- **History**: Searchable, filterable (result, source, date range), paginated prediction history with detail modal, single-record deletion, and confirmed bulk clear.
- **Gallery**: Dedicated persistent image repository with thumbnails, recognition badges, search/filters, detail inspection, one-click transfer to Predict, and deletion.
- **Analytics**: Interactive Chart.js visualisations driven by real database records (Detected vs Not Detected, Upload vs Webcam, Daily/Weekly/Monthly activity, and Top Detected Classes).
- **About**: Academic overview of the system architecture, recognition pipeline, YOLO model integration, and technology stack.

---

## Project Structure

```text
Image_Recognition_System/
├── app.py                  # FastAPI application and REST API endpoints
├── backend/
│   ├── config.py           # Environment configuration and writable path resolution
│   ├── database.py         # SQLite / PostgreSQL persistence & analytics queries
│   ├── ml_client.py        # Ultralytics YOLO inference API client & response parser
│   └── storage.py          # Image validation (Pillow), safe naming, thumbnail & file storage
├── static/
│   ├── index.html          # Responsive 6-page single-page dashboard UI
│   ├── style.css           # Navy / white / royal-blue professional theme
│   ├── config.js           # Optional external API base URL configuration
│   └── app.js              # Frontend state, camera, compression, charts, and modals
├── tests/
│   └── test_api.py         # Automated backend & static asset verification suite
├── android/                # Android WebView wrapper project (loads deployed web app)
├── .github/workflows/      # Automated Android APK build workflow
├── .env.example            # Template environment variables (no secrets)
├── render.yaml             # Render deployment blueprint for persistent Python backend
└── requirements.txt        # Python dependencies
```

---

## Local Setup (Windows / macOS / Linux)

1. **Clone the repository**
   ```bash
   git clone https://github.com/BoniDaniellaNartey/Image_Recognition_System.git
   cd Image_Recognition_System
   ```

2. **Create and activate a virtual environment**
   ```powershell
   python -m venv venv
   venv\Scripts\Activate.ps1
   ```

3. **Install dependencies**
   ```bash
   pip install -r requirements.txt
   ```

4. **Configure environment variables**
   Copy `.env.example` to `.env` and add your private Ultralytics API key:
   ```env
   ULTRALYTICS_ENDPOINT=https://predict-6b098f2a019e5dccba7136a2-dproatj77a-no.a.run.app/predict
   ULTRALYTICS_API_KEY=your_ultralytics_api_key_here
   ULTRALYTICS_CONF=0.25
   TARGET_OBJECT=Daniella Boni
   MAX_UPLOAD_MB=10
   CORS_ORIGINS=*
   DATABASE_URL=
   ```
   > Never commit `.env` or your API key to GitHub.

5. **Run the application**
   ```bash
   uvicorn app:app --reload
   ```
   Open `http://127.0.0.1:8000` in your browser.

6. **Run automated tests**
   ```bash
   python -m unittest tests/test_api.py -v
   ```

---

## Deployment Guide

### Persistent Database & Image Storage
- Locally, the application uses SQLite (`data/recognition_history.db`) and disk storage (`storage/images/`).
- For serverless or cloud production (such as Vercel + managed PostgreSQL, or Render/Railway), set `DATABASE_URL` to a PostgreSQL connection string (e.g., Neon, Supabase, or Render Postgres). The backend stores structured records and compact web-ready image copies in PostgreSQL so prediction history and gallery images persist across restarts.

### Environment Variables in Production
Set these in your hosting dashboard (Vercel / Render / Railway):
- `ULTRALYTICS_ENDPOINT`
- `ULTRALYTICS_API_KEY` (secret)
- `ULTRALYTICS_CONF` (default `0.25`)
- `TARGET_OBJECT` (`Daniella Boni`)
- `MAX_UPLOAD_MB` (`10`)
- `CORS_ORIGINS` (your frontend origin or `*`)
- `DATABASE_URL` (PostgreSQL URL for persistent production storage)

### Connecting Separate Frontend (Vercel) + Backend (Render)
If hosting the FastAPI backend separately on Render (using `render.yaml`) and serving `static/` on Vercel, set `apiBaseUrl` in `static/config.js` to your Render HTTPS URL and set `CORS_ORIGINS` on Render to `https://image-recognition-system-rho.vercel.app`.

---

## Android WebView APK

The `android/` directory contains a native Android WebView application configured to load the deployed web application at `https://image-recognition-system-rho.vercel.app/` with JavaScript, DOM storage, file chooser support, camera permissions, back-button navigation, loading progress indicator, and offline error recovery.

See `.github/workflows/android-apk.yml` for automated APK generation via GitHub Actions.
