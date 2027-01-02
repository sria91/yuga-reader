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


def pdf(objects: list[bytes], *, root: int, info: int | None = None) -> bytes:
    """A PDF from numbered objects (object n is objects[n - 1]), with a classic xref table."""
    out = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for n, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % n + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    for offset in offsets:
        out += b"%010d 00000 n \n" % offset
    trailer = b"/Size %d /Root %d 0 R" % (len(objects) + 1, root)
    if info:
        trailer += b" /Info %d 0 R" % info
    out += b"trailer\n<< " + trailer + b" >>\nstartxref\n%d\n%%%%EOF\n" % xref
    return bytes(out)


def pdf_string(text: str) -> bytes:
    """A literal string; PDFDocEncoding matches Latin-1 for the text used here."""
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    return b"(" + escaped.encode("latin-1") + b")"


def pdf_stream(data: bytes, extra: bytes = b"") -> bytes:
    return b"<< /Length %d%s >>\nstream\n" % (len(data), extra) + data + b"\nendstream"


def text_page(lines: list[tuple[int, int, str]]) -> bytes:
    """Content drawing each (size, y, text) line in Helvetica from the left margin."""
    ops = [b"BT"]
    for size, y, text in lines:
        ops.append(b"/F1 %d Tf 1 0 0 1 72 %d Tm %s Tj" % (size, y, pdf_string(text)))
    ops.append(b"ET")
    return b"\n".join(ops)


PDF_PAGES = [
    [
        (24, 720, "Chapter One"),
        (12, 680, "The atlas begins at a lighthouse on a grey shore."),
        (12, 660, "Its keeper draws maps of every ship that passes."),
        (12, 620, "Go to chapter three"),
    ],
    [
        (24, 720, "Chapter Two"),
        (12, 680, "A storm scatters the maps across the harbour."),
        (12, 660, "The keeper gathers them again, one by one."),
    ],
    [
        (24, 720, "Chapter Three"),
        (12, 680, "Under the last map lies a hidden compass."),
        (12, 660, "It points home, whichever way it is turned."),
    ],
]


def write_text_pdf(
    path: Path,
    *,
    title: str,
    author: str,
    pages: list[list[tuple[int, int, str]]],
    outline: bool,
    link: bool,
    open_action: bytes | None = None,
    page_labels: bytes | None = None,
) -> None:
    """A text PDF: catalog 1, pages 2, font 3, info 4, then per page a page and its content,
    then the outline (one entry per page) and the link from page 1 to the last page."""
    n_pages = len(pages)
    first_page = 5
    page_ids = [first_page + 2 * i for i in range(n_pages)]
    outline_root = first_page + 2 * n_pages
    link_id = outline_root + 1 + n_pages
    catalog = b"<< /Type /Catalog /Pages 2 0 R /Lang (en)"
    if outline:
        catalog += b" /Outlines %d 0 R /PageMode /UseOutlines" % outline_root
    if open_action:
        catalog += b" /OpenAction " + open_action
    if page_labels:
        catalog += b" /PageLabels " + page_labels
    objects = [
        catalog + b" >>",
        b"<< /Type /Pages /Count %d /Kids [%s] >>"
        % (n_pages, b" ".join(b"%d 0 R" % i for i in page_ids)),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        b"<< /Title %s /Author %s /Subject %s /CreationDate (D:20260101000000Z) >>"
        % (pdf_string(title), pdf_string(author), pdf_string("A three-page synthetic PDF for tests.")),
    ]
    for i, lines in enumerate(pages):
        annots = b" /Annots [%d 0 R]" % link_id if link and i == 0 else b""
        objects.append(
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >>"
            b" /Contents %d 0 R%s >>" % (page_ids[i] + 1, annots)
        )
        objects.append(pdf_stream(text_page(lines)))
    if outline:
        entries = [outline_root + 1 + i for i in range(n_pages)]
        objects.append(
            b"<< /Type /Outlines /First %d 0 R /Last %d 0 R /Count %d >>"
            % (entries[0], entries[-1], n_pages)
        )
        for i, entry in enumerate(entries):
            siblings = (b" /Prev %d 0 R" % entries[i - 1] if i else b"") + (
                b" /Next %d 0 R" % entries[i + 1] if i + 1 < n_pages else b""
            )
            objects.append(
                b"<< /Title %s /Parent %d 0 R /Dest [%d 0 R /XYZ 0 792 0]%s >>"
                % (pdf_string(pages[i][0][2]), outline_root, page_ids[i], siblings)
            )
    if link:
        # Around "Go to chapter three" on page 1.
        objects.append(
            b"<< /Type /Annot /Subtype /Link /Rect [70 615 190 635] /Border [0 0 0]"
            b" /Dest [%d 0 R /XYZ 0 792 0] >>" % page_ids[-1]
        )
    path.write_bytes(pdf(objects, root=1, info=4))


def write_scanned_pdf(path: Path, *, title: str) -> None:
    """One page that is a picture only: no text to select, search or read aloud."""
    width, height = 120, 160
    rows = b"".join(
        bytes((200 - y // 2, 190 - y // 2, 170 - y // 2)) * width for y in range(height)
    )
    image = zlib.compress(rows, 9)
    content = b"q 612 0 0 792 0 0 cm /Im1 Do Q"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]"
        b" /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>",
        pdf_stream(
            image,
            b" /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceRGB"
            b" /BitsPerComponent 8 /Filter /FlateDecode" % (width, height),
        ),
        pdf_stream(content),
        b"<< /Title %s >>" % pdf_string(title),
    ]
    path.write_bytes(pdf(objects, root=1, info=6))


def write_expected(path: Path, expected: dict) -> None:
    path.with_suffix(".expected.json").write_text(json.dumps(expected, indent=2) + "\n")
    print(f"wrote {path.relative_to(ROOT)}")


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


    # A PDF book: details in its Info dictionary, an outline, and a link inside it.
    atlas = ROOT / "core" / "synthetic.pdf"
    write_text_pdf(
        atlas,
        title="The Synthetic Atlas",
        author="Ada Example; Ben Sample",
        pages=PDF_PAGES,
        outline=True,
        link=True,
        # Printed as a book is: page 1 is "i", then the text starts at "1".
        page_labels=b"<< /Nums [0 << /S /r >> 1 << /S /D >>] >>",
    )
    write_expected(
        atlas,
        {
            "title": "The Synthetic Atlas",
            "authors": ["Ada Example", "Ben Sample"],
            "layout": "fixed",
            "chapters": 3,
            "hasCover": False,
            "source": "packages/test-corpus/scripts/make_synthetic.py",
            "licence": "Synthetic (CC0)",
        },
    )

    # A scanned page: a picture with no text.
    scanned = ROOT / "hostile" / "scanned.pdf"
    write_scanned_pdf(scanned, title="A Scanned Page")
    write_expected(
        scanned,
        {
            "title": "A Scanned Page",
            "authors": [],
            "layout": "fixed",
            "chapters": 1,
            "hasCover": False,
            "expect": "opens and turns pages; no text to highlight, search or read aloud",
            "source": "packages/test-corpus/scripts/make_synthetic.py",
            "licence": "Synthetic (CC0)",
        },
    )

    # JavaScript on opening: it must never run.
    scripted = ROOT / "hostile" / "javascript.pdf"
    write_text_pdf(
        scripted,
        title="Hostile PDF Script",
        author="Ada Example",
        pages=[[(24, 720, "Scripts stay asleep"), (12, 680, "Nothing here should run.")]],
        outline=False,
        link=False,
        open_action=b"<< /S /JavaScript /JS (app.alert\\('pdf script ran'\\); this.print\\(\\);) >>",
    )
    write_expected(
        scripted,
        {
            "title": "Hostile PDF Script",
            "authors": ["Ada Example"],
            "layout": "fixed",
            "chapters": 1,
            "hasCover": False,
            "expect": "the OpenAction JavaScript never runs",
            "source": "packages/test-corpus/scripts/make_synthetic.py",
            "licence": "Synthetic (CC0)",
        },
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
