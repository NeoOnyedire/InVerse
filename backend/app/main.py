import logging
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import SQLAlchemyError
from starlette.middleware.sessions import SessionMiddleware

from app.api.accounts import router as accounts_router
from app.api.endpoints import router
from app.db import Base, engine, ensure_columns

log = logging.getLogger("inverse")


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        Base.metadata.create_all(engine)
        ensure_columns()
    except SQLAlchemyError as e:
        # Songs and lyrics don't need the database, so keep serving them.
        log.error("Database unavailable at startup; reviews/sign-in will fail: %s", e)
    yield


app = FastAPI(title="InVerse Backend", lifespan=lifespan)

secret = os.getenv("SESSION_SECRET")
if not secret:
    log.warning("SESSION_SECRET is not set: using a random one, so everyone is signed out on every restart.")
    secret = secrets.token_hex(32)

# Signed cookie session. HttpOnly + SameSite=Lax (so other sites can't make
# the browser send it on cross-site POSTs). Set INSECURE_COOKIES=1 only for plain-http dev.
app.add_middleware(
    SessionMiddleware,
    secret_key=secret,
    session_cookie="inverse_session",
    same_site="lax",
    https_only=os.getenv("INSECURE_COOKIES") != "1",
    max_age=60 * 60 * 24 * 30,
)


@app.exception_handler(SQLAlchemyError)
async def db_error(_: Request, exc: SQLAlchemyError):
    log.error("Database error: %s", exc)
    return JSONResponse(status_code=503, content={"detail": "Database unavailable, try again shortly"})


@app.middleware("http")
async def no_stale_files(request: Request, call_next):
    """Phones kept running old JS from the HTTP cache. Make the browser revalidate site files."""
    resp = await call_next(request)
    if not request.url.path.startswith("/api"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


app.include_router(router, prefix="/api")
app.include_router(accounts_router, prefix="/api")

# Serve the installable web app (PWA) from the same origin as the API.
# web/ lives inside backend/ so deploying just backend/ (or the whole repo) both work.
# Mounted last so /api/* keeps priority.
_here = Path(__file__).resolve()
WEB_DIR = next(
    (d for d in (_here.parents[1] / "web", _here.parents[2] / "web") if (d / "index.html").is_file()),
    None,
)
if WEB_DIR:
    @app.get("/privacy", include_in_schema=False)
    @app.get("/privacy/", include_in_schema=False)
    def privacy_policy():
        # Public privacy policy page (required for Google sign-in verification).
        return FileResponse(WEB_DIR / "privacy.html", media_type="text/html")

    app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
else:
    log.error("web/ folder not found next to app/: the site itself can't be served.")

    @app.get("/", include_in_schema=False)
    def missing_web():
        return PlainTextResponse(
            "InVerse API is running, but the web app files (the web/ folder) were not found.\n"
            "Deploy the whole project, including backend/web/.",
            status_code=500,
        )
