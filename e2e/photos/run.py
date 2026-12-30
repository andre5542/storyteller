#!/usr/bin/env python3
"""Pictures for the docs: one book at the same synced place on every device,
and one library on every device. Uses the drivers of the position relay test.
Scratch: prints every picture as base64 in the log (PHOTO name part/parts data)."""
import argparse, base64, json, os, re, shutil, subprocess, sys, time, traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
E2E = HERE.parent
sys.path[:0] = [str(HERE), str(E2E / "position-relay"), str(E2E / "annotation-sync")]
p = argparse.ArgumentParser()
for a in ("image", "out", "koreader", "plugin", "crossink", "x3-program", "apk", "package"): p.add_argument("--" + a)
A = p.parse_args()
OUT = Path(A.out).resolve(); PH = OUT / "photos"; PH.mkdir(parents=True, exist_ok=True)
IMPORT = OUT / "server-data" / "e2e-import" / "books"
IMPORT.mkdir(parents=True, exist_ok=True)
subprocess.run([sys.executable, str(HERE / "make_books.py"), str(HERE / "alice.txt"), str(IMPORT)], check=True)
os.environ["PHOTO_BOOKS"] = str(IMPORT / "books.json")
os.environ.update(EMULATE_READER_W="1072", EMULATE_READER_H="1448", EMULATE_READER_DPI="300")

import relay_book as book  # noqa: E402
import devices  # noqa: E402
from devices import Kindle, Phone, Reader  # noqa: E402
from server import PASSWORD, USERNAME, Server  # noqa: E402
from setup_server import import_all  # noqa: E402
from x3 import X3  # noqa: E402

PLACE = "began, rather timidly, as she did not at all know"
SENTENCE = "Would you tell me, please, which way I ought to go from here?"
FOOTER = '''{["disable_progress_bar"]=false,["chapter_progress_bar"]=false,["disabled"]=false,["all_at_once"]=true,["reclaim_height"]=false,["toc_markers"]=true,
["page_progress"]=true,["time"]=false,["pages_left"]=false,["battery"]=false,["percentage"]=true,["book_time_to_read"]=false,["chapter_time_to_read"]=false,
["book_chapter"]=true,["item_prefix"]="letters",["toc_markers_width"]=2,["text_font_size"]=16,["text_font_bold"]=false,["text_font_face"]="./fonts/noto/NotoSans-Regular.ttf",
["container_height"]=20,["container_bottom_padding"]=4,["progress_margin_width"]=10,["progress_margin"]=false,["progress_bar_min_width_pct"]=20,["book_author_max_width_pct"]=30,
["book_title_max_width_pct"]=30,["book_chapter_max_width_pct"]=40,["progress_style_thin"]=true,["progress_bar_position"]="above",["align"]="center",["progress_style_thin_height"]=3,
["progress_style_thick_height"]=7,["items_separator"]="dot",["progress_pct_format"]="0",["battery_hide_threshold"]=100}'''


def step(name, f, *a, **k):
    print(f"\n######## {name}", flush=True)
    try:
        r = f(*a, **k); print(f"   ok {name}: {r if not hasattr(r, 'opened') else {w: [book.name_of(i) for i in getattr(r, w)] for w in ('opened', 'closed')}}", flush=True); return r
    except Exception:  # noqa: BLE001 - keep the other pictures
        traceback.print_exc(); print(f"   FAILED {name}", flush=True)


def keep(src, name): shutil.copy(src, PH / f"{name}.png")


def server_place(s):
    d = s.request("GET", f"/api/v3/books/{s.book_uuid}/progress?format=ebook")
    print("   server has", d["device"]["name"], d["progression"], d["references"], flush=True)


def kindle_settings(k):
    f = k.app.home / ".config" / "koreader" / "settings.reader.lua"
    f.write_text(f.read_text().replace("return {\n", 'return {\n    ["reader_footer_mode"] = 1,\n    ["footer"] = ' + FOOTER + ",\n", 1))


def kindle_library(s, books):
    home = OUT / "koreader-lib"; plugins = home / ".config/koreader/plugins"; plugins.mkdir(parents=True)
    shutil.copytree(A.plugin, plugins / "storyteller.koplugin", ignore=shutil.ignore_patterns(".git", "tests", "docs"))
    shutil.copytree(HERE / "libshot.koplugin", plugins / "libshot.koplugin")
    (home / "Books").mkdir()
    (home / ".config/koreader/settings.reader.lua").write_text(f'return {{ ["quickstart_shown_version"]=999999999, ["home_dir"]="{home}/Books", ["start_with"]="filemanager" }}\n')
    conf = OUT / "libshot.json"; conf.write_text(json.dumps({"server_url": s.base, "token": s.login(), "user": s.user(), "path": str(PH / "lib-kindle.png"), "folder": str(home / "Books"), "books": books}))
    log = OUT / "libshot.log"
    with log.open("w") as f:
        proc = subprocess.Popen(["xvfb-run", "-a", "-s", "-screen 0 1072x1448x24", str(Path(A.koreader).resolve() / "AppRun"), str(home / "Books")],
                                cwd=A.koreader, env={**{k: v for k, v in os.environ.items() if k != "XDG_CONFIG_HOME"}, "HOME": str(home), "LIBSHOT": str(conf), "KO_MULTIUSER": "1"}, stdout=f, stderr=subprocess.STDOUT, start_new_session=True)
        try: proc.wait(170)
        except subprocess.TimeoutExpired: os.killpg(proc.pid, 9)
    print("\n".join("   " + x[:200] for x in log.read_text(errors="replace").splitlines()[-12:]), flush=True)


class PhotoPhone(Phone):
    def sign_in_and_download(self):
        app, server = self.android, self.server
        code = server.device_code(); server.approve_device(code)
        app.open_link(f"storyteller://e2e-login?server=http%3A%2F%2F10.0.2.2%3A{server.port}%2F&device_code={code}")
        app.flow("sign-in", [{"extendedWaitUntil": {"visible": "E2E signed in as e2e", "timeout": 60000}}])
        app.open_link("storyteller:///")
        app.flow("download", [{"extendedWaitUntil": {"visible": f"Open details for {book.TITLE}", "timeout": 90000}}, {"tapOn": f"Open details for {book.TITLE}"},
            {"extendedWaitUntil": {"visible": "Downloads", "timeout": 30000}}, {"tapOn": "Downloads"},
            {"waitForAnimationToEnd": {"timeout": 4000}}])
        time.sleep(3)
        # The menu is a window of its own, which the view tree does not hold.
        w, h = self.width, self.height; keep(app.screenshot("app-menu"), "app-menu")
        app.tap(w * 73 // 100, h * 82 // 100); time.sleep(20); keep(app.screenshot("app-details"), "app-details")


class PhotoReader(Reader):
    asked = None
    def wait_for_page(self, sim):
        super().wait_for_page(sim); time.sleep(4)
        # A page there and back, so that "Progress synced" goes from the screen.
        for k in ("RIGHT", "LEFT"): sim.key(k); time.sleep(4); sim.settle()
    def use_server(self, sim):
        prompt, done = re.compile("Progress found!"), re.compile("Clippings sync finished")
        sim.wait_for(lambda: (bool(sim.screens) and prompt.search(sim.screens[-1][1]) is not None) or any(done.search(x) for x in sim.lines), 120, "the open sync")
        if prompt.search(sim.screen):
            sim.settle(); print("   X3 asks:", sim.screen[:300], flush=True)
            if self.asked: keep(sim.shot(OUT / "x3-ask.png"), self.asked)
        super().use_server(sim)


def x3_library(s):
    def shot(name):
        def f(sim):
            time.sleep(2); sim.settle(); print("   screen:", sim.screen[:400], flush=True); keep(sim.shot(OUT / "x3l.png"), name)
        return f
    sd = OUT / "x3-lib-sd"
    x = X3(crossink=Path(A.crossink).resolve(), program=Path(A.x3_program).resolve(), sd=sd, out=OUT, server_url=s.base, username=USERNAME, password=PASSWORD,
           settings={"textAntiAliasing": 0, "recentBooksView": 1, "librarySortMethod": 4})
    def wait_files(sim):
        end = time.monotonic() + 150
        while time.monotonic() < end and len(list(sd.rglob("*.epub"))) < 9: time.sleep(2)
        time.sleep(5); print("   files:", [str(f.relative_to(sd)) for f in sd.rglob("*.epub")], flush=True)
    x.run("lib-list", ["screen What's New 40", "key BACK", "screen Browse Files", "key DOWN", "key DOWN", "key ENTER", "screen File Transfer.*Storyteller", "key ENTER",
                       "screen Currently Reading.*All books 30", shot("x3-menu"), "key DOWN", "key DOWN", "key DOWN", "key ENTER", "screen Download all 30", shot("lib-x3-list"),
                       "key ENTER", wait_files, shot("lib-x3-downloaded")])
    order = json.loads((IMPORT / "books.json").read_text())
    files = {re.sub(r"[^a-z]", "", f.stem.lower().encode("ascii", "ignore").decode()): f for f in sd.rglob("*.epub")}
    recent = []
    for b in order:
        k = re.sub(r"[^a-z]", "", b["title"].lower().encode("ascii", "ignore").decode())
        f = next((v for n, v in files.items() if k in n or n[:8] == k[:8]), None)
        if f: recent.append({"path": "/" + str(f.relative_to(sd)), "title": b["title"], "author": b["author"], "coverBmpPath": "", "coverState": 0})
    print("   recent:", [r["path"] for r in recent], flush=True)
    (sd / ".crosspoint/recent.json").write_text(json.dumps({"books": recent}))
    def covers(sim):
        print("\n".join("   x3 log: " + x[:220] for x in sim.lines if re.search("cover|thumb|Time Machine|jpe?g|grid", x, re.I))[-6000:], flush=True)
    x.run("lib-grid", [shot("x3-home"), "key DOWN", "key DOWN", "key ENTER", shot("lib-x3-grid0"), "sleep 40", shot("lib-x3-grid"), covers, *["key RIGHT"] * 3, "sleep 15", shot("lib-x3-grid2"), covers])


def web(s, name, path, wait=6, after=None, size=(1100, 760), **ctx):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as pw:
        b = pw.chromium.launch(channel="chrome")
        try:
            c = b.new_context(viewport={"width": size[0], "height": size[1]}, device_scale_factor=2, locale="en-US", timezone_id="America/Toronto", **ctx)
            c.add_init_script("localStorage.setItem('storyteller_dismissed_changelog_version', '9999.0.0')")
            c.add_cookies([{"name": "st_token", "value": s.token, "url": s.base}])
            t = c.new_page(); t.goto(s.base + path, wait_until="networkidle", timeout=90000); t.wait_for_timeout(wait * 1000)
            for label in ("Got it",):
                g = t.get_by_role("button", name=label)
                if g.count(): g.first.click(); t.wait_for_timeout(1500)
            x = t.get_by_role("button", name="Close toast")
            if x.count(): x.first.click(); t.wait_for_timeout(1500)
            t.mouse.move(size[0] - 5, size[1] - 5); t.wait_for_timeout(1500)
            if after: after(t)
            t.screenshot(path=str(PH / f"{name}.png"))
        finally: b.close()


def app_look(ph, name, *cmds):
    ph.android.open_link("storyteller:///"); time.sleep(6)
    if cmds: ph.android.flow("look", list(cmds)); time.sleep(4)
    keep(ph.android.screenshot(name), name)


def main():
    s = Server(A.image, OUT / "server-data"); s.start(); s.create_admin(); s.login()
    ids = import_all(s.request, IMPORT, "/data/e2e-import/books"); s.book_uuid = ids[book.TITLE]
    # What the watch gets, and later the same for the place.
    watch = {}
    def ask_watch(k, path): watch[k] = s.request("GET", "/api/watch/" + path)
    kindle = Kindle(OUT, s, Path(A.koreader).resolve(), Path(A.plugin).resolve()); kindle_settings(kindle)
    x3 = PhotoReader(OUT, s, Path(A.crossink).resolve(), Path(A.x3_program).resolve())
    def first():
        kindle.visits = 1
        res = kindle.app.run("1-kindle", dict(kindle.auth, steps=[{"op": "goto", "text": PLACE}, {"op": "highlight", "text": SENTENCE}, {"op": "sync"}, {"op": "wait", "seconds": 3}, {"op": "goto", "text": PLACE},
            {"op": "pushed", "seconds": 40}, {"op": "dismiss"}, {"op": "page"}, {"op": "shot", "path": str(PH / "read-kindle0.png")}]), open_book=False)
        print("   ", [x for x in res["steps"] if x["op"] in ("sync", "highlight", "pushed")], flush=True)
    step("kindle goes to the place", first); step("server", server_place, s)
    r = step("x3 opens", x3.visit, "2-x3"); step("server", server_place, s)
    step("x3 picture", lambda: (keep(OUT / "screens/2-x3-opened.png", "read-x3"), keep(OUT / "screens/2-x3-closed.png", "read-x3b")))
    app = None
    def phone():
        nonlocal app
        app = PhotoPhone(OUT, s, Path(A.apk).resolve(), A.package)
        app.android.adb("shell", "wm", "size", "1080x1920"); app.android.adb("shell", "wm", "density", "440"); app.width, app.height = 1080, 1920; time.sleep(15)
        app.android.adb("shell", "settings", "put", "global", "sysui_demo_allowed", "1")
        for x in (["enter"], ["clock", "-e", "hhmm", "0930"], ["battery", "-e", "level", "100", "-e", "plugged", "false"], ["network", "-e", "wifi", "show", "-e", "level", "4"], ["notifications", "-e", "visible", "false"]):
            app.android.adb("shell", "am", "broadcast", "-a", "com.android.systemui.demo", "-e", "command", *x, check=False)
        time.sleep(3)
        v = app.visit("3-app"); keep(OUT / "3-app-opened.png", "read-app0"); return v
    step("app opens", phone); step("server", server_place, s)
    if app: step("app opens again", app.visit, "4-app"); step("app picture", lambda: keep(OUT / "4-app-opened.png", "read-app"))
    step("web reads", web, s, "read-web", f"/v3/books/{s.book_uuid}/read?mode=epub", 14); step("server", server_place, s)
    step("kindle opens", kindle.visit, "5-kindle"); step("kindle picture", lambda: keep(OUT / "screens/5-kindle-closed.png", "read-kindle"))
    step("server", server_place, s)
    for k, path in (("continue", "continue"), ("list", "list"), ("libraries", "libraries"), ("progress", f"progress?item={s.book_uuid}"), ("files", f"files?item={s.book_uuid}")): step("watch " + k, ask_watch, k, path)
    print("WATCH " + json.dumps(watch), flush=True)
    def nudge(t):
        t.keyboard.press("ArrowRight"); t.wait_for_timeout(4000); t.keyboard.press("ArrowLeft"); t.wait_for_timeout(6000)
    step("web reads, nudged", web, s, "read-web2", f"/v3/books/{s.book_uuid}/read?mode=epub", 14, nudge); step("server", server_place, s)
    step("web reads aloud", web, s, "read-web3", f"/v3/books/{s.book_uuid}/read?mode=readaloud", 16)
    step("web highlights", web, s, "web-highlights", "/v3/highlights")
    step("web book", web, s, "web-book", f"/v3/books/{s.book_uuid}")
    step("web library", web, s, "lib-web", "/v3/books"); step("web home", web, s, "web-home", "/v3")
    step("kindle library", kindle_library, s, ids)
    step("x3 library", x3_library, s)
    if app:
        step("app home", app_look, app, "lib-app-home")
        step("app books", app_look, app, "lib-app", {"tapOn": "All books"})
        step("app reads on", app.visit, "6-app", turns=4); step("server", server_place, s)
    def on(t):
        for _ in range(3): t.keyboard.press("ArrowRight"); t.wait_for_timeout(5000)
    step("web reads on", web, s, "read-web-on", f"/v3/books/{s.book_uuid}/read?mode=epub", 14, on,
         user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"); step("server", server_place, s)
    x3.asked = "ask-x3"; step("x3 asks", x3.visit, "7-x3")
    def kindle_asks():
        kindle.app.run("8-kindle", dict(kindle.auth, steps=[{"op": "wait", "seconds": 9}, {"op": "shot", "path": str(PH / "ask-kindle.png")}, {"op": "answer", "button": "Use server", "seconds": 10}, {"op": "page"}]), open_book=True)
    step("kindle asks", kindle_asks)
    s.dump_logs(OUT / "server.log"); s.stop()


try: main()
except Exception: traceback.print_exc()
from PIL import Image  # noqa: E402
for f in sorted(PH.glob("*.png")):
    im = Image.open(f); print("size", f.name, im.size, flush=True)
    if f.stat().st_size > 900_000: im.convert("RGB").quantize(256, method=2).save(f, optimize=True)
    d = base64.b64encode(f.read_bytes()).decode(); n = -(-len(d) // 60000)
    for i in range(n): print(f"PHOTO {f.stem} {i + 1}/{n} {d[i * 60000:(i + 1) * 60000]}", flush=True)
