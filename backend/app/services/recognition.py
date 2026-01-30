import httpx
import os

async def recognize_song(base64_audio: str):
    async with httpx.AsyncClient() as client:
        resp = await client.post(
            "https://api.audd.io/",
            data={
                "api_token": os.getenv("AUDD_TOKEN"),
                "return": "apple_music,spotify",
                "audio": base64_audio  # AudD accepts base64 directly
            }
        )
        data = resp.json()
        if data.get("status") != "success":
            raise ValueError(data.get("error_message", "Recognition failed"))
        return {
            "title": data["result"]["title"],
            "artist": data["result"]["artist"],
            # ...
        }