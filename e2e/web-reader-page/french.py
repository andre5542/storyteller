#!/usr/bin/env python3
"""The web interface in French, with the pages that only the fork has.

It sets the language to French, opens the pages and looks for a text that
has no French: the server marks those with "Missing message". One night of
reading and one highlight give the pages something to show."""
from __future__ import annotations

import argparse
import re
import sys
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent / "position-relay"), str(HERE.parent / "annotation-sync")]

import relay_book as book  # noqa: E402
from server import Server  # noqa: E402
from x3 import log_picture  # noqa: E402

PAGES = {
    "home": ("/v3", "Accueil"),
    "stats": ("/v3/stats", "Temps de lecture et d’écoute"),
    "sync-log": ("/v3/stats/sync-log", "Journal de synchronisation"),
    "highlights": ("/v3/highlights", "Passages surlignés"),
    "settings": ("/v3/settings?tab=server", "Version du serveur"),
}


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
        server.import_book(book.make_book(out / f"{book.TITLE}.epub"))
        server.request("PUT", "/api/v3/stats/sessions", {"sessions": [
            {"uuid": str(uuid.uuid4()), "book": server.book_uuid, "kind": "read", "format": "ebook",
             "device": {"id": f"urn:uuid:{uuid.uuid4()}", "name": "Liseuse"},
             "started": "2026-01-05T20:00:00.000Z", "ended": "2026-01-05T21:30:00.000Z",
             "seconds": 5000, "utcOffset": 0, "startProgression": 0.1, "endProgression": 0.3}]})
        server.request("POST", f"/api/v2/books/{server.book_uuid}/positions",
                       {"locator": book.listening_locator("K225"), "timestamp": 1767646800000})
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            context = browser.new_context(viewport={"width": 1100, "height": 750}, locale="fr-CA")
            context.add_init_script(
                "localStorage.setItem('storyteller_dismissed_changelog_version', '9999.0.0')")
            context.add_cookies([{"name": "st_token", "value": server.token, "url": server.base}])
            tab = context.new_page()
            tab.goto(f"{server.base}/v3", wait_until="networkidle", timeout=90000)
            while (understood := tab.get_by_role("button", name=re.compile("Got it|Compris"))).count():
                understood.first.click()
                tab.wait_for_timeout(1500)
            context.add_cookies([{"name": "locale", "value": "fr", "url": server.base}])
            for name, (path, text) in PAGES.items():
                response = tab.goto(f"{server.base}{path}", wait_until="networkidle", timeout=90000)
                tab.wait_for_timeout(2500)
                shot = out / f"french-{name}.png"
                tab.screenshot(path=str(shot))
                log_picture(shot, 1000, 80)
                html = tab.content()
                missing = sorted(set(re.findall(r"Missing message: ([\w.]+)", html)))
                if not response or not response.ok:
                    wrong.append(f"{name}: the server answered {response and response.status}")
                if text not in tab.inner_text("body"):
                    wrong.append(f"{name}: no “{text}”")
                if missing or "__fallback__" in html:
                    wrong.append(f"{name}: no French for {', '.join(missing) or 'a text'}")
                print(f"{name}: opened", flush=True)
            browser.close()
    finally:
        server.stop()

    print("\n".join(wrong) or "Every page is in French.")
    return 1 if wrong else 0


if __name__ == "__main__":
    sys.exit(main())
