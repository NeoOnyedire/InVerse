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
  // We always send a plain 16 kHz mono WAV: browser container formats (WebM on
  // Chrome, MP4 on Safari) are what broke recognition before.
  // Method 1 captures raw samples with the Web Audio API. If no audio arrives
  // (some phones keep audio paused), method 2 records with MediaRecorder and
  // decodes it in the browser. No step is allowed to wait forever.
  const WAV_RATE = 16000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const withTimeout = (p, ms) => Promise.race([p, sleep(ms).then(() => "timeout")]);

  function encodeWav(chunks, total, inRate) {
    const all = new Float32Array(total);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    const ratio = inRate / WAV_RATE;
    const n = Math.floor(total / ratio);
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    let peak = 0;
    for (let i = 0; i < n; i++) {
      // Average the input samples that fall into each output sample (cheap anti-aliasing).
      const start = Math.floor(i * ratio);
      const end = Math.min(total, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j++) sum += all[j];
      const v = sum / (end - start);
      peak = Math.max(peak, Math.abs(v));
      dv.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, v)) * 0x7fff), true);
    }
    const w = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
    w(0, "RIFF"); dv.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, WAV_RATE, true); dv.setUint32(28, WAV_RATE * 2, true);
    dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, "data"); dv.setUint32(40, n * 2, true);
    return { blob: new Blob([buf], { type: "audio/wav" }), peak };
  }

  // Method 1: raw samples. Returns null if no audio flows within 1.5 s.
  async function recordPcm(ctx, stream, seconds) {
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    let total = 0;
    proc.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(d));
      total += d.length;
    };
    // The processor's own output is silent, so this can't feed the mic back to the speaker.
    src.connect(proc);
    proc.connect(ctx.destination);
    const cleanup = () => { try { src.disconnect(); proc.disconnect(); } catch (_) {} proc.onaudioprocess = null; };
    await sleep(1500);
    if (total === 0) { cleanup(); return null; }
    await sleep(seconds * 1000 - 1500);
    cleanup();
    return { chunks, total, rate: ctx.sampleRate };
  }

  // Method 2: MediaRecorder, decoded to raw samples by the browser itself.
  async function recordWithMediaRecorder(stream, seconds) {
    if (!window.MediaRecorder) throw new Error("This browser can't record audio.");
    const options = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];
    const mime = options.find((m) => MediaRecorder.isTypeSupported(m)) || "";
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const parts = [];
    rec.ondataavailable = (e) => e.data && e.data.size && parts.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = r));
    rec.start();
    await sleep(seconds * 1000);
    rec.stop();
    await withTimeout(stopped, 3000);
    const blob = new Blob(parts, { type: rec.mimeType || mime });
    if (blob.size < 1000) {
      throw new Error(`The recording came back empty (${blob.size} bytes, ${blob.type || "unknown type"}).`);
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    const ac = new AC();
    try {
      const bytes = await blob.arrayBuffer();
      // Callback form: older Safari has no promise version.
      const decoded = await withTimeout(
        new Promise((res, rej) => ac.decodeAudioData(bytes, res, rej)), 10000);
      if (decoded === "timeout") throw new Error("Decoding the recording took too long.");
      const mono = new Float32Array(decoded.length);
      for (let c = 0; c < decoded.numberOfChannels; c++) {
        const d = decoded.getChannelData(c);
        for (let i = 0; i < d.length; i++) mono[i] += d[i] / decoded.numberOfChannels;
      }
      return { chunks: [mono], total: mono.length, rate: decoded.sampleRate };
    } catch (e) {
      throw new Error(`Couldn't read the recording (${blob.size} bytes, ${blob.type || "unknown type"}): ${e && e.message ? e.message : "decode failed"}`);
    } finally {
      ac.close();
    }
  }

  async function recordSample(seconds) {
    // Create and resume the AudioContext synchronously inside the tap: iOS only allows it then.
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    try { ctx.resume(); } catch (_) { /* resumed again below */ }

    const gum = navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    let stream;
    try {
      stream = await withTimeout(gum, 30000);
    } catch (e) {
      ctx.close();
      throw e;
    }
    if (stream === "timeout") {
      gum.then((s) => s.getTracks().forEach((t) => t.stop()), () => {});
      ctx.close();
      throw new Error("The microphone permission prompt didn't respond. Check your browser's site settings for the microphone.");
    }

    try {
      if (ctx.state !== "running") await withTimeout(ctx.resume(), 1500); // never wait forever on this
      let via = "web-audio";
      let rec = await recordPcm(ctx, stream, seconds);
      if (!rec) {
        via = "media-recorder";
        rec = await recordWithMediaRecorder(stream, seconds);
      }
      const got = rec.total / rec.rate;
      const diag = `${got.toFixed(1)}s of ${seconds}s, via ${via}, audio ${ctx.state}`;
      if (got < seconds * 0.5) {
        throw new Error(`The recording came back short (${diag}). Check that no other app is using the microphone, then try again.`);
      }
      const { blob, peak } = encodeWav(rec.chunks, rec.total, rec.rate);
      if (peak < 0.0005) {
        throw new Error(`The microphone captured only silence (${diag}). Check that it isn't muted or blocked for this site.`);
      }
      return blob;
    } finally {
      stream.getTracks().forEach((t) => t.stop());
      ctx.close();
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
    if (!navigator.mediaDevices || !(window.AudioContext || window.webkitAudioContext)) {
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
