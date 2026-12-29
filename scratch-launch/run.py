"""Scratch check, not for merging: records the app's launch in an emulator
against a made-up server and reads each frame, to time what the screen says."""
import argparse, os, hashlib, io, json, re, subprocess, sys, threading, time, urllib.parse, uuid
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from PIL import Image, ImageDraw

NS = uuid.UUID("12345678-1234-5678-1234-567812345678")
uid = lambda s: str(uuid.uuid5(NS, s))
A = "Quiet Amber Hidden Winter Silver Distant Broken Salt Paper Northern Hollow Bright".split()
B = "Harbor Orchard Lantern River Archive Garden Signal Meadow Compass Island Letter Bridge".split()
FIRST = "Maren Tobias Ines Callum Noor Elise Hugo Petra Anton Lucia".split()
LAST = "Hollis Varga Lindqvist Okafor Brandt Moreau Castellan Ibsen Duarte Whitlock".split()

def make_books(n):
    out = []
    for i in range(n):
        au = f"{FIRST[i % 10]} {LAST[(i // 10) % 10]}"
        s = f"{B[(i // 6) % 12]} cycle {i // 72}"
        t = f"The {A[i % 12]} {B[(i // 12) % 12]}" + (f" {i // 144 + 1}" if i >= 144 else "")
        person = dict(uuid=uid("p" + au), id=i % 100, name=au, fileAs=au, createdAt="2026-01-01 00:00:00", updatedAt="2026-01-01 00:00:00")
        out.append(dict(uuid=uid(f"b{i}"), id=i + 1, title=t, subtitle=None, description="A made-up book for a test. " * 50,
            publicationDate=None, rating=None, language="en", suffix="", alignedAt=None, alignedByStorytellerVersion=None, alignedWith=None,
            createdAt=f"2026-{i % 12 + 1:02d}-{i % 28 + 1:02d} 10:00:00", updatedAt="2026-01-01 00:00:00",
            status=dict(uuid=uid("st" + "TR"[i % 97 == 0]), name="Reading" if i % 97 == 0 else "To read"), position=None,
            ebook=dict(uuid=uid(f"e{i}")), audiobook=None, audiobooks=[], readaloud=None, authors=[person], narrators=[], creators=[],
            series=[dict(uuid=uid("s" + s), name=s, position=i % 6 + 1, featured=True)], collections=[],
            tags=[dict(uuid=uid("t" + x), name=x) for x in ("Fiction", A[i % 12])]))
    return out

class State: books, delay, hang, log = [], 0.0, False, []
def cover(path):
    h = hashlib.md5(path.encode()).digest()
    im = Image.new("RGB", (200, 300), (60 + h[0] // 2, 60 + h[1] // 2, 60 + h[2] // 2))
    ImageDraw.Draw(im).rectangle((20, 30, 180, 110), outline="white", width=3)
    b = io.BytesIO(); im.save(b, "PNG"); return b.getvalue()

class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def send(self, code, body, ctype="application/json"):
        if not isinstance(body, bytes): body = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def go(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n: self.rfile.read(n)
        u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query)); p = u.path
        State.log.append((round(time.time(), 1), self.command, self.path[:90]))
        if State.hang: time.sleep(300); return
        if p.endswith("/device/token"): return self.send(200, dict(access_token="t", token_type="bearer", expires_in=10**9))
        if p.endswith("/user"): return self.send(200, dict(id="u", username="tester", name="Tester", email="t@example.invalid"))
        if p.endswith("/statuses"): return self.send(200, [dict(uuid=uid("st" + x), name=x, isDefault=x == "To read") for x in ("To read", "Reading", "Read")])
        if p.endswith("/books"):
            time.sleep(State.delay)
            o, l = int(q.get("offset", 0)), int(q.get("limit", 10**6))
            return self.send(200, State.books[o:o + l])
        if "cover" in p: return self.send(200, cover(p.split("/")[-2]), "image/png")
        self.send(404, dict(message="Not found"))
    do_GET = do_POST = do_PUT = do_HEAD = go

class Server(ThreadingHTTPServer): daemon_threads = True; allow_reuse_address = True
srv = None
def start():
    global srv
    srv = Server(("0.0.0.0", 8001), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
def stop():
    srv.shutdown(); srv.server_close()

ap = argparse.ArgumentParser(); ap.add_argument("--apk"); ap.add_argument("--out"); ap.add_argument("--part", type=int, default=0); ap.add_argument("--n", type=int, default=1500)
a = ap.parse_args(); OUT = Path(a.out); OUT.mkdir(parents=True, exist_ok=True)
PKG = "io.github.andre5542.storyteller"
def adb(*c, check=False, timeout=300):
    r = subprocess.run(["adb", *c], capture_output=True, text=True, timeout=timeout)
    if check and r.returncode: raise SystemExit(f"adb {c}: {r.stdout}{r.stderr}")
    return r.stdout
def launcher(): return adb("shell", "cmd", "package", "resolve-activity", "--brief", "-c", "android.intent.category.LAUNCHER", PKG).split()[-1]
def open_app(): adb("shell", "am", "start", "-n", launcher())
def link(u): adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", f"'{u}'", PKG)

PHRASES = {"no books message": r"any books|connect to a Story", "library says none": r"No books yet|No authors yet|No matching", "zero count": r"(?<![\d,])0 (books|authors)",
           "loading": r"Loading your", "books shown": r"Recently added|1,?500 books|100 authors|[1-9][\d,]* authors", "signed in": r"E2E signed in"}
results = {}
ENV = dict(os.environ, OMP_THREAD_LIMIT="1")
def ocr(f): return subprocess.run(["tesseract", str(f), "-", "--psm", "11"], capture_output=True, text=True, env=ENV).stdout
def ocr_all(frames):
    """Each different picture is read once: most frames repeat the one before."""
    keys = [hashlib.md5(Image.open(f).convert("L").resize((90, 200)).point(lambda v: v // 16).tobytes()).hexdigest() for f in frames]
    first = {}
    for k, f in zip(keys, frames): first.setdefault(k, f)
    print("   ", len(frames), "frames,", len(first), "different", flush=True)
    with ThreadPoolExecutor(4) as ex: read = dict(zip(first, ex.map(ocr, first.values())))
    return [read[k] for k in keys]
def record(name, action, secs, fps=10):
    print("==", name, flush=True)
    adb("shell", "rm", "-f", "/sdcard/r.mp4")
    rec = subprocess.Popen(["adb", "shell", "screenrecord", "--size", "540x1200", "--bit-rate", "8000000", "--time-limit", str(secs), "/sdcard/r.mp4"])
    time.sleep(1.5); action(); rec.wait(timeout=secs + 60); time.sleep(1)
    d = OUT / name; d.mkdir(exist_ok=True); adb("pull", "/sdcard/r.mp4", str(d / "r.mp4"))
    subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(d / "r.mp4"), "-vf", f"fps={fps}", str(d / "f%04d.png")])
    fr = sorted(d.glob("f*.png"))
    texts = ocr_all(fr)
    seen = {k: [i for i, t in enumerate(texts) if re.search(rx, t)] for k, rx in PHRASES.items()}
    res = {k: dict(seconds=round(len(v) / fps, 1), first=round(v[0] / fps, 1), last=round(v[-1] / fps, 1)) for k, v in seen.items() if v}
    keep = {v[len(v) // 2] for v in seen.values() if v} | ({len(fr) - 1} if fr else set())
    for i, f in enumerate(fr):
        if i in keep: f.rename(d / f"at-{i / fps:.1f}s.png")
        else: f.unlink()
    adb("exec-out", "true")
    (d / "end.png").write_bytes(subprocess.run(["adb", "exec-out", "screencap", "-p"], capture_output=True).stdout)
    results[name] = res; print("  ", json.dumps(res), flush=True)
    (OUT / "results.json").write_text(json.dumps(results, indent=1))
def relaunch():
    adb("shell", "am", "force-stop", PKG); time.sleep(1); open_app()
def cold(u): return lambda: (adb("shell", "am", "force-stop", PKG), time.sleep(1), link(u))
def reset(): adb("shell", "pm", "clear", PKG); adb("shell", "pm", "grant", PKG, "android.permission.POST_NOTIFICATIONS")
def sign_in():
    link("storyteller://e2e-login?server=" + urllib.parse.quote("http://10.0.2.2:8001/", safe="") + "&device_code=x")
    for _ in range(40):
        time.sleep(1.5)
        (OUT / "s.png").write_bytes(subprocess.run(["adb", "exec-out", "screencap", "-p"], capture_output=True).stdout)
        if "signed in" in (t := ocr(OUT / "s.png")): return
    raise SystemExit("sign-in did not finish: " + t)

adb("shell", "settings", "put", "global", "hide_error_dialogs", "1")
adb("install", "-r", "-g", a.apk, check=True); BOOKS = make_books(a.n); start()
def server_up(books, delay=0.0): State.books, State.delay, State.hang = books, delay, False
try:
    if a.part == 1:
        record("1-new-phone-no-server", open_app, 12)
        server_up(BOOKS, 0.4); sign_in(); record("2-first-sync", lambda: link("storyteller:///"), 45, 5)
        time.sleep(15); server_up(BOOKS)
        for i in "abc": record(f"3{i}-launch-with-books", relaunch, 10)
    if a.part == 2:
        server_up(BOOKS); open_app(); time.sleep(5); sign_in(); link("storyteller:///"); time.sleep(60)
        State.delay = 8; record("4-launch-slow-server", relaunch, 14)
        State.delay = 0; State.hang = True; record("5-launch-server-hangs", relaunch, 14); State.hang = False
        stop(); record("6-launch-server-off", relaunch, 10); start()
        record("7-open-library", cold("storyteller://library"), 10)
        record("8-open-authors", cold("storyteller://library?tab=author"), 10)
    if a.part == 3:
        server_up([]); open_app(); time.sleep(5); sign_in(); record("9-server-without-books", lambda: link("storyteller:///"), 10)
        record("9b-relaunch-without-books", relaunch, 10)
        reset(); sign_in(); State.hang = True; record("10-no-books-server-hangs", lambda: link("storyteller:///"), 45, 2)
finally:
    (OUT / "requests.txt").write_text("\n".join(map(str, State.log[-3000:])))
    (OUT / "logcat.txt").write_text("\n".join(l for l in adb("logcat", "-d").splitlines() if "ReactNativeJS" in l or "AndroidRuntime" in l)[-200000:])
