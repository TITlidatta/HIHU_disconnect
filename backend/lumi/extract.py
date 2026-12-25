"""Text out of files. Reads documents only, never runs anything in them."""

from __future__ import annotations

import csv
import email
import email.policy
import re
import zipfile
from html.parser import HTMLParser
from pathlib import Path

DOCUMENTS = {
    ".txt",
    ".md",
    ".csv",
    ".log",
    ".json",
    ".html",
    ".htm",
    ".pdf",
    ".docx",
    ".xlsx",
    ".eml",
    ".vtt",
    ".srt",
}
ARCHIVES = {".zip"}
MAX_CHARS = 2_000_000
# What the first bytes must be. A renamed program is refused.
MAGIC = {".pdf": b"%PDF", ".docx": b"PK\x03\x04", ".xlsx": b"PK\x03\x04", ".zip": b"PK\x03\x04"}
PROGRAMS = (b"MZ", b"\x7fELF", b"#!", b"\xca\xfe\xba\xbe", b"\xcf\xfa\xed\xfe")


class Unsafe(ValueError):
    pass


def check_name(name: str) -> str:
    suffix = Path(name).suffix.lower()
    if suffix not in DOCUMENTS | ARCHIVES:
        raise Unsafe("Blocked: not a document type")
    return suffix


def check_content(path: Path) -> None:
    suffix = check_name(path.name)
    with path.open("rb") as f:
        head = f.read(4096)
    if head.startswith(PROGRAMS):
        raise Unsafe("Blocked: this is a program, not a document")
    if suffix in MAGIC and not head.startswith(MAGIC[suffix]):
        raise Unsafe(f"Blocked: the content is not a real {suffix[1:]} file")
    if suffix not in MAGIC and b"\x00" in head and not head.startswith((b"\xff\xfe", b"\xfe\xff")):
        raise Unsafe("Blocked: the content is not text")


VOID = {"br", "img", "hr", "meta", "link", "input", "col", "area", "base", "wbr", "source", "track", "embed"}
INVISIBLE = re.compile(
    r"display:\s*none|visibility:\s*hidden|font-size:\s*[012](px|pt)?\s*(;|$)|(?<!-)color:\s*(white|#fff(fff)?\b)|opacity:\s*0(\.0+)?\s*(;|$)"
)


class _Html(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.out: list[str] = []
        self.skip = 0
        self.open: list[tuple[str, bool]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag not in VOID:
            # Text a reader cannot see is kept, but marked, so nobody is fooled by it.
            style = (dict(attrs).get("style") or "").lower()
            hidden = bool(INVISIBLE.search(style)) and not any(h for _, h in self.open)
            self.open.append((tag, hidden))
            if hidden:
                self.out.append("[hidden text: ")
        self.skip += tag in ("script", "style")
        if tag in ("p", "br", "div", "li", "tr", "h1", "h2", "h3"):
            self.out.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if any(t == tag for t, _ in self.open):
            while self.open:
                last, hidden = self.open.pop()
                if hidden:
                    self.out.append("]")
                if last == tag:
                    break
        self.skip -= tag in ("script", "style") and self.skip > 0

    def handle_data(self, data: str) -> None:
        if not self.skip:
            self.out.append(data.replace("]", ")") if any(h for _, h in self.open) else data)


def html_text(html: str) -> str:
    p = _Html()
    p.feed(html)
    return re.sub(r"\n\s*\n+", "\n\n", "".join(p.out)).strip()


def _decode(raw: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-16") if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else ("utf-8-sig",):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("cp1252", errors="replace")


def _safe_office(path: Path) -> None:
    with zipfile.ZipFile(path) as z:
        if sum(i.file_size for i in z.infolist()) > 300_000_000:
            raise Unsafe("Blocked: the file grows far too large when opened")


def pages(path: Path) -> list[tuple[str, str]]:
    """(where, text) parts: pages of a PDF, sheets of a workbook, or the whole file."""
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        from pypdf import PdfReader

        return [(f"page {i}", p.extract_text() or "") for i, p in enumerate(PdfReader(path).pages, 1)]
    if suffix == ".docx":
        import docx

        _safe_office(path)
        d = docx.Document(str(path))
        tables = ["\n".join(" | ".join(c.text for c in r.cells) for r in t.rows) for t in d.tables]
        return [("", "\n\n".join([p.text for p in d.paragraphs if p.text.strip()] + tables))]
    if suffix == ".xlsx":
        import openpyxl

        _safe_office(path)
        book = openpyxl.load_workbook(path, read_only=True, data_only=True)
        try:
            return [
                (f"sheet {s.title}", "\n".join(" | ".join("" if c is None else str(c) for c in row) for row in s.iter_rows(values_only=True)))
                for s in book
            ]  # fmt: skip
        finally:
            book.close()
    raw = path.read_bytes()
    if suffix == ".eml":
        m = email.message_from_bytes(raw, policy=email.policy.default)
        body = m.get_body(("plain", "html"))
        content = body.get_content() if body else ""
        if body and body.get_content_type() == "text/html":
            content = html_text(content)
        return [
            ("", f"From: {m['from']}\nTo: {m['to']}\nSubject: {m['subject']}\nDate: {m['date']}\n\n{content}")
        ]
    text = _decode(raw)
    if suffix in (".html", ".htm"):
        text = html_text(text)
    if suffix == ".csv":
        text = "\n".join(" | ".join(r) for r in csv.reader(text.splitlines()))
    return [("", text)]


def text(path: Path, limit: int = MAX_CHARS) -> str:
    return "\n\n".join(t for _, t in pages(path))[:limit]


def unzip(
    path: Path, target: Path, limit: int = 2000, size: int = 2_000_000_000
) -> tuple[list[Path], list[str]]:
    """Documents out of a zip. Paths that try to leave the folder, programs and nested archives are skipped."""
    done: list[Path] = []
    skipped: list[str] = []
    total = 0
    root = target.resolve()
    with zipfile.ZipFile(path) as z:
        for info in z.infolist():
            if info.is_dir():
                continue
            out = (root / info.filename).resolve()
            total += info.file_size
            if len(done) >= limit or total > size:
                raise Unsafe("Blocked: the archive is too large")
            if not out.is_relative_to(root) or Path(info.filename).suffix.lower() not in DOCUMENTS:
                skipped.append(info.filename)
                continue
            out.parent.mkdir(parents=True, exist_ok=True)
            with z.open(info) as src, out.open("wb") as dst:
                left = info.file_size
                while chunk := src.read(min(1 << 20, left + 1)):
                    left -= len(chunk)
                    if left < 0:
                        raise Unsafe("Blocked: the archive lies about its size")
                    dst.write(chunk)
            try:
                check_content(out)
                done.append(out)
            except Unsafe:
                out.unlink()
                skipped.append(info.filename)
    return done, skipped
