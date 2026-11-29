"""Spot alternate versions of a song (remix, live, acoustic...) and rank candidates
for "the original". Pure functions, no network, so they are easy to test."""
import re
import unicodedata

# Words that name an ALTERNATE recording or edit of a song.
_STRONG = (r"remix|remixed|rmx|rework|reworked|re-work|flip|bootleg|vip|sped[- ]?up|slowed|reverb|"
           r"nightcore|acoustic|instrumental|stripped|unplugged|a cappella|acapella")
_WEAK = r"live|edit|version|mix|cover|demo|extended|radio|club|dub|session"
# Phrases meaning "this IS the original recording": never a variant.
# ("Original Mix", "Album Version", "Remastered 2011", "Single Version"...)
_NOT_VARIANT = r"\b(original|remaster(?:ed)?|explicit|clean|deluxe|album|single|mono|stereo|anniversary)\b"

_STRONG_RE = re.compile(rf"\b(?:{_STRONG})\b", re.I)
_WEAK_RE = re.compile(rf"\b(?:{_WEAK})\b", re.I)
_NOT_RE = re.compile(_NOT_VARIANT, re.I)
_BRACKET_RE = re.compile(r"[(\[][^)\]]*[)\]]")
_FEAT_BRACKET_RE = re.compile(r"^[(\[]\s*(?:feat|ft|featuring)\b", re.I)
_DASH_TAIL_RE = re.compile(r"\s[-–—]\s.*$")
_FEAT_TAIL_RE = re.compile(r"\s+(?:feat\.?|ft\.?|featuring)\s+.*$", re.I)
# "Cyanide Remix", "Cyanide Koffee Remix": a strong word at the very end, no punctuation
_TRAIL_STRONG_RE = re.compile(rf"\s+(?:{_STRONG})\s*$", re.I)
_ARTIST_SPLIT_RE = re.compile(r"\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bx\b|\bwith\b|\bvs\.?\b|\band\b)\s*", re.I)

_KINDS = [  # first match wins
    (r"remix|rmx|rework|flip|bootleg|vip", "remix"),
    (r"live", "live"),
    (r"acoustic|unplugged|stripped", "acoustic"),
    (r"instrumental|a cappella|acapella", "instrumental"),
    (r"sped|slowed|reverb|nightcore", "sped up / slowed"),
    (r"cover", "cover"),
]


def norm(text: str) -> str:
    """Lowercase, accents removed, punctuation dropped, spaces collapsed."""
    t = unicodedata.normalize("NFKD", text or "")
    t = "".join(ch for ch in t if not unicodedata.combining(ch)).lower()
    return re.sub(r"\s+", " ", re.sub(r"[^\w ]+", "", t)).strip()


def split_artists(artist: str) -> list[str]:
    return [p.strip() for p in _ARTIST_SPLIT_RE.split(artist or "") if p and p.strip()]


def _is_variant_text(t: str) -> bool:
    return bool((_STRONG_RE.search(t) or _WEAK_RE.search(t)) and not _NOT_RE.search(t))


def _kind(t: str) -> str:
    for pattern, kind in _KINDS:
        if re.search(rf"\b(?:{pattern})\b", t, re.I):
            return kind
    return "different version"


def _scan_title(title: str, extras: set[str]):
    """Returns (base, markers). `extras` = normalised names of the non-main artists, used to
    peel a remixer's name off the end ("Cyanide Koffee Remix" -> "Cyanide")."""
    markers: list[str] = []

    def bracket(m):
        seg = m.group(0)
        if _is_variant_text(seg):
            markers.append(seg)
            return " "
        if _FEAT_BRACKET_RE.match(seg) or _NOT_RE.search(seg):
            return " "  # "(feat. X)", "(Original Mix)", "(Remastered)": not a different version
        return seg

    def dash(m):
        seg = m.group(0)
        if _is_variant_text(seg):
            markers.append(seg.strip(" -–—"))
            return ""
        if _NOT_RE.search(seg):
            return ""
        return seg

    base = _BRACKET_RE.sub(bracket, title or "")
    base = _DASH_TAIL_RE.sub(dash, base)
    base = _FEAT_TAIL_RE.sub("", base)

    tm = _TRAIL_STRONG_RE.search(base)
    if tm and len(base[: tm.start()].split()) >= 1:
        markers.append(tm.group(0).strip())
        base = base[: tm.start()]
        words = base.split()
        while len(words) > 1 and norm(words[-1]) in extras:  # remixer's name, e.g. "Koffee"
            words.pop()
        base = " ".join(words)
    return re.sub(r"\s+", " ", base).strip(), markers


def analyze_title(title: str, artist: str = "", album: str = "") -> dict:
    """Is this a remix/live/acoustic... version, and what is the song's plain title?

    {"is_variant", "kind", "base_title", "base_candidates", "markers"}
    base_candidates: the base title first, then shorter guesses (dropping 1-2 trailing words)
    for the case "Song Remixer Remix" where the artist string doesn't name the remixer.
    """
    arts = split_artists(artist)
    extras = {norm(a) for a in arts[1:]}
    # a remixer may be named by words of an extra artist ("Koffee" or "Jorja Smith")
    extra_words = {w for e in extras for w in e.split()} | extras
    base, markers = _scan_title(title, extra_words)
    kind = _kind(" ".join(markers)) if markers else None
    guessed_remixer = bool(markers) and bool(_TRAIL_STRONG_RE.search(re.sub(_BRACKET_RE, " ", title or "")))

    if not markers and album:
        # Title looks plain, but the album says "(Remix)", "Live at..." etc.
        _, album_markers = _scan_title(album, set())
        if album_markers:
            markers = [f"album: {album}"]
            kind = _kind(" ".join(album_markers))

    candidates = [base]
    if guessed_remixer:
        words = base.split()
        for drop in (1, 2):
            if len(words) - drop >= 1:
                candidates.append(" ".join(words[: len(words) - drop]))
    seen, uniq = set(), []
    for c in candidates:
        if c and norm(c) not in seen:
            seen.add(norm(c))
            uniq.append(c)
    return {
        "is_variant": bool(markers),
        "kind": kind,
        "base_title": base,
        "base_candidates": uniq or [base],
        "markers": markers,
    }


def rank_originals(candidates: list[dict], info: dict, artist: str) -> list[dict]:
    """Best guesses for 'the original' among candidate records {id,title,artist,album,duration,synced}.

    A candidate must itself NOT be a variant, must have the same base title, and must share the
    main artist (so a different song with the same name is rejected). Timed lyrics rank higher.
    `match` is "exact" (same title) or "approx" (we had to guess where the remixer's name ends).
    """
    arts = split_artists(artist)
    primary = norm(arts[0]) if arts else ""
    extras = {norm(a) for a in arts[1:]}
    wanted = [norm(b) for b in info["base_candidates"]]
    ranked = []
    for c in candidates:
        if c.get("instrumental"):
            continue
        cinfo = analyze_title(c.get("title", ""), c.get("artist", ""), c.get("album", ""))
        if cinfo["is_variant"]:
            continue
        cbase = norm(cinfo["base_title"])
        if cbase == wanted[0]:
            match, score = "exact", 60
        elif cbase in wanted[1:]:
            match, score = "approx", 35
        else:
            continue
        cart = norm(c.get("artist", ""))
        if primary and cart and primary not in cart and cart not in primary:
            continue  # same title, different artist: a different song
        if primary and primary in cart:
            score += 30
        if any(e and e in cart for e in extras):
            score -= 10  # the remixer/featured artist is attached to this one too
        if c.get("synced"):
            score += 15
        ranked.append({**c, "match": match, "score": score})
    ranked.sort(key=lambda r: -r["score"])
    return ranked
