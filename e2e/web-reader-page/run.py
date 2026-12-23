#!/usr/bin/env python3
"""The web reader opens a book on the page that holds the saved place.

The made-up book of the position relay has a paragraph id on every paragraph
and chapters of two pages in this window. Each case saves a place the way
another device does, opens the book in Chrome and looks for the paragraph on
screen. No emulator, so it takes a few minutes. See README.md."""
from __future__ import annotations

import argparse
import copy
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent / "position-relay"), str(HERE.parent / "annotation-sync")]

import relay_book as book  # noqa: E402
from devices import Web  # noqa: E402
from server import Server  # noqa: E402

# The first two are at the start of a second page: they were on the first one
# until the reader's font size reached the chapter.
PLACES = ["K219", "K119", "K225", "K325", "K528", "K203", "K414"]


def saved_places(name: str) -> list[tuple[str, dict]]:
    """A paragraph as the app saves it while listening, with its id, and as an
    e-reader does, with only how much of the chapter's text comes before it.
    That one is a little into the paragraph, not between two of them."""
    listening = book.listening_locator(name)
    counted = copy.deepcopy(listening)
    del counted["locations"]["fragments"]
    counted["locations"]["progression"] += 0.005
    return [("by its id", listening), ("by how far", counted)]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)

    server = Server(args.image, out / "server-data")
    lines = ["| Saved place | Page on screen | |", "| --- | --- | --- |"]
    wrong = 0
    server.start()
    try:
        server.create_admin()
        server.login()
        server.import_book(book.make_book(out / f"{book.TITLE}.epub"))
        web = Web(out, server)
        for name in PLACES:
            for how, locator in saved_places(name):
                server.request("POST", f"/api/v2/books/{server.book_uuid}/positions",
                               {"locator": locator, "timestamp": int(time.time() * 1000)})
                page = [book.name_of(i) for i in web.visit(f"{name}-{how.replace(' ', '-')}").opened]
                ok = name in page
                wrong += not ok
                shown = f"{page[0]} to {page[-1]}" if page else "nothing"
                lines.append(f"| {name}, {how} | {shown} | {'✅' if ok else '❌'} |")
                print(lines[-1], flush=True)
    finally:
        server.stop()

    lines.append(f"\n{'Every place opened on its page.' if not wrong else f'{wrong} opened on the wrong page.'}")
    report = "## Web reader: opens on the right page\n\n" + "\n".join(lines) + "\n"
    (out / "report.md").write_text(report)
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as f:
            f.write(report)
    print(lines[-1])
    return 1 if wrong else 0


if __name__ == "__main__":
    sys.exit(main())
