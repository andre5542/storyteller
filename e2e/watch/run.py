#!/usr/bin/env python3
"""End-to-end test of the Garmin watch API (/api/watch) against a real
Storyteller server, making the same requests, in the same order and shape,
as the WatchShelf / StoryShelf watch app (source/AbsApi.mc in
andre5542/WatchShelf):

1. health preflight (exactly "ok", text/plain), then sign-in with a device
   code: start, poll while pending, approve the code, poll again for a token;
2. library: libraries, list, continue, authors;
3. one book: files (track durations), then the first chunk the watch
   downloads (15 s, fmt=m4a3) and a later 180 s chunk, each checked with
   ffprobe for an M4A container of the right length;
4. position: the watch saves 42 s; Storyteller's own progress API (what the
   phone app, KOReader and CrossInk read) shows it; a newer position from
   another device wins over an older one the watch flushes late; the watch
   reads the newer one back;
5. the download token, which only fetches audio and exchanges the position;
6. a wrong token is refused, and a speed other than the listed ones too.

The audiobook is two short generated MP3 chapters, imported the way the web
upload does. Nothing here needs a watch or Garmin's simulator.

Run: python3 e2e/watch/run.py --image storyteller-e2e:local --out e2e-out
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "annotation-sync"))

from server import Server  # noqa: E402

TITLE = "Lighthouse Keeper Watch E2E"
AUTHOR = "Ada Example"
CHAPTER_SECONDS = 200          # two chapters, so a 180 s chunk fits in each


class Report:
    def __init__(self, out: Path):
        self.out = out
        self.rows: list[tuple[str, bool, str]] = []

    def check(self, name: str, ok, detail: str = "") -> bool:
        self.rows.append((name, bool(ok), detail))
        print(f"   [{'PASS' if ok else 'FAIL'}] {name}" + (f": {detail}" if detail and not ok else ""), flush=True)
        return bool(ok)

    @property
    def failed(self) -> int:
        return sum(1 for r in self.rows if not r[1])

    def write(self) -> str:
        lines = ["# Garmin watch API against a real server", "",
                 f"{len(self.rows) - self.failed} of {len(self.rows)} checks passed.", "",
                 "| Check | Result |", "| --- | --- |"]
        for name, ok, detail in self.rows:
            result = "pass" if ok else "FAIL" + (f": {detail}" if detail else "")
            lines.append(f"| {name} | {result.replace('|', '/')} |")
        text = "\n".join(lines) + "\n"
        (self.out / "report.md").write_text(text)
        return text


class Watch:
    """The watch's side: every request as AbsApi.mc builds it (token in the
    query string, JSON bodies, nothing else)."""

    def __init__(self, base: str):
        self.base = base.rstrip("/") + "/api/watch"
        self.token: str | None = None

    def _open(self, req: urllib.request.Request, timeout=120):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def get(self, path: str, params: dict | None = None, raw=False, token=True):
        q = dict(params or {})
        if token and self.token:
            q["token"] = self.token
        url = f"{self.base}/{path}" + (("?" + urllib.parse.urlencode(q)) if q else "")
        status, headers, body = self._open(urllib.request.Request(url))
        if raw:
            return status, headers, body
        return status, (json.loads(body) if body and body[:1] in b"{[" else body)

    def post(self, path: str, body: dict, token=False):
        url = f"{self.base}/{path}" + (("?" + urllib.parse.urlencode({"token": self.token})) if token else "")
        req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json"})
        status, _, data = self._open(req)
        return status, (json.loads(data) if data else None)


def make_audiobook(folder: Path) -> list[Path]:
    """Two MP3 chapters with tags, like a ripped audiobook."""
    folder.mkdir(parents=True, exist_ok=True)
    out = []
    for i, freq in ((1, 440), (2, 660)):
        path = folder / f"{i:02d} Chapter {i}.mp3"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi",
                        "-i", f"sine=frequency={freq}:duration={CHAPTER_SECONDS}",
                        "-ac", "1", "-b:a", "48k",
                        "-metadata", f"title=Chapter {i}", "-metadata", f"album={TITLE}",
                        "-metadata", f"artist={AUTHOR}", "-metadata", f"track={i}",
                        str(path)], check=True)
        out.append(path)
    return out


def probe(data: bytes, path: Path) -> dict:
    path.write_bytes(data)
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=format_name,duration",
                        "-of", "json", str(path)], capture_output=True, text=True)
    return json.loads(r.stdout or "{}").get("format", {})


def run(args) -> int:
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    report = Report(out)
    server = Server(args.image, out / "data", port=args.port)
    try:
        server.start()
        server.create_admin()
        server.login()

        # -- an audiobook, imported as the web upload does ---------------
        folder = server.data / "e2e-import" / "watch-book"
        chapters = make_audiobook(folder)
        book = server.request("POST", "/api/v2/books", {
            "paths": [f"/data/e2e-import/watch-book/{p.name}" for p in chapters],
            "importMode": "copy"}, timeout=300)
        book_id = book["uuid"]
        print("imported audiobook", book_id, book.get("title"), flush=True)

        watch = Watch(server.base)

        # -- 1. preflight and sign-in with a code ------------------------
        status, headers, body = watch.get("health", raw=True, token=False)
        report.check("health answers exactly 'ok' as text/plain",
                     status == 200 and body == b"ok" and "text/plain" in headers.get("Content-Type", ""),
                     f"{status} {headers.get('Content-Type')} {body[:40]!r}")

        status, start = watch.post("device/start", {})
        report.check("device/start gives a code, a device code and the /device address",
                     status == 200 and start.get("code") and start.get("deviceCode")
                     and str(start.get("url", "")).rstrip("/").endswith("/device"), json.dumps(start))
        status, pending = watch.post("device/token", {"deviceCode": start["deviceCode"]})
        report.check("before approval the watch is told 'pending' with HTTP 200",
                     status == 200 and pending == {"status": "pending"}, f"{status} {pending}")
        server.approve_device(start["deviceCode"])
        # The watch polls once per `interval`; a poll sooner than that is
        # answered slow_down, which the watch API reports as "pending".
        time.sleep(float(start.get("interval") or 5) + 0.5)
        status, approved = watch.post("device/token", {"deviceCode": start["deviceCode"]})
        token = (approved or {}).get("user", {}).get("token")
        report.check("after approval the watch gets a token", status == 200 and approved.get("status") == "approved"
                     and token, f"{status} {approved}")
        watch.token = token

        # -- 2. library ---------------------------------------------------
        status, libs = watch.get("libraries")
        lib = (libs.get("libraries") or [{}])[0] if isinstance(libs, dict) else {}
        report.check("libraries lists the Storyteller library", status == 200 and lib.get("id"), f"{status} {libs}")
        status, listed = watch.get("list", {"lib": lib.get("id", "")})
        books = listed.get("books", []) if isinstance(listed, dict) else []
        mine = next((b for b in books if b.get("id") == book_id), None)
        report.check("list has the audiobook with its title and author",
                     status == 200 and mine and mine.get("title") and AUTHOR in mine.get("author", ""),
                     f"{status} {json.dumps(listed)[:300]}")
        status, cont = watch.get("continue", {"lib": lib.get("id", "")})
        report.check("continue answers (nothing started yet)", status == 200 and isinstance(cont, dict), f"{status}")
        status, authors = watch.get("authors", {"lib": lib.get("id", "")})
        report.check("authors lists the book's author",
                     status == 200 and any(AUTHOR in a.get("name", "") for a in authors.get("authors", [])),
                     f"{status} {authors}")

        # -- 3. files and chunks ------------------------------------------
        status, files = watch.get("files", {"item": book_id})
        tracks = files.get("files", []) if isinstance(files, dict) else []
        durations = [t.get("duration", 0) for t in tracks]
        report.check("files lists both chapters with their durations",
                     status == 200 and len(tracks) == 2 and all(abs(d - CHAPTER_SECONDS) < 2 for d in durations),
                     f"{status} {json.dumps(files)[:300]}")
        report.check("files has no saved position yet", isinstance(files, dict) and files.get("progress") in (None, {}),
                     json.dumps(files.get("progress") if isinstance(files, dict) else None))
        for label, ino, start_s, end_s in (("first 15 s chunk", 0, 0, 15),
                                           ("a 180 s chunk of chapter 2", 1, 0, 180)):
            if len(tracks) <= ino:
                report.check(f"{label} downloads as M4A of the right length", False, "no such file")
                continue
            t0 = time.monotonic()
            status, headers, data = watch.get("transcode", {
                "item": book_id, "file": tracks[ino].get("ino"), "fmt": "m4a3",
                "start": start_s, "end": end_s, "speed": 100}, raw=True)
            took = time.monotonic() - t0
            fmt = probe(data, out / f"chunk-{ino}-{start_s}-{end_s}.m4a") if status == 200 else {}
            length = float(fmt.get("duration") or 0)
            report.check(f"{label} downloads as M4A of the right length",
                         status == 200 and "mp4" in fmt.get("format_name", "") and abs(length - (end_s - start_s)) < 1.5,
                         f"{status} {fmt} {len(data)} bytes in {took:.1f} s")
        status, _, _ = watch.get("transcode", {"item": book_id, "file": tracks[0].get("ino") if tracks else "",
                                               "fmt": "m4a3", "start": 0, "end": 15, "speed": 137}, raw=True)
        report.check("a speed that isn't offered is refused", status == 400, str(status))

        # -- 4. position both ways ---------------------------------------
        now = int(time.time())
        status, saved = watch.post("progress", {"itemId": book_id, "currentTime": 42,
                                                "duration": sum(durations), "lastUpdateSec": now}, token=True)
        report.check("the watch saves its position", status == 200 and saved.get("ok"), f"{status} {saved}")
        doc = server.request("GET", f"/api/v3/books/{book_id}/progress?format=audiobook")
        report.check("Storyteller's own progress API shows the watch's position (what other devices read)",
                     doc and doc.get("references") and "42" in json.dumps(doc["references"]),
                     json.dumps(doc)[:400])
        status, newer = watch.post("progress", {"itemId": book_id, "currentTime": 250,
                                                "duration": sum(durations), "lastUpdateSec": now + 60}, token=True)
        report.check("a newer position (another device, chapter 2) is saved", status == 200 and newer.get("ok"),
                     f"{status} {newer}")
        status, late = watch.post("progress", {"itemId": book_id, "currentTime": 10,
                                               "duration": sum(durations), "lastUpdateSec": now - 600}, token=True)
        report.check("an older position flushed late does not overwrite it", status == 200 and late.get("stale"),
                     f"{status} {late}")
        status, back = watch.get("progress", {"item": book_id})
        report.check("the watch reads the newer position back, in whole-book seconds",
                     status == 200 and abs(float(back.get("currentTime", -1)) - 250) < 1, f"{status} {back}")
        status, cont = watch.get("continue", {"lib": lib.get("id", "")})
        report.check("continue now lists the book",
                     status == 200 and any(b.get("id") == book_id for b in cont.get("books", [])), f"{status} {cont}")

        # -- 5. the download token, for syncs over plain http at home ------
        # The app asks for it as it picks up the sign-in.
        status, start = watch.post("device/start", {})
        server.approve_device(start["deviceCode"])
        status, approved = watch.post("device/token", {"deviceCode": start["deviceCode"], "download": True})
        download = (approved or {}).get("download") or {}
        report.check("a watch that asks gets a download token too", status == 200 and download.get("token"),
                     f"{status} {approved}")
        report.check("inside a container the server doesn't guess its home address", "url" not in download,
                     str(download.get("url")))
        full, watch.token = watch.token, download.get("token")
        status, _, data = watch.get("transcode", {"item": book_id, "file": tracks[0].get("ino") if tracks else "",
                                                  "fmt": "m4a3", "start": 0, "end": 15, "speed": 100}, raw=True)
        report.check("the download token fetches audio", status == 200 and len(data) > 1000, f"{status} {len(data)}")
        status, back = watch.get("progress", {"item": book_id})
        report.check("the download token reads the position",
                     status == 200 and abs(float(back.get("currentTime", -1)) - 250) < 1, f"{status} {back}")
        status, _ = watch.get("list", {"lib": lib.get("id", "")})
        report.check("the download token can't list the library", status == 403, str(status))
        watch.token = full

        # -- 6. refusals ---------------------------------------------------
        good, watch.token = watch.token, "not-a-real-token"
        status, _ = watch.get("list", {"lib": lib.get("id", "")})
        report.check("a wrong token is refused with 401", status == 401, str(status))
        watch.token = good
    except Exception as e:  # noqa: BLE001 - the report says what broke
        report.check("test ran to the end", False, f"{type(e).__name__}: {e}"[:600])
        traceback.print_exc()
    finally:
        server.dump_logs(out / "server.log")
        server.stop()
    text = report.write()
    print(text)
    return 1 if report.failed else 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--image", default="storyteller-e2e:local")
    p.add_argument("--out", default="e2e-out")
    p.add_argument("--port", type=int, default=8001)
    return run(p.parse_args())


if __name__ == "__main__":
    sys.exit(main())
