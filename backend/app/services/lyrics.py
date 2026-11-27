import re
import httpx

LRCLIB = "https://lrclib.net/api"
HEADERS = {"User-Agent": "InVerse/0.1 (https://github.com/)"}
_LRC_LINE = re.compile(r"^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$")


def parse_lrc(lrc: str):
    """Turn '[01:23.45] text' lines into [{'time': 83.45, 'text': 'text'}]."""
    lines = []
    for raw in lrc.splitlines():
        m = _LRC_LINE.match(raw.strip())
        if not m:
            continue
        minutes, seconds, text = m.groups()
        lines.append({"time": int(minutes) * 60 + float(seconds), "text": text})
    return lines


def _to_lines(record: dict):
    if record.get("syncedLyrics"):
        return parse_lrc(record["syncedLyrics"])
    # Unsynced lyrics have no timing, so time is None.
    plain = record.get("plainLyrics") or ""
    return [{"time": None, "text": t} for t in plain.splitlines() if t.strip()]


async def search_tracks(query: str, limit: int = 8):
    async with httpx.AsyncClient(timeout=15, headers=HEADERS) as client:
        resp = await client.get(f"{LRCLIB}/search", params={"q": query})
    resp.raise_for_status()
    results = []
    for r in resp.json():
        if r.get("instrumental"):
            continue
        results.append({
            "id": r["id"],
            "title": r.get("trackName"),
            "artist": r.get("artistName"),
            "album": r.get("albumName"),
            "duration": r.get("duration"),
            "synced": bool(r.get("syncedLyrics")),
        })
    # Prefer tracks with timed lyrics.
    results.sort(key=lambda r: not r["synced"])
    return results[:limit]


async def fetch_timed_lyrics(title: str = "", artist: str = "", track_id: int | None = None):
    async with httpx.AsyncClient(timeout=15, headers=HEADERS) as client:
        if track_id is not None:
            resp = await client.get(f"{LRCLIB}/get/{track_id}")
            if resp.status_code == 404:
                return []
            resp.raise_for_status()
            return _to_lines(resp.json())

        resp = await client.get(f"{LRCLIB}/get", params={"track_name": title, "artist_name": artist})
        if resp.status_code != 404:
            resp.raise_for_status()
            return _to_lines(resp.json())

        # Exact match failed (e.g. "Song (feat. X)"): fall back to a fuzzy search.
        resp = await client.get(f"{LRCLIB}/search", params={"q": f"{artist} {title}".strip()})
        resp.raise_for_status()
        candidates = [r for r in resp.json() if not r.get("instrumental")]
        candidates.sort(key=lambda r: not r.get("syncedLyrics"))
        return _to_lines(candidates[0]) if candidates else []
