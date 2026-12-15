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

    def long_press(self, text: str, seconds: float = 2.0) -> None:
        """Hold a finger on `text` (the reader's own text selection)."""
        box = self.bounds_of(text)
        if not box:
            raise AssertionError(f"{text!r} is not on screen")
        x, y = (box[0] + box[2]) // 2, (box[1] + box[3]) // 2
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

    def flow(self, name: str, commands: list) -> None:
        """Run one Maestro flow; on failure keep a screenshot, the screen's
        view tree and the log, then fail with Maestro's message."""
        self.flows += 1
        tag = f"app-{self.flows:02d}-{name}"
        path = self.out / f"{tag}.yaml"
        path.write_text(yaml.safe_dump({"appId": self.package}) + "---\n" + yaml.safe_dump(commands, sort_keys=False))
        print(f"== App flow {tag}", flush=True)
        started = time.monotonic()
        for attempt in range(2):
            proc = subprocess.run(["maestro", "test", str(path), "--debug-output", str(self.out / f"{tag}-debug")],
                                  capture_output=True, text=True, timeout=900)
            (self.out / f"{tag}.log").write_text(proc.stdout + proc.stderr)
            ran = "COMPLETED" in proc.stdout or "FAILED" in proc.stdout or "SKIPPED" in proc.stdout
            if proc.returncode == 0 or ran or attempt:
                break
            # Maestro failed before running a single command (its driver did
            # not connect): that says nothing about the app, so try once more.
            print("   Maestro ran no command; trying again:", flush=True)
            print("\n".join("   ! " + l for l in proc.stderr.splitlines()[-15:]), flush=True)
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
            log = (self.out / f"{tag}-failure.logcat.txt").read_text(errors="replace").splitlines()
            keep = [l for l in log if "ReactNativeJS" in l or "Readium" in l]
            print("\n".join("   " + l[:250] for l in keep[-40:]), flush=True)
            raise AssertionError(f"app flow {tag} failed after {time.monotonic() - started:.0f} s "
                                 f"(see {tag}.log and {tag}-failure.png)")
        self.screenshot(f"{tag}-end")
