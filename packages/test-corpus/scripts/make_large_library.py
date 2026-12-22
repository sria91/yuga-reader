#!/usr/bin/env python3
"""Generates a large synthetic library folder for performance tests (§6.8):

    python3 packages/test-corpus/scripts/make_large_library.py OUT_DIR [COUNT]

COUNT books (default 5,000) go under OUT_DIR/<Author>/<Title>.epub, some in a
series folder. Each is a valid EPUB 3 with three short chapters and a 600x900
PNG cover, so a scan does the real work: unzip, parse, hash, decode and
thumbnail a full-size cover. Output is deterministic for a given COUNT, and is
not checked in (it is tens of megabytes).
"""
import random
import sys
from pathlib import Path

from make_synthetic import CONTAINER, png, write_epub

FIRST = """Ada Bram Cleo Dov Esme Farid Greta Hugo Ines Jun Kofi Lena Mateo Nia Omar Priya Quinn
Rosa Soren Tamsin Uma Viktor Wen Ximena Yusuf Zora Émile Ørjan Siobhán Łukasz""".split()
LAST = """Abara Bellweather Castellanos Dubois Eriksen Fairweather Gallo Haddad Iwasaki Jansen
Kowalczyk Lindqvist Moreau Nakamura Okafor Petrov Quist Rahman Sato Thorne Ueda Valdés
Whitlock Xu Yilmaz Zeller Ångström Ó Briain""".split()
WORDS = """Atlas Beacon Cartographer Daughters Embers Fathom Glass Harbour Iron Juniper Kingdom
Lantern Meridian Nightfall Orchard Pilgrim Quarry Riverlight Salt Tidewater Undertow Vesper
Winter Yarrow Zenith Archive Bone Cinder Drift Echo Feather Garden Hollow Ivory Kestrel
Lodestar Mirror Northern Oracle Paper Quiet Raven Silent Thousand Untold Velvet Wandering""".split()
PATTERNS = ["The {a} of {b}", "{a} and {b}", "A {a} {b}", "{a}", "The {a}", "{a} in the {b}"]


def book_opf(i: int, title: str, author: str, file_as: str, series: tuple[str, int] | None) -> str:
    collection = ""
    if series:
        collection = (
            f'<meta property="belongs-to-collection" id="c1">{series[0]}</meta>'
            f'<meta refines="#c1" property="collection-type">series</meta>'
            f'<meta refines="#c1" property="group-position">{series[1]}</meta>'
        )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:0193f0a0-0000-7000-8000-{i:012x}</dc:identifier>
    <dc:title>{title}</dc:title>
    <dc:creator id="a1">{author}</dc:creator>
    <meta refines="#a1" property="file-as">{file_as}</meta>
    <meta refines="#a1" property="role" scheme="marc:relators">aut</meta>
    <dc:language>en</dc:language>
    <dc:publisher>Yuga Large Library</dc:publisher>
    <dc:description>Synthetic book {i} for performance tests: {title}, by {author}.</dc:description>
    {collection}
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="text/ch3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/><itemref idref="ch2"/><itemref idref="ch3"/></spine>
</package>
"""


NAV = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><title>Contents</title></head>
<body><nav epub:type="toc"><ol>
  <li><a href="text/ch1.xhtml">One</a></li>
  <li><a href="text/ch2.xhtml">Two</a></li>
  <li><a href="text/ch3.xhtml">Three</a></li>
</ol></nav></body></html>
"""


def chapter(rng: random.Random, n: int) -> bytes:
    paragraphs = "\n".join(
        "<p>" + " ".join(rng.choice(WORDS).lower() for _ in range(60)) + ".</p>" for _ in range(25)
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head><title>Chapter {n}</title></head>
<body><h1>Chapter {n}</h1>
{paragraphs}
</body></html>
""".encode()


def main() -> None:
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    out = Path(sys.argv[1])
    count = int(sys.argv[2]) if len(sys.argv) > 2 else 5000
    rng = random.Random(count)
    authors = [(f, l) for f in FIRST for l in LAST]
    rng.shuffle(authors)
    authors = authors[: max(1, count // 6)]
    titles: set[str] = set()

    for i in range(count):
        first, last = rng.choice(authors)
        # Distinct titles while they last (there are about 9,000), then repeats.
        for _ in range(20):
            title = rng.choice(PATTERNS).format(a=rng.choice(WORDS), b=rng.choice(WORDS))
            if title not in titles:
                break
        titles.add(title)
        series = (f"{rng.choice(WORDS)} Cycle", rng.randint(1, 7)) if rng.random() < 0.3 else None
        folder = out / f"{last}, {first}"
        if series:
            folder /= series[0]
        folder.mkdir(parents=True, exist_ok=True)
        cover = png(600, 900, (rng.randrange(256), rng.randrange(256), rng.randrange(256)))
        write_epub(
            folder / f"{title} ({i}).epub",
            [
                ("mimetype", b"application/epub+zip"),
                ("META-INF/container.xml", CONTAINER.encode()),
                ("OEBPS/content.opf", book_opf(i, title, f"{first} {last}", f"{last}, {first}", series).encode()),
                ("OEBPS/nav.xhtml", NAV.encode()),
                ("OEBPS/images/cover.png", cover),
                *[(f"OEBPS/text/ch{n}.xhtml", chapter(rng, n)) for n in (1, 2, 3)],
            ],
        )
    print(f"wrote {count} books to {out}")


if __name__ == "__main__":
    main()
