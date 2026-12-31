#!/usr/bin/env python3
"""End-to-end test of the unified reading stats: KOReader (desktop emulator
with the Storyteller plugin), the X3 (CrossInk simulator) and the Storyteller
app (Android emulator) each read the test book for a minute or so and send
the time to one Storyteller server built from this branch. Then the web Stats
page and the app's Stats screen should show all three. Every step keeps
screenshots, for people to see what each device shows.

It reuses the highlight sync test's server, devices and helpers
(e2e/annotation-sync). See README.md for the steps and how to run it.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import sqlite3
import sys
import time
import urllib.parse
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
SHARED = HERE.parent / "annotation-sync"
sys.path.insert(0, str(SHARED))

_spec = importlib.util.spec_from_file_location("annotation_run", SHARED / "run.py")
annotation_run = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(annotation_run)

import book  # noqa: E402

# Seconds on each page. Every device drops sessions shorter than 30 seconds,
# and KOReader and the app count at most two minutes per page. Three devices
# reading four pages each make a little over the 5-minute streak minimum.
PAGE_SECONDS = 30
PAGES = 4


class Report(annotation_run.Report):
    title = "# Reading stats across devices"


class StatsTest(annotation_run.Test):
    def __init__(self, args):
        super().__init__(args)
        self.report = Report(self.out)
        self.shots = self.out / "screens"
        self.shots.mkdir(parents=True, exist_ok=True)

    # -- helpers -------------------------------------------------------------
    def sessions(self) -> list[dict]:
        """Every reading session the server holds, from its database."""
        with self.server.db() as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                "SELECT uuid, book_uuid, kind, format, device_name, started, ended, seconds, pages "
                "FROM reading_session ORDER BY started").fetchall()
        sessions = [dict(r) for r in rows]
        (self.out / "server-sessions.json").write_text(json.dumps(sessions, indent=2))
        return sessions

    def device_sessions(self, word: str) -> list[dict]:
        return [s for s in self.sessions() if word.lower() in (s.get("device_name") or "").lower()]

    def wait_for_sessions(self, word: str, what: str, timeout: float = 90) -> list[dict]:
        deadline = time.monotonic() + timeout
        found = self.device_sessions(word)
        while not found and time.monotonic() < deadline:
            time.sleep(3)
            found = self.device_sessions(word)
        self.report.check(what, bool(found), json.dumps(self.sessions())[:600])
        return found

    def check_session(self, session: dict, device: str, low: int, high: int) -> None:
        self.report.check(f"{device}: the session is reading the test book",
                          session.get("kind") == "read" and session.get("book_uuid") == self.server.book_uuid,
                          json.dumps(session))
        seconds = session.get("seconds") or 0
        self.report.check(f"{device}: the session's time is about what was read ({low}-{high} s)",
                          low <= seconds <= high, f"{seconds} s")

    # -- setup -----------------------------------------------------------------
    def setup(self) -> None:
        super().setup()
        caps = self.server.request("GET", "/api/v2/server/capabilities")
        self.report.check("server offers reading stats", (caps.get("stats") or {}).get("version", 0) >= 1,
                          json.dumps(caps))
        if self.x3:
            # Reading time on: the X3 sends its sessions with every sync.
            path = self.x3.sd / ".crosspoint" / "koreader.json"
            config = json.loads(path.read_text())
            config["syncStats"] = True
            path.write_text(json.dumps(config))

    # -- phases ------------------------------------------------------------------
    def koreader_read(self) -> None:
        r = self.ko_session("download", [{"op": "sync", "label": "first sync"}], open_book=False)
        self.report.check("KOReader downloaded the book through the plugin", r.get("downloaded"))
        menu = self.shots / "koreader-menu.png"
        steps = [{"op": "dismiss"}, {"op": "wait", "seconds": 1}]
        for _ in range(PAGES):
            steps.append({"op": "turn", "after": PAGE_SECONDS})
        steps += [{"op": "statssend"},
                  {"op": "menu", "text": "Storyteller"},
                  {"op": "shot", "path": str(menu)},
                  {"op": "dismiss"}]
        r = self.ko_session("read", steps)
        sent = next((s for s in r.get("steps", []) if s.get("op") == "statssend"), {})
        self.report.check("KOReader sent its reading session", sent.get("kind") == "ok" and sent.get("sent", 0) >= 1,
                          json.dumps(sent))
        found = self.wait_for_sessions("koreader", "server has KOReader's reading session")
        if found:
            self.check_session(found[-1], "KOReader", PAGES * PAGE_SECONDS - 20, PAGES * PAGE_SECONDS + 40)
            self.report.check("KOReader: the session counts its pages", (found[-1].get("pages") or 0) >= PAGES - 1,
                              json.dumps(found[-1]))
        if menu.exists():
            self.show(menu)

    def x3_read(self) -> None:
        # First power-on: a picture of Sync Server, where Include Stats is on.
        self.x3.run("sync-server-settings", [
            "screen What's New 40",
            "key BACK",
            "screen Browse Files",
            "key DOWN", "key DOWN", "key DOWN", "key ENTER",
            "screen Settings.*Sleep Screen 20",
            "key RIGHT", "key RIGHT", "key RIGHT",
            "screen Check for Updates 20",
            *["key DOWN"] * 6,
            "key ENTER",
            "sleep 4",
            "picture x3-sync-server",
            *["key DOWN"] * 9,
            "sleep 2",
            "picture x3-sync-server-stats",
        ])
        # Download the book and read four pages: turning past the last one
        # syncs, which sends the reading session.
        page_steps = []
        for _ in range(PAGES):
            page_steps += [f"sleep {PAGE_SECONDS}", "key RIGHT"]
        self.x3.run("download-and-read", [
            "screen Browse Files 40",
            "key DOWN", "key DOWN", "key ENTER",
            "screen File Transfer.*Storyteller",
            "key ENTER",
            "screen Currently Reading.*All books 30",
            "key DOWN", "key DOWN", "key DOWN", "key ENTER",
            "screen Download all.*Harbor Lights E2E 30",
            "sleep 2",
            "key DOWN", "key ENTER",
            "screen « Back \\| Download \\|.*Harbor Lights E2E 20",
            "key ENTER",
            "screen Open the book now\\?.*Stay [Hh]ere.*Open 90",
            "key DOWN", "key ENTER",
            # KOReader read further, so the open sync may ask which position to
            # keep. On a book never read here it goes there without asking.
            "sync-prompt 60",
            "log Clippings sync finished 120",
            # Back to the first page either way: there have to be pages to read.
            "sleep 5",
            *["key LEFT", "sleep 1"] * 3,
            *page_steps,
            # Turning past the last page opens End of Book, which syncs (and
            # sends the session) a few seconds later; closing the book after
            # that has nothing left to send.
            "wait Clippings sync finished 120",
            "sleep 3",
            "picture x3-reading",
            "key BACK",
            "sleep 3",
            "picture x3-after-sync",
        ])
        log = self.out.glob("x3-*-download-and-read/serial.log")
        lines = [l for p in log for l in p.read_text(errors="replace").splitlines()
                 if "StorytellerStats" in l or "SessionStats" in l]
        print("\n".join("   " + l[:220] for l in lines[-20:]), flush=True)
        self.report.check("X3 says it sent its sessions", any("sent" in l and "StorytellerStats" in l for l in lines),
                          " / ".join(lines[-5:])[:600])
        found = self.wait_for_sessions("crossink", "server has the X3's reading session")
        if found:
            # The fixture is three pages on the X3, so the last turn opens End
            # of Book and the time spent there is not reading.
            self.check_session(found[-1], "X3", (PAGES - 1) * PAGE_SECONDS - 25, PAGES * PAGE_SECONDS + 60)

    def app_read(self) -> None:
        s, app = self.server, self.app
        code = s.device_code()
        s.approve_device(code)
        server = urllib.parse.quote(f"http://10.0.2.2:{s.port}/", safe="")
        app.open_link(f"storyteller://e2e-login?server={server}&device_code={code}")
        app.flow("sign-in", [{"extendedWaitUntil": {"visible": "E2E signed in as e2e", "timeout": 60000}}])
        app.open_link("storyteller:///")
        app.flow("download", [
            {"extendedWaitUntil": {"visible": f"Open details for {book.TITLE}", "timeout": 90000}},
            {"tapOn": f"Open details for {book.TITLE}"},
            {"extendedWaitUntil": {"visible": "Download ebook", "timeout": 30000}},
            {"tapOn": "Download ebook"},
            {"extendedWaitUntil": {"visible": "Remove ebook", "timeout": 120000}},
        ])
        self.app_open_reader()
        # Page turns, a swipe from the right edge each, with time on each page.
        for turn in range(PAGES):
            app.flow(f"turn-{turn + 1}", [
                {"swipe": {"start": "85%, 50%", "end": "15%, 50%", "duration": 300}},
                {"waitForAnimationToEnd": {"timeout": 3000}},
            ])
            time.sleep(PAGE_SECONDS)
        self.show(app.screenshot("app-reading"))
        # Closing the reader ends the session; the app sends it a few seconds later.
        app.flow("close-reader", [*self.show_toolbar_if_hidden(), {"tapOn": "Go back"},
                                  {"waitForAnimationToEnd": {"timeout": 5000}}])
        found = self.wait_for_sessions("storyteller app", "server has the app's reading session", timeout=120)
        if not found:
            app.print_app_log(60)
        if found:
            # Each swipe is a Maestro run of its own, which adds time to every page.
            self.check_session(found[-1], "app", PAGES * PAGE_SECONDS - 25, PAGES * PAGE_SECONDS + 180)
        # The name another device shows when it asks which place to keep
        place = s.request("GET", f"/api/v3/books/{s.book_uuid}/progress?format=ebook")
        self.report.check("app: its place on the server has the app's name",
                          (place.get("device") or {}).get("name") == "Storyteller on Android",
                          json.dumps(place)[:400])

    def final(self) -> None:
        # Each device stamps its sessions with its own UTC offset, and every
        # emulator here runs in UTC. Asking for "today" in another zone fails
        # whenever the run straddles midnight between the two (7 pm to midnight
        # in Toronto), so ask in the zone the devices read in.
        summary = self.server.request("GET", "/api/v3/stats/summary?timeZone=UTC")
        (self.out / "server-summary.json").write_text(json.dumps(summary, indent=2))
        devices = [d.get("deviceName", "") for d in summary.get("devices", [])]
        print("   devices:", devices, flush=True)
        for word, device in (("koreader", self.ko), ("crossink", self.x3), ("storyteller app", self.app)):
            if device:
                self.report.check(f"summary lists the {word} device",
                                  any(word in name.lower() for name in devices), json.dumps(devices))
        self.report.check("summary has today's reading time", (summary.get("today") or {}).get("readSeconds", 0) > 0,
                          json.dumps(summary.get("today")))
        books = summary.get("books") or []
        self.report.check("summary has the book's time from every device that read it",
                          bool(books) and books[0].get("bookUuid") == self.server.book_uuid
                          and len(books[0].get("devices") or []) == sum(1 for d in (self.ko, self.x3, self.app) if d),
                          json.dumps(books)[:600])
        if all((self.ko, self.x3, self.app)) and len(books[0].get("devices") or []) == 3 if books else False:
            self.report.check("today counts toward the streak (over the 5-minute minimum)",
                              (summary.get("streak") or {}).get("todayCounts") is True,
                              json.dumps(summary.get("streak")))

    def time_left(self) -> None:
        """How long the rest of the book takes at the reader's own pace. The
        devices above read for a minute or two, too little to say, so three
        made-up evenings of 10% in 24 minutes are added: 4 hours a book."""
        s = self.server
        path = f"/api/v3/stats/time-left?book={s.book_uuid}&progression="
        self.report.check("time left: nothing on a few pages", s.request("GET", path + "0.5")["read"] is None)
        def evening(day: int, start: float, end: float, seconds: int) -> dict:
            return {"uuid": str(uuid.uuid4()), "book": s.book_uuid, "kind": "read", "format": "ebook",
                    "device": {"id": "urn:uuid:00000000-0000-4000-8000-0000000000e2", "name": "Made-up e-reader"},
                    "started": f"2026-01-0{day}T20:00:00.000Z", "ended": f"2026-01-0{day}T21:00:00.000Z",
                    "seconds": seconds, "utcOffset": 0, "startProgression": start, "endProgression": end}
        sent = s.request("PUT", "/api/v3/stats/sessions", {"sessions": [
            evening(1, 0.0, 0.1, 1440), evening(2, 0.1, 0.2, 1440), evening(3, 0.2, 0.3, 1440),
            # A jump to the last pages, that must not count
            evening(4, 0.3, 0.95, 300)]})
        self.report.check("time left: the made-up evenings are stored",
                          [r["status"] for r in sent["results"]] == ["created"] * 4, json.dumps(sent)[:600])
        got = s.request("GET", path + "0.5")
        # The devices' own minutes, on a book of a few pages, may move it a little.
        self.report.check("time left: about two hours at the middle", 60 <= (got["read"] or 0) <= 130, json.dumps(got))
        self.report.check("time left: reading only", got["listen"] is None, json.dumps(got))
        # A device got to the last page, which marks the book as read. For the
        # pictures it is being read again.
        reading = next(x["uuid"] for x in s.request("GET", "/api/v2/statuses") if x["name"] == "Reading")
        s.request("PUT", f"/api/v2/books/{s.book_uuid}/status", {"status": reading})

    def web_read(self) -> None:
        """Turns pages in the web reader and leaves it for another page, the way
        a tab closes: the time has to be sent on the way out."""
        from playwright.sync_api import sync_playwright

        base, seconds = self.server.base, 15
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            try:
                context = browser.new_context(viewport={"width": 900, "height": 700}, timezone_id="UTC")
                context.add_init_script(
                    "localStorage.setItem('storyteller_dismissed_changelog_version', '9999.0.0')")
                context.add_cookies([{"name": "st_token", "value": self.server.token, "url": base}])
                page = context.new_page()
                page.on("console", lambda m: print(f"   web {m.type}: {m.text[:200]}", flush=True)
                        if m.type == "error" else None)
                page.goto(f"{base}/v3/books/{self.server.book_uuid}/read?mode=epub", timeout=90000)
                page.wait_for_selector("iframe", state="attached", timeout=60000)
                page.wait_for_timeout(5000)
                # The other devices left it at the end, so the pages turn back,
                # and once forward: at the start a book has no time left to show
                for key in ("ArrowLeft", "ArrowLeft", "ArrowRight"):
                    page.wait_for_timeout(seconds * 1000)
                    page.keyboard.press(key)
                page.wait_for_timeout(seconds * 1000)
                shot = self.shots / "web-reading.png"
                page.screenshot(path=str(shot))
                page.goto(base + "/v3/stats", timeout=90000)
                page.wait_for_timeout(2000)
            finally:
                browser.close()
        self.show(shot)
        found = self.wait_for_sessions("web reader", "server has the web reader's reading session", timeout=20)
        if found:
            self.check_session(found[-1], "web reader", 4 * seconds - 10, 4 * seconds + 20)
            self.report.check("web reader: the session counts its pages", (found[-1].get("pages") or 0) >= 1,
                              json.dumps(found[-1]))
            self.report.check("web reader: one session, with the browser's name",
                              len(found) == 1 and found[0].get("device_name") == "Web reader (Chrome)",
                              json.dumps(found))

    # -- pictures ------------------------------------------------------------------
    def pictures(self) -> None:
        """The Stats page on the web and the Stats screen in the app. Best
        effort: a picture that fails is reported and the checks stand."""
        for name, device, fn in (("web", True, self.pictures_web), ("app", self.app, self.pictures_app)):
            if not device:
                continue
            print(f"== pictures: {name}", flush=True)
            try:
                fn()
            except Exception as exc:  # noqa: BLE001 - pictures only
                print(f"   no {name} pictures: {exc!r}", flush=True)

    def pictures_web(self) -> None:
        from playwright.sync_api import sync_playwright

        base = self.server.base
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            try:
                context = browser.new_context(viewport={"width": 1280, "height": 1000}, timezone_id="UTC")
                context.add_init_script(
                    "localStorage.setItem('storyteller_dismissed_changelog_version', '9999.0.0')")
                context.add_cookies([{"name": "st_token", "value": self.server.token, "url": base}])
                page = context.new_page()
                page.goto(base + "/v3/stats", wait_until="networkidle", timeout=90000)
                page.wait_for_timeout(3000)
                for _ in range(4):
                    if not page.locator("[role=dialog]").count():
                        break
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(1000)
                shot = self.shots / "web-stats.png"
                page.screenshot(path=str(shot), full_page=True)
                body = page.inner_text("body")
                self.report.check("web Stats page shows the reading time", "Current streak" in body, body[:300])
                self.show(shot)
                page.goto(base + f"/v3/books/{self.server.book_uuid}", wait_until="networkidle", timeout=90000)
                page.wait_for_timeout(3000)
                shot = self.shots / "web-book.png"
                page.screenshot(path=str(shot))
                line = page.locator("[data-time-left]")
                self.report.check("web book page shows the time left",
                                  line.count() > 0 and "left to read" in line.first.inner_text(), page.inner_text("body")[:300])
                self.show(shot)
            finally:
                browser.close()

    def pictures_app(self) -> None:
        app = self.app
        app.open_link("storyteller://stats")
        app.flow("stats-screen", [{"extendedWaitUntil": {"visible": "Current streak.*", "timeout": 30000}}])
        time.sleep(2)
        top = app.screenshot("app-stats")
        self.show(top)
        app.flow("stats-scroll", [{"scroll": {}}, {"waitForAnimationToEnd": {"timeout": 3000}}])
        time.sleep(1)
        self.show(app.screenshot("app-stats-books"))
        # The book's own page, with the time left at this pace.
        app.open_link(f"storyteller://book/{self.server.book_uuid}")
        app.flow("book-page", [
            {"extendedWaitUntil": {"visible": "Remove ebook", "timeout": 30000}},
            # Pull to refresh, for the status set above
            {"swipe": {"start": "50%, 25%", "end": "50%, 80%", "duration": 600}},
            {"extendedWaitUntil": {"visible": ".*left to read, at your pace", "timeout": 30000}},
        ])
        self.show(app.screenshot("app-book"))
        # Also reachable from the home menu.
        app.open_link("storyteller:///")
        app.flow("home-menu", [
            {"extendedWaitUntil": {"visible": "Open home menu", "timeout": 30000}},
            {"tapOn": "Open home menu"},
            {"extendedWaitUntil": {"visible": "Reading stats", "timeout": 10000}},
        ])
        self.show(app.screenshot("app-home-menu"))

    def collect(self) -> None:
        """Copies every picture into screens/, so the artifact has one folder."""
        import shutil

        for pattern in ("app-stats*.png", "app-book.png", "app-reading.png", "app-home-menu.png", "x3-*/x3-*.png"):
            for path in self.out.glob(pattern):
                shutil.copy(path, self.shots / path.name)

    def run(self) -> int:
        try:
            self.phase("setup", self.setup)
            if self.report.failed:
                return 1
            plan = [("1 KOReader: read four pages, send", self.ko, self.koreader_read),
                    ("2 X3: settings, download, read four pages, sync", self.x3, self.x3_read),
                    ("3 App: download, read four pages", self.app, self.app_read),
                    ("4 Server: the summary adds them up", True, self.final),
                    ("5 Server: the time left at this pace", True, self.time_left),
                    ("6 Web reader: turn pages, leave", True, self.web_read)]
            for name, device, fn in plan:
                if device:
                    self.phase(name, fn)
                else:
                    print(f"\n######## {name}: skipped (device not set up)", flush=True)
            print("\n######## 7 Pictures", flush=True)
            self.report.phase = "7 Pictures"
            self.pictures()
            self.collect()
        finally:
            try:
                self.server.dump_logs(self.out / "server.log")
            except Exception:  # noqa: BLE001
                pass
            print("\n" + self.report.write(), flush=True)
            if not self.args.keep_server:
                self.server.stop()
        return 1 if self.report.failed else 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--image", required=True, help="Storyteller server Docker image")
    p.add_argument("--out", default="e2e-out")
    p.add_argument("--koreader", help="extracted KOReader AppImage folder (squashfs-root)")
    p.add_argument("--plugin", help="storyteller.koplugin folder")
    p.add_argument("--crossink", help="CrossInk checkout (for tools/regression/run.py)")
    p.add_argument("--x3-program", help="built CrossInk simulator (.pio/build/simulator/program)")
    p.add_argument("--apk", help="Storyteller APK built with EXPO_PUBLIC_E2E=1")
    p.add_argument("--package", default="io.github.andre5542.storyteller")
    p.add_argument("--keep-server", action="store_true")
    return StatsTest(p.parse_args()).run()


if __name__ == "__main__":
    sys.exit(main())
