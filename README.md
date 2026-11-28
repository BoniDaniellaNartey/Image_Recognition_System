# Daniella Boni Recognition System

A no-login FastAPI web app using a deployed Ultralytics YOLO model.

## Tabs
- Dashboard: prediction totals, recent activity and quick access.
- Predict: image upload or webcam capture / continuous recognition.
- History: saved prediction records.
- Analytics: counts and charts for detected/not detected, image uploads and webcam scans.

Prediction history is stored in a local SQLite database (`recognition_history.db`).

## Install on Windows
Open PowerShell in this folder:

```powershell
py -m venv venv
venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

If activation is blocked:
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
venv\Scripts\Activate.ps1
```

## Set your private API key
```powershell
$env:ULTRALYTICS_API_KEY="YOUR_REAL_ULTRALYTICS_KEY"
```
The endpoint is already configured in `app.py`. Do not put your key in the code, browser files, GitHub, or this chat.

## Run
```powershell
uvicorn app:app --reload
```
Open http://127.0.0.1:8000

## Deployment
Use a Python hosting provider that supports FastAPI and persistent storage if you want history to remain after redeployment/restarts.

Build command:
```bash
pip install -r requirements.txt
```
Start command:
```bash
uvicorn app:app --host 0.0.0.0 --port $PORT
```
Set `ULTRALYTICS_API_KEY` in the host's environment variables. Do not commit the key.

Webcam access works on localhost. Deployed webcam access requires HTTPS.
