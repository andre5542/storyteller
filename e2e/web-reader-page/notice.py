#!/usr/bin/env python3
"""A server built from the fork does not ask for the original's releases.

It opens the home page, waits where the notice would appear, and then reads
Settings > Changelog, which has to list those releases: without them the first
check would prove nothing. See README.md."""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "annotation-sync"))

from server import Server  # noqa: E402
from x3 import log_picture  # noqa: E402

NOTICE = "A new version ("


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)

    from playwright.sync_api import sync_playwright

    server = Server(args.image, out / "server-data")
    server.start()
    try:
        server.create_admin()
        server.login()
        deadline = time.monotonic() + 90
        while not (releases := server.request("GET", "/api/v2/changelog?component=web")):
            if time.monotonic() > deadline:
                print("The server got no releases from GitLab.")
                return 1
            time.sleep(3)
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            context = browser.new_context(viewport={"width": 1100, "height": 750})
            context.add_cookies([{"name": "st_token", "value": server.token, "url": server.base}])
            tab = context.new_page()
            tab.goto(f"{server.base}/v3", wait_until="networkidle", timeout=90000)
            tab.wait_for_timeout(8000)
            tab.screenshot(path=str(out / "notice-home.png"))
            announced = tab.get_by_text(NOTICE).count() > 0
            tab.goto(f"{server.base}/v3/settings?tab=changelog", wait_until="networkidle", timeout=90000)
            newest = releases[0]["version"]
            tab.get_by_text(f"v{newest}", exact=True).first.wait_for(timeout=30000)
            tab.screenshot(path=str(out / "notice-changelog.png"))
            told = tab.get_by_text("This server runs the fork").count() > 0
            browser.close()
    finally:
        server.stop()

    for name in ("home", "changelog"):
        log_picture(out / f"notice-{name}.png", 1000, 80)
    print(f"newest release of the original: {newest}")
    print(f"the home page announces it: {'yes, wrong' if announced else 'no'}")
    print(f"the changelog says that this is the fork: {'yes' if told else 'no, wrong'}")
    return 1 if announced or not told else 0


if __name__ == "__main__":
    sys.exit(main())
