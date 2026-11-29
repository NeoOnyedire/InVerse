"""Short id of the deployed site files, so a phone can show which version it is running."""
import hashlib
from pathlib import Path

_here = Path(__file__).resolve()


def build_id() -> str:
    h = hashlib.sha1()
    for d in (_here.parents[1] / "web", _here.parents[2] / "web"):
        if (d / "index.html").is_file():
            for f in sorted(d.glob("*.*")):
                if f.suffix in {".js", ".css", ".html"}:
                    h.update(f.read_bytes())
            break
    return h.hexdigest()[:7]


BUILD = build_id()
