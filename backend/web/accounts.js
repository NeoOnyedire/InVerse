(() => {
  const $ = (id) => document.getElementById(id);
  const app = $("app");
  const view = $("reviewsView");
  const el = {
    summary: $("reviewSummary"), auth: $("authBox"), form: $("reviewForm"),
    stars: $("starInput"), comment: $("reviewComment"), submit: $("reviewSubmit"),
    del: $("reviewDelete"), status: $("reviewStatus"), list: $("reviewList"),
    back: $("reviewsBack"), count: $("commentCount"),
    gateBtn: $("gateBtn"), gateSkip: $("gateSkip"), gateStatus: $("gateStatus"),
  };

  let me = null;
  let cfg = null;
  let rating = 0;
  let gisPromise = null;

  // ---- helpers ---------------------------------------------------------
  async function api(path, options) {
    const res = await fetch(path, options);
    let body = null;
    try { body = await res.json(); } catch (_) { /* non-JSON error */ }
    if (!res.ok) {
      const d = body && body.detail;
      throw new Error(typeof d === "string" ? d : `Request failed (${res.status})`);
    }
    return body;
  }
  const postJson = (path, data) =>
    api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });

  function setStatus(msg, isError = false) {
    el.status.textContent = msg || "";
    el.status.classList.toggle("error", isError);
  }
  const starsText = (n) => "★".repeat(n) + "☆".repeat(5 - n);

  function loadGoogle() {
    if (!gisPromise) {
      gisPromise = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://accounts.google.com/gsi/client";
        s.async = true;
        s.onload = resolve;
        s.onerror = () => { gisPromise = null; reject(new Error("Couldn't load Google sign-in. An ad blocker may be blocking it.")); };
        document.head.appendChild(s);
      });
    }
    return gisPromise;
  }

  // ---- rendering -------------------------------------------------------
  function avatar(url, name) {
    const wrap = document.createElement("span");
    wrap.className = "avatar";
    if (url && url.startsWith("https://")) {
      const img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.referrerPolicy = "no-referrer"; // Google avatar hosts reject some referrers
      wrap.appendChild(img);
    } else {
      wrap.textContent = (name || "?").charAt(0).toUpperCase();
    }
    return wrap;
  }

  function renderSummary(data) {
    el.summary.textContent = data.count
      ? `${data.average.toFixed(1)} ★  ·  ${data.count} review${data.count === 1 ? "" : "s"}`
      : "No reviews yet. Be the first!";
  }

  function renderList(data) {
    el.list.replaceChildren();
    data.reviews.forEach((r) => {
      const li = document.createElement("li");
      li.className = "review" + (r.mine ? " mine" : "") + (r.pinned ? " pinned" : "");
      const head = document.createElement("div");
      head.className = "review-head";
      const who = document.createElement("span");
      who.className = "review-name";
      who.textContent = (r.pinned ? "📌 " : "") + r.name + (r.pinned ? " · Developer" : "") + (r.mine ? " (you)" : "");
      const date = document.createElement("span");
      date.className = "review-date";
      date.textContent = r.date;
      head.append(avatar(r.picture, r.name), who, date);
      const st = document.createElement("div");
      st.className = "review-stars";
      st.setAttribute("aria-label", `${r.rating} out of 5 stars`);
      st.textContent = starsText(r.rating);
      li.append(head, st);
      if (r.comment) {
        const p = document.createElement("p");
        p.className = "review-text";
        p.textContent = r.comment; // textContent: comments are never interpreted as HTML
        li.appendChild(p);
      }
      el.list.appendChild(li);
    });
  }

  function paintStars() {
    [...el.stars.children].forEach((b, i) => {
      const on = i < rating;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", String(i + 1 === rating));
      b.textContent = on ? "★" : "☆";
    });
  }

  function renderForm(data) {
    el.form.hidden = !me;
    if (!me) return;
    const mine = data.mine;
    rating = mine ? mine.rating : 0;
    el.comment.value = mine ? mine.comment : "";
    el.count.textContent = `${el.comment.value.length}/1000`;
    el.submit.textContent = mine ? "Update review" : "Post review";
    el.del.hidden = !mine;
    paintStars();
  }

  async function renderAuth() {
    el.auth.replaceChildren();
    if (me) {
      const chip = document.createElement("div");
      chip.className = "chip";
      const label = document.createElement("span");
      label.textContent = `Signed in as ${me.name}`;
      const out = document.createElement("button");
      out.type = "button";
      out.className = "ghost small";
      out.textContent = "Sign out";
      out.addEventListener("click", signOut);
      chip.append(avatar(me.picture, me.name), label, out);
      el.auth.appendChild(chip);
      return;
    }
    if (!cfg || !cfg.google_client_id) {
      el.auth.textContent = "Sign-in isn't set up on this server yet.";
      return;
    }
    const note = document.createElement("p");
    note.className = "auth-note";
    note.textContent = "Sign in with Google to leave a review. We only keep your first name, last initial and profile picture, never your email.";
    const holder = document.createElement("div");
    holder.className = "gbtn";
    el.auth.append(note, holder);
    await mountGoogleButton(holder);
  }

  async function mountGoogleButton(holder) {
    try {
      await loadGoogle();
      google.accounts.id.initialize({ client_id: cfg.google_client_id, callback: onCredential });
      google.accounts.id.renderButton(holder, { theme: "filled_black", size: "large", shape: "pill", text: "signin_with" });
    } catch (e) {
      holder.textContent = e.message;
    }
  }

  // ---- actions ---------------------------------------------------------
  let gateActive = false; // the first-screen sign-in page is showing
  let gateDone = false;   // the app has decided what to show first

  function say(msg, isError = false) {
    if (gateActive) {
      el.gateStatus.textContent = msg || "";
      el.gateStatus.classList.toggle("error", isError);
    } else {
      setStatus(msg, isError);
    }
  }

  async function onCredential(resp) {
    say("Signing in…");
    try {
      me = (await postJson("/api/auth/google", { credential: resp.credential })).user;
      say("");
      if (gateActive) finishGate(); else await refresh();
    } catch (e) {
      say(e.message, true);
    }
  }

  async function signOut() {
    try { await postJson("/api/auth/logout", {}); } catch (_) { /* cookie may already be gone */ }
    try { google.accounts.id.disableAutoSelect(); } catch (_) { /* not loaded */ }
    me = null;
    setStatus("");
    await refresh();
  }

  async function refresh() {
    try {
      if (!cfg) cfg = await api("/api/config");
      if (cfg.build) $("buildId").textContent = `Version ${cfg.build}`;
      const [who, data] = await Promise.all([api("/api/me"), api("/api/reviews")]);
      me = who.user;
      renderSummary(data);
      renderList(data);
      renderForm(data);
      await renderAuth();
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  el.stars.addEventListener("click", (ev) => {
    const b = ev.target.closest("button[data-n]");
    if (!b) return;
    rating = Number(b.dataset.n);
    paintStars();
  });
  el.comment.addEventListener("input", () => { el.count.textContent = `${el.comment.value.length}/1000`; });

  el.form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!rating) { setStatus("Pick a star rating first.", true); return; }
    el.submit.disabled = true;
    setStatus("Saving…");
    try {
      await postJson("/api/reviews", { rating, comment: el.comment.value });
      setStatus("Thanks! Your review is up.");
      await refresh();
    } catch (e) {
      setStatus(e.message, true);
      if (/sign in/i.test(e.message)) { me = null; await refresh(); }
    } finally {
      el.submit.disabled = false;
    }
  });

  el.del.addEventListener("click", async () => {
    if (!confirm("Delete your review?")) return;
    try {
      await api("/api/reviews/mine", { method: "DELETE" });
      setStatus("Review deleted.");
      await refresh();
    } catch (e) {
      setStatus(e.message, true);
    }
  });

  // ---- routing (Reviews screen) ------------------------------------------
  // Kept in memory, NOT in the URL: in an iPhone Home Screen app, changing the URL (even the #hash)
  // can mute the microphone stream (WebKit bug 212040).
  let reviewsOpen = location.hash === "#reviews";
  function route() {
    if (!gateDone) return; // still deciding between the sign-in page and the app
    view.hidden = !reviewsOpen;
    app.dataset.view = reviewsOpen ? "reviews" : "main";
    if (reviewsOpen) refresh();
  }
  el.back.addEventListener("click", () => { reviewsOpen = false; route(); });
  const reviewsLink = $("reviewsLink");
  if (reviewsLink) reviewsLink.addEventListener("click", (e) => { e.preventDefault(); reviewsOpen = true; route(); });

  // ---- first screen: sign-in page ------------------------------------------
  const SKIP_KEY = "inverse.skipLogin";
  const skipped = () => { try { return localStorage.getItem(SKIP_KEY) === "1"; } catch (_) { return false; } };
  const rememberSkip = () => { try { localStorage.setItem(SKIP_KEY, "1"); } catch (_) { /* storage blocked */ } };

  function finishGate() {
    gateActive = false;
    gateDone = true;
    route();
  }

  el.gateSkip.addEventListener("click", () => { rememberSkip(); finishGate(); });

  async function boot() {
    try {
      cfg = await api("/api/config");
      console.info("InVerse build", cfg.build);
      me = (await api("/api/me")).user;
    } catch (_) { /* offline or server hiccup: just open the app */ }
    // Show the sign-in page first, unless: already signed in, signing in isn't set up,
    // or the person already chose to continue without it.
    if (!me && cfg && cfg.google_client_id && !skipped() && !window.INVERSE_NATIVE_SYNC) {
      gateActive = true;
      el.gateStatus.textContent = "";
      app.dataset.view = "gate";
      mountGoogleButton(el.gateBtn);
      return;
    }
    finishGate();
  }
  boot();
})();
