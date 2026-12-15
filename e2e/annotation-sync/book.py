"""The test book: a small EPUB 3 with three chapters of plain text.

Each paragraph is unique, so a quote finds one place in the book, and the
lines the tests select are short paragraphs of their own:

  * MARKER_WORD is a paragraph of one word at the top of chapter 1, for the
    app's long-press (which selects one word).
  * KOREADER_QUOTE is a one-line paragraph KOReader highlights whole, so the
    app can tap anywhere on it to open the highlight.
  * KOREADER_OFFLINE_QUOTE is in chapter 3, highlighted while offline.
"""

from __future__ import annotations

import zipfile
from pathlib import Path

TITLE = "Harbor Lights E2E"
AUTHOR = "Sync Fixture"
MARKER_WORD = "Quixotically"
KOREADER_QUOTE = "Seventeen gulls circled the harbor before breakfast."
KOREADER_OFFLINE_QUOTE = "Copper kettles sang on every stove along the quay."
CHAPTERS = [
    ("Harbor Lights", [
        MARKER_WORD,
        KOREADER_QUOTE,
        "The keeper wrote the weather in a green ledger every morning.",
        "Fog rolled in from the east and settled over the moorings.",
        "A ferry horn sounded twice and the dock workers waved back.",
        "Nets dried on the railings while the tide went slowly out.",
        "Lanterns swung from the mastheads of the fishing boats.",
        "Children raced along the breakwater chasing their own shadows.",
    ]),
    ("Northern Orchard", [
        "Apple trees leaned toward the old stone wall in neat rows.",
        "Bees moved between the blossoms without any hurry at all.",
        "A ladder rested against the tallest pear tree near the gate.",
        "Baskets of windfall fruit waited by the cider press.",
        "The orchard dog slept in the shade of the tool shed.",
        "Rain clouds gathered over the hills but never arrived.",
    ]),
    ("Copper Kettle", [
        KOREADER_OFFLINE_QUOTE,
        "Bread cooled on wide shelves beside the bakery window.",
        "The market opened at dawn with crates of bright vegetables.",
        "A fiddler played reels outside the harbor master's office.",
        "Gulls argued over crusts behind the fish auction hall.",
        "Evening light turned the warehouse windows to gold.",
    ]),
]

CONTAINER = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"""


def chapter_xhtml(title: str, paragraphs: list[str]) -> str:
    body = "\n".join(f"    <p>{p}</p>" for p in paragraphs)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>{title}</title></head>
  <body>
    <h1>{title}</h1>
{body}
  </body>
</html>
"""


def make_book(path: Path) -> Path:
    items, spine, nav = [], [], []
    for i, (title, _) in enumerate(CHAPTERS, 1):
        items.append(f'<item id="ch{i}" href="ch{i}.xhtml" media-type="application/xhtml+xml"/>')
        spine.append(f'<itemref idref="ch{i}"/>')
        nav.append(f'<li><a href="ch{i}.xhtml">{title}</a></li>')
    opf = f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:5b0c5e57-e2e0-4c0d-9a51-7e2e0a7a0001</dc:identifier>
    <dc:title>{TITLE}</dc:title>
    <dc:creator>{AUTHOR}</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-12-15T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    {chr(10).join(items)}
  </manifest>
  <spine>
    {chr(10).join(spine)}
  </spine>
</package>
"""
    nav_doc = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Contents</title></head>
  <body>
    <nav epub:type="toc"><ol>{''.join(nav)}</ol></nav>
  </body>
</html>
"""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", CONTAINER, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/content.opf", opf, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/nav.xhtml", nav_doc, compress_type=zipfile.ZIP_DEFLATED)
        for i, (title, paragraphs) in enumerate(CHAPTERS, 1):
            z.writestr(f"OEBPS/ch{i}.xhtml", chapter_xhtml(title, paragraphs), compress_type=zipfile.ZIP_DEFLATED)
    return path


if __name__ == "__main__":
    import sys

    print(make_book(Path(sys.argv[1] if len(sys.argv) > 1 else "harbor-lights.epub")))
