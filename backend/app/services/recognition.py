import base64
import binascii

from shazamio import Shazam

from app.services import versions


class NoMatch(Exception):
    pass


def _album(track: dict) -> str:
    """Album name from Shazam's SONG section metadata ('' if absent)."""
    for sec in track.get("sections") or []:
        if sec.get("type") == "SONG":
            for m in sec.get("metadata") or []:
                if (m.get("title") or "").lower() == "album":
                    return m.get("text") or ""
    return ""


async def recognize_song(base64_audio: str):
    """Identify a short audio clip (webm/opus, mp4/aac, ogg, wav...) via ShazamIO.

    ShazamIO is an unofficial, key-free client for Shazam's service. It decodes
    the audio itself, so ffmpeg is not required on the server.
    """
    try:
        audio = base64.b64decode(base64_audio, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("Audio was not valid base64")
    if len(audio) < 1000:
        raise ValueError("Audio clip is too short")

    result = await Shazam().recognize(audio)
    track = result.get("track")
    if not track:
        raise NoMatch("No match found")

    matches = result.get("matches") or []
    offset = matches[0].get("offset") if matches else None
    album = _album(track)
    info = versions.analyze_title(track.get("title") or "", track.get("subtitle") or "", album)
    return {
        "title": track.get("title"),
        "artist": track.get("subtitle"),
        "album": album,
        "variant": {"is_variant": info["is_variant"], "kind": info["kind"],
                    "base_title": info["base_title"], "markers": info["markers"]},
        # Seconds into the song where the sample matched (None if unknown).
        "timecode": offset,
    }
