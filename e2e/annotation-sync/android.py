"""The Storyteller app in an Android emulator: adb for installs, links and
screenshots, Maestro for taps, long-presses and on-screen checks."""

from __future__ import annotations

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
        proc = subprocess.run(["maestro", "test", str(path), "--debug-output", str(self.out / f"{tag}-debug")],
                              capture_output=True, text=True, timeout=900)
        (self.out / f"{tag}.log").write_text(proc.stdout + proc.stderr)
        print("\n".join("   " + l for l in proc.stdout.splitlines()[-25:]), flush=True)
        if proc.returncode != 0:
            self.screenshot(f"{tag}-failure")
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
            self.logcat(f"{tag}-failure")
            raise AssertionError(f"app flow {tag} failed after {time.monotonic() - started:.0f} s "
                                 f"(see {tag}.log and {tag}-failure.png)")
        self.screenshot(f"{tag}-end")
