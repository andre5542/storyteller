#!/usr/bin/env python3
"""Import from the server, in Chrome: an ebook and its audio from two folders
become one book, and a file that does not work is named in the window."""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent / "position-relay"), str(HERE.parent / "annotation-sync")]

import relay_book as book  # noqa: E402
from server import CONTAINER, Server  # noqa: E402
from x3 import log_picture  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)

    from playwright.sync_api import sync_playwright

    server = Server(args.image, out / "server-data")
    wrong: list[str] = []
    server.start()
    try:
        server.create_admin()
        server.login()
        shelf = server.data / "nas"
        for name in ("ebooks", "audio", "broken"):
            (shelf / name).mkdir(parents=True)
        epub = book.make_book(shelf / "ebooks" / "lantern.epub")
        (shelf / "ebooks" / "lantern-again.epub").write_bytes(epub.read_bytes())
        (shelf / "broken" / "not-really-audio.mp3").write_bytes(b"This is not audio. " * 200)
        made = subprocess.run(
            ["docker", "exec", CONTAINER, "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=300",
             "-t", "20", "/data/nas/audio/lantern.mp3"], capture_output=True, text=True)
        if made.returncode:
            raise RuntimeError(f"no test audio: {made.stderr}")

        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            context = browser.new_context(viewport={"width": 1100, "height": 800})
            context.add_init_script(
                "localStorage.setItem('storyteller_dismissed_changelog_version', '9999.0.0')")
            context.add_cookies([{"name": "st_token", "value": server.token, "url": server.base}])
            tab = context.new_page()
            # The server's one-time notices open one after the other, at any moment after a page loads
            tab.add_locator_handler(tab.get_by_role("button", name="Got it").first,
                                    lambda button: button.click(), no_wait_after=True)

            def picture(name: str) -> None:
                tab.wait_for_timeout(800)
                shot = out / f"import-{name}.png"
                tab.screenshot(path=str(shot))
                log_picture(shot, 1000, 80)

            def pick(files: list[str]):
                """Opens the window and picks files, each from its own folder."""
                tab.goto(f"{server.base}/v3/books", wait_until="networkidle", timeout=90000)
                tab.get_by_role("button", name="Add Book").first.click()
                tab.get_by_text(re.compile("Import Book from server", re.I)).first.click()
                window = tab.get_by_role("dialog")
                window.wait_for(timeout=15000)
                for file in files:
                    window.get_by_role("button", name="Go to data directory").click(timeout=15000)
                    for step in ("nas", *file.split("/")):
                        window.locator("button", has_text=re.compile(rf"^\s*{re.escape(step)}")).last.click(
                            timeout=15000)
                return window

            try:
                window = pick(["ebooks/lantern.epub", "audio/lantern.mp3"])
                picture("two-folders")
                window.get_by_role("button", name="Import", exact=True).click()
                window.wait_for(state="hidden", timeout=120000)
                books = server.request("GET", "/api/v2/books")
                have = [(b["title"], bool(b.get("ebook")), bool(b.get("audiobook"))) for b in books]
                print("after the first import:", have, flush=True)
                if have != [(book.TITLE, True, True)]:
                    wrong.append(f"two folders: {len(books)} book(s), not one with ebook and audio: {have}")
                picture("one-book")

                window = pick(["ebooks/lantern-again.epub", "broken/not-really-audio.mp3"])
                window.get_by_role("button", name="Import", exact=True).click()
                window.get_by_text("not every file worked").wait_for(timeout=120000)
                picture("broken-file")
                said = window.inner_text()
                if "not-really-audio.mp3" not in said:
                    wrong.append(f"broken file: the window does not name it: {said[:600]}")
            except Exception:
                picture("stopped")
                raise
            browser.close()
    finally:
        server.dump_logs(out / "server.log")
        server.stop()

    print("\n".join(wrong) or "One book from two folders, and the broken file is named.")
    return 1 if wrong else 0


if __name__ == "__main__":
    sys.exit(main())
