"""The relay book: a made-up EPUB 3 long enough to have real pages on every
device, where each paragraph starts with a mark that names it.

"K305" is chapter 3, paragraph 5. The marks are what makes the test work: the
text on a device's screen says which paragraphs it shows, so "where is this
device" is read off its screen, the same way for all four of them.
"""

from __future__ import annotations

import re
import sys
import zipfile
from pathlib import Path
from xml.dom import minidom

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "annotation-sync"))

from book import CONTAINER, chapter_xhtml  # noqa: E402

TITLE = "Lantern Relay E2E"
AUTHOR = "Sync Fixture"
CHAPTER_TITLES = ["Low Tide", "Paper Boats", "The Glass Ferry", "Salt Market", "Night Signals", "Far Shore"]
PARAGRAPHS = 30  # in each chapter
SECONDS = 2  # for each paragraph, in a readaloud
MARK = re.compile(r"\bK([1-6])([0-3]\d)\b")

WHO = ["the ferry pilot", "a lamp keeper", "the net mender", "an old surveyor", "the baker's sister",
       "a quiet cartographer", "the harbor clerk"]
DID = ["counted the lanterns along the pier", "folded a paper boat from the morning notice",
       "wrote the tide in a green ledger", "carried a crate of oranges up the steps",
       "tuned the radio to a distant station", "painted a number on the smallest hull",
       "left a kettle singing on the stove", "traced the coast with a dry brush"]
WHILE = ["while rain gathered over the hills", "before the first bell of the day", "as gulls argued over the crusts",
         "until the fog lifted from the moorings", "while the market opened its shutters"]
THEN = ["Nobody on the quay looked up.", "The dog slept through all of it.", "Later the wind turned to the east.",
        "It took the whole afternoon.", "Someone waved from the far bank.", "The water stayed perfectly still."]


def mark(chapter: int, paragraph: int) -> str:
    return f"K{chapter}{paragraph:02d}"


def index_of(chapter: int, paragraph: int) -> int:
    """A paragraph's place in the whole book, from 0."""
    return (chapter - 1) * PARAGRAPHS + paragraph - 1


def name_of(index: int) -> str:
    """The mark of the paragraph at `index`."""
    return mark(index // PARAGRAPHS + 1, index % PARAGRAPHS + 1)


def paragraph_text(chapter: int, paragraph: int) -> str:
    n = index_of(chapter, paragraph)
    return (f"{mark(chapter, paragraph)} {WHO[n % len(WHO)].capitalize()} {DID[n % len(DID)]} "
            f"{WHILE[n % len(WHILE)]}. {THEN[n % len(THEN)]}")


def chapter_document(chapter: int) -> str:
    text = chapter_xhtml(CHAPTER_TITLES[chapter - 1],
                         [paragraph_text(chapter, p) for p in range(1, PARAGRAPHS + 1)])
    # Listening saves the id of what is being read out.
    return re.sub(r"<p>(K\d+)", r'<p id="\1">\1', text)


def marks_in(text: str) -> list[int]:
    """The paragraphs whose first word is in `text`, in book order."""
    return sorted({index_of(int(c), int(p)) for c, p in MARK.findall(text) if 1 <= int(p) <= PARAGRAPHS})


def _offsets(chapter: int) -> tuple[list[int], int]:
    """Where each paragraph starts in the chapter's text, and the text's
    length, counted the way the server counts its #char= references: every
    character of the body's text nodes, whitespace included."""
    body = minidom.parseString(chapter_document(chapter).encode()).getElementsByTagName("body")[0]
    starts: list[int] = []
    count = 0

    def walk(node) -> None:
        nonlocal count
        if node.nodeType == node.TEXT_NODE:
            count += len(node.data)
            return
        if node.nodeName == "p":
            starts.append(count)
        for child in node.childNodes:
            walk(child)

    walk(body)
    return starts, count


OFFSETS = {c: _offsets(c) for c in range(1, len(CHAPTER_TITLES) + 1)}


def paragraph_at_char(chapter: int, char: int) -> int:
    """The paragraph (its place in the book) that holds a #char= offset."""
    starts, _ = OFFSETS[chapter]
    before = [i for i, start in enumerate(starts) if start <= char]
    return index_of(chapter, (before[-1] if before else 0) + 1)


def paragraph_at_progression(chapter: int, progression: float) -> int:
    """The same, from how far through the chapter a position says it is."""
    return paragraph_at_char(chapter, int(progression * OFFSETS[chapter][1]))


def listening_locator(name: str) -> dict:
    """The position the app saves while it reads the paragraph `name` out."""
    chapter, paragraph = int(name[1]), int(name[2:])
    starts, length = OFFSETS[chapter]
    before = sum(OFFSETS[c][1] for c in range(1, chapter))
    whole = sum(size for _, size in OFFSETS.values())
    char = starts[paragraph - 1]
    return {"href": f"OEBPS/ch{chapter}.xhtml", "type": "application/xhtml+xml",
            "locations": {"fragments": [name], "progression": char / length,
                          "totalProgression": (before + char) / whole}}


def overlay(chapter: int) -> str:
    """What is read out when: SECONDS for each paragraph."""
    pars = "\n      ".join(
        f'<par id="p{p}"><text src="../ch{chapter}.xhtml#{mark(chapter, p)}"/>'
        f'<audio src="../Audio/ch{chapter}.mp3" clipBegin="{(p - 1) * SECONDS}s" clipEnd="{p * SECONDS}s"/></par>'
        for p in range(1, PARAGRAPHS + 1))
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0">
  <body>
    <seq id="ch{chapter}_overlay" epub:textref="../ch{chapter}.xhtml" epub:type="chapter">
      {pars}
    </seq>
  </body>
</smil>
"""


def make_book(path: Path, audio: Path | None = None) -> Path:
    """With `audio`, an MP3 as long as a chapter, a readaloud."""
    chapters = range(1, len(CHAPTER_TITLES) + 1)
    items = "\n    ".join(
        f'<item id="ch{i}" href="ch{i}.xhtml" media-type="application/xhtml+xml"'
        + (f' media-overlay="ch{i}_overlay"' if audio else "") + "/>" for i in chapters)
    durations = ""
    if audio:
        items += "".join(f"""
    <item id="ch{i}_overlay" href="MediaOverlays/ch{i}.smil" media-type="application/smil+xml"/>
    <item id="ch{i}_audio" href="Audio/ch{i}.mp3" media-type="audio/mpeg"/>""" for i in chapters)
        length = PARAGRAPHS * SECONDS
        durations = f'\n    <meta property="media:duration">{length * len(chapters)}s</meta>' + "".join(
            f'\n    <meta property="media:duration" refines="#ch{i}_overlay">{length}s</meta>' for i in chapters)
    spine = "\n    ".join(f'<itemref idref="ch{i}"/>' for i in chapters)
    toc = "".join(f'<li><a href="ch{i}.xhtml">{CHAPTER_TITLES[i - 1]}</a></li>' for i in chapters)
    opf = f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:5b0c5e57-e2e0-4c0d-9a51-7e2e0a7a000{3 if audio else 2}</dc:identifier>
    <dc:title>{TITLE}{" Aloud" if audio else ""}</dc:title>
    <dc:creator>{AUTHOR}</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-12-22T00:00:00Z</meta>{durations}
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    {items}
  </manifest>
  <spine>
    {spine}
  </spine>
</package>
"""
    nav = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Contents</title></head>
  <body>
    <nav epub:type="toc"><ol>{toc}</ol></nav>
  </body>
</html>
"""
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", CONTAINER, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/content.opf", opf, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr("OEBPS/nav.xhtml", nav, compress_type=zipfile.ZIP_DEFLATED)
        for i in chapters:
            z.writestr(f"OEBPS/ch{i}.xhtml", chapter_document(i), compress_type=zipfile.ZIP_DEFLATED)
            if audio:
                z.writestr(f"OEBPS/MediaOverlays/ch{i}.smil", overlay(i), compress_type=zipfile.ZIP_DEFLATED)
                z.write(audio, f"OEBPS/Audio/ch{i}.mp3")
    return path
