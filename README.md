# InVerse

Installable web app (PWA) that finds a song and shows its lyrics in time.
Everything it uses is free and needs no API keys.

- **Listen:** tap the mic, it records ~8 seconds and identifies the song
  ([ShazamIO](https://github.com/shazamio/ShazamIO)), then follows along with timed lyrics.
- **Search:** type a song or artist, pick a result, press play on your music and tap
  Start. Lyrics come from [LRCLIB](https://lrclib.net) (free, no key).
- If the lyrics drift, use the -0.5s / +0.5s buttons.

## Layout
- `web/`      the PWA: plain HTML/CSS/JS, service worker, manifest, icons
- `backend/`  FastAPI: `POST /api/recognize`, `GET /api/search`, `GET /api/lyrics`; also serves `web/`
- `frontend/` the original Flutter prototype. Unused; safe to delete.

## Run locally
    cd backend
    python -m venv .venv && source .venv/bin/activate
    pip install -r requirements.txt
    uvicorn app.main:app --port 8000
Open http://localhost:8000. Localhost counts as secure, so the mic works.

## Deploy / install on phones
The mic and "Add to Home Screen" both require **HTTPS**. Host the backend anywhere
that gives you HTTPS (Render, Fly.io, Railway, a VPS behind Caddy), then:
- Android / Chrome: use the in-app Install button or the browser menu.
- iPhone / Safari: Share, then "Add to Home Screen".

## Known limits
- ShazamIO is an unofficial, reverse-engineered client for Shazam's service. It can
  break or be blocked at any time. That's why search exists as a fallback that always works.
- Lyric timing after "Listen" is approximate (it depends on where Shazam says the clip matched).
- LRCLIB doesn't have timed lyrics for every song; some are text-only.
