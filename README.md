# InVerse

Installable web app (PWA) that finds a song and shows its lyrics in time, with
Google sign-in and a public reviews page.

- **Listen:** tap the mic, it records ~8 seconds and identifies the song
  ([ShazamIO](https://github.com/shazamio/ShazamIO)), then follows along with timed lyrics.
- **Search:** type a song or artist, pick a result, press play on your music and tap
  Start. Lyrics come from [LRCLIB](https://lrclib.net).
- **Fixing the position** (wrong chorus, wrong version):
  - tap the lyric line you're hearing to sync from there;
  - **◀ Section / Section ▶** jump between verses, choruses and bridges, and **Choruses only**
    makes them visit just the repeated (chorus-like) sections;
  - **Versions** lists other LRCLIB entries for the song (original, remix, live) with their lengths;
    switching keeps your place;
  - if Shazam names a remix/live version ("Heard “Song (Remix)”. Playing the original?"), **Use original**
    switches to the original's lyrics and remembers that choice for next time (**Use heard version** undoes it);
  - ±0.5s and ±5s buttons nudge the timing. Tapping the mic again mid-song re-syncs from the audio.
- **Reviews:** sign in with Google and rate/review InVerse. One review per person
  (posting again edits it). Only first name + last initial + profile picture are stored,
  never the email address.

## Layout
- `backend/`  FastAPI + SQLAlchemy; also serves the web app from `backend/web/`
- `backend/web/`  the PWA: plain HTML/CSS/JS, service worker, manifest, icons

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
- Listen records through the microphone. For music playing on the same phone, it needs to be
  audible through the phone speaker; a PWA cannot capture another app's internal audio stream.
  Direct playback capture would require a native Android app, explicit system capture consent,
  Android 10+, and a source app that permits capture. iOS does not provide equivalent general
  capture of other apps' audio.
- Lyric timing after "Listen" is approximate; tap a line to re-sync.
- The remix hint only appears when the recognized title says so (Remix, Live, Acoustic, "- ... Version"...).
  If Shazam names a different version without saying so, use **Versions** instead.
- LRCLIB has no section labels. Sections are inferred from blank lines and repeated lines, so they
  can be wrong (a chorus with one changed line may split, a song with no repeats has no chorus,
  and a bridge is just "a section"). Remixes with a different structure can't be aligned
  automatically: pick the matching version or tap a line.
- Reviews are not moderated. Comments are shown as plain text (never as HTML) and limited to
  1000 characters, but there is no report/remove tool yet. Remove a review in the database if needed.
