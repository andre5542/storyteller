#!/usr/bin/env python3
"""One reading position, handed from device to device: the Kindle (KOReader
with the Storyteller plugin), the X3 (CrossInk simulator), the app (Android
emulator) and the web reader take turns with one book on one Storyteller
server built from this branch. Every device must open the book where the one
before it left, and the server must get the page each one is closed on.

See README.md for the steps and how to run it.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import traceback
from dataclasses import dataclass
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "annotation-sync")]

import relay_book as book  # noqa: E402
from devices import Kindle, Phone, Reader, Web  # noqa: E402
from judge import SLACK, Row, Verdict, off_by, paragraphs, place_name  # noqa: E402
from server import Server  # noqa: E402

START = book.mark(2, 12)  # where the Kindle starts the relay
BACK = book.mark(1, 18)  # where it goes back to, half-way
HEARD_ON_THE_TABLE = book.mark(2, 25)  # listened to while the X3 lies open
HEARD_IN_THE_TAB = book.mark(4, 14)  # listened to while a web reader tab is open


@dataclass
class Place:
    index: int  # the paragraph
    modified: str
    device: str


class Relay:
    def __init__(self, args):
        self.args = args
        self.out = Path(args.out).resolve()
        self.out.mkdir(parents=True, exist_ok=True)
        self.server = Server(args.image, self.out / "server-data")
        self.verdict = Verdict()
        self.left_by = ""
        self.logged = 0  # rows of the server's position log already read

    # -- the server's position ------------------------------------------------
    def place(self) -> Place | None:
        """The paragraph of the server's position, from the #char= reference
        e-readers get. The web reader and the app get the older kind, which
        the server keeps beside it."""
        try:
            doc = self.server.request("GET", f"/api/v3/books/{self.server.book_uuid}/progress?format=ebook")
        except RuntimeError as exc:
            if "HTTP 404" in str(exc):
                return None
            raise
        for reference in doc["references"]:
            m = re.search(r"ch(\d)\.xhtml#.*?char=(\d+)", reference)
            if m:
                return Place(book.paragraph_at_char(int(m[1]), int(m[2])), doc["modified"], doc["device"]["name"])
        raise AssertionError(f"the server's position has no #char= reference: {doc['references']}")

    def app_place(self) -> int | None:
        """The same from the older position the app, the web reader and the
        KOReader plugin read. It says how far through the chapter."""
        try:
            locator = self.server.request("GET", f"/api/v2/books/{self.server.book_uuid}/positions")["locator"]
        except RuntimeError as exc:
            if "HTTP 404" in str(exc):
                return None
            raise
        m = re.search(r"ch(\d)\.xhtml", locator["href"])
        progression = (locator.get("locations") or {}).get("progression")
        if not m or progression is None:
            raise AssertionError(f"the server's older position names no place: {json.dumps(locator)[:300]}")
        return book.paragraph_at_progression(int(m[1]), progression)

    def wait_for_place(self, page: list[int], timeout: float = 40) -> Place | None:
        """The server's position, once it is on `page` or time is up."""
        deadline = time.monotonic() + timeout
        while True:
            place = self.place()
            if (place and page and off_by(page, place.index) == 0) or time.monotonic() > deadline:
                return place
            time.sleep(2)

    def print_position_log(self) -> list[str]:
        """What each device sent since the last call and what the server did
        with it, from its own log of position updates."""
        with self.server.db() as conn:
            rows = conn.execute("SELECT * FROM position_update_log ORDER BY received_at").fetchall()
        lines = []
        for r in rows[self.logged:]:
            to = "?" if r["to_progression"] is None else f"{r['to_progression']:.1%}"
            lines.append(f"{r['received_at']} {r['device_name']} ({r['api']}): {r['outcome']}"
                         f"{' (' + r['reason'] + ')' if r['reason'] else ''}, {to} {r['to_location'] or ''}")
        self.logged = len(rows)
        with (self.out / "position-log.txt").open("a") as f:
            f.writelines(line + "\n" for line in lines)
        for line in lines or ["nothing"]:
            print(f"   server got: {line}", flush=True)
        return lines

    # -- the relay ------------------------------------------------------------
    def step(self, number: int, device, tag: str, **how) -> None:
        step = f"step {number}"
        name = device.name
        print(f"\n######## {step}: {name} {how or ''}", flush=True)
        try:
            before = self.place()
            print(f"   server: {before and (book.name_of(before.index), before.device, before.modified)}", flush=True)
            visit = device.visit(f"{number}-{tag}", **how)
        except Exception as exc:  # noqa: BLE001 - the next device starts from the server's position
            traceback.print_exc()
            self.print_position_log()
            self.verdict.broke(step, name, device.doing, exc)
            self.left_by = name
            return
        for when in ("opened", "closed"):
            print(f"   {when} on {[book.name_of(i) for i in getattr(visit, when)]}", flush=True)
        if before:
            if not self.verdict.received(step, name, visit.opened, before.index, self.whose()):
                device.explain()
        after = self.wait_for_place(visit.closed)
        self.print_position_log()
        if not self.verdict.sent(step, name, visit.closed, after and after.index, before and before.index):
            device.explain()
        if after:
            print(f"   server: {book.name_of(after.index)} from {after.device} {after.modified}", flush=True)
            self.same_on_the_server(step, after)
        self.left_by = name

    def same_on_the_server(self, step: str, place: Place) -> None:
        """The server keeps two copies of the position, one for e-readers and
        one for the app; a device can lose its place between them."""
        other = self.app_place()
        apart = None if other is None else other - place.index
        ok = apart is not None and abs(apart) <= SLACK
        where = "nothing" if other is None else place_name(other)
        detail = f"for the X3: {place_name(place.index)}; for the app, web and Kindle: {where}"
        self.verdict.add(Row(step, "server", "keeps one position for all devices", ok, detail, apart),
                         f"The server lost the position in {step}: it has two different ones, {detail}.")

    def whose(self) -> str:
        """Who left the position the next device opens on."""
        return self.left_by if self.left_by == "listening" else f"the {self.left_by}"

    def listen(self, name: str) -> None:
        """Listen up to the paragraph `name` on the phone: saves the position
        the app saves while it plays, without playing anything."""
        self.server.request("POST", f"/api/v2/books/{self.server.book_uuid}/positions",
                            {"locator": book.listening_locator(name), "timestamp": int(time.time() * 1000)})
        print(f"   meanwhile, listened up to {name}", flush=True)

    def left_open(self, number: int, device, tag: str, heard: str, turns: int) -> None:
        """`device` has the book open while someone listens on the phone. It
        must not put its own page in place of the newer position."""
        step, name, target = f"step {number}", device.name, book.marks_in(heard)[0]
        print(f"\n######## {step}: {name}, left open while the phone listens up to {heard}", flush=True)
        try:
            before = self.place()
            visit = device.visit(f"{number}-{tag}", turns=turns, meanwhile=lambda: self.listen(heard))
        except Exception as exc:  # noqa: BLE001 - the next device starts from the server's position
            traceback.print_exc()
            self.print_position_log()
            self.verdict.broke(step, name, device.doing, exc)
            self.left_by = "listening"
            return
        if before and not self.verdict.received(step, name, visit.opened, before.index, self.whose()):
            device.explain()
        if visit.closed:
            self.verdict.received(step, name, visit.closed, target, "listening", what="goes to the place it asked about")
        time.sleep(10)  # for anything sent late
        self.print_position_log()
        place, other = self.place(), self.app_place()
        for whom, at in (("the X3", place and place.index), ("the app, web and Kindle", other)):
            if not self.verdict.kept(step, name, target, at, whom):
                device.explain()
        self.left_by = "listening"

    def drift(self, start: Place | None) -> None:
        """After the Kindle went back, every device only opened and closed the
        book, so the position must still be there."""
        end = self.place()
        if not start or not end:
            return
        moved = end.index - start.index
        self.verdict.add(Row("steps 6 to 9", "all", "the position stays put when nobody reads", abs(moved) <= SLACK,
                             f"was {place_name(start.index)}, is {place_name(end.index)}", moved),
                         f"The position moved {paragraphs(moved)} {'on' if moved > 0 else 'back'} in steps 6 to 9, "
                         f"though every device only opened and closed the book.")

    def run(self) -> int:
        try:
            s, a = self.server, self.args
            s.start()
            s.create_admin()
            s.login()
            s.import_book(book.make_book(self.out / f"{book.TITLE}.epub"))
            kindle = Kindle(self.out, s, Path(a.koreader).resolve(), Path(a.plugin).resolve())
            x3 = Reader(self.out, s, Path(a.crossink).resolve(), Path(a.x3_program).resolve())
            app = Phone(self.out, s, Path(a.apk).resolve(), a.package)
            web = Web(self.out, s)

            self.step(1, kindle, "kindle", goto=START)
            self.step(2, x3, "x3", turns=3)
            self.step(3, app, "app", turns=3)
            self.step(4, web, "web", turns=3)
            self.step(5, kindle, "kindle", goto=BACK)
            start = self.place()
            self.step(6, x3, "x3")
            self.step(7, app, "app")
            self.step(8, web, "web")
            self.step(9, kindle, "kindle")
            self.drift(start)
            self.left_open(10, x3, "x3", HEARD_ON_THE_TABLE, turns=1)
            self.left_open(11, web, "web", HEARD_IN_THE_TAB, turns=1)
            self.step(12, kindle, "kindle")
            self.step(13, x3, "x3")
        except Exception as exc:  # noqa: BLE001 - goes in the report
            traceback.print_exc()
            self.verdict.broke("the setup", "test", "starting the server and the emulators", exc)
        finally:
            try:
                self.server.dump_logs(self.out / "server.log")
            except Exception:  # noqa: BLE001
                pass
            self.report()
            if not self.args.keep_server:
                self.server.stop()
        return 0 if self.verdict.ok else 1

    def report(self) -> None:
        text = self.verdict.markdown()
        (self.out / "report.md").write_text(text)
        print("\n" + text, flush=True)
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as f:
                f.write(text)
        if os.environ.get("GITHUB_ACTIONS"):
            # Shown at the top of the run's page.
            for problem in self.verdict.problems:
                print("::error title=Reading position::" + problem.replace("%", "%25").replace("\n", "%0A"),
                      flush=True)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--image", required=True, help="Storyteller server Docker image")
    p.add_argument("--out", default="e2e-out")
    p.add_argument("--koreader", required=True, help="extracted KOReader AppImage folder (squashfs-root)")
    p.add_argument("--plugin", required=True, help="storyteller.koplugin folder")
    p.add_argument("--crossink", required=True, help="CrossInk checkout (for tools/regression/run.py)")
    p.add_argument("--x3-program", required=True, help="built CrossInk simulator (.pio/build/simulator/program)")
    p.add_argument("--apk", required=True, help="Storyteller APK built with EXPO_PUBLIC_E2E=1")
    p.add_argument("--package", default="io.github.andre5542.storyteller")
    p.add_argument("--keep-server", action="store_true")
    return Relay(p.parse_args()).run()


if __name__ == "__main__":
    sys.exit(main())
