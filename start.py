"""One command to install, build and start Lumi:  python start.py [--seed] [--port 8000] [--restore export.zip]

Nothing outside this folder is changed. The second start skips the finished steps.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKEND, FRONTEND = ROOT / "backend", ROOT / "frontend"
VENV = BACKEND / ".venv"
PYTHON = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def run(*args: str | Path, cwd: Path) -> None:
    if subprocess.run([str(a) for a in args], cwd=cwd).returncode:
        sys.exit(f"\nThis step failed: {' '.join(map(str, args))}\nRead the message above, fix it, and start again.")


def changed(stamp: Path, sources: list[Path]) -> str | None:
    """A new fingerprint when the sources differ from the last finished step."""
    digest = hashlib.sha256()
    for f in sorted(sources):
        digest.update(f.relative_to(ROOT).as_posix().encode() + f.read_bytes())
    now = digest.hexdigest()
    return None if stamp.exists() and stamp.read_text() == now else now


def arguments() -> list[str]:
    """Paths are meant from where the user stands, but the backend starts in its own folder."""
    args = sys.argv[1:]
    return [str(Path(a).resolve()) if i and args[i - 1] in ("--restore", "--data-dir") else a for i, a in enumerate(args)]


def main() -> None:
    if sys.version_info < (3, 11):
        sys.exit("Lumi needs Python 3.11 or newer.")
    npm = shutil.which("npm")
    if not npm:
        sys.exit("Lumi needs Node.js 22 or newer: https://nodejs.org")
    if not PYTHON.exists():
        print("Creating the Python environment")
        run(sys.executable, "-m", "venv", VENV, cwd=ROOT)
    stamp = VENV / ".lumi-installed"
    if now := changed(stamp, [BACKEND / "requirements.txt"]):
        print("Installing the backend (the first time takes some minutes)")
        run(PYTHON, "-m", "pip", "install", "-q", "--disable-pip-version-check", "-r", "requirements.txt", cwd=BACKEND)
        stamp.write_text(now)
    stamp = FRONTEND / "node_modules" / ".lumi-installed"
    if now := changed(stamp, [FRONTEND / "package-lock.json"]):
        print("Installing the web app")
        run(npm, "ci", "--no-audit", "--no-fund", cwd=FRONTEND)
        stamp.write_text(now)
    stamp = FRONTEND / "dist" / ".lumi-built"
    sources = [f for d in ("src", "public") for f in (FRONTEND / d).rglob("*") if f.is_file()]
    if now := changed(stamp, [*sources, FRONTEND / "index.html", FRONTEND / "package-lock.json"]):
        print("Building the web app")
        run(npm, "run", "build", cwd=FRONTEND)
        stamp.write_text(now)
    try:
        sys.exit(subprocess.run([str(PYTHON), "-m", "lumi", *arguments()], cwd=BACKEND).returncode)
    except KeyboardInterrupt:
        print("\nLumi stopped.")


if __name__ == "__main__":
    main()
