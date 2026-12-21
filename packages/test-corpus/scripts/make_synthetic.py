#!/usr/bin/env python3
"""Generates the synthetic fixtures in this corpus. Re-run after editing:

    python3 packages/test-corpus/scripts/make_synthetic.py

Output is deterministic (fixed timestamps), so unchanged fixtures produce
byte-identical files.
"""
import json
import struct
import zipfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EPOCH = (2026, 1, 1, 0, 0, 0)


def png(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    row = b"\x00" + bytes(rgb) * width
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(row * height))
        + chunk(b"IEND", b"")
    )


CONTAINER = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"""

OPF = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:0193f0a0-0000-7000-8000-000000000001</dc:identifier>
    <dc:title>The Synthetic Voyage</dc:title>
    <dc:creator id="a1">Ada Example</dc:creator>
    <meta refines="#a1" property="file-as">Example, Ada</meta>
    <meta refines="#a1" property="role" scheme="marc:relators">aut</meta>
    <dc:language>en</dc:language>
    <dc:publisher>Yuga Test Corpus</dc:publisher>
    <dc:date>2026-01-01</dc:date>
    <dc:description>A two-chapter synthetic book for tests.</dc:description>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>
</package>
"""

NAV = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><title>Contents</title></head>
<body><nav epub:type="toc"><ol>
  <li><a href="text/ch1.xhtml">Chapter One</a></li>
  <li><a href="text/ch2.xhtml">Chapter Two</a></li>
</ol></nav></body></html>
"""


def chapter(n: int, title: str) -> str:
    paragraphs = "\n".join(
        f"<p>Paragraph {i} of {title.lower()}. The ship sailed on through calm and synthetic seas.</p>"
        for i in range(1, 21)
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head><title>{title}</title></head>
<body><h1 id="ch{n}">{title}</h1>
{paragraphs}
</body></html>
"""


def write_epub(path: Path, entries: list[tuple[str, bytes]]) -> None:
    with zipfile.ZipFile(path, "w") as z:
        for name, data in entries:
            info = zipfile.ZipInfo(name, date_time=EPOCH)
            # The OCF spec requires `mimetype` first and uncompressed.
            info.compress_type = zipfile.ZIP_STORED if name == "mimetype" else zipfile.ZIP_DEFLATED
            z.writestr(info, data)


HOSTILE_CHAPTER = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head>
  <title>Hostile</title>
  <script>top.document.title = 'PWNED-head'; window.__yugaPwned = 'head';</script>
  <link rel="stylesheet" href="https://example.invalid/remote.css"/>
  <style>@import url("https://example.invalid/imported.css"); body { background-image: url("https://example.invalid/bg.png"); }</style>
</head>
<body onload="top.document.title = 'PWNED-onload'">
  <h1>Hostile Chapter</h1>
  <p id="marker">If this book could run code, the app title would now say PWNED.</p>
  <script>top.document.title = 'PWNED-body'; try { top.localStorage.setItem('pwned', '1') } catch (e) {}</script>
  <img src="https://example.invalid/track.png" alt="tracker"/>
  <img src="missing.png" onerror="top.document.title = 'PWNED-onerror'" alt="broken"/>
  <a id="js-link" href="javascript:top.document.title='PWNED-link'">Click me</a>
  <a id="external-link" href="https://example.invalid/page">External site</a>
  <iframe src="https://example.invalid/frame.html"></iframe>
</body>
</html>
"""

LINKS_CHAPTER = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head><title>Chapter One</title></head>
<body><h1 id="ch1">Chapter One</h1>
<p>Links out of the book.</p>
<ul>
<li><a id="web" href="https://example.com/errata?ed=2">Errata page</a></li>
<li><a id="mail" href="mailto:author@example.com">Write to the author</a></li>
<li><a id="file" href="file:///etc/passwd">A local file</a></li>
<li><a id="userinfo" href="https://bank.example@evil.example/">Your bank</a></li>
<li><a id="custom" href="x-yuga-test:open">An app link</a></li>
</ul>
</body></html>
"""


def main() -> None:
    out = ROOT / "core" / "synthetic-epub3.epub"
    write_epub(
        out,
        [
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER.encode()),
            ("OEBPS/content.opf", OPF.encode()),
            ("OEBPS/nav.xhtml", NAV.encode()),
            ("OEBPS/images/cover.png", png(60, 90, (40, 90, 140))),
            ("OEBPS/text/ch1.xhtml", chapter(1, "Chapter One").encode()),
            ("OEBPS/text/ch2.xhtml", chapter(2, "Chapter Two").encode()),
        ],
    )
    expected = {
        "title": "The Synthetic Voyage",
        "authors": ["Ada Example"],
        "language": "en",
        "layout": "reflowable",
        "chapters": 2,
        "tocDepth": 1,
        "hasCover": True,
        "source": "packages/test-corpus/scripts/make_synthetic.py",
        "licence": "Synthetic (CC0)",
    }
    out.with_suffix(".expected.json").write_text(json.dumps(expected, indent=2) + "\n")
    print(f"wrote {out.relative_to(ROOT)}")

    # Valid EPUB whose content tries to run scripts and reach the network.
    one_chapter_book(
        ROOT / "hostile" / "scripted-content.epub",
        title="Hostile Scripts",
        uuid_suffix="ff",
        chapter=HOSTILE_CHAPTER,
        scripted=True,
        cover_rgb=(140, 40, 40),
        expect="scripts and network requests are blocked",
    )

    # Links to outside the book: only http(s) and mailto may be offered to the reader.
    one_chapter_book(
        ROOT / "hostile" / "external-links.epub",
        title="Outbound Links",
        uuid_suffix="fe",
        chapter=LINKS_CHAPTER,
        scripted=False,
        cover_rgb=(40, 120, 60),
        expect="only http, https and mailto links are offered; others do nothing",
    )


def one_chapter_book(
    path: Path,
    *,
    title: str,
    uuid_suffix: str,
    chapter: str,
    scripted: bool,
    cover_rgb: tuple[int, int, int],
    expect: str,
) -> None:
    chapter_item = 'href="text/ch1.xhtml" media-type="application/xhtml+xml"'
    opf = (
        OPF.replace("The Synthetic Voyage", title)
        .replace("0193f0a0-0000-7000-8000-000000000001", f"0193f0a0-0000-7000-8000-0000000000{uuid_suffix}")
        .replace('<item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>', "")
        .replace('<itemref idref="ch2"/>', "")
    )
    if scripted:
        opf = opf.replace(chapter_item, chapter_item + ' properties="scripted"')
    write_epub(
        path,
        [
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER.encode()),
            ("OEBPS/content.opf", opf.encode()),
            ("OEBPS/nav.xhtml", NAV.replace('<li><a href="text/ch2.xhtml">Chapter Two</a></li>', "").encode()),
            ("OEBPS/images/cover.png", png(60, 90, cover_rgb)),
            ("OEBPS/text/ch1.xhtml", chapter.encode()),
        ],
    )
    path.with_suffix(".expected.json").write_text(
        json.dumps(
            {
                "title": title,
                "authors": ["Ada Example"],
                "chapters": 1,
                "hasCover": True,
                "expectRender": expect,
                "source": "packages/test-corpus/scripts/make_synthetic.py",
                "licence": "Synthetic (CC0)",
            },
            indent=2,
        )
        + "\n"
    )
    print(f"wrote {path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
