import base64
import binascii

from shazamio import Shazam


class NoMatch(Exception):
    pass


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
    return {
        "title": track.get("title"),
        "artist": track.get("subtitle"),
        # Seconds into the song where the sample matched (None if unknown).
        "timecode": offset,
    }
