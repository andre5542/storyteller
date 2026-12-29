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

ap = argparse.ArgumentParser(); ap.add_argument("--apk"); ap.add_argument("--out"); ap.add_argument("--part", type=int, default=0); ap.add_argument("--n", type=int, default=5000)
a = ap.parse_args(); OUT = Path(a.out); OUT.mkdir(parents=True, exist_ok=True)
PKG = "io.github.andre5542.storyteller"
def adb(*c, check=False, timeout=300):
    r = subprocess.run(["adb", *c], capture_output=True, text=True, errors="replace", timeout=timeout)
    if check and r.returncode: raise SystemExit(f"adb {c}: {r.stdout}{r.stderr}")
    return r.stdout
def launcher(): return adb("shell", "cmd", "package", "resolve-activity", "--brief", "-c", "android.intent.category.LAUNCHER", PKG).split()[-1]
def open_app(): adb("shell", "am", "start", "-n", launcher())
def link(u): adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", f"'{u}'", PKG)

PHRASES = {"no books message": r"any boo|connect to a|download some", "library says none": r"No books yet|No authors yet|No matching", "zero count": r"(?<![\d,])0 (books|authors)",
           "loading": r"Loading your", "books shown": r"Currently reading|Start reading|5,?000 books|100 authors|[1-9][\d,]* authors", "signed in": r"E2E signed in"}
results = {}
ENV = dict(os.environ, OMP_THREAD_LIMIT="1")
def ocr(f, whole=False):
    """The top third, twice the size, read two ways: the message sits on a grey
    box with the refresh spinner over it, which one pass alone can miss."""
    big = str(f) + ".big.png"; im = Image.open(f).convert("L"); im = im if whole else im.crop((0, 0, im.width, im.height // 3))
    im.resize((1080, 1080 * im.height // im.width)).save(big)
    t = "".join(subprocess.run(["tesseract", big, "-", "--psm", m], capture_output=True, text=True, env=ENV).stdout for m in ("6", "11"))
    os.unlink(big); return t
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
    last = None
    for f, t in zip(fr, texts):  # every change of picture, small
        if t != last: Image.open(f).convert("RGB").resize((270, 600)).save(d / f"change-{(int(f.stem[1:]) - 1) / fps:.1f}s.jpg", quality=70)
        last = t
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
    adb("shell", "input", "keyevent", "HOME"); time.sleep(1)
    adb("shell", "am", "force-stop", PKG); time.sleep(1); open_app()
def cold(u): return lambda: (adb("shell", "am", "force-stop", PKG), time.sleep(1), link(u))
def reset(): adb("shell", "pm", "clear", PKG); adb("shell", "pm", "grant", PKG, "android.permission.POST_NOTIFICATIONS")
def sign_in():
    link("storyteller://e2e-login?server=" + urllib.parse.quote("http://10.0.2.2:8001/", safe="") + "&device_code=x")
    for n in range(60):
        time.sleep(1.5)
        if n and n % 15 == 0: link("storyteller://e2e-login?server=" + urllib.parse.quote("http://10.0.2.2:8001/", safe="") + "&device_code=x")
        (OUT / "s.png").write_bytes(subprocess.run(["adb", "exec-out", "screencap", "-p"], capture_output=True).stdout)
        if "signed in" in (t := ocr(OUT / "s.png", True)): return
    print("sign-in not seen, going on:", t, flush=True)

adb("shell", "settings", "put", "global", "hide_error_dialogs", "1")
adb("install", "-r", "-g", a.apk, check=True); BOOKS = make_books(a.n); start()
def server_up(books, delay=0.0): State.books, State.delay, State.hang = books, delay, False
try:
    server_up(BOOKS); open_app(); time.sleep(15); sign_in(); link("storyteller:///"); time.sleep(100)
    if a.part == 1:
        for i in "abcd": record(f"3{i}-launch-with-books", relaunch, 14)
    if a.part == 2:
        State.delay = 8; record("4-launch-slow-server", relaunch, 16)
        State.delay = 0; State.hang = True; record("5-launch-server-hangs", relaunch, 14); State.hang = False
        stop(); record("6-launch-server-off", relaunch, 14); start()
        record("7-open-library", cold("storyteller://library"), 14)
        record("8-open-authors", cold("storyteller://library?tab=author"), 14)
finally:
    (OUT / "requests.txt").write_text("\n".join(map(str, State.log[-3000:])))
    (OUT / "logcat.txt").write_text("\n".join(l for l in adb("logcat", "-d").splitlines() if "ReactNativeJS" in l or "AndroidRuntime" in l)[-200000:])
