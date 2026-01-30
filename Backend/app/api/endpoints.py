from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
import httpx
from app.services import recognition, lyrics, analysis
from dotenv import load_dotenv
load_dotenv()

router = APIRouter()

class AudioPayload(BaseModel):
    audio_base64: str

@router.post("/recognize")
async def recognize(payload: AudioPayload):
    try:
        result = await recognition.recognize_song(payload.audio_base64)
        return result
    except Exception as e:
        raise HTTPException(500, detail=str(e))

@router.get("/lyrics")
async def get_lyrics(title: str, artist: str):
    timed_lyrics = await lyrics.fetch_timed_lyrics(title, artist)
    return {"lines": timed_lyrics}

@router.post("/analyze")
async def analyze_line(line: str):
    explanation = await analysis.generate_analysis(line)
    return {"analysis": explanation}