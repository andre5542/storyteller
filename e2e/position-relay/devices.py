"""The four devices of the relay. Each one is visited the same way:

    visit(tag, turns=N)   open the book, read which paragraphs are on screen,
                          turn N pages, read them again, close the book

and answers with the paragraphs on the first and on the last screen. The
drivers underneath are the highlight sync test's (../annotation-sync)."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import time
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import relay_book as book
from android import Android
from koreader import KOReader
from server import PASSWORD, USERNAME, Server
from x3 import X3, log_picture


@dataclass
class Visit:
    opened: list[int] = field(default_factory=list)
    closed: list[int] = field(default_factory=list)


class Device:
    name = ""

    def __init__(self, out: Path, server: Server):
        self.out = out
        self.server = server
        self.doing = ""  # for the report, when a visit fails half-way
        self.visits = 0
        self.screens = out / "screens"
        self.screens.mkdir(parents=True, exist_ok=True)

    def visit(self, tag: str, turns: int = 0) -> Visit:
        raise NotImplementedError

    def explain(self) -> None:
        """Print what the device itself logged, after a failed check."""

    def keep_picture(self, path: Path, name: str) -> None:
        """A picture for the artifact, and a small one in the CI log."""
        try:
            kept = self.screens / f"{name}.png"
            if path != kept:
                shutil.copy(path, kept)
            log_picture(kept, 700, 70)
        except Exception as exc:  # noqa: BLE001 - pictures are not the test
            print(f"   no picture {name}: {exc!r}", flush=True)


class Kindle(Device):
    """KOReader with the Storyteller plugin, as on the Kindle."""

    name = "Kindle (KOReader)"

    class App(KOReader):
        @property
        def book_path(self) -> Path:
            return self.library / f"{book.TITLE} [ebook].epub"

    def __init__(self, out: Path, server: Server, app_dir: Path, plugin: Path):
        super().__init__(out, server)
        self.app = self.App(app_dir, plugin, out / "koreader-home", out)
        self.auth = {"server_url": server.base, "token": server.login(), "user": server.user(),
                     "book_uuid": server.book_uuid}

    def visit(self, tag: str, turns: int = 0, goto: str | None = None) -> Visit:
        """`goto` moves to the paragraph with that mark instead of turning
        pages, forwards or backwards."""
        first = self.visits == 0
        self.visits += 1
        before, after = (self.screens / f"{tag}-{when}.png" for when in ("opened", "closed"))
        steps: list[dict] = []
        if not first:
            # The plugin asks which position to keep when another device moved.
            # It ignores page turns for 15 seconds after it jumped.
            steps += [{"op": "answer", "button": "Use server", "seconds": 25}, {"op": "page"},
                      {"op": "shot", "path": str(before)}, {"op": "wait", "seconds": 16}]
        if goto:
            steps += [{"op": "goto", "text": goto}]
            if not first:
                # Going back in the book, it asks again before it sends.
                steps += [{"op": "answer", "button": "Keep local and sync", "seconds": 15}]
        steps += [{"op": "turn", "after": 3}] * turns
        if goto or turns:
            steps += [{"op": "pushed", "seconds": 40}]
        steps += [{"op": "dismiss"}, {"op": "page"}, {"op": "shot", "path": str(after)}]
        self.doing = "opening, reading and closing the book"
        result = self.app.run(tag, dict(self.auth, steps=steps), open_book=not first)
        for step in result["steps"]:
            if step["op"] in ("answer", "pushed"):
                print(f"   {step}", flush=True)
        pages = [book.marks_in(s.get("text", "")) for s in result["steps"] if s["op"] == "page"]
        for picture in (before, after):
            if picture.exists():
                self.keep_picture(picture, picture.stem)
        return Visit(opened=[] if first else pages[0], closed=pages[-1])


class Reader(Device):
    """The X3 firmware in the CrossInk simulator."""

    name = "X3"

    def __init__(self, out: Path, server: Server, crossink: Path, program: Path):
        super().__init__(out, server)
        self.x3 = X3(crossink=crossink, program=program, sd=out / "x3-sd", out=out, server_url=server.base,
                     username=USERNAME, password=PASSWORD,
                     # The simulator does not report the text of a page drawn
                     # in grays, so a page turn would look like nothing moved.
                     settings={"textAntiAliasing": 0})

    # Steps for X3.run that need more than the regression runner's own.
    def use_server(self, sim) -> None:
        """Take the server's position when the open sync asks, then wait for
        the page to be back. When both agree it does not ask."""
        self.doing = "the sync when the book opens"
        prompt = re.compile(r"Progress found!")
        done = re.compile(r"Clippings sync finished")
        sim.wait_for(lambda: (bool(sim.screens) and prompt.search(sim.screens[-1][1]) is not None)
                     or any(done.search(line) for line in sim.lines), 120, "the open sync")
        if prompt.search(sim.screen):
            sim.settle()
            print(f"   X3 asks: {sim.screen[:220]}", flush=True)
            # Use server is the first option. The one further in the book is
            # selected: the second when this reader is ahead, else the first.
            if not re.search(r"Ahead \| Remote", sim.screen):
                sim.key("UP")
            sim.key("ENTER")
            sim.wait_for(lambda: any(done.search(line) for line in sim.lines), 120, "the end of the open sync")
        self.wait_for_page(sim)

    def wait_for_page(self, sim) -> None:
        sim.wait_for(lambda: bool(sim.screens) and bool(book.marks_in(sim.screens[-1][1]))
                     and "Progress found!" not in sim.screens[-1][1], 60, "a page of the book")
        time.sleep(3)
        sim.settle()

    def turn(self, sim) -> None:
        self.doing = "turning pages"
        before = book.marks_in(sim.screen)
        for press in range(1, 4):
            mark = len(sim.lines)
            sim.key("RIGHT")
            try:
                sim.wait_for(lambda: book.marks_in(sim.screens[-1][1]) not in ([], before), 15, "the next page")
                break
            except self.x3.runner.StepFailure:
                # A press can go to a message over the page. A reader would
                # press again.
                print(f"   press {press} did not turn the page; the X3 logged:", flush=True)
                print("\n".join("   x3 log: " + line[:240] for line in sim.lines[mark:][:40]), flush=True)
                if press == 3:
                    raise
        time.sleep(3)
        sim.settle()

    def close(self, sim) -> None:
        self.doing = "the sync when the book closes"
        mark = len(sim.lines)
        done = re.compile(r"Clippings sync finished|Sync on close skipped")
        sim.key("BACK")
        asks = re.compile(r"Progress found!")
        sim.wait_for(lambda: any(done.search(line) for line in sim.lines[mark:])
                     or (bool(sim.screens) and asks.search(sim.screens[-1][1]) is not None), 120, "the close sync")
        if asks.search(sim.screen):
            # Something else moved while the book was open here.
            sim.settle()
            print(f"   X3 asks on closing: {sim.screen[:220]}", flush=True)
            self.keep_picture(sim.shot(self.out / "x3-asks-on-closing.png"), "x3-asks-on-closing")
            if not re.search(r"Ahead \| Remote", sim.screen):
                sim.key("UP")
            sim.key("ENTER")
            sim.wait_for(lambda: any(done.search(line) for line in sim.lines[mark:]), 120, "the end of the close sync")
        time.sleep(3)

    def visit(self, tag: str, turns: int = 0, meanwhile: Callable[[], None] | None = None) -> Visit:
        """`meanwhile` happens on another device while the book is open here,
        so closing the book must not send this page. Its page then says
        nothing about the position, so none is given back for `closed`."""
        visit = Visit()
        folder = self.out / f"x3-{self.x3.session + 1:02d}-{tag}"

        def look(into: str):
            def step(sim) -> None:
                setattr(visit, into, book.marks_in(sim.screen))
                self.keep_picture(sim.shot(folder / f"{into}.png"), f"{tag}-{into}")
            return step

        self.doing = "opening the book"
        if self.visits == 0:
            start = [
                "screen What's New 40",
                "key BACK",
                "screen Browse Files",
                "key DOWN", "key DOWN", "key ENTER",
                "screen File Transfer.*Storyteller",
                "key ENTER",
                "screen Currently Reading.*All books 30",
                "key DOWN", "key DOWN", "key DOWN", "key ENTER",
                f"screen Download all.*{book.TITLE} 30",
                "sleep 2",
                "key DOWN", "key ENTER",
                f"screen « Back \\| Download \\|.*{book.TITLE} 20",
                "key ENTER",
                "screen Open the book now\\?.*Stay [Hh]ere.*Open 90",
                "key DOWN", "key ENTER",
            ]
        else:
            start = [f"screen {book.TITLE} 40", "key ENTER"]
        self.visits += 1
        self.x3.run(tag, [*start, self.use_server, look("opened"), *[self.turn] * turns, look("closed"),
                          *([lambda _sim: meanwhile()] if meanwhile else []), self.close])
        if meanwhile:
            visit.closed = []
        return visit


class Phone(Device):
    """The Storyteller app in the Android emulator."""

    name = "app"

    def __init__(self, out: Path, server: Server, apk: Path, package: str):
        super().__init__(out, server)
        self.android = Android(package, out)
        self.android.install(apk)
        size = re.search(r"(\d+)x(\d+)", self.android.adb("shell", "wm", "size"))
        self.width, self.height = (int(v) for v in size.groups()) if size else (320, 640)

    def tree(self) -> list[tuple[str, tuple[int, int, int, int]]]:
        """Every text in the view tree, with its box on screen."""
        out = subprocess.run(["maestro", "hierarchy"], capture_output=True, text=True, timeout=300).stdout
        found = []

        def walk(node) -> None:
            attributes = node.get("attributes") or {}
            box = re.fullmatch(r"\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]", attributes.get("bounds") or "")
            if box:
                for key in ("text", "accessibilityText"):
                    if attributes.get(key):
                        found.append((attributes[key], tuple(int(v) for v in box.groups())))
            for child in node.get("children") or []:
                walk(child)

        start = out.find("{")
        if start >= 0:
            try:
                walk(json.JSONDecoder().raw_decode(out[start:])[0])
            except json.JSONDecodeError as exc:
                print(f"   the view tree is not JSON: {exc}", flush=True)
        return found

    def page(self) -> list[int]:
        """The paragraphs on screen. The next pages and chapters are in the
        view tree too, beside the screen."""
        return sorted({m for text, (x1, y1, x2, y2) in self.tree() for m in book.marks_in(text)
                       if x2 > x1 and y2 > y1 and 0 <= (x1 + x2) / 2 < self.width and 0 <= y1 < self.height})

    def settled_page(self, timeout: float = 90) -> list[int]:
        """The paragraphs on screen once two looks a few seconds apart agree.
        The app shows its own position first and moves to the server's when it
        has asked for it (every 3 seconds)."""
        deadline = time.monotonic() + timeout
        last: list[int] = []
        while time.monotonic() < deadline:
            time.sleep(4)
            now = self.page()
            print(f"   on screen: {[book.name_of(i) for i in now]}", flush=True)
            if now and now == last:
                return now
            last = now
        return last

    def sign_in_and_download(self) -> None:
        self.doing = "signing in and downloading the book"
        app, server = self.android, self.server
        code = server.device_code()
        server.approve_device(code)
        address = urllib.parse.quote(f"http://10.0.2.2:{server.port}/", safe="")
        app.open_link(f"storyteller://e2e-login?server={address}&device_code={code}")
        app.flow("sign-in", [{"extendedWaitUntil": {"visible": "E2E signed in as e2e", "timeout": 60000}}])
        app.open_link("storyteller:///")
        app.flow("download", [
            {"extendedWaitUntil": {"visible": f"Open details for {book.TITLE}", "timeout": 90000}},
            {"tapOn": f"Open details for {book.TITLE}"},
            {"extendedWaitUntil": {"visible": "Download ebook", "timeout": 30000}},
            {"tapOn": "Download ebook"},
            {"extendedWaitUntil": {"visible": "Remove ebook", "timeout": 120000}},
        ])

    def leave(self) -> None:
        self.android.flow("leave-reader", [
            {"runFlow": {"when": {"notVisible": "Go back"},
                         "commands": [{"tapOn": {"point": "50%,50%"}},
                                      {"waitForAnimationToEnd": {"timeout": 3000}}]}},
            {"tapOn": "Go back"},
            {"waitForAnimationToEnd": {"timeout": 5000}}])

    def explain(self) -> None:
        # The app logs to its own files. The test emulator's image allows root.
        self.android.adb("root", check=False)
        time.sleep(3)
        log = self.android.adb("shell", f"cat /data/data/{self.android.package}/files/storyteller-*.log", check=False)
        (self.out / f"app-own-log-{self.visits}.txt").write_text(log)
        print("\n".join("   app log: " + line[:400] for line in log.splitlines()[-40:]), flush=True)
        self.android.print_app_log(30)

    def visit(self, tag: str, turns: int = 0) -> Visit:
        if self.visits == 0:
            self.sign_in_and_download()
        self.visits += 1
        self.doing = "opening the book"
        opened: list[int] = []
        for attempt in range(3):
            self.android.open_link(f"storyteller://read/{self.server.book_uuid}?format=ebook")
            time.sleep(8)
            opened = self.settled_page()
            if opened:
                break
            # Now and then Android's view tree never gets the page's text,
            # though the page shows. A fresh reader has it.
            print("   the page's text is not in the view tree; opening the reader again", flush=True)
            if attempt < 2:
                self.leave()
        self.keep_picture(self.android.screenshot(f"{tag}-opened"), f"{tag}-opened")
        closed = opened
        self.doing = "turning pages"
        for _ in range(turns):
            y = str(self.height // 2)
            self.android.adb("shell", "input", "swipe", str(self.width * 85 // 100), y,
                             str(self.width * 15 // 100), y, "300")
            time.sleep(4)
        if turns:
            closed = self.settled_page()
            self.keep_picture(self.android.screenshot(f"{tag}-closed"), f"{tag}-closed")
        self.doing = "closing the book"
        time.sleep(6)  # it sends its position every 3 seconds
        self.leave()
        return Visit(opened, closed)


class Web(Device):
    """The web reader, in Chrome."""

    name = "web reader"

    # The paragraphs whose first word is inside this frame's window.
    MARKS_JS = """() => {
      const found = []
      for (const p of document.querySelectorAll("p")) {
        const text = p.firstChild
        if (!text || !text.length) continue
        const range = document.createRange()
        range.setStart(text, 0)
        range.setEnd(text, Math.min(4, text.length))
        const box = range.getBoundingClientRect()
        // By its middle: on a page's first line, the box of a letter starts a
        // little above the page.
        const middle = (box.top + box.bottom) / 2
        if (box.width && box.left >= 0 && box.left < innerWidth && middle >= 0 && middle < innerHeight)
          found.push(p.textContent.slice(0, 4))
      }
      return found
    }"""

    def page(self, tab) -> list[int]:
        found: list[str] = []
        for frame in tab.frames[1:]:
            try:
                element = frame.frame_element()
                box = element.bounding_box()
                if element.is_visible() and box and box["width"] > 50:
                    found += frame.evaluate(self.MARKS_JS)
            except Exception:  # noqa: BLE001 - a frame that is going away
                continue
        return book.marks_in(" ".join(found))

    def settled_page(self, tab, timeout: float = 60) -> list[int]:
        deadline = time.monotonic() + timeout
        last: list[int] = []
        while time.monotonic() < deadline:
            tab.wait_for_timeout(2500)
            now = self.page(tab)
            if now and now == last:
                return now
            last = now
        return last

    def open_tab(self, browser):
        """A new tab, signed in."""
        context = browser.new_context(viewport={"width": 1000, "height": 800})
        context.add_init_script(
            "localStorage.setItem('storyteller_dismissed_changelog_version', '9999.0.0')")
        context.add_cookies([{"name": "st_token", "value": self.server.token, "url": self.server.base}])
        return context.new_page()

    def visit(self, tag: str, turns: int = 0, meanwhile: Callable[[], None] | None = None) -> Visit:
        """`meanwhile` happens on another device while the book stays open
        here. The next page turn must then ask which place to keep; this takes
        the other device's."""
        from playwright.sync_api import sync_playwright

        self.visits += 1
        self.doing = "opening the book"
        base = self.server.base
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome")
            try:
                tab = self.open_tab(browser)
                tab.goto(f"{base}/v3/books/{self.server.book_uuid}/read?mode=epub", wait_until="networkidle",
                         timeout=90000)
                opened = self.settled_page(tab)
                self.picture(tab, f"{tag}-opened")
                self.doing = "turning pages"
                if meanwhile:
                    meanwhile()
                for _ in range(turns):
                    tab.keyboard.press("ArrowRight")
                    tab.wait_for_timeout(3500)
                if meanwhile:
                    self.doing = "asking which place to keep"
                    go = tab.get_by_role("button", name=re.compile("^Go to "))
                    go.wait_for(timeout=15000)
                    self.picture(tab, f"{tag}-asks")
                    go.click()
                closed = opened
                if turns or meanwhile:
                    closed = self.settled_page(tab)
                    self.picture(tab, f"{tag}-closed")
                self.doing = "closing the book"
                tab.wait_for_timeout(3000)
                return Visit(opened, closed)
            finally:
                browser.close()

    def picture(self, tab, name: str) -> None:
        shot = self.screens / f"{name}.png"
        tab.screenshot(path=str(shot))
        self.keep_picture(shot, name)
