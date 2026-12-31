#!/usr/bin/env python3
"""End-to-end test of highlight and bookmark sync between KOReader (desktop
emulator + the Storyteller plugin), the X3 (CrossInk simulator) and the
Storyteller app (Android emulator), all against one Storyteller server built
from this branch. See README.md for what each phase does and how to run it.

Each phase is one device session. A check that fails is recorded and the run
goes on, so one report shows everything that works and everything that
doesn't; the exit status is non-zero if any check failed.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import traceback
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import book  # noqa: E402
from server import PASSWORD, USERNAME, Server  # noqa: E402

CHAPTER_2_START = book.CHAPTERS[1][1][0]
CHAPTER_2_TITLE = book.CHAPTERS[1][0]
CHAPTER_1_TITLE = book.CHAPTERS[0][0]
CHAPTER_3_TITLE = book.CHAPTERS[2][0]


def norm(text: str | None) -> str:
    return " ".join((text or "").split()).strip().rstrip(".").lower()


def same_text(a: str | None, b: str | None) -> bool:
    a, b = norm(a), norm(b)
    return bool(a) and bool(b) and (a in b or b in a)


def maestro_pattern(text: str) -> str:
    """A Maestro regex that finds `text` inside a longer label."""
    head = " ".join(text.split())[:40]
    return ".*" + re.sub(r"([\\.^$|?*+()\[\]{}])", r"\\\1", head) + ".*"


class Report:
    title = "# Highlight and bookmark sync across devices"

    def __init__(self, out: Path):
        self.out = out
        self.rows: list[tuple[str, str, bool, str]] = []
        self.phase = ""

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        self.rows.append((self.phase, name, bool(ok), detail))
        print(f"   [{'PASS' if ok else 'FAIL'}] {name}" + (f": {detail}" if detail and not ok else ""), flush=True)
        return bool(ok)

    def error(self, name: str, exc: BaseException) -> None:
        detail = f"{type(exc).__name__}: {exc}"
        self.check(name, False, detail[:600])
        traceback.print_exc()

    @property
    def failed(self) -> int:
        return sum(1 for r in self.rows if not r[2])

    def write(self) -> str:
        lines = [self.title, "",
                 f"{len(self.rows) - self.failed} of {len(self.rows)} checks passed.", "",
                 "| Phase | Check | Result |", "| --- | --- | --- |"]
        for phase, name, ok, detail in self.rows:
            result = "pass" if ok else "FAIL" + (f": {detail}" if detail else "")
            lines.append(f"| {phase} | {name} | {result.replace('|', '/')} |")
        text = "\n".join(lines) + "\n"
        (self.out / "report.md").write_text(text)
        summary = os.environ.get("GITHUB_STEP_SUMMARY")
        if summary:
            with open(summary, "a") as f:
                f.write(text)
        return text


class Test:
    def __init__(self, args):
        for name in ("koreader", "plugin", "crossink", "x3_program", "apk"):
            if getattr(args, name):
                setattr(args, name, str(Path(getattr(args, name)).resolve()))
        self.args = args
        self.out = Path(args.out).resolve()
        self.out.mkdir(parents=True, exist_ok=True)
        self.report = Report(self.out)
        self.server = Server(args.image, self.out / "server-data")
        self.ko = None
        self.x3 = None
        self.app = None
        self.x3_clips: list[str] = []  # quotes of the X3's own clippings, in order
        self.x3_mark = None  # the X3's own bookmark, as its bookmark file has it
        self.x3_bookmark: str | None = None  # and its id on the server

    # -- setup -------------------------------------------------------------
    def setup(self) -> None:
        self.report.phase = "setup"
        s = self.server
        s.start()
        s.create_admin()
        s.login()
        epub = book.make_book(self.out / "Harbor Lights E2E.epub")
        s.import_book(epub)
        caps = s.request("GET", "/api/v2/server/capabilities")
        self.report.check("server offers annotation sync", (caps.get("annotations") or {}).get("version", 0) >= 1,
                          json.dumps(caps))
        self.user = s.user()
        # The plugin keeps the whole token answer (access_token, expires_in).
        self.ko_auth = {"server_url": s.base, "token": s.login(), "user": self.user, "book_uuid": s.book_uuid}
        if self.args.koreader:
            from koreader import KOReader

            self.ko = KOReader(Path(self.args.koreader), Path(self.args.plugin), self.out / "koreader-home",
                               self.out)
        if self.args.x3_program:
            from x3 import X3

            self.x3 = X3(crossink=Path(self.args.crossink), program=Path(self.args.x3_program),
                         sd=self.out / "x3-sd", out=self.out, server_url=s.base, username=USERNAME,
                         password=PASSWORD)
        if self.args.apk:
            from android import Android

            self.app = Android(self.args.package, self.out)
            self.app.install(Path(self.args.apk))

    # -- helpers -------------------------------------------------------------
    def server_items(self, include_deleted: bool = False) -> list[dict]:
        items = self.server.annotations(include_deleted)
        (self.out / ("server-" + re.sub(r"[^A-Za-z0-9]+", "-", self.report.phase).strip("-") + ".json")).write_text(json.dumps(items, indent=2))
        return items

    def find(self, items, quote=None, kind=None, device=None):
        for a in items:
            # A highlight with a note is a "note" on the server.
            if kind and a.get("kind") != kind and not (kind == "highlight" and a.get("kind") == "note"):
                continue
            if quote and not same_text(a.get("quote"), quote):
                continue
            if device and device.lower() not in json.dumps(a.get("device") or {}).lower():
                continue
            return a
        return None

    def ko_session(self, name: str, steps: list[dict], open_book: bool = True) -> dict:
        return self.ko.run(name, dict(self.ko_auth, steps=steps), open_book=open_book)

    @staticmethod
    def ko_items(result: dict) -> list[dict]:
        for step in reversed(result.get("steps", [])):
            if step.get("op") == "dump":
                return step.get("items") or []
        return []

    def ko_has(self, items, text, kind="highlight") -> dict | None:
        for item in items:
            if item.get("kind") == kind and (kind == "bookmark" or same_text(item.get("text"), text)):
                if kind == "bookmark" and text and item.get("chapter") != text:
                    continue
                return item
        return None

    def wait_for_server(self, predicate, what: str, timeout: float = 60) -> list[dict]:
        """The server resolves anchors in the background; give it a moment."""
        deadline = time.monotonic() + timeout
        items = self.server_items()
        while not predicate(items) and time.monotonic() < deadline:
            time.sleep(3)
            items = self.server_items()
        ok = predicate(items)
        self.report.check(what, ok)
        if not ok:
            self.print_server_items()
        return items

    def print_server_items(self) -> None:
        """What the server holds, for a failed check (the JSON files are in
        the run's artifact too)."""
        for a in self.server.annotations(include_deleted=True):
            refs = a.get("locations") or a.get("references") or {}
            print(f"     server: {a.get('kind')} {a['uuid'][:8]} deleted={bool(a.get('deleted'))} "
                  f"device={(a.get('device') or {}).get('name')} quote={(a.get('quote') or '')[:40]!r} "
                  f"note={a.get('note')!r} color={a.get('color')!r} placed={json.dumps(refs)[:160]}",
                  flush=True)

    # -- X3 steps ------------------------------------------------------------
    @staticmethod
    def x3_clip_steps(lines_down: int) -> list[str]:
        """Clip one line: move the start down `lines_down` lines, mark it,
        extend to the end of that line, save (see clip-hold-line.scn)."""
        steps = ["sleep 3", "key POWER", "log Entering activity: ClipSelection 15", "sleep 3"]
        for _ in range(lines_down):
            steps += ["key RIGHT 1300", "sleep 2"]
        # Mark the start, then Down (released) moves the end to the end of
        # that line; Confirm saves.
        steps += ["key ENTER", "sleep 2", "key DOWN", "sleep 3", "key ENTER", "screen Clipping saved 15", "sleep 3"]
        return steps

    def x3_new_clip(self, before: list) -> str | None:
        known = {c.key for c in before}
        for clip in self.x3.clippings():
            if clip.key not in known and not same_text(clip.text, book.KOREADER_QUOTE):
                return clip.text
        return None

    # -- phases ----------------------------------------------------------------
    def phase(self, name: str, fn) -> None:
        self.report.phase = name
        print(f"\n######## {name}", flush=True)
        try:
            fn()
        except Exception as exc:  # noqa: BLE001 - record and go on to the next phase
            self.report.error(f"{name} ran to the end", exc)

    def koreader_first(self) -> None:
        r = self.ko_session("first", [
            {"op": "sync", "label": "first sync"},
            {"op": "highlight", "text": book.KOREADER_QUOTE, "color": "yellow", "note": "note one"},
            {"op": "bookmark", "text": CHAPTER_2_START},
            {"op": "sync"},
            {"op": "dump"},
        ], open_book=False)
        self.report.check("KOReader downloaded the book through the plugin", r.get("downloaded"))
        syncs = [s for s in r["steps"] if s["op"] == "sync"]
        self.report.check("KOReader syncs say ok", all(s.get("kind") == "ok" for s in syncs),
                          json.dumps(syncs))
        self.report.check("KOReader sent its highlight and bookmark", syncs and syncs[-1].get("sent", 0) >= 2,
                          json.dumps(syncs[-1:]))
        items = self.wait_for_server(
            lambda xs: self.find(xs, book.KOREADER_QUOTE, "highlight") and self.find(xs, kind="bookmark"),
            "server has KOReader's highlight and bookmark")
        h = self.find(items, book.KOREADER_QUOTE, "highlight")
        if h:
            self.report.check("KOReader highlight keeps its colour", h.get("color") == "yellow", h.get("color"))
            self.report.check("KOReader highlight keeps its note", h.get("note") == "note one", h.get("note"))
            self.report.check("KOReader highlight names the KOReader device",
                              "koreader" in json.dumps(h.get("device") or {}).lower(), json.dumps(h.get("device")))

    def x3_first(self) -> None:
        before = self.x3.clippings()
        self.x3.run("download-and-clip", [
            "screen What's New 40",
            "key BACK",
            "screen Browse Files",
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
            # KOReader read further, so the open sync asks which position to keep.
            "sync-prompt 60",
            "log Clippings sync finished 120",
            *self.x3_clip_steps(3),
            # Holding Confirm bookmarks the page (longPressMenuAction 5). Its
            # toast is not in the simulator's screen text: the checks below
            # read the bookmark file.
            "key ENTER 1300",
            "sleep 3",
            "key BACK",
            "wait Clippings sync finished 120",
            "sleep 2",
        ])
        clips = self.x3.clippings()
        (self.out / "x3-clippings-1.json").write_text(json.dumps([c.__dict__ for c in clips], indent=2))
        self.report.check("X3 received KOReader's highlight as a clipping",
                          any(same_text(c.text, book.KOREADER_QUOTE) for c in clips),
                          json.dumps([c.text for c in clips]))
        own = self.x3_new_clip(before)
        self.report.check("X3 saved its own clipping", own is not None)
        if own:
            self.x3_clips.append(own)
            self.report.check("X3 marked its clipping as sent",
                              any(c.text == own and c.uploaded for c in clips))
            self.wait_for_server(lambda xs: self.find(xs, own, "highlight") is not None,
                                 "server has the X3 clipping")
        self.report.check("X3 did not take KOReader's bookmark as a clipping",
                          not any(same_text(c.text, CHAPTER_2_TITLE) for c in clips))
        marks = self.x3.bookmarks()
        (self.out / "x3-bookmarks-1.json").write_text(json.dumps([m.__dict__ for m in marks], indent=2))
        self.report.check("X3 received KOReader's bookmark in its chapter",
                          any(m.chapter == CHAPTER_2_TITLE and not m.snippet for m in marks),
                          json.dumps([m.__dict__ for m in marks]))
        own = [m for m in marks if m.snippet]
        self.report.check("X3 saved its own bookmark", len(own) == 1, json.dumps([m.__dict__ for m in marks]))
        if own:
            self.x3_mark = own[0]
            items = self.wait_for_server(lambda xs: self.find(xs, kind="bookmark", device="crossink") is not None,
                                         "server has the X3 bookmark")
            mark = self.find(items, kind="bookmark", device="crossink")
            if mark:
                self.x3_bookmark = mark["uuid"]
                self.report.check("X3 bookmark names its page's first words", same_text(mark.get("suffix"),
                                  own[0].snippet), json.dumps(mark)[:400])
                # Placed: the server's own references (char offsets) beside
                # the X3's chapter-only one.
                placed = self.wait_for_server(
                    lambda xs: "#char=" in json.dumps((self.find(xs, kind="bookmark", device="crossink") or {})
                                                      .get("locations")),
                    "server placed the X3 bookmark at its page's first words")
                if self.find(placed, kind="bookmark", device="crossink"):
                    print("     placed:", json.dumps(self.find(placed, kind="bookmark", device="crossink")
                                                     .get("locations"))[:400], flush=True)

    def app_first(self) -> None:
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
        self.ko_bookmark = self.uuid_of(kind="bookmark", device="koreader")
        self.ko_highlight = self.uuid_of(book.KOREADER_QUOTE)
        self.app_check_lists("app received", present=[
            ("highlight", self.ko_highlight),
            *[("highlight", self.uuid_of(c)) for c in self.x3_clips],
            ("bookmark", self.ko_bookmark),
            ("bookmark", self.x3_bookmark)])
        # The menu can leave the page's text out of the view tree.
        self.app_page_text()
        # Taps go on the first word: a paragraph's box is wider than its text.
        marker = "{},{}".format(*app.point_on(book.MARKER_WORD))
        ko_quote = "{},{}".format(*app.point_on(book.KOREADER_QUOTE))
        app.long_press(book.MARKER_WORD)
        app.flow("highlight-create", [
            {"extendedWaitUntil": {"visible": "Highlight color yellow", "timeout": 15000}},
            {"tapOn": "Highlight color yellow"},
            {"waitForAnimationToEnd": {"timeout": 5000}},
        ])
        # What the page shows once the highlight is made (KOReader's and the
        # X3's highlights should be drawn on it too), and the app's log.
        time.sleep(3)
        app.log_picture(app.screenshot("after-highlight"))
        app.print_app_log(40)
        app.flow("highlight-edit-delete", [
            # Edit: open the new highlight and make it blue. The text stays
            # selected after the highlight is made, and the first tap only
            # clears that selection.
            {"tapOn": {"point": marker}},
            {"waitForAnimationToEnd": {"timeout": 3000}},
            {"runFlow": {"when": {"notVisible": "Highlight color blue"},
                         "commands": [{"tapOn": {"point": marker}},
                                      {"waitForAnimationToEnd": {"timeout": 3000}}]}},
            {"extendedWaitUntil": {"visible": "Highlight color blue", "timeout": 15000}},
            {"tapOn": "Highlight color blue"},
            {"waitForAnimationToEnd": {"timeout": 3000}},
            # Delete KOReader's highlight (a paragraph of its own).
            # The colour menu may still be open, and this first tap closes it.
            {"tapOn": {"point": ko_quote}},
            {"waitForAnimationToEnd": {"timeout": 3000}},
            {"runFlow": {"when": {"notVisible": "Delete highlight"},
                         "commands": [{"tapOn": {"point": ko_quote}},
                                      {"waitForAnimationToEnd": {"timeout": 3000}}]}},
            {"extendedWaitUntil": {"visible": "Delete highlight", "timeout": 15000}},
            {"tapOn": "Delete highlight"},
            {"waitForAnimationToEnd": {"timeout": 3000}},
            # The X3's bookmark is on this page now, so bookmark chapter 3,
            # then delete KOReader's chapter 2 bookmark.
            *self.show_toolbar_if_hidden(),
            {"tapOn": "Open navigation menu"},
            {"tapOn": "Contents"},
            {"tapOn": {"id": f"toc-{CHAPTER_3_TITLE}"}},
            {"waitForAnimationToEnd": {"timeout": 5000}},
            *self.close_navigation_menu(),
            *self.show_toolbar_if_hidden(),
            {"tapOn": "Add bookmark"},
            {"tapOn": "Open navigation menu"},
            {"tapOn": "Bookmarks"},
            {"extendedWaitUntil": {"visible": {"id": f"bookmark-{self.ko_bookmark}"}, "timeout": 15000}},
        ])
        # Every row keeps a hidden "Delete bookmark" button, and a tap on the
        # label alone can press another row's.
        row = f"bookmark-{self.ko_bookmark}"
        app.log_picture(app.screenshot("bookmark-list"))
        if not app.swipe_row_open(row, "Delete bookmark"):
            app.log_picture(app.screenshot("bookmark-swipe"))
        app.flow("bookmark-deleted", [
            {"waitForAnimationToEnd": {"timeout": 3000}},
            {"assertNotVisible": {"id": row}},
            *self.close_navigation_menu(),
            # The app sends changes a few seconds after the last one.
            {"waitForAnimationToEnd": {"timeout": 15000}},
        ])
        time.sleep(15)
        items = self.wait_for_server(
            lambda xs: self.find(xs, book.MARKER_WORD, "highlight") is not None
            and self.find(xs, book.KOREADER_QUOTE, "highlight") is None,
            "server has the app's highlight, and KOReader's is deleted", timeout=90)
        h = self.find(items, book.MARKER_WORD, "highlight")
        self.app_highlight = h["uuid"] if h else None
        if h:
            self.report.check("app highlight edit (blue) reached the server", h.get("color") == "blue",
                              h.get("color"))
        bookmarks = [a for a in items if a.get("kind") == "bookmark"
                     and "crossink" not in json.dumps(a.get("device")).lower()]
        self.report.check("server has the app's bookmark and not KOReader's",
                          len(bookmarks) == 1 and "koreader" not in json.dumps(bookmarks[0].get("device")).lower(),
                          json.dumps(bookmarks)[:400])

    def show_toolbar_if_hidden(self) -> list[dict]:
        return [{"runFlow": {"when": {"notVisible": "Open navigation menu"},
                             "commands": [{"tapOn": {"point": "50%,50%"}},
                                          {"waitForAnimationToEnd": {"timeout": 3000}}]}}]

    def close_navigation_menu(self) -> list[dict]:
        """The navigation menu is a bottom sheet: Back leaves it open, a tap on
        the dimmed page above it closes it."""
        return [{"runFlow": {"when": {"visible": "Sync now"},
                             "commands": [{"tapOn": {"point": "50%,18%"}},
                                          {"waitForAnimationToEnd": {"timeout": 3000}}]}},
                {"assertNotVisible": "Sync now"}]

    def app_open_reader(self) -> None:
        """Opens the book and goes to the start of chapter 1 through the
        contents list, since the reader reopens where it was left.

        Now and then the page shows while Android's view tree never gets the
        book's text, and the test finds words through that tree. Then leave
        the reader and open it again, which starts a fresh page."""
        wait_for_text = [{"extendedWaitUntil": {"visible": book.MARKER_WORD, "timeout": 30000}}]
        for attempt in range(3):
            self.app.open_link(f"storyteller://read/{self.server.book_uuid}?format=ebook")
            try:
                self.app.flow("open-reader", self.app_reader_to_chapter_1())
            except AssertionError:
                # The app was not on screen (it may have been stopped while
                # in the background): open the book again.
                if attempt == 2:
                    raise
                print("   the reader did not open; opening the book again", flush=True)
                continue
            try:
                self.app.flow("page-text", wait_for_text)
                break
            except AssertionError:
                if attempt == 2:
                    raise
                print("   the page's text never reached the view tree; opening the reader again", flush=True)
                self.app.flow("leave-reader", [*self.show_toolbar_if_hidden(), {"tapOn": "Go back"},
                                               {"waitForAnimationToEnd": {"timeout": 5000}}])
        time.sleep(10)

    def app_reader_to_chapter_1(self) -> list[dict]:
        return [
            # Sync runs when the reader opens.
            {"waitForAnimationToEnd": {"timeout": 15000}},
            *self.show_toolbar_if_hidden(),
            {"extendedWaitUntil": {"visible": "Open navigation menu", "timeout": 60000}},
            {"tapOn": "Open navigation menu"},
            {"tapOn": "Contents"},
            {"tapOn": {"id": f"toc-{CHAPTER_1_TITLE}"}},
            {"waitForAnimationToEnd": {"timeout": 5000}},
            *self.close_navigation_menu(),
        ]

    def app_page_text(self) -> None:
        """Makes sure the page's text is in the view tree, opening the reader
        again when it is not."""
        try:
            self.app.flow("page-text", [{"extendedWaitUntil": {"visible": book.MARKER_WORD, "timeout": 20000}}])
        except AssertionError:
            print("   the page's text left the view tree; opening the reader again", flush=True)
            self.app.flow("leave-reader", [*self.show_toolbar_if_hidden(), {"tapOn": "Go back"},
                                           {"waitForAnimationToEnd": {"timeout": 5000}}])
            self.app_open_reader()

    def uuid_of(self, quote=None, kind="highlight", device=None) -> str | None:
        found = self.find(self.server_items(include_deleted=True), quote, kind, device)
        return found["uuid"] if found else None

    def app_check_lists(self, label: str, present: list[tuple[str, str]], absent: list[tuple[str, str]] = ()) -> None:
        """`present` and `absent` hold (kind, uuid) pairs: each list item
        carries the annotation's uuid as its test id. Each list is read top to
        bottom (it can be longer than the screen); when an item is not there
        yet, the menu is closed and opened again a little later, because the
        app may still be syncing."""
        missing = [p for p in [*present, *absent] if not p[1]]
        if missing:
            print(f"     no id for {missing}", flush=True)
        problems = []
        try:
            for tab, kind in (("Highlights", "highlight"), ("Bookmarks", "bookmark")):
                want = {f"{kind}-{u}" for k, u in present if k == kind and u}
                gone = {f"{kind}-{u}" for k, u in absent if k == kind and u}
                seen: set[str] = set()
                for attempt in range(3):
                    if attempt:
                        time.sleep(10)
                    self.app.flow(f"{label} {tab} {attempt + 1}".replace(" ", "-"), [
                        *self.show_toolbar_if_hidden(), {"tapOn": "Open navigation menu"},
                        {"tapOn": tab}, {"waitForAnimationToEnd": {"timeout": 3000}}])
                    seen = self.app.scan_list(f"{kind}-")
                    self.app.flow(f"{label} {tab} {attempt + 1} close".replace(" ", "-"),
                                  self.close_navigation_menu())
                    if want <= seen and not (gone & seen):
                        break
                print(f"     app {tab}: {sorted(seen)}", flush=True)
                if want - seen:
                    problems.append(f"{tab} lacks {sorted(want - seen)}")
                if gone & seen:
                    problems.append(f"{tab} still has {sorted(gone & seen)}")
        except AssertionError as exc:
            problems.append(str(exc))
            # Leave the reader as the next step expects it.
            try:
                self.app.flow(label.replace(" ", "-") + "-close-menu", self.close_navigation_menu())
            except AssertionError as close_exc:
                print(f"     could not close the navigation menu: {close_exc}", flush=True)
        if problems:
            self.report.check(f"{label}: the reader's lists match", False, "; ".join(problems))
            self.print_server_items()
        else:
            self.report.check(f"{label}: {len(present)} items shown, {len(absent)} gone", not missing,
                              f"{len(missing)} expected items were never on the server")

    def koreader_offline(self) -> None:
        # Catch up first, so KOReader has the X3 clipping to edit offline.
        r = self.ko_session("before-offline", [{"op": "sync"}, {"op": "dump"}])
        items = self.ko_items(r)
        for i, clip in enumerate(self.x3_clips):
            self.report.check(f"KOReader received X3 clipping {i + 1}", self.ko_has(items, clip) is not None, clip)
        if self.x3_bookmark:
            # The app's bookmark can share the X3's chapter, so count them.
            live = [a for a in self.server_items() if a.get("kind") == "bookmark"]
            ko_marks = [i for i in items if i["kind"] == "bookmark"]
            self.report.check("KOReader received the X3 bookmark (its bookmarks match the server's)",
                              len(ko_marks) == len(live) and any(i.get("chapter") == self.x3_mark.chapter
                                                                 for i in ko_marks),
                              json.dumps({"koreader": ko_marks, "server": live})[:600])
        self.server.stop()
        try:
            r = self.ko_session("offline-edits", [
                {"op": "highlight", "text": book.KOREADER_OFFLINE_QUOTE, "color": "green"},
                *([{"op": "edit", "text": self.x3_clips[0][:20], "note": "from koreader"}] if self.x3_clips else []),
                {"op": "sync", "allow_fail": True},
                {"op": "dump"},
                {"op": "library"},
                {"op": "shot", "path": str(self.out / "koreader-library-offline.png")},
                {"op": "dismiss"},
            ])
            syncs = [s for s in r["steps"] if s["op"] == "sync"]
            self.report.check("KOReader sync fails cleanly with the server down",
                              all(s.get("kind") != "ok" for s in syncs), json.dumps(syncs))
            lib = next((s for s in r["steps"] if s["op"] == "library"), {})
            self.report.check("KOReader's Library view lists the downloaded book with the server down",
                              lib.get("entries", 0) >= 1 and any(book.TITLE in str(t) for t in lib.get("titles", [])),
                              json.dumps(lib)[:400])
        finally:
            self.server.start()
            self.server.login()
        r = self.ko_session("back-online", [
            {"op": "sync"},
            {"op": "dump"},
        ])
        items = self.ko_items(r)
        (self.out / "koreader-items-2.json").write_text(json.dumps(items, indent=2))
        marker = self.ko_has(items, book.MARKER_WORD)
        self.report.check("KOReader received the app's highlight", marker is not None)
        if marker:
            self.report.check("KOReader shows the app's edit (blue)", marker.get("color") == "blue",
                              marker.get("color"))
        self.report.check("KOReader removed the highlight the app deleted",
                          self.ko_has(items, book.KOREADER_QUOTE) is None)
        self.report.check("KOReader removed the bookmark the app deleted",
                          self.ko_has(items, CHAPTER_2_TITLE, "bookmark") is None)
        self.report.check("KOReader received the app's bookmark",
                          self.ko_has(items, CHAPTER_3_TITLE, "bookmark") is not None,
                          json.dumps([i for i in items if i["kind"] == "bookmark"]))
        if self.x3_clips:
            self.report.check("KOReader shows the X3 clipping",
                              self.ko_has(items, self.x3_clips[0]) is not None)
        s_items = self.wait_for_server(
            lambda xs: self.find(xs, book.KOREADER_OFFLINE_QUOTE, "highlight") is not None,
            "server has the highlight KOReader made offline")
        if self.x3_clips:
            x = self.find(s_items, self.x3_clips[0], "highlight")
            self.report.check("KOReader's offline note on the X3 clipping reached the server",
                              x is not None and x.get("note") == "from koreader", json.dumps(x)[:300])
        # Delete the app's highlight from KOReader.
        r = self.ko_session("delete", [
            {"op": "delete", "text": book.MARKER_WORD},
            {"op": "sync"},
            {"op": "dump"},
        ])
        self.wait_for_server(lambda xs: self.find(xs, book.MARKER_WORD, "highlight") is None,
                             "server shows the app's highlight deleted by KOReader")

    def x3_offline(self) -> None:
        before = self.x3.clippings()
        # Wi-Fi stays up and the server is down, as for KOReader: each sync
        # fails the way it does when the server cannot be reached.
        self.server.stop()
        try:
            self.x3.run("offline-clip", [
                "screen Harbor Lights 40",
                "key ENTER",
                "sleep 8",
                # The reader reopens on the page it bookmarked: holding
                # Confirm again removes that bookmark. Before the clip, which
                # can turn the page.
                "key ENTER 1300",
                "sleep 3",
                *self.x3_clip_steps(6),
                "key BACK",
                "sleep 10",
            ])
        finally:
            self.server.start()
            self.server.login()
        clips = self.x3.clippings()
        own = self.x3_new_clip(before)
        self.report.check("X3 saved a clipping while offline", own is not None)
        if own:
            self.x3_clips.append(own)
            self.report.check("X3 keeps the offline clipping as not sent yet",
                              any(c.text == own and not c.uploaded for c in clips))
        self.report.check("X3 removed its bookmark while offline",
                          not any(m.snippet for m in self.x3.bookmarks()))

    def x3_back_online(self) -> None:
        self.x3.run("back-online", [
            "screen Harbor Lights 40",
            "key ENTER",
            "sync-prompt 60",
            "log Clippings sync finished 120",
            "sleep 3",
            "key BACK",
            "sleep 4",
        ])
        clips = self.x3.clippings()
        (self.out / "x3-clippings-3.json").write_text(json.dumps([c.__dict__ for c in clips], indent=2))
        texts = [c.text for c in clips]
        self.report.check("X3 removed the highlight the app deleted",
                          not any(same_text(t, book.KOREADER_QUOTE) for t in texts), json.dumps(texts))
        self.report.check("X3 does not hold the app's highlight (deleted by KOReader)",
                          not any(same_text(t, book.MARKER_WORD) for t in texts), json.dumps(texts))
        self.report.check("X3 received KOReader's offline highlight",
                          any(same_text(t, book.KOREADER_OFFLINE_QUOTE) for t in texts), json.dumps(texts))
        marks = self.x3.bookmarks()
        (self.out / "x3-bookmarks-3.json").write_text(json.dumps([m.__dict__ for m in marks], indent=2))
        self.report.check("X3 removed the bookmark the app deleted",
                          not any(m.chapter == CHAPTER_2_TITLE and not m.snippet for m in marks),
                          json.dumps([m.__dict__ for m in marks]))
        self.report.check("X3 received the app's bookmark",
                          any(m.chapter == CHAPTER_3_TITLE and not m.snippet for m in marks), json.dumps([m.__dict__ for m in marks]))
        if self.x3_bookmark:
            self.wait_for_server(
                lambda xs: self.find(xs, kind="bookmark", device="crossink") is None,
                "server shows the X3 bookmark deleted")
        if len(self.x3_clips) > 1:
            self.report.check("X3 sent its offline clipping once back online",
                              any(c.text == self.x3_clips[1] and c.uploaded for c in clips))
            self.wait_for_server(lambda xs: self.find(xs, self.x3_clips[1], "highlight") is not None,
                                 "server has the X3's offline clipping")

    def app_last(self) -> None:
        self.app_open_reader()
        app_bookmarks = [a["uuid"] for a in self.server_items() if a.get("kind") == "bookmark"]
        self.app_check_lists("app at the end", present=[
            ("highlight", self.uuid_of(book.KOREADER_OFFLINE_QUOTE)),
            *[("highlight", self.uuid_of(c)) for c in self.x3_clips],
            *[("bookmark", u) for u in app_bookmarks]], absent=[
            # Deleted on the server by now, so use the ids seen earlier.
            ("highlight", getattr(self, "app_highlight", None)),
            ("highlight", getattr(self, "ko_highlight", None)),
            ("bookmark", getattr(self, "ko_bookmark", None)),
            ("bookmark", self.x3_bookmark)])

    def koreader_last(self) -> None:
        r = self.ko_session("last", [{"op": "sync"}, {"op": "dump"}])
        items = self.ko_items(r)
        (self.out / "koreader-items-3.json").write_text(json.dumps(items, indent=2))
        missing = [clip for clip in self.x3_clips if self.ko_has(items, clip) is None]
        for i, clip in enumerate(self.x3_clips):
            self.report.check(f"KOReader has X3 clipping {i + 1}", clip not in missing, clip)
        if missing:
            self.print_server_items()
        self.report.check("KOReader no longer has the app's highlight", self.ko_has(items, book.MARKER_WORD) is None)
        live = [a for a in self.server_items() if a.get("kind") == "bookmark"]
        ko_marks = [i for i in items if i["kind"] == "bookmark"]
        self.report.check("KOReader's bookmarks match the server's (the X3's deletion arrived)",
                          len(ko_marks) == len(live), json.dumps({"koreader": ko_marks, "server": live})[:600])

    def final(self) -> None:
        items = self.server_items(include_deleted=True)
        live = [a for a in items if not a.get("deleted")]
        print(json.dumps([{k: a.get(k) for k in ("kind", "quote", "color", "note", "deleted")} | {
            "device": (a.get("device") or {}).get("name")} for a in items], indent=2))
        self.report.check("server: every annotation has a device", all(a.get("device") for a in items))
        self.report.check("server: no duplicate live highlights of one quote",
                          len({norm(a.get('quote')) for a in live if a.get('kind') == 'highlight'})
                          == len([a for a in live if a.get('kind') == 'highlight']),
                          json.dumps([a.get("quote") for a in live]))

    # -- pictures for the report ---------------------------------------------
    def screens(self) -> None:
        """Pictures of each device's synced highlights and bookmarks, for
        people to see what the sync looks like. Best effort: a device whose
        pictures fail is skipped and the run's result does not change."""
        shots = self.out / "screens"
        shots.mkdir(parents=True, exist_ok=True)
        for name, device, fn in (("KOReader", self.ko, self.screens_koreader),
                                 ("X3", self.x3, self.screens_x3),
                                 ("app", self.app, self.screens_app),
                                 ("web", True, self.screens_web)):
            if not device:
                continue
            print(f"== pictures: {name}", flush=True)
            try:
                fn(shots)
            except Exception as exc:  # noqa: BLE001 - pictures only
                print(f"   no {name} pictures: {exc!r}", flush=True)
                traceback.print_exc()

    @staticmethod
    def show(path: Path) -> None:
        from x3 import log_picture

        log_picture(path, 900, 80)

    def screens_koreader(self, shots: Path) -> None:
        page, listing = shots / "koreader-page.png", shots / "koreader-list.png"
        self.ko_session("pictures", [
            {"op": "sync"},
            {"op": "wait", "seconds": 2},
            {"op": "dismiss"},
            {"op": "goto", "text": book.KOREADER_OFFLINE_QUOTE},
            {"op": "wait", "seconds": 2},
            {"op": "shot", "path": str(page)},
            {"op": "list"},
            {"op": "wait", "seconds": 2},
            {"op": "shot", "path": str(listing)},
        ])
        for path in (page, listing, self.out / "koreader-library-offline.png"):
            if path.exists():
                self.show(path)

    def screens_x3(self, shots: Path) -> None:
        # Home lists the book, then Browse Files, Library, Clippings: the
        # Clippings screen holds every book's clippings.
        self.x3.run("pictures", [
            "screen Clippings 40",
            "sleep 2",
            "picture x3-home",
            "key DOWN", "sleep 1", "key DOWN", "sleep 1", "key DOWN", "sleep 1",
            "key ENTER",
            "sleep 4",
            "picture x3-clippings",
            "key ENTER",
            "sleep 4",
            "picture x3-clippings-book",
        ])

    def screens_app(self, shots: Path) -> None:
        app = self.app
        self.app_open_reader()
        time.sleep(3)
        self.show(app.screenshot("app-reader"))
        for tab in ("Highlights", "Bookmarks"):
            app.flow(f"pictures-{tab}", [
                *self.show_toolbar_if_hidden(), {"tapOn": "Open navigation menu"},
                {"tapOn": tab}, {"waitForAnimationToEnd": {"timeout": 3000}}])
            time.sleep(2)
            self.show(app.screenshot(f"app-book-{tab.lower()}"))
            app.flow(f"pictures-{tab}-close", self.close_navigation_menu())
        # A page with highlights drawn on it: open one from the list.
        quote = self.uuid_of(book.KOREADER_OFFLINE_QUOTE)
        if quote:
            app.flow("pictures-go-to-highlight", [
                *self.show_toolbar_if_hidden(), {"tapOn": "Open navigation menu"},
                {"tapOn": "Highlights"}, {"waitForAnimationToEnd": {"timeout": 3000}},
                {"tapOn": {"id": f"highlight-{quote}"}}, {"waitForAnimationToEnd": {"timeout": 5000}}])
            time.sleep(3)
            self.show(app.screenshot("app-reader-highlight"))
        # The Highlights screen lists every book's highlights.
        app.open_link("storyteller://highlights")
        time.sleep(8)
        self.show(app.screenshot("app-all-highlights"))

    def screens_web(self, shots: Path) -> None:
        from playwright.sync_api import sync_playwright

        base = self.server.base
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            try:
                context = browser.new_context(viewport={"width": 1280, "height": 860})
                # No "new version" notice over the page.
                context.add_init_script(
                    "localStorage.setItem('storyteller_dismissed_changelog_version', '9999.0.0')")
                # The web pages read the same session token the API hands out.
                context.add_cookies([{"name": "st_token", "value": self.server.token, "url": base}])
                page = context.new_page()
                # The Highlights page lists every book's highlights and
                # bookmarks.
                for name, path, wait in (("web-highlights", "/v3/highlights", 3000),
                                         ("web-bookmarks", "/v3/highlights?kind=bookmark", 3000)):
                    page.goto(base + path, wait_until="networkidle", timeout=90000)
                    page.wait_for_timeout(wait)
                    # A first visit shows announcements; Escape dismisses them.
                    for _ in range(4):
                        if not page.locator("[role=dialog]").count():
                            break
                        page.keyboard.press("Escape")
                        page.wait_for_timeout(1000)
                    shot = shots / f"{name}.png"
                    page.screenshot(path=str(shot))
                    print(f"   {name}: {page.url}", flush=True)
                    self.show(shot)
                self.web_reader(page, shots)
            finally:
                browser.close()

    # How many highlights the reader draws in one chapter's frame.
    DRAWN_HIGHLIGHTS_JS = """() => (window.CSS && CSS.highlights ? CSS.highlights.size : 0)
        + document.querySelectorAll('[id^="readium-decoration-"] > *').length"""

    def web_reader(self, page, shots: Path) -> None:
        """The web reader draws the highlights from every device: page
        through the book until one shows."""
        self.report.phase = "web reader"
        base = self.server.base
        with page.expect_response(lambda r: "/api/v3/annotations/changes" in r.url,
                                  timeout=90000) as loaded:
            page.goto(f"{base}/v3/books/{self.server.book_uuid}/read?mode=epub",
                      wait_until="networkidle", timeout=90000)
        live = [a for a in loaded.value.json().get("annotations", [])
                if not a.get("deleted") and a.get("kind") != "bookmark" and a.get("quote")]
        self.report.check("web reader: loaded the book's highlights", bool(live),
                          f"{len(live)} highlights")
        page.wait_for_timeout(5000)
        drawn = 0
        for turn in range(60):
            for frame in page.frames[1:]:
                try:
                    if not frame.frame_element().is_visible():
                        continue
                    drawn = max(drawn, int(frame.evaluate(self.DRAWN_HIGHLIGHTS_JS)))
                except Exception:
                    continue
            if drawn:
                break
            page.keyboard.press("ArrowRight")
            page.wait_for_timeout(1500)
        print(f"   web reader: {drawn} highlights drawn after {turn} page turns", flush=True)
        shot = shots / "web-reader.png"
        page.screenshot(path=str(shot))
        self.show(shot)
        self.report.check("web reader: draws synced highlights on the page", drawn > 0)

    def run(self) -> int:
        try:
            self.phase("setup", self.setup)
            if self.report.failed:
                return 1
            plan = [("1 KOReader: download, highlight, bookmark", self.ko, self.koreader_first),
                    ("2 X3: download, receive, clip", self.x3, self.x3_first),
                    ("3 App: receive, highlight, edit, delete, bookmark", self.app, self.app_first),
                    ("4 KOReader: offline edits, catch up, delete", self.ko, self.koreader_offline),
                    ("5 X3: clip while offline", self.x3, self.x3_offline),
                    ("6 X3: back online", self.x3, self.x3_back_online),
                    ("7 App: everything arrived", self.app, self.app_last),
                    ("8 KOReader: everything arrived", self.ko, self.koreader_last),
                    ("9 Server", True, self.final)]
            for name, device, fn in plan:
                if device:
                    self.phase(name, fn)
                else:
                    print(f"\n######## {name}: skipped (device not set up)", flush=True)
            print("\n######## 10 Pictures", flush=True)
            self.screens()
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
    return Test(p.parse_args()).run()


if __name__ == "__main__":
    sys.exit(main())
