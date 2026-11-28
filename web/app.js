(() => {
  const RECORD_SECONDS = 8;
  const $ = (id) => document.getElementById(id);
  const el = {
    title: $("title"), artist: $("artist"), lyrics: $("lyrics"), status: $("status"),
    listen: $("listen"), install: $("install"), iosHint: $("iosHint"),
    back: $("nudgeBack"), fwd: $("nudgeFwd"), start: $("start"),
    form: $("searchForm"), q: $("q"), results: $("results"),
  };

  let lines = [];          // [{time: seconds|null, text}]
  let lineEls = [];
  let anchorPos = 0;       // song position (s) at anchorAt
  let anchorAt = 0;        // performance.now() (ms) when anchorPos was true
  let nudge = 0;           // user correction (s)
  let raf = null;
  let current = -1;

  function setStatus(msg, isError = false) {
    el.status.textContent = msg || "";
    el.status.classList.toggle("error", isError);
  }

  // ---- Recording -------------------------------------------------------
  function pickMime() {
    const options = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];
    return options.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";
  }

  async function recordSample(seconds) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const track = stream.getAudioTracks()[0];
    try {
      const mime = pickMime();
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      const chunks = [];
      rec.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
      const done = new Promise((resolve) => (rec.onstop = resolve));
      // A timeslice makes phone browsers hand over data steadily instead of
      // only at stop(), which some mobile browsers do unreliably.
      rec.start(250);
      await new Promise((r) => setTimeout(r, seconds * 1000));
      if (rec.state === "recording") rec.requestData();
      rec.stop();
      await done;
      const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
      if (blob.size < 1000) {
        const mic = !track ? "no mic track" : track.muted ? "mic muted" : `mic ${track.readyState}`;
        throw new Error(
          `The recording came back empty (${blob.size} bytes, ${blob.type || "unknown type"}, ${mic}). ` +
          "Make sure no other app is using the microphone, then try again."
        );
      }
      return blob;
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).split(",")[1]);
      fr.onerror = reject;
      fr.readAsDataURL(blob);
    });
  }

  // ---- API -------------------------------------------------------------
  async function api(path, options) {
    const res = await fetch(path, options);
    let body = null;
    try { body = await res.json(); } catch (_) { /* non-JSON error */ }
    if (!res.ok) throw new Error((body && body.detail) || `Request failed (${res.status})`);
    return body;
  }

  const recognize = (b64) =>
    api("/api/recognize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audio_base64: b64 }),
    });
  const getLyrics = (title, artist) =>
    api(`/api/lyrics?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`);
  const getLyricsById = (id) => api(`/api/lyrics?id=${encodeURIComponent(id)}`);
  const searchTracks = (q) => api(`/api/search?q=${encodeURIComponent(q)}`);

  // ---- Lyrics rendering & sync ----------------------------------------
  function renderLyrics() {
    el.lyrics.replaceChildren();
    lineEls = lines.map((l, i) => {
      const d = document.createElement("div");
      d.className = "line";
      d.textContent = l.text;
      el.lyrics.appendChild(d);
      return d;
    });
    current = -1;
  }

  function position() {
    return anchorPos + (performance.now() - anchorAt) / 1000 + nudge;
  }

  function tick() {
    const synced = lines.length && lines[0].time !== null;
    if (synced) {
      const pos = position();
      let idx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].time <= pos) idx = i; else break;
      }
      if (idx !== current) {
        current = idx;
        lineEls.forEach((d, i) => {
          d.classList.toggle("current", i === idx);
          d.classList.toggle("past", i < idx);
        });
        if (idx >= 0) {
          // Scroll only the lyrics pane (scrollIntoView can scroll the whole page).
          const d = lineEls[idx];
          el.lyrics.scrollTo({
            top: d.offsetTop - el.lyrics.clientHeight / 2 + d.clientHeight / 2,
            behavior: "smooth",
          });
        }
      }
    }
    raf = requestAnimationFrame(tick);
  }

  function startSync(startPos) {
    anchorPos = startPos;
    anchorAt = performance.now();
    nudge = 0;
    const synced = lines.length && lines[0].time !== null;
    el.back.hidden = el.fwd.hidden = !synced;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(tick);
  }

  function stopSync() {
    cancelAnimationFrame(raf);
    raf = null;
    el.back.hidden = el.fwd.hidden = el.start.hidden = true;
  }

  // ---- Search (free, no recognition service needed) -------------------
  function renderResults(items) {
    el.results.replaceChildren();
    items.forEach((it) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "result";
      b.textContent = it.title;
      const small = document.createElement("small");
      small.textContent = [it.artist, it.synced ? "timed lyrics" : "text only"].filter(Boolean).join(" · ");
      b.appendChild(small);
      b.addEventListener("click", () => pickResult(it));
      li.appendChild(b);
      el.results.appendChild(li);
    });
    el.results.hidden = !items.length;
  }

  async function pickResult(item) {
    el.results.hidden = true;
    stopSync();
    el.title.textContent = item.title;
    el.artist.textContent = item.artist || "";
    setStatus("Fetching lyrics…");
    try {
      const lyr = await getLyricsById(item.id);
      lines = lyr.lines || [];
      renderLyrics();
      el.lyrics.scrollTop = 0;
      if (!lines.length) { setStatus("No lyrics found for this song."); return; }
      if (lines[0].time === null) { setStatus("Lyrics aren't timed for this song."); return; }
      el.start.textContent = "▶ Start lyrics";
      el.start.hidden = false;
      setStatus("Press play on your music, then tap Start.");
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  el.form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const q = el.q.value.trim();
    if (!q) return;
    setStatus("Searching…");
    try {
      const { results } = await searchTracks(q);
      renderResults(results);
      setStatus(results.length ? "" : "No songs found.");
    } catch (e) {
      setStatus(e.message, true);
    }
  });

  el.start.addEventListener("click", () => {
    startSync(0);
    el.start.textContent = "↺ Restart";
    setStatus("Use ± if the lyrics drift.");
  });

  // ---- Main flow -------------------------------------------------------
  function parseTimecode(tc) {
    if (!tc) return 0;
    const parts = String(tc).split(":").map(Number);
    if (parts.some(Number.isNaN)) return 0;
    return parts.reduce((acc, p) => acc * 60 + p, 0);
  }

  async function listen() {
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      setStatus("This browser can't record audio.", true);
      return;
    }
    el.listen.disabled = true;
    el.listen.classList.add("busy");
    el.results.hidden = true;
    stopSync();
    try {
      setStatus("Listening…");
      const blob = await recordSample(RECORD_SECONDS);
      setStatus("Recognizing…");
      const song = await recognize(await blobToBase64(blob));
      const startedAt = performance.now();
      el.title.textContent = song.title;
      el.artist.textContent = song.artist;

      setStatus("Fetching lyrics…");
      const lyr = await getLyrics(song.title, song.artist);
      lines = lyr.lines || [];
      renderLyrics();
      if (!lines.length) { setStatus("No lyrics found for this song."); return; }

      // Matched position is where the sample began; add the sample length
      // plus the time spent on network calls since recording stopped.
      const posNow = parseTimecode(song.timecode) + RECORD_SECONDS +
        (performance.now() - startedAt) / 1000;
      startSync(posNow);
      setStatus(lines[0].time === null ? "Lyrics aren't timed for this song." :
        "Use ± if the lyrics drift.");
    } catch (e) {
      setStatus(e.name === "NotAllowedError" ? "Microphone access was blocked." : e.message, true);
    } finally {
      el.listen.disabled = false;
      el.listen.classList.remove("busy");
    }
  }

  el.listen.addEventListener("click", listen);
  el.back.addEventListener("click", () => { nudge -= 0.5; });
  el.fwd.addEventListener("click", () => { nudge += 0.5; });

  // ---- Install ---------------------------------------------------------
  let deferredPrompt = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    el.install.hidden = false;
  });
  el.install.addEventListener("click", async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    el.install.hidden = true;
  });
  window.addEventListener("appinstalled", () => { el.install.hidden = true; });

  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (isIOS && !standalone) el.iosHint.hidden = false;

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
})();
