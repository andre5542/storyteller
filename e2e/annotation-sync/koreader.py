"""KOReader's desktop emulator (the Linux AppImage, under Xvfb) with the
Storyteller plugin and the test driver plugin. Each session starts KOReader,
lets the driver run one script, and reads back what the driver wrote."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


class KOReader:
    def __init__(self, app_dir: Path, plugin_dir: Path, home: Path, out: Path):
        self.app_dir = app_dir  # the extracted AppImage (squashfs-root)
        self.home = home
        self.out = out
        self.session = 0
        self.library = home / "Books"
        self.library.mkdir(parents=True, exist_ok=True)
        # KOReader looks in its own folder ("plugins", next to reader.lua inside
        # the AppImage) and in the user's settings folder; the latter is ours.
        plugins = home / ".config" / "koreader" / "plugins"
        plugins.mkdir(parents=True, exist_ok=True)
        for name, src in (("storyteller.koplugin", plugin_dir), ("e2edriver.koplugin",
                                                                  HERE / "koreader" / "e2edriver.koplugin")):
            dest = plugins / name
            if dest.exists():
                shutil.rmtree(dest)
            shutil.copytree(src, dest, ignore=shutil.ignore_patterns(".git", "tests", "docs"))
        config = home / ".config" / "koreader"
        config.mkdir(parents=True, exist_ok=True)
        (config / "settings.reader.lua").write_text(
            "return {\n"
            '    ["quickstart_shown_version"] = 999999999,\n'
            f'    ["home_dir"] = "{self.library}",\n'
            '    ["start_with"] = "filemanager",\n'
            "}\n")

    @property
    def book_path(self) -> Path:
        return self.library / "Harbor Lights E2E [ebook].epub"

    def run(self, name: str, script: dict, open_book: bool, timeout: float = 420) -> dict:
        """One KOReader session. `script` holds the steps (see the driver)."""
        self.session += 1
        tag = f"koreader-{self.session:02d}-{name}"
        script_path = self.out / f"{tag}.script.json"
        result_path = self.out / f"{tag}.result.json"
        log_path = self.out / f"{tag}.log"
        script = dict(script, book_path=str(self.book_path))
        script_path.write_text(json.dumps(script, indent=2))
        if result_path.exists():
            result_path.unlink()
        env = dict(os.environ, HOME=str(self.home), STORYTELLER_E2E_SCRIPT=str(script_path),
                   STORYTELLER_E2E_OUT=str(result_path), KO_MULTIUSER="1")
        env.pop("XDG_CONFIG_HOME", None)
        target = str(self.book_path) if open_book else str(self.library)
        cmd = ["xvfb-run", "-a", "-s", "-screen 0 1072x1448x24", str(self.app_dir / "AppRun"), target]
        print(f"== KOReader session {tag}: {' '.join(cmd)}", flush=True)
        started = time.monotonic()
        with log_path.open("w") as log:
            proc = subprocess.Popen(cmd, cwd=self.app_dir, env=env, stdout=log, stderr=subprocess.STDOUT,
                                    start_new_session=True)
            try:
                proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, 9)
                proc.wait()
        lines = [l for l in log_path.read_text(errors="replace").splitlines() if "E2E:" in l]
        print("\n".join(f"   {l}" for l in lines[-40:]), flush=True)
        if not result_path.exists() or '"error"' in result_path.read_text():
            tail = log_path.read_text(errors="replace").splitlines()[-80:]
            print("\n".join("   | " + l[:300] for l in tail), flush=True)
        if not result_path.exists():
            raise AssertionError(f"KOReader session {tag} wrote no result (see {log_path.name}); "
                                 f"ran {time.monotonic() - started:.0f} s")
        result = json.loads(result_path.read_text())
        if result.get("error"):
            raise AssertionError(f"KOReader session {tag}: {result['error']}")
        if not result.get("done"):
            raise AssertionError(f"KOReader session {tag} stopped before its last step (see {log_path.name})")
        return result
