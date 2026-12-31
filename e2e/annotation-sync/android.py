"""The Storyteller app in an Android emulator: adb for installs, links and
screenshots, Maestro for taps, long-presses and on-screen checks."""

from __future__ import annotations

import base64
import io
import json
import re
import subprocess
import time
from pathlib import Path

import yaml


class Android:
    def __init__(self, package: str, out: Path):
        self.package = package
        self.out = out
        self.flows = 0

    def adb(self, *args: str, check: bool = True, timeout: float = 120) -> str:
        proc = subprocess.run(["adb", *args], capture_output=True, text=True, timeout=timeout)
        if check and proc.returncode != 0:
            raise AssertionError(f"adb {' '.join(args)} failed: {proc.stdout}{proc.stderr}")
        return proc.stdout

    def install(self, apk: Path) -> None:
        print("== Android: installing", apk.name, flush=True)
        # On a slow runner the emulator's own home screen can hang, and its
        # "Pixel Launcher isn't responding" box then covers the app. Crashes of
        # the app itself still show: they are read from the crash log.
        self.adb("shell", "settings", "put", "global", "hide_error_dialogs", "1")
        self.adb("install", "-r", "-g", str(apk), timeout=300)

    def open_link(self, url: str) -> None:
        print("   link", url, flush=True)
        self.adb("shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", f"'{url}'", self.package)

    def bounds_of(self, text: str) -> tuple[int, int, int, int] | None:
        """Where `text` is on screen, from the view tree."""
        tree = subprocess.run(["maestro", "hierarchy"], capture_output=True, text=True, timeout=300).stdout
        pattern = re.escape(json.dumps(text))
        for m in re.finditer(r'\{[^{}]*' + pattern + r'[^{}]*\}', tree):
            b = re.search(r'"bounds"\s*:\s*"\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', m.group(0))
            if b:
                return tuple(int(v) for v in b.groups())
        return None

    def boxes(self, key: str, value: str) -> list[tuple[int, int, int, int]]:
        """Every on-screen box whose `key` (text, accessibilityText,
        resource-id) is `value`, from the view tree."""
        tree = subprocess.run(["maestro", "hierarchy"], capture_output=True, text=True, timeout=300).stdout
        pattern = re.escape(json.dumps(key)) + r'\s*:\s*' + re.escape(json.dumps(value))
        found = []
        for m in re.finditer(r'\{[^{}]*' + pattern + r'[^{}]*\}', tree):
            b = re.search(r'"bounds"\s*:\s*"\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', m.group(0))
            if b:
                found.append(tuple(int(v) for v in b.groups()))
        return found

    def tap(self, x: int, y: int) -> None:
        self.adb("shell", "input", "tap", str(x), str(y))

    def screen_size(self) -> tuple[int, int]:
        size = re.search(r"(\d+)x(\d+)", self.adb("shell", "wm", "size"))
        return (int(size[1]), int(size[2])) if size else (320, 640)

    def swipe_row_open(self, row_id: str, label: str) -> bool:
        """Swipe the list row `row_id` to the left and press its `label`
        action. Every row keeps its action button in the view tree, hidden
        behind the row, so pick the one at this row's height."""
        rows = self.boxes("resource-id", row_id)
        if not rows:
            print(f"   {row_id} is not on screen", flush=True)
            return False
        x1, y1, x2, y2 = rows[0]
        # Android keeps the lowest 32 dp for its own gestures, and takes a swipe
        # that starts there. A low row's middle can be in it.
        y = min((y1 + y2) // 2, self.screen_size()[1] - 40)
        if y <= y1:
            print(f"   {row_id} is too low on the screen to swipe", flush=True)
            return False
        print(f"   swipe {row_id} at y {y}", flush=True)
        self.adb("shell", "input", "swipe", str(x2 - 20), str(y), str(x1 + 20), str(y), "500")
        time.sleep(2)
        for bx1, by1, bx2, by2 in self.boxes("accessibilityText", label) + self.boxes("text", label):
            if by1 <= y <= by2 and bx1 > x1 + (x2 - x1) // 2:
                print(f"   tap {label!r} at {(bx1 + bx2) // 2},{y}", flush=True)
                self.tap((bx1 + bx2) // 2, y)
                return True
        print(f"   no {label!r} beside {row_id}", flush=True)
        return False

    def point_on(self, text: str) -> tuple[int, int]:
        """A point on the first word of `text`. The view tree gives the whole
        paragraph's box, whose middle can be blank space after a short line."""
        box = self.bounds_of(text)
        if not box:
            raise AssertionError(f"{text!r} is not on screen")
        x1, y1, x2, y2 = box
        return x1 + min(25, (x2 - x1) // 4), y1 + min(10, (y2 - y1) // 2)

    def ids_on_screen(self, prefix: str) -> set[str]:
        """Test ids starting with `prefix` that are on screen now."""
        tree = subprocess.run(["maestro", "hierarchy"], capture_output=True, text=True, timeout=300).stdout
        return set(re.findall(r'"resource-id"\s*:\s*"(' + re.escape(prefix) + r'[^"]*)"', tree))

    def scan_list(self, prefix: str, max_swipes: int = 8) -> set[str]:
        """Every test id starting with `prefix` in the open list, top to
        bottom. A list longer than the screen hides its lower rows, so swipe
        up in the lower part of the screen until no new row shows."""
        w, h = self.screen_size()
        seen = self.ids_on_screen(prefix)
        for _ in range(max_swipes):
            self.adb("shell", "input", "swipe", str(w // 2), str(h * 88 // 100), str(w // 2), str(h * 62 // 100), "400")
            time.sleep(1.5)
            now = self.ids_on_screen(prefix)
            if now <= seen:
                break
            seen |= now
        return seen

    def long_press(self, text: str, seconds: float = 2.0) -> None:
        """Hold a finger on `text` (the reader's own text selection)."""
        x, y = self.point_on(text)
        print(f"   long press on {text!r} at {x},{y}", flush=True)
        self.adb("shell", "input", "swipe", str(x), str(y), str(x), str(y), str(int(seconds * 1000)))

    def log_picture(self, path: Path) -> None:
        """A small copy of a screenshot in the CI log, as base64 JPEG, for
        when the run's artifacts can't be opened."""
        try:
            from PIL import Image

            img = Image.open(path).convert("RGB")
            img.thumbnail((360, 800))
            out = io.BytesIO()
            img.save(out, "JPEG", quality=55)
            print(f"   PICTURE {path.name} " + base64.b64encode(out.getvalue()).decode(), flush=True)
        except Exception as exc:  # noqa: BLE001 - best effort
            print("   (no picture:", exc, ")", flush=True)

    def screenshot(self, name: str) -> Path:
        path = self.out / f"{name}.png"
        with path.open("wb") as f:
            subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=f, timeout=60)
        return path

    def logcat(self, name: str) -> None:
        (self.out / f"{name}.logcat.txt").write_text(self.adb("logcat", "-d", "-t", "3000", check=False))

    APP_LOG_WORDS = ("ReactNativeJS", "Readium", "ExpoModulesCore", "Exception", "Caused by", "chromium",
                     "Decoration", "Error")

    def print_app_log(self, last: int = 60) -> None:
        """The app's own log lines that tell what went wrong (errors, the
        reader, JavaScript), for the CI log. Reads the app's whole log, which
        a busy emulator would push out of a plain tail."""
        pid = self.adb("shell", "pidof", self.package, check=False).strip().split()
        args = ["logcat", "-d"] + ([f"--pid={pid[0]}"] if pid else ["-t", "5000"])
        lines = self.adb(*args, check=False).splitlines()
        keep, after = [], 0
        for line in lines:
            if any(w in line for w in self.APP_LOG_WORDS):
                keep.append(line)
                after = 6 if ("Cannot set" in line or "Exception" in line) else after
            elif after:
                keep.append(line)
                after -= 1
        print("\n".join("   log: " + l[:300] for l in keep[-last:]), flush=True)
        # A crash of the app, if there was one (the app's own log ends with it).
        crashes = [l for l in self.adb("logcat", "-d", "-b", "crash", check=False).splitlines()
                   if l.strip() and not l.startswith("---------")]
        if crashes:
            print("\n".join("   crash: " + l[:300] for l in crashes[-40:]), flush=True)
        # Or Android stopped it, for example because memory ran out.
        stopped = [l for l in self.adb("logcat", "-d", "-b", "events", check=False).splitlines()
                   if self.package in l and re.search(r"am_(proc_start|proc_died|kill|crash|anr)", l)]
        print("\n".join("   android: " + l[:300] for l in stopped[-10:]), flush=True)

    def flow(self, name: str, commands: list) -> None:
        """Run one Maestro flow; on failure keep a screenshot, the screen's
        view tree and the log, then fail with Maestro's message."""
        self.flows += 1
        tag = f"app-{self.flows:02d}-{name}"
        path = self.out / f"{tag}.yaml"
        path.write_text(yaml.safe_dump({"appId": self.package}) + "---\n" + yaml.safe_dump(commands, sort_keys=False))
        print(f"== App flow {tag}", flush=True)
        started = time.monotonic()
        for attempt in range(3):
            proc = subprocess.run(["maestro", "test", str(path), "--debug-output", str(self.out / f"{tag}-debug")],
                                  capture_output=True, text=True, timeout=900)
            (self.out / f"{tag}.log").write_text(proc.stdout + proc.stderr)
            ran = "COMPLETED" in proc.stdout or "FAILED" in proc.stdout or "SKIPPED" in proc.stdout
            if proc.returncode == 0 or ran or attempt == 2:
                break
            # Maestro failed before running a single command (its driver on
            # the emulator did not answer): that says nothing about the app.
            # Stop the driver so that Maestro starts it afresh, and try again.
            print("   Maestro ran no command; restarting its driver and trying again:", flush=True)
            print("\n".join("   ! " + l for l in proc.stderr.splitlines()[-8:]), flush=True)
            for driver in ("dev.mobile.maestro", "dev.mobile.maestro.test"):
                self.adb("shell", "am", "force-stop", driver, check=False)
            time.sleep(5)
        print("\n".join("   " + l for l in proc.stdout.splitlines()[-25:]), flush=True)
        if proc.returncode != 0:
            self.log_picture(self.screenshot(f"{tag}-failure"))
            hierarchy = subprocess.run(["maestro", "hierarchy"], capture_output=True, text=True, timeout=300)
            (self.out / f"{tag}-failure-hierarchy.json").write_text(hierarchy.stdout)
            # What was on screen, for the CI log (artifacts may not be at hand).
            seen = []
            for key in ("text", "accessibilityText", "hintText", "resource-id"):
                for value in re.findall(rf'"{key}"\s*:\s*"([^"]+)"', hierarchy.stdout):
                    if value not in seen:
                        seen.append(value)
            print("   on screen:", " | ".join(seen)[:3000], flush=True)
            print("\n".join("   " + l for l in proc.stdout.splitlines()[-60:-25]), flush=True)
            print("\n".join("   ! " + l for l in proc.stderr.splitlines()[-20:]), flush=True)
            self.logcat(f"{tag}-failure")
            self.print_app_log()
            raise AssertionError(f"app flow {tag} failed after {time.monotonic() - started:.0f} s "
                                 f"(see {tag}.log and {tag}-failure.png)")
        self.screenshot(f"{tag}-end")
