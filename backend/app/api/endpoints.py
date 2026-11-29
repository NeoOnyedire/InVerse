from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.services import lyrics, recognition

router = APIRouter()


class AudioPayload(BaseModel):
    audio_base64: str


@router.post("/recognize")
async def recognize(payload: AudioPayload):
    try:
        return await recognition.recognize_song(payload.audio_base64)
    except recognition.NoMatch as e:
        raise HTTPException(404, detail=str(e))
    except ValueError as e:
        raise HTTPException(400, detail=str(e))
    except Exception as e:
        raise HTTPException(502, detail=f"Recognition service failed: {e}")


@router.get("/search")
async def search(q: str):
    if not q.strip():
        return {"results": []}
    try:
        return {"results": await lyrics.search_tracks(q.strip())}
    except Exception as e:
        raise HTTPException(502, detail=f"Search failed: {e}")


@router.get("/lyrics")
async def get_lyrics(title: str = "", artist: str = "", id: int | None = None):
    if id is None and not title:
        raise HTTPException(400, detail="Provide a title or an id")
    try:
        return await lyrics.fetch_timed_lyrics(title, artist, id)
    except Exception as e:
        raise HTTPException(502, detail=f"Lyrics lookup failed: {e}")


@router.get("/original")
async def original(title: str, artist: str = "", album: str = ""):
    try:
        return await lyrics.find_original(title, artist, album)
    except Exception as e:
        raise HTTPException(502, detail=f"Original lookup failed: {e}")
