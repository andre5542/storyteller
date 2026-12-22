"""The X3 firmware in the CrossInk simulator, driven with button presses by
CrossInk's own regression runner (tools/regression/run.py), on one SD card
that is kept between sessions so the reader remembers its book and clippings."""

from __future__ import annotations

import json
import re
import struct
import sys
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace


def log_picture(path: Path, size: int = 400, quality: int = 60) -> None:
    """A copy of a screenshot in the CI log, as base64 JPEG (small by
    default), for when the run's artifacts can't be opened."""
    import base64
    import io

    from PIL import Image

    img = Image.open(path).convert("RGB")
    img.thumbnail((size, size))
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality)
    print(f"   PICTURE {path.name} " + base64.b64encode(buf.getvalue()).decode(), flush=True)


@dataclass
class Clip:
    text: str
    key: str
    uploaded: bool
    scoped: bool


def read_clippings(sd: Path) -> list[Clip]:
    """Every clipping on the card, read the way ClippingStore::readFromFile
    reads its v7 files (src/ClippingStore.cpp)."""
    clips: list[Clip] = []
    folder = sd / ".crosspoint" / "clippings"
    for path in sorted(folder.glob("*.bin")) if folder.exists() else []:
        data = path.read_bytes()
        pos = 0

        def take(fmt: str):
            nonlocal pos
            values = struct.unpack_from("<" + fmt, data, pos)
            pos += struct.calcsize("<" + fmt)
            return values if len(values) > 1 else values[0]

        def take_bytes(n: int) -> bytes:
            nonlocal pos
            chunk = data[pos:pos + n]
            pos += n
            return chunk

        version = take("B")
        if version < 7:
            raise AssertionError(f"{path.name}: clipping file version {version}, expected 7")
        count = take("H")
        for _ in range(3):  # title, author, path
            take_bytes(take("I"))
        deleted = take("H")
        for _ in range(deleted):
            take_bytes(take("I"))
        for _ in range(count):
            take("HHHHHHHH")  # spine, start/end page, page count, start/end word, word count, paragraph
            take("I")  # timestamp
            take("I")  # layout signature
            take("H")  # table selection
            take("II")  # source range
            key = take_bytes(take("I")).decode("utf-8", "replace")
            flags = take("B")
            take_bytes(48)  # chapter title
            text = take_bytes(take("H")).decode("utf-8", "replace")
            clips.append(Clip(text=text, key=key, uploaded=bool(flags & 1), scoped=bool(flags & 2)))
    return clips


@dataclass
class Mark:
    spine: int
    progress: float
    chapter: str
    snippet: str


def read_bookmarks(sd: Path) -> list[Mark]:
    """Every bookmark on the card, read the way BookmarkStore reads its v5
    files (src/BookmarkStore.cpp)."""
    marks: list[Mark] = []
    folder = sd / ".crosspoint" / "bookmarks"
    for path in sorted(folder.glob("*.bin")) if folder.exists() else []:
        data = path.read_bytes()
        version, count = struct.unpack_from("<BH", data, 0)
        if version != 5:
            raise AssertionError(f"{path.name}: bookmark file version {version}, expected 5")
        pos = 3
        for _ in range(3):  # title, author, path
            (n,) = struct.unpack_from("<I", data, pos)
            pos += 4 + n
        for _ in range(count):
            spine, progress, _stamp = struct.unpack_from("<HfI", data, pos)
            pos += 10
            chapter = data[pos:pos + 48].split(b"\0")[0].decode("utf-8", "replace")
            pos += 48 + 2  # chapter title, paragraph
            snippet = data[pos:pos + 64].split(b"\0")[0].decode("utf-8", "replace")
            pos += 64
            marks.append(Mark(spine, progress, chapter, snippet))
    return marks


@dataclass
class X3:
    crossink: Path
    program: Path
    sd: Path
    out: Path
    server_url: str
    username: str
    password: str
    session: int = 0
    settings: dict = field(default_factory=dict)  # more reader settings
    runner: object = field(default=None, init=False)

    def __post_init__(self):
        sys.path.insert(0, str(self.crossink / "tools" / "regression"))
        import run as runner  # CrossInk's regression runner

        self.runner = runner
        self.sd.mkdir(parents=True, exist_ok=True)
        state = self.sd / ".crosspoint"
        state.mkdir(parents=True, exist_ok=True)
        # The Storyteller account, with clipping sync on and sync when a book
        # opens (1) and closes (2), on the test network the reader knows.
        (state / "koreader.json").write_text(json.dumps({
            "cfgVersion": 3, "username": self.username, "password": self.password, "serverUrl": self.server_url,
            "serverType": 3, "autoSyncTriggers": 3, "syncClippings": True}))
        # A short press of Power starts a clipping (as clip-hold-line.scn),
        # and holding Confirm adds or removes a bookmark on the page.
        runner.merge_settings(self.sd, {"shortPwrBtn": 21, "longPressMenuAction": 5, **self.settings})
        (state / "wifi.json").write_text(json.dumps({
            "lastConnectedSsid": "regression-wifi",
            "credentials": [{"ssid": "regression-wifi", "password_obf": ""}]}))

    def run(self, name: str, steps: list, online: bool = True, timeout: float = 400) -> None:
        """One power-on of the reader: run `steps` (regression .scn step lines,
        or functions that take the running simulator)."""
        r = self.runner
        self.session += 1
        tag = f"x3-{self.session:02d}-{name}"
        out = self.out / tag
        out.mkdir(parents=True, exist_ok=True)
        args = SimpleNamespace(no_device_limits=False, update_references=False, verbose=True, pixel_tolerance=0.002,
                               loading_limit=60.0)
        env = r.base_env(args, self.sd)
        if online:
            env["CROSSPOINT_SIM_WIFI_NETWORKS"] = "regression-wifi:-40:open"
        numbered = [(i + 1, line) for i, line in enumerate(s for s in steps if callable(s) or s.strip())]
        # `sync-prompt SECS` and `picture NAME` are ours, not the regression
        # runner's: they split the steps, and the runner runs each part.
        parts: list[list[tuple[int, object]]] = [[]]
        for number, line in numbered:
            if callable(line) or line.startswith(("sync-prompt", "picture ")):
                parts.append([(number, line)])
                parts.append([])
            else:
                parts[-1].append((number, line))
        result = r.Result(tag, "PASS", 0)
        print(f"== X3 session {tag} ({'online' if online else 'offline'})", flush=True)
        sim = r.Simulator(self.program, out, env, out / "serial.log", args.loading_limit)
        try:
            for part in parts:
                if part and callable(part[0][1]):
                    part[0][1](sim)
                    continue
                if part and part[0][1].startswith("sync-prompt"):
                    self.answer_sync_prompt(sim, float(part[0][1].split()[1]))
                    continue
                if part and part[0][1].startswith("picture "):
                    # `picture NAME` is ours too: a screenshot for the report.
                    name = part[0][1].split()[1]
                    shot = sim.shot(out / f"{name}.png")
                    print(f"    screen: {sim.screen[:200]}", flush=True)
                    log_picture(shot, 900, 80)
                    continue
                scenario = r.Scenario(path=Path(f"{tag}.scn"), name=tag, timeout=timeout)
                scenario.steps = part
                r.run_steps(sim, scenario, out, result, args)
            sim.settle()
            sim.check_health()
        except r.StepFailure as exc:
            sim.health_checks = False
            try:
                sim.shot(out / "failure.png")
                log_picture(out / "failure.png")
            except Exception:  # noqa: BLE001 - best effort
                pass
            raise AssertionError(f"X3 session {tag}: {exc}") from None
        finally:
            sim.stop()
            lines = (out / "serial.log").read_text(errors="replace").splitlines()
            interesting = [l for l in lines if "StorytellerClip" in l or "ReadingSync" in l or "[SCREEN]" in l]
            print("\n".join("   " + l[:220] for l in interesting[-30:]), flush=True)

    def answer_sync_prompt(self, sim, timeout: float) -> None:
        """When a book opens, Auto Sync asks which position to keep if another
        device read further (or less far). Keep this reader's page without
        sending it ("Keep local"), so the clipping steps start from the page
        the test expects. Skipped when the open sync ends without asking."""
        prompt = re.compile(r"Progress found!")
        done = re.compile(r"Clippings sync finished")
        try:
            sim.wait_for(lambda: (bool(sim.screens) and prompt.search(sim.screens[-1][1]) is not None)
                         or any(done.search(l) for l in sim.lines), timeout, "the open sync")
        except self.runner.StepFailure:
            print("    -- no sync prompt", flush=True)
            return
        screen = sim.screen
        if not prompt.search(screen):
            print("    -- no sync prompt (the open sync finished)", flush=True)
            return
        # Options: Use server (0), Keep local and sync (1), Keep local (2).
        # The furthest is selected: 1 when this reader is ahead, else 0.
        local_ahead = "Ahead" in screen and not re.search(r"Ahead \| Remote", screen)
        sim.key("DOWN" if local_ahead else "UP")
        sim.key("ENTER")
        print(f"    ok sync prompt answered Keep local ({'this reader' if local_ahead else 'server'} was ahead)",
              flush=True)

    def clippings(self) -> list[Clip]:
        return read_clippings(self.sd)

    def bookmarks(self) -> list[Mark]:
        return read_bookmarks(self.sd)
