#!/usr/bin/env python3
"""Does a place survive the way from the phone app to the watch and back?

A real server gets a book as readers have it: an ebook, a readaloud and the
audiobook. A third of its text comes after the narration, like notes and an
index. The phone app's side saves a place at a known sentence. The watch's
side reads it, plays 20 seconds and saves, counting time as the watch app does
(source/Downloads.mc and Chunks.mc in andre5542/WatchShelf): in whole seconds
for each file. Then the phone's side reads where it is now.

Once with six MP3 files and once with a single M4B with chapters.

Run: python3 e2e/watch/place.py --image storyteller-e2e:local --out e2e-out/place
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import time
import traceback
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "annotation-sync"))
sys.path.insert(0, str(HERE.parent / "position-relay"))
sys.path.insert(0, str(HERE))

from run import Report, Watch  # noqa: E402  (first: relay_book.py adds a folder with another run.py)

import relay_book as rb  # noqa: E402
from book import chapter_xhtml  # noqa: E402
from server import Server  # noqa: E402

SECONDS = 8                  # for each paragraph
FILE_SECONDS = 240.7         # 30 paragraphs, and a bit of silence
NOTES = 3                    # chapters that nobody reads out
rb.SECONDS = SECONDS


def notes_document(n: int) -> str:
    return chapter_xhtml(f"Notes {n}", [f"Note {i}. " + rb.paragraph_text(1 + i % 6, 1 + i % 30)[5:] for i in range(30)])


def add_notes(epub: Path) -> None:
    old = zipfile.ZipFile(epub)
    files = [(i, old.read(i)) for i in old.infolist()]
    old.close()
    with zipfile.ZipFile(epub, "w") as z:
        for info, data in files:
            if info.filename.endswith("content.opf"):
                text = data.decode()
                text = text.replace("</manifest>", "".join(
                    f'<item id="n{n}" href="n{n}.xhtml" media-type="application/xhtml+xml"/>' for n in range(1, NOTES + 1)
                ) + "</manifest>")
                text = text.replace("</spine>", "".join(
                    f'<itemref idref="n{n}"/>' for n in range(1, NOTES + 1)) + "</spine>")
                data = text.encode()
            z.writestr(info, data)
        for n in range(1, NOTES + 1):
            z.writestr(f"OEBPS/n{n}.xhtml", notes_document(n))


def ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", *args], check=True)


def make_files(folder: Path, kind: str) -> list[Path]:
    folder.mkdir(parents=True, exist_ok=True)
    chapter = folder.parent / "chapter.mp3"
    if not chapter.exists():
        ffmpeg("-f", "lavfi", "-i", f"sine=frequency=330:duration={FILE_SECONDS}", "-ac", "1", "-b:a", "48k", str(chapter))
    ebook = rb.make_book(folder / "Lantern.epub")
    aloud = rb.make_book(folder / "Lantern aloud.epub", chapter)
    add_notes(ebook)
    add_notes(aloud)
    if kind == "mp3":
        audio = []
        for c in range(1, 7):
            path = folder / f"{c:02d} Chapter {c}.mp3"
            path.write_bytes(chapter.read_bytes())
            audio.append(path)
    else:
        meta = folder.parent / "chapters.txt"
        meta.write_text(";FFMETADATA1\ntitle=Lantern\n" + "".join(
            f"[CHAPTER]\nTIMEBASE=1/1000\nSTART={round((c - 1) * FILE_SECONDS * 1000)}\nEND={round(c * FILE_SECONDS * 1000)}\n"
            f"title=Chapter {c}\n" for c in range(1, 7)))
        path = folder / "Lantern.m4b"
        ffmpeg("-f", "lavfi", "-i", f"sine=frequency=330:duration={6 * FILE_SECONDS}", "-i", str(meta),
               "-map_metadata", "1", "-ac", "1", "-b:a", "48k", "-f", "mp4", str(path))
        audio = [path]
    return [ebook, aloud, *audio]


def seconds_of(name: str) -> float:
    return (int(name[1]) - 1) * FILE_SECONDS + (int(name[2:]) - 1) * SECONDS


def name_at(seconds: float) -> str:
    chapter = int(seconds // FILE_SECONDS)
    return rb.mark(chapter + 1, min(30, int((seconds - chapter * FILE_SECONDS) // SECONDS) + 1))


NOTES_TEXT = sum(len(rb.paragraph_text(1 + i % 6, 1 + i % 30)) + 6 for i in range(30)) * NOTES


def phone_locator(name: str) -> dict:
    """What the phone app saves while it reads out `name`: its share of the
    whole text, notes included."""
    locator = rb.listening_locator(name)
    text = sum(size for _, size in rb.OFFSETS.values())
    locator["locations"]["totalProgression"] *= text / (text + NOTES_TEXT)
    return locator


class Phone:
    def __init__(self, server: Server, book: str):
        self.server, self.book = server, book

    def save(self, name: str) -> None:
        self.server.request("POST", f"/api/v2/books/{self.book}/positions",
                            {"locator": phone_locator(name), "timestamp": int(time.time() * 1000)})

    def sentence(self) -> str:
        got = self.server.request("GET", f"/api/v2/books/{self.book}/positions")
        return (got["locator"]["locations"].get("fragments") or ["?"])[0]

    def audio(self) -> tuple[float, float]:
        """The saved place in whole-book seconds, and its percentage."""
        doc = self.server.request("GET", f"/api/v3/books/{self.book}/progress?format=audiobook")
        ref = next(r for r in doc["references"] if "#t=" in r)
        href, t = ref.split("#t=")
        before = (int(href[:2]) - 1) * FILE_SECONDS if href[:2].isdigit() else 0
        return before + float(t.split(",")[0]), doc["progression"] * 100


def check_book(server: Server, report: Report, watch: Watch, kind: str) -> None:
    label = "six MP3 files" if kind == "mp3" else "one M4B"
    folder = server.data / "e2e-import" / f"place-{kind}"
    paths = make_files(folder, kind)
    book = server.request("POST", "/api/v2/books", {
        "paths": [f"/data/e2e-import/{folder.name}/{p.name}" for p in paths],
        "importMode": "copy", "epub2Strategy": "replace"}, timeout=300)["uuid"]
    phone = Phone(server, book)
    name = "K520"
    saved = seconds_of(name)
    phone.save(name)
    seconds, percent = phone.audio()
    report.check(f"{label}: the phone's sentence is saved at the right second", abs(seconds - saved) < 1,
                 f"{seconds:.1f} s, expected {saved:.1f} s")
    share = saved / (6 * FILE_SECONDS) * 100
    report.check(f"{label}: and its audio percentage is a percentage of the audio", abs(percent - share) < 0.5,
                 f"{percent:.1f} %, expected {share:.1f} %")

    _, files = watch.get("files", {"item": book})
    whole = [int(f["duration"]) for f in files["files"]]
    before = sum(whole[:4])  # the watch's start of chapter 5
    place = files["progress"]["currentTime"]
    report.check(f"{label}: the watch gets that sentence, in its own time", abs(place - before - 19 * SECONDS) < 0.1,
                 f"{place - before:.1f} s into chapter 5, expected {19 * SECONDS} s")
    status, _ = watch.post("progress", {"itemId": book, "currentTime": place + 20, "duration": sum(whole),
                                        "lastUpdateSec": int(time.time()) + 1}, token=True)
    heard = saved + 20
    seconds, percent = phone.audio()
    report.check(f"{label}: 20 s later is saved as 20 s later", status == 200 and abs(seconds - heard) < 0.1,
                 f"{status}, {seconds:.1f} s, expected {heard:.1f} s")
    now = phone.sentence()
    report.check(f"{label}: the phone goes on at that sentence", now == name_at(heard), f"{now}, expected {name_at(heard)}")
    with server.db() as db:
        row = db.execute("SELECT from_progression, to_progression FROM position_update_log WHERE book_uuid = ? "
                         "AND device_name = 'Garmin watch' ORDER BY received_at DESC", (book,)).fetchone()
    jump = (row["to_progression"] - row["from_progression"]) * 100
    report.check(f"{label}: the sync log shows the 20 s, not a jump", 0 < jump < 3, f"{jump:.1f} points")


def run(args) -> int:
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    report = Report(out)
    server = Server(args.image, out / "place-data", port=args.port)
    try:
        server.start()
        server.create_admin()
        server.login()
        watch = Watch(server.base)
        _, start = watch.post("device/start", {})
        server.approve_device(start["deviceCode"])
        time.sleep(float(start.get("interval") or 5) + 0.5)
        _, approved = watch.post("device/token", {"deviceCode": start["deviceCode"]})
        watch.token = approved["user"]["token"]
        for kind in ("mp3", "m4b"):
            check_book(server, report, watch, kind)
    except Exception as e:  # noqa: BLE001 - the report says what broke
        report.check("test ran to the end", False, f"{type(e).__name__}: {e}"[:600])
        traceback.print_exc()
    finally:
        server.dump_logs(out / "place-server.log")
        server.stop()
    print(report.write().replace("# Garmin watch API against a real server", "# A place, from the phone to the watch and back"))
    return 1 if report.failed else 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--image", default="storyteller-e2e:local")
    p.add_argument("--out", default="e2e-out/place")
    p.add_argument("--port", type=int, default=8001)
    return run(p.parse_args())


if __name__ == "__main__":
    sys.exit(main())
