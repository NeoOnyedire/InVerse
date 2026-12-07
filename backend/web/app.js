(() => {
  const RECORD_SECONDS = 8;
  const $ = (id) => document.getElementById(id);
  const el = {
    title: $("title"), artist: $("artist"), lyrics: $("lyrics"), status: $("status"),
    listen: $("listen"), install: $("install"), iosHint: $("iosHint"),
    back: $("nudgeBack"), fwd: $("nudgeFwd"), start: $("start"),
    back5: $("nudgeBack5"), fwd5: $("nudgeFwd5"), jumpbar: $("jumpbar"),
    prevSec: $("prevSec"), nextSec: $("nextSec"), chorusOnly: $("chorusOnly"),
    versionsBtn: $("versionsBtn"), versions: $("versions"),
    vhint: $("versionHint"), vhintText: $("versionHintText"), vhintBtn: $("versionHintBtn"),
    form: $("searchForm"), q: $("q"), results: $("results"),
  };

  let lines = [];          // [{time: seconds|null, text}]
  let lineEls = [];
  let anchorPos = 0;       // song position (s) at anchorAt
  let anchorAt = 0;        // performance.now() (ms) when anchorPos was true
  let nudge = 0;           // user correction (s)
  let raf = null;
  let current = -1;
  let currentSong = null;  // {id, title, artist, duration} of the lyrics version shown
  let sections = [];       // line indexes where a verse/chorus/bridge starts
  let repeated = [];       // per line: does this line's text occur 2+ times in the song?
  let chorusMode = false;  // jump buttons only visit repeated (chorus-like) sections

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
  async function recordWithMediaRecorder(stream, seconds, plain = false) {
    if (!window.MediaRecorder) throw new Error("This browser can't record audio.");
    // Safari (iPhone) can *record* WebM but then often returns an empty file, and can't always decode it.
    // Its native AAC/MP4 is the reliable choice there; Chrome/Firefox keep WebM/Ogg first.
    const isSafari = /^((?!chrome|android|crios|fxios).)*(safari|iphone|ipad)/i.test(navigator.userAgent);
    const options = isSafari
      ? ["audio/mp4", "audio/aac", "audio/webm;codecs=opus", "audio/webm"]
      : ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
    const mime = plain ? "" : (options.find((m) => MediaRecorder.isTypeSupported(m)) || "");
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const parts = [];
    rec.ondataavailable = (e) => e.data && e.data.size && parts.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = r));
    const track = stream.getAudioTracks()[0];
    let endedAt = null;
    const t0 = Date.now();
    if (track) track.onended = () => { endedAt = ((Date.now() - t0) / 1000).toFixed(1); };
    if (plain) rec.start(); else rec.start(1000); // timeslice: Safari may otherwise hand back nothing at stop()
    await sleep(seconds * 1000);
    try { rec.requestData(); } catch (_) { /* not supported */ }
    rec.stop();
    await withTimeout(stopped, 3000);
    const blob = new Blob(parts, { type: rec.mimeType || mime });
    if (blob.size < 1000) {
      const t = stream.getAudioTracks()[0];
      const ts = t ? `mic ${t.readyState}${t.muted ? ", muted by the system" : ""}${endedAt !== null ? ", ended after " + endedAt + "s" : ""}` : "no mic track";
      throw new Error(`The recording came back empty (${blob.size} bytes, ${blob.type || "unknown type"}, ${ts}). Close other apps that use the microphone, then try again.`);
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    // Offline context: decodes without opening a live audio session (which can disturb the mic on iOS).
    const ac = OAC ? new OAC(1, 1, 44100) : new AC();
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
      try { if (ac.close) ac.close(); } catch (_) { /* offline contexts can't be closed */ }
    }
  }

  // Running from the iPhone Home Screen (standalone). There iOS is strict about audio sessions:
  // building a Web Audio graph next to the mic ends the mic stream, so we only use MediaRecorder.
  const isStandalone = () =>
    navigator.standalone === true || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);

  // Release the mic the moment the app is backgrounded or closed. A stream left open can leave iOS
  // refusing the mic to the Home Screen app next time (it then needs a phone restart).
  const liveStreams = new Set();
  const releaseMic = () => { liveStreams.forEach((st) => st.getTracks().forEach((t) => t.stop())); liveStreams.clear(); };
  window.addEventListener("pagehide", releaseMic);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") releaseMic(); });

  async function recordSample(seconds) {
    const AC = window.AudioContext || window.webkitAudioContext;
    const standalone = isStandalone();
    // Create and resume the AudioContext synchronously inside the tap: iOS only allows it then.
    let ctx = null;
    if (!standalone) {
      ctx = new AC();
      try { ctx.resume(); } catch (_) { /* resumed again below */ }
    }
    const closeCtx = () => { try { if (ctx) ctx.close(); } catch (_) { /* already closed */ } };

    // Music playing on this phone: iOS pauses other apps' audio when a page starts recording. The
    // Audio Session API (Safari 16.4+) is the only web-side lever. "play-and-record" is the type meant
    // for the mic. Experiment: open the site with ?audio=ambient to switch to the mixing type once the
    // mic is live, and see whether the music keeps playing and the song is still recognised.
    const audioMode = new URLSearchParams(location.search).get("audio");
    try { if (navigator.audioSession) navigator.audioSession.type = "play-and-record"; } catch (_) { /* unsupported */ }
    const getMic = async () => {
      const st = await navigator.mediaDevices.getUserMedia({
        audio: standalone ? true : { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      liveStreams.add(st);
      return st;
    };
    const gum = getMic();
    let stream;
    try {
      stream = await withTimeout(gum, 30000);
    } catch (e) {
      closeCtx();
      throw e;
    }
    if (stream === "timeout") {
      gum.then((s) => s.getTracks().forEach((t) => t.stop()), () => {});
      closeCtx();
      throw new Error("The microphone permission prompt didn't respond. Check your browser's site settings for the microphone.");
    }
    // iOS can end the mic stream right after the permission prompt (the page is briefly paused,
    // and in a Home Screen app the stream can drop a moment later). Permission is granted by then,
    // so ask again for a fresh stream (no prompt) and only continue once it has stayed live.
    const stable = async (st, ms) => {
      const t = st.getAudioTracks()[0];
      if (!t) return false;
      await sleep(ms);
      return t.readyState === "live" && document.visibilityState === "visible";
    };
    for (let i = 0; i < 4; i++) {
      if (await stable(stream, 700 + i * 300)) break;
      stream.getTracks().forEach((x) => x.stop());
      try { stream = await withTimeout(getMic(), 10000); } catch (e) { closeCtx(); throw e; }
      if (stream === "timeout") { closeCtx(); throw new Error("The microphone didn't start. Close and reopen the app, then try again."); }
    }

    if (audioMode === "ambient") {
      try { if (navigator.audioSession) navigator.audioSession.type = "ambient"; } catch (_) { /* unsupported */ }
    }

    try {
      let via = "web-audio";
      let rec = null;
      if (ctx) {
        if (ctx.state !== "running") await withTimeout(ctx.resume(), 1500); // never wait forever on this
        if (ctx.state !== "running") {
          // iOS can leave the context suspended/interrupted when the mic switches on. While the
          // mic is live, a fresh context is allowed to start, so replace it.
          closeCtx();
          ctx = new AC();
          await withTimeout(ctx.resume(), 1500);
        }
        rec = await recordPcm(ctx, stream, seconds);
      }
      if (!rec) {
        via = standalone ? "media-recorder (home screen)" : "media-recorder";
        for (let attempt = 0; ; attempt++) {
          try {
            rec = await recordWithMediaRecorder(stream, seconds, attempt > 0);
            break;
          } catch (e) {
            // The mic was cut right away (iOS): get a fresh stream and try again, up to 2 more times.
            if (attempt >= 2 || !/came back empty/.test(e.message)) throw e;
            stream.getTracks().forEach((x) => x.stop());
            await sleep(500);
            stream = await withTimeout(getMic(), 10000);
            if (stream === "timeout") throw e;
            await sleep(700);
          }
        }
      }
      const got = rec.total / rec.rate;
      const diag = `${got.toFixed(1)}s of ${seconds}s, via ${via}${ctx ? ", audio " + ctx.state : ""}`;
      if (got < seconds * 0.5) {
        throw new Error(`The recording came back short (${diag}). Check that no other app is using the microphone, then try again.`);
      }
      const { blob, peak } = encodeWav(rec.chunks, rec.total, rec.rate);
      if (peak < 0.0005) {
        throw new Error(`The microphone captured only silence (${diag}). Check that it isn't muted or blocked for this site.`);
      }
      return blob;
    } finally {
      releaseMic();
      stream.getTracks().forEach((t) => t.stop());
      closeCtx();
      try { if (navigator.audioSession) navigator.audioSession.type = "auto"; } catch (_) { /* unsupported */ }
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
      if (l.time !== null) {
        // Tap the line you are hearing to sync from there.
        d.setAttribute("role", "button");
        d.tabIndex = 0;
        d.addEventListener("click", () => jumpToLine(i));
        d.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); jumpToLine(i); }
        });
      }
      el.lyrics.appendChild(d);
      return d;
    });
    current = -1;
    ({ starts: sections, repeated } = computeSections(lines));
  }

  // ---- Sections (verse / chorus / bridge) ------------------------------
  // LRCLIB has no section labels, so we infer them: a blank line starts a new section,
  // and so does a change between "lines that repeat elsewhere in the song" (chorus-like)
  // and "lines that don't" (verse-like).
  const normLine = (t) => t.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();

  function computeSections(ls) {
    const counts = new Map();
    ls.forEach((l) => { const k = normLine(l.text); if (k) counts.set(k, (counts.get(k) || 0) + 1); });
    // Needs 3+ DIFFERENT words, so filler like "yeah yeah" or "oh oh oh" doesn't count as a chorus
    const rep = ls.map((l) => {
      const k = normLine(l.text);
      return !!k && counts.get(k) >= 2 && new Set(k.split(" ")).size >= 3;
    });
    // A lone repeated line (an echo inside a verse) isn't a chorus: need 2+ in a row.
    for (let i = 0; i < rep.length; ) {
      if (!rep[i]) { i++; continue; }
      let j = i;
      while (j < rep.length && rep[j]) j++;
      if (j - i < 2) rep[i] = false;
      i = j;
    }
    const starts = [];
    let prevBlank = true;
    let prevRep = null;
    ls.forEach((l, i) => {
      if (!normLine(l.text)) { prevBlank = true; return; }
      if (prevBlank || (prevRep !== null && rep[i] !== prevRep)) starts.push(i);
      prevBlank = false;
      prevRep = rep[i];
    });
    // Merge slivers: a "section" of a single line is noise, so fold it into the previous one.
    const kept = [];
    starts.forEach((st, k) => {
      const end = k + 1 < starts.length ? starts[k + 1] : ls.length;
      const size = ls.slice(st, end).filter((l) => normLine(l.text)).length;
      if (kept.length === 0 || size >= 2) kept.push(st);
    });
    return { starts: kept, repeated: rep };
  }

  function position() {
    return anchorPos + (performance.now() - anchorAt) / 1000 + nudge;
  }

  function lineIndexAt(pos) {
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].time !== null && lines[i].time <= pos) idx = i; else if (lines[i].time > pos) break;
    }
    return idx;
  }

  function tick() {
    const synced = lines.length && lines[0].time !== null;
    if (synced) {
      const idx = lineIndexAt(position());
      if (idx !== current) {
        current = idx;
        lineEls.forEach((d, i) => {
          d.classList.toggle("current", i === idx);
          d.classList.toggle("past", i < idx);
          d.classList.toggle("next", i === idx + 1);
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
    current = -2; // force the highlight to redraw even if the same line is current
    const synced = lines.length && lines[0].time !== null;
    el.back.hidden = el.fwd.hidden = el.back5.hidden = el.fwd5.hidden = !synced;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(tick);
  }

  function jumpToLine(i) {
    if (lines[i].time === null) return;
    startSync(lines[i].time);
    el.start.textContent = "↺ Restart";
    setStatus("Synced to the line you tapped.");
  }

  function jumpSection(dir) {
    const all = chorusMode ? sections.filter((i) => repeated[i]) : sections;
    if (!all.length) {
      setStatus(chorusMode ? "No repeated chorus found in these lyrics." : "No sections found in these lyrics.");
      return;
    }
    const idx = raf === null ? -1 : lineIndexAt(position());
    let target;
    if (dir > 0) {
      target = all.find((i) => i > idx);
    } else if (idx < 0) {
      target = all[0];
    } else {
      // Like a music player: first press goes to the start of this section, again for the one before.
      const here = all.filter((i) => i <= idx).pop();
      if (here !== undefined && lines[idx].time - lines[here].time > 3) {
        target = here;
      } else {
        const before = all.filter((i) => i < (here === undefined ? 0 : here));
        target = before.length ? before[before.length - 1] : (here === undefined ? all[0] : here);
      }
    }
    if (target === undefined) { setStatus(chorusMode ? "That's the last chorus." : "That's the last section."); return; }
    startSync(lines[target].time);
    el.start.textContent = "↺ Restart";
    const what = chorusMode ? "chorus" : "section";
    setStatus(`Jumped to the ${dir > 0 ? "next" : "previous"} ${what}. Tap a line to fine-tune.`);
  }

  function updateControls() {
    const have = lines.length > 0;
    const timed = have && lines[0].time !== null;
    el.jumpbar.hidden = !have;
    el.prevSec.hidden = el.nextSec.hidden = el.chorusOnly.hidden = !timed;
    el.versionsBtn.hidden = !currentSong;
  }

  // ---- Versions (original / remix / live...) ---------------------------
  const fmtDuration = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "");

  async function toggleVersions() {
    if (!el.versions.hidden) { el.versions.hidden = true; return; }
    if (!currentSong) return;
    el.results.hidden = true;
    setStatus("Finding other versions…");
    try {
      const q = `${currentSong.artist || ""} ${currentSong.title || ""}`.trim();
      const { results } = await searchTracks(q);
      el.versions.replaceChildren();
      // timed first, then plain originals before remixes / live / acoustic...
      results.sort((a, b) => (Number(b.synced) - Number(a.synced)) ||
        (Number(!!a.variant) - Number(!!b.variant)));
      results.forEach((it) => {
        const li = document.createElement("li");
        const b = document.createElement("button");
        b.type = "button";
        b.className = "result";
        const isCurrent = it.id === currentSong.id;
        b.textContent = (isCurrent ? "✓ " : "") + it.title;
        const small = document.createElement("small");
        small.textContent = [it.artist, it.album, fmtDuration(it.duration), it.synced ? "timed" : "text only"]
          .filter(Boolean).join(" · ");
        b.appendChild(small);
        b.addEventListener("click", () => switchVersion(it));
        li.appendChild(b);
        el.versions.appendChild(li);
      });
      el.versions.hidden = !results.length;
      setStatus(results.length
        ? "Pick the version you're hearing. Lengths help: a remix is usually longer or shorter."
        : "No other versions found.");
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  // ---- "Heard a remix, but you're playing the original" ----------------------
  // Remixes often reuse the original's audio, so Shazam may name the remix. The SERVER spots version
  // words (remix, live, acoustic... in the title or album) and finds the original; we offer it in one tap.
  const PREF_KEY = "inverse.preferOriginal";
  let recognized = null; // {song, meta, getPos} for the last Listen

  const prefersOriginal = () => { try { return localStorage.getItem(PREF_KEY) === "1"; } catch (_) { return false; } };
  const setPrefersOriginal = (on) => {
    try { if (on) localStorage.setItem(PREF_KEY, "1"); else localStorage.removeItem(PREF_KEY); } catch (_) { /* storage blocked */ }
  };
  const isVariant = (song) => !!(song && song.variant && song.variant.is_variant);

  function paintVersionHint(showingOriginal) {
    const r = recognized;
    if (!r || !isVariant(r.song)) { el.vhint.hidden = true; return; }
    const kind = r.song.variant.kind || "different version";
    el.vhint.hidden = false;
    el.vhintText.textContent = showingOriginal
      ? `Heard “${r.song.title}” (${kind}). Showing the original.`
      : `Heard “${r.song.title}” (${kind}). Playing the original?`;
    el.vhintBtn.textContent = showingOriginal ? "Use heard version" : "Use original";
    el.vhintBtn.dataset.mode = showingOriginal ? "revert" : "original";
  }

  async function showVersionHint(song, meta, getPos) {
    recognized = { song, meta, getPos };
    paintVersionHint(false);
    // Auto-switch only when the person chose that before AND the match is certain (not a guess).
    if (isVariant(song) && prefersOriginal()) await applyOriginal(true, getPos);
  }

  async function applyOriginal(auto, getPos) {
    setStatus("Looking for the original…");
    try {
      const s = recognized.song;
      const q = new URLSearchParams({ title: s.title || "", artist: s.artist || "", album: s.album || "" });
      const res = await api(`/api/original?${q}`);
      if (!res.found) { setStatus("Couldn't find the original. Try Versions to pick one.", true); return; }
      if (auto && res.original.match !== "exact") { setStatus("Not sure which is the original. Tap “Use original” to confirm."); return; }
      const pos = getPos || (raf === null ? recognized.getPos : undefined);
      await switchVersion(res.original, pos);
      if (!auto) setPrefersOriginal(true);
      paintVersionHint(true);
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  async function revertToRecognized() {
    const r = recognized;
    setPrefersOriginal(false);
    if (r.meta && r.meta.id != null) {
      await switchVersion(r.meta);
    } else {
      lines = [];
      currentSong = { id: null, title: r.song.title, artist: r.song.artist, duration: null };
      el.title.textContent = r.song.title;
      el.artist.textContent = r.song.artist;
      renderLyrics();
      stopSync();
      updateControls();
      setStatus("No lyrics found for this song.");
    }
    paintVersionHint(false);
  }

  el.vhintBtn.addEventListener("click", () => {
    if (el.vhintBtn.dataset.mode === "revert") revertToRecognized(); else applyOriginal(false);
  });

  async function switchVersion(item, getPos) {
    el.versions.hidden = true;
    const wasRunning = raf !== null && lines.length > 0 && lines[0].time !== null;
    // keep your place in the song (getPos: a known position when no clock is running yet)
    const pos = getPos ? getPos() : (wasRunning ? position() : null);
    setStatus("Switching version…");
    try {
      const lyr = await getLyricsById(item.id);
      lines = lyr.lines || [];
      currentSong = lyr.meta || item;
      el.title.textContent = currentSong.title || item.title;
      el.artist.textContent = currentSong.artist || item.artist || "";
      renderLyrics();
      updateControls();
      if (!lines.length) { stopSync(); setStatus("No lyrics for that version."); return; }
      if (pos !== null && lines[0].time !== null) {
        startSync(pos);
        setStatus("Switched version. Tap a line to re-sync if it's off.");
      } else if (lines[0].time !== null) {
        el.start.hidden = false;
        setStatus("Switched version. Tap the line you're hearing, or press play and tap Start.");
      } else {
        stopSync();       // untimed: nothing to sync, so hide the sync controls
        updateControls(); // but keep the Versions button available
        setStatus("Switched version. These lyrics aren't timed.");
      }
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  function stopSync() {
    cancelAnimationFrame(raf);
    raf = null;
    el.back.hidden = el.fwd.hidden = el.back5.hidden = el.fwd5.hidden = el.start.hidden = true;
    el.jumpbar.hidden = true;
    el.versions.hidden = true;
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
    el.vhint.hidden = true;
    recognized = null;
    stopSync();
    el.title.textContent = item.title;
    el.artist.textContent = item.artist || "";
    setStatus("Fetching lyrics…");
    try {
      const lyr = await getLyricsById(item.id);
      lines = lyr.lines || [];
      currentSong = lyr.meta || item;
      renderLyrics();
      el.lyrics.scrollTop = 0;
      updateControls();
      if (!lines.length) { setStatus("No lyrics found for this song."); return; }
      if (lines[0].time === null) { setStatus("Lyrics aren't timed for this song."); return; }
      el.start.textContent = "▶ Start lyrics";
      el.start.hidden = false;
      setStatus("Tap the line you're hearing, or press play and tap Start.");
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  let searchGeneration = 0;
  el.form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const generation = ++searchGeneration;
    const q = el.q.value.trim();
    renderResults([]);
    if (!q) { setStatus(""); return; }
    setStatus("Searching…");
    try {
      const { results } = await searchTracks(q);
      if (generation !== searchGeneration) return;
      renderResults(results);
      setStatus(results.length ? "" : "No songs found.");
    } catch (e) {
      if (generation !== searchGeneration) return;
      setStatus(e.message, true);
    }
  });

  el.start.addEventListener("click", () => {
    startSync(0);
    el.start.textContent = "↺ Restart";
    setStatus("Wrong spot? Tap the line you're hearing, or use the section buttons.");
  });

  // ---- Main flow -------------------------------------------------------
  function parseTimecode(tc) {
    if (!tc) return 0;
    const parts = String(tc).split(":").map(Number);
    if (parts.some(Number.isNaN)) return 0;
    return parts.reduce((acc, p) => acc * 60 + p, 0);
  }

  // Leave the Home Screen app for real Safari (where the mic works). The x-safari-https:// scheme asks
  // iOS to open the page in Safari; if that is refused, fall back to a normal new-tab open.
  function openInSafari() {
    const url = location.origin + "/";
    try { location.href = "x-safari-" + url; } catch (_) { /* blocked */ }
    setTimeout(() => { if (document.visibilityState === "visible") window.open(url, "_blank"); }, 1200);
  }
  const safariBtn = document.getElementById("openSafari");
  if (safariBtn) safariBtn.addEventListener("click", openInSafari);

  let nativeMatchGeneration = 0;
  async function applyNativeMatch(title, artist, position) {
    const generation = ++nativeMatchGeneration;
    const startedAt = performance.now();
    setStatus("Syncing lyrics…");
    try {
      const lyr = await getLyrics(title, artist);
      if (generation !== nativeMatchGeneration) return;
      lines = lyr.lines || [];
      currentSong = lyr.meta || { id: null, title, artist, duration: null };
      el.title.textContent = title;
      el.artist.textContent = artist;
      stopSync();
      renderLyrics();
      updateControls();
      if (!lines.length) { setStatus("No lyrics found for this song."); return; }
      if (lines[0].time === null) { setStatus("Lyrics aren't timed for this song."); return; }
      if (Number.isFinite(position) && position >= 0) {
        startSync(position + (performance.now() - startedAt) / 1000);
        setStatus("Wrong spot? Tap the line you're hearing, or use the section buttons.");
      } else {
        el.start.textContent = "▶ Start lyrics";
        el.start.hidden = false;
        setStatus("Tap the line you're hearing, or press play and tap Start.");
      }
    } catch (e) {
      if (generation === nativeMatchGeneration) setStatus(e.message, true);
    }
  }

  window.InVerseNative = {
    updateMatch: (title, artist, position) => applyNativeMatch(title, artist, Number(position)),
  };

  async function loadNativeMatch() {
    const params = new URLSearchParams(location.search);
    const title = params.get("native_title");
    if (!title) return;
    window.INVERSE_NATIVE_SYNC = true;
    const artist = params.get("native_artist") || "";
    const position = Number(params.get("native_position"));
    history.replaceState(null, "", location.pathname + location.hash);
    await applyNativeMatch(title, artist, position);
  }

  async function listen() {
    if (!navigator.mediaDevices || !(window.AudioContext || window.webkitAudioContext)) {
      setStatus("This browser can't record audio.", true);
      return;
    }
    el.listen.disabled = true;
    el.listen.classList.add("busy");
    el.results.hidden = true;
    el.vhint.hidden = true;
    recognized = null;
    stopSync();
    try {
      setStatus("Listening… Play music aloud from this phone so the mic can hear it.");
      const blob = await recordSample(RECORD_SECONDS);
      setStatus("Recognizing…");
      const song = await recognize(await blobToBase64(blob));
      const startedAt = performance.now();
      el.title.textContent = song.title;
      el.artist.textContent = song.artist;
      console.info("InVerse heard:", song);

      setStatus("Fetching lyrics…");
      const lyr = await getLyrics(song.title, song.artist);
      lines = lyr.lines || [];
      currentSong = lyr.meta || { id: null, title: song.title, artist: song.artist, duration: null };
      renderLyrics();
      updateControls();

      // Matched position is where the sample began; add the sample length
      // plus the time spent on network calls since recording stopped.
      const posNow = () => parseTimecode(song.timecode) + RECORD_SECONDS +
        (performance.now() - startedAt) / 1000;
      if (!lines.length) {
        setStatus("No lyrics found for this song.");
      } else {
        startSync(posNow());
        setStatus(lines[0].time === null ? "Lyrics aren't timed for this song." :
          "Wrong spot? Tap the line you're hearing, or use the section buttons.");
      }
      // If Shazam named a remix/live version, offer (or apply) the original.
      await showVersionHint(song, lyr.meta, posNow);
    } catch (e) {
      const droppedMic = /came back empty|didn't start/.test(e.message || "");
      if (droppedMic && isStandalone() && /iphone|ipad|ipod/i.test(navigator.userAgent)) {
        // iOS keeps cutting the mic in Home Screen apps. Safari works, so send the user there.
        setStatus("iOS is blocking the microphone in this Home Screen app. Opening InVerse in Safari…", true);
        const btn = document.getElementById("openSafari");
        if (btn) btn.hidden = false;
        openInSafari();
      } else {
        const deniedMessage = e.name === "NotAllowedError"
          ? "Microphone access was blocked. On Android, install InVerse from your browser menu, open it from your Home screen, and allow microphone access."
          : e.message;
        setStatus(deniedMessage, true);
      }
    } finally {
      el.listen.disabled = false;
      el.listen.classList.remove("busy");
    }
  }

  el.listen.addEventListener("click", listen);
  el.back.addEventListener("click", () => { nudge -= 0.5; });
  el.fwd.addEventListener("click", () => { nudge += 0.5; });
  el.back5.addEventListener("click", () => { nudge -= 5; });
  el.fwd5.addEventListener("click", () => { nudge += 5; });
  el.prevSec.addEventListener("click", () => jumpSection(-1));
  el.nextSec.addEventListener("click", () => jumpSection(1));
  el.chorusOnly.addEventListener("click", () => {
    chorusMode = !chorusMode;
    el.chorusOnly.setAttribute("aria-pressed", String(chorusMode));
    el.chorusOnly.textContent = chorusMode ? "Choruses only ✓" : "Choruses only";
  });
  el.versionsBtn.addEventListener("click", toggleVersions);
  void loadNativeMatch();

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
