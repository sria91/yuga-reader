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
    hostile = ROOT / "hostile" / "scripted-content.epub"
    write_epub(
        hostile,
        [
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER.encode()),
            (
                "OEBPS/content.opf",
                OPF.replace("The Synthetic Voyage", "Hostile Scripts")
                .replace("0193f0a0-0000-7000-8000-000000000001", "0193f0a0-0000-7000-8000-0000000000ff")
                .replace('<item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>', "")
                .replace('<itemref idref="ch2"/>', "")
                .replace('href="text/ch1.xhtml" media-type="application/xhtml+xml"',
                         'href="text/ch1.xhtml" media-type="application/xhtml+xml" properties="scripted"')
                .encode(),
            ),
            ("OEBPS/nav.xhtml", NAV.replace('<li><a href="text/ch2.xhtml">Chapter Two</a></li>', "").encode()),
            ("OEBPS/images/cover.png", png(60, 90, (140, 40, 40))),
            ("OEBPS/text/ch1.xhtml", HOSTILE_CHAPTER.encode()),
        ],
    )
    hostile.with_suffix(".expected.json").write_text(
        json.dumps(
            {
                "title": "Hostile Scripts",
                "authors": ["Ada Example"],
                "chapters": 1,
                "hasCover": True,
                "expectRender": "scripts and network requests are blocked",
                "source": "packages/test-corpus/scripts/make_synthetic.py",
                "licence": "Synthetic (CC0)",
            },
            indent=2,
        )
        + "\n"
    )
    print(f"wrote {hostile.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
