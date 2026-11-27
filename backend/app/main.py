from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from app.api.endpoints import router

app = FastAPI(title="InVerse Backend")
app.include_router(router, prefix="/api")

# Serve the installable web app (PWA) from the same origin as the API.
# Mounted last so /api/* keeps priority.
WEB_DIR = Path(__file__).resolve().parents[2] / "web"
if WEB_DIR.is_dir():
    app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
