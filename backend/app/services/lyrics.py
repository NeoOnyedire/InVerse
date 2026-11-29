import re
import httpx

from app.services import versions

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
            "variant": versions.analyze_title(r.get("trackName") or "", r.get("artistName") or "",
                                              r.get("albumName") or "")["is_variant"],
        })
    # Prefer tracks with timed lyrics.
    results.sort(key=lambda r: not r["synced"])
    return results[:limit]


def _norm(text: str) -> str:
    return re.sub(r"[^\w ]+", "", (text or "").lower()).strip()


def _meta(r: dict) -> dict:
    return {
        "id": r.get("id"),
        "title": r.get("trackName"),
        "artist": r.get("artistName"),
        "album": r.get("albumName"),
        "duration": r.get("duration"),
    }


def _result(record: dict) -> dict:
    return {"lines": _to_lines(record), "meta": _meta(record)}


async def fetch_timed_lyrics(title: str = "", artist: str = "", track_id: int | None = None):
    """Returns {"lines": [...], "meta": {id, title, artist, album, duration} | None}.
    meta says WHICH version of the song the lyrics are for, so the app can offer others."""
    empty = {"lines": [], "meta": None}
    async with httpx.AsyncClient(timeout=15, headers=HEADERS) as client:
        if track_id is not None:
            resp = await client.get(f"{LRCLIB}/get/{track_id}")
            if resp.status_code == 404:
                return empty
            resp.raise_for_status()
            return _result(resp.json())

        resp = await client.get(f"{LRCLIB}/get", params={"track_name": title, "artist_name": artist})
        if resp.status_code != 404:
            resp.raise_for_status()
            return _result(resp.json())

        # Exact match failed (e.g. "Song (feat. X)" or a remix): fuzzy search. Prefer timed
        # lyrics, then an identical title, so we don't pick a remix when the original exists.
        resp = await client.get(f"{LRCLIB}/search", params={"q": f"{artist} {title}".strip()})
        resp.raise_for_status()
        candidates = [r for r in resp.json() if not r.get("instrumental")]
        want_variant = versions.analyze_title(title, artist)["is_variant"]
        def _rank(r):
            v = versions.analyze_title(r.get("trackName") or "", r.get("artistName") or "",
                                       r.get("albumName") or "")["is_variant"]
            return (not r.get("syncedLyrics"), _norm(r.get("trackName")) != _norm(title), v != want_variant)
        candidates.sort(key=_rank)
        return _result(candidates[0]) if candidates else empty


async def find_original(title: str, artist: str = "", album: str = ""):
    """Look for the plain/original recording of a song whose title says remix/live/etc.
    Returns {"found", "original", "info", "tried"}; original has id/title/artist/album/duration/synced/match."""
    info = versions.analyze_title(title, artist, album)
    primary = (versions.split_artists(artist) or [""])[0]
    queries = []
    for base in info["base_candidates"]:
        queries += [f"{primary} {base}".strip(), base]
    queries = list(dict.fromkeys(q for q in queries if q))
    pool: dict = {}
    async with httpx.AsyncClient(timeout=15, headers=HEADERS) as client:
        for q in queries:
            resp = await client.get(f"{LRCLIB}/search", params={"q": q})
            resp.raise_for_status()
            for r in resp.json():
                pool.setdefault(r["id"], {
                    "id": r["id"], "title": r.get("trackName"), "artist": r.get("artistName"),
                    "album": r.get("albumName"), "duration": r.get("duration"),
                    "synced": bool(r.get("syncedLyrics")), "instrumental": bool(r.get("instrumental")),
                })
    ranked = versions.rank_originals(list(pool.values()), info, artist)
    best = ranked[0] if ranked else None
    return {"found": best is not None, "original": best, "info": info, "tried": queries,
            "others": ranked[1:4]}
