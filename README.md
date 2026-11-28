# InVerse

Installable web app (PWA) that finds a song and shows its lyrics in time, with
Google sign-in and a public reviews page.

- **Listen:** tap the mic, it records ~8 seconds and identifies the song
  ([ShazamIO](https://github.com/shazamio/ShazamIO)), then follows along with timed lyrics.
- **Search:** type a song or artist, pick a result, press play on your music and tap
  Start. Lyrics come from [LRCLIB](https://lrclib.net).
- **Reviews:** sign in with Google and rate/review InVerse. One review per person
  (posting again edits it). Only first name + last initial + profile picture are stored,
  never the email address.

## Layout
- `backend/`  FastAPI + SQLAlchemy; also serves the web app from `backend/web/`
- `backend/web/`  the PWA: plain HTML/CSS/JS, service worker, manifest, icons
- `frontend/` the original Flutter prototype. Unused; safe to delete.

## Configuration (environment variables)
| Variable | What | Needed for |
|---|---|---|
| `GOOGLE_CLIENT_ID` | OAuth *Web* client id | sign-in / reviews |
| `SESSION_SECRET` | long random string that signs login cookies | sign-in (set it, or everyone is logged out on each restart) |
| `DATABASE_URL` | Postgres connection string | reviews (defaults to a local SQLite file for development) |
| `INSECURE_COOKIES=1` | allow login cookies over plain http | local development only |

Listen and search need none of these. Copy `backend/.env.example` as a reference.
Generate a secret: `python -c "import secrets; print(secrets.token_hex(32))"`

### 1. Google sign-in
1. Google Cloud Console, create a project.
2. APIs & Services, OAuth consent screen: type **External**, fill in app name and support email.
   Then **Publish** the app (move it from "Testing" to "In production"), otherwise only
   test users you list can sign in.
3. Credentials, Create credentials, **OAuth client ID**, type **Web application**.
   Under **Authorized JavaScript origins** add your deployed URL (for example
   `https://your-app.onrender.com`) and, for development, `http://localhost:8000`.
   No redirect URI is needed.
4. Copy the client ID into `GOOGLE_CLIENT_ID`.

### 2. Database
Create a free Postgres database (Supabase, Neon, ...) and put its connection string in
`DATABASE_URL`. Tables are created automatically on first start. If your host can't connect,
try the provider's pooled / IPv4 connection string.

## Run locally
    cd backend
    python -m venv .venv && source .venv/bin/activate
    pip install -r requirements.txt
    export INSECURE_COOKIES=1 GOOGLE_CLIENT_ID=... SESSION_SECRET=anything
    uvicorn app.main:app --port 8000
Open http://localhost:8000. Without `DATABASE_URL` it uses `inverse.db` (SQLite).

## Deploy / install on phones
The mic, Google sign-in and "Add to Home Screen" all require **HTTPS**; any host that
provides it works. The web app lives inside `backend/`, so the host's root directory can be
either the repo root or `backend/`:
- Root = repo root: build `pip install -r backend/requirements.txt`, start `cd backend && uvicorn app.main:app --host 0.0.0.0 --port $PORT`
- Root = `backend/`: build `pip install -r requirements.txt`, start `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
Then set the three environment variables above. On iPhone use Share, then "Add to Home Screen".

## Known limits
- ShazamIO is an unofficial client for Shazam's service and can break or be blocked at
  any time. Search always works as a fallback.
- Lyric timing after "Listen" is approximate; use the -0.5s / +0.5s buttons.
- Reviews are not moderated. Comments are shown as plain text (never as HTML) and limited to
  1000 characters, but there is no report/remove tool yet. Remove a review in the database if needed.
