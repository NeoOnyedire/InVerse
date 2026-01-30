from fastapi import FastAPI
from app.api.endpoints import router

app = FastAPI(title="InVerse Backend")
app.include_router(router, prefix="/api")