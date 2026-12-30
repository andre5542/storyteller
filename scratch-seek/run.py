"""Scratch check, not for merging: drives the audio player in an emulator with
a made-up book from a made-up server, and keeps the pictures and what the app
sent to the server."""
import argparse, json, re, subprocess, threading, time, urllib.parse, uuid, zipfile, traceback
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from PIL import Image, ImageDraw
import io

ap = argparse.ArgumentParser(); ap.add_argument("--apk"); ap.add_argument("--out"); a = ap.parse_args()
OUT = Path(a.out); OUT.mkdir(parents=True, exist_ok=True)
PKG = "io.github.andre5542.storyteller"
uid = lambda s: str(uuid.uuid5(uuid.UUID("12345678-1234-5678-1234-567812345678"), s))
TITLE, BOOK = "The Quiet Harbor", uid("book")
CHAPTERS = [("The long tide", 4 * 3600), ("Low water", 2400), ("Harbor lights", 3600)]

def make_zip():
    d = OUT.parent / "audio"; d.mkdir(exist_ok=True)
    order = []
    for i, (t, s) in enumerate(CHAPTERS):
        f = d / f"c{i + 1}.mp3"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", f"sine=frequency={200 + 60 * i}:sample_rate=16000:duration={s}",
                        "-af", "volume=0.05", "-ac", "1", "-b:a", "16k", "-write_xing", "0", str(f)], check=True)
        order.append(dict(href=f.name, type="audio/mpeg", duration=s, title=t))
    manifest = {"@context": "https://readium.org/webpub-manifest/context.jsonld",
        "metadata": {"@type": "http://schema.org/Audiobook", "conformsTo": "https://readium.org/webpub-manifest/profiles/audiobook",
                     "title": TITLE, "identifier": BOOK, "duration": sum(s for _, s in CHAPTERS)},
        "links": [], "readingOrder": order, "toc": [dict(href=o["href"] + "#t=0", title=o["title"]) for o in order]}
    z = OUT.parent / "book.zip"
    with zipfile.ZipFile(z, "w", zipfile.ZIP_STORED) as f:
        f.writestr("manifest.audiobook-manifest", json.dumps(manifest))
        for o in order: f.write(d / o["href"], o["href"])
    print("book", z.stat().st_size, flush=True)
    return z.read_bytes()
ZIP = make_zip()

person = lambda n: dict(uuid=uid(n), id=1, name=n, fileAs=n, createdAt="2026-01-01 00:00:00", updatedAt="2026-01-01 00:00:00")
BOOKS = [dict(uuid=BOOK, id=1, title=TITLE, subtitle=None, description="A made-up book for a test.", publicationDate=None, rating=None,
    language="en", suffix="", alignedAt=None, alignedByStorytellerVersion=None, alignedWith=None, createdAt="2026-12-01 10:00:00",
    updatedAt="2026-01-01 00:00:00", status=dict(uuid=uid("stReading"), name="Reading"), position=None, ebook=None,
    audiobook=dict(uuid=uid("audio")), audiobooks=[], readaloud=None, authors=[person("Maren Hollis")], narrators=[person("Tobias Varga")],
    creators=[], series=[], collections=[], tags=[])]
position, posts, log = None, [], []
def cover():
    im = Image.new("RGB", (600, 600), (28, 74, 94)); d = ImageDraw.Draw(im)
    d.rectangle((0, 380, 600, 600), fill=(17, 48, 63)); d.ellipse((380, 90, 480, 190), fill=(240, 214, 150))
    d.polygon([(200, 380), (240, 180), (280, 380)], fill=(226, 232, 235))
    b = io.BytesIO(); im.save(b, "PNG"); return b.getvalue()
class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def send(self, code, body=b"", ctype="application/json"):
        if not isinstance(body, bytes): body = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body))); self.end_headers()
        if self.command != "HEAD": self.wfile.write(body)
    def go(self):
        global position
        n = int(self.headers.get("Content-Length") or 0); body = self.rfile.read(n) if n else b""
        p = urllib.parse.urlparse(self.path).path
        log.append((round(time.time(), 1), self.command, self.path[:120]))
        if p.endswith("/device/token"): return self.send(200, dict(access_token="t", token_type="bearer", expires_in=10**9))
        if p.endswith("/user"): return self.send(200, dict(id="u", username="tester", name="Tester", email="t@example.invalid"))
        if p.endswith("/statuses"): return self.send(200, [dict(uuid=uid("st" + x), name=x, isDefault=x == "To read") for x in ("To read", "Reading", "Read")])
        if p.endswith("/positions"):
            if self.command == "GET": return self.send(200, position) if position else self.send(404, dict(message="none"))
            new = json.loads(body)
            if position and new["timestamp"] < position["timestamp"]: return self.send(409, dict(message="older"))
            if not position or new["timestamp"] != position["timestamp"]:
                posts.append(dict(href=new["locator"]["href"], t=new["locator"]["locations"].get("fragments"), timestamp=new["timestamp"]))
                print("   server got", posts[-1], flush=True)
            position = new; return self.send(204)
        if p.endswith("/files"): return self.send(200, ZIP, "application/audiobook+zip")
        if p.endswith("/books"): return self.send(200, BOOKS if "offset=0" in self.path or "offset" not in self.path else [])
        if p.endswith("/books/" + BOOK): return self.send(200, BOOKS[0])
        if "cover" in p: return self.send(200, cover(), "image/png")
        self.send(404, dict(message="Not found"))
    do_GET = do_POST = do_PUT = do_HEAD = go
srv = ThreadingHTTPServer(("0.0.0.0", 8001), H); srv.daemon_threads = True
threading.Thread(target=srv.serve_forever, daemon=True).start()

def adb(*c, timeout=300):
    return subprocess.run(["adb", *c], capture_output=True, text=True, errors="replace", timeout=timeout).stdout
def link(u): adb("shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", f"'{u}'", PKG)
def shot(name):
    (OUT / f"{name}.png").write_bytes(subprocess.run(["adb", "exec-out", "screencap", "-p"], capture_output=True).stdout); print("   shot", name, flush=True)
def nodes():
    for _ in range(6):
        adb("shell", "rm", "-f", "/sdcard/u.xml"); adb("shell", "uiautomator", "dump", "/sdcard/u.xml")
        x = adb("shell", "cat", "/sdcard/u.xml")
        if "<hierarchy" in x:
            out = []
            for n in ET.fromstring(x[x.index("<?xml"):]).iter("node"):
                b = [int(v) for v in re.findall(r"\d+", n.get("bounds"))]
                for k in ("text", "content-desc"):
                    if n.get(k): out.append((n.get(k), b))
            anr = [b for t, b in out if t == "Wait"]
            if anr and any("responding" in t for t, _ in out):
                print("   closing", out[0][0], flush=True)
                adb("shell", "input", "tap", str((anr[0][0] + anr[0][2]) // 2), str((anr[0][1] + anr[0][3]) // 2)); time.sleep(2); continue
            return out
        time.sleep(1)
    return []
def find(rx, tries=1):
    for i in range(tries):
        # The mini player stays mounted under the player: take the banner on top
        hits = [(t, b) for t, b in nodes() if re.search(rx, t)]
        if hits and rx in ("^Play$", "^Pause$"): return min(hits, key=lambda h: abs(h[1][0] + h[1][2] - 1080))  # the player's own is in the middle
        if hits: return min(hits, key=lambda h: h[1][1]) if rx.startswith(("^Back to", "^Dismiss")) else hits[0]
        if i < tries - 1: time.sleep(2)
def tap(rx, tries=5):
    f = find(rx, tries)
    if not f: shot("missing-" + re.sub(r"\W+", "-", rx)); raise AssertionError(f"{rx} is not on screen: {[t for t, _ in nodes()][:60]}")
    x, y = (f[1][0] + f[1][2]) // 2, (f[1][1] + f[1][3]) // 2
    print("   tap", f, flush=True); adb("shell", "input", "tap", str(x), str(y)); return f
results = []
def go(u, rx, n=5):
    for i in range(n):
        link(u); time.sleep(6)
        f = find(rx, 4)
        if f: return f
        print("   not there yet", rx, texts()[:20], flush=True)
    shot("missing"); raise AssertionError(f"{rx} did not open")
def check(name, ok, seen=None):
    results.append((bool(ok), name, str(seen)[:300])); print("PASS" if ok else "FAIL", name, seen, flush=True)
def slider(rx):
    f = find(rx, 5); assert f, f"no slider {rx}"
    return f[1]
def at(b, share): return str(int(b[0] + (b[2] - b[0]) * share)), str((b[1] + b[3]) // 2)
def texts(): return [t for t, _ in nodes()]
def times(ts): return [t for t in ts if re.fullmatch(r"-?\d+(:\d\d)+", t)]
def seconds(t):
    s = 0
    for v in t.strip("-").split(":"): s = s * 60 + int(v)
    return s
BACK = r"^Back to \d"

try:
    adb("shell", "settings", "put", "global", "hide_error_dialogs", "1")
    print(adb("install", "-r", "-g", a.apk), flush=True)
    adb("shell", "input", "keyevent", "HOME"); time.sleep(45); nodes(); time.sleep(10); print("launcher", texts()[:8], flush=True); shot("00-launcher")
    adb("shell", "monkey", "-p", PKG, "-c", "android.intent.category.LAUNCHER", "1"); time.sleep(20)
    link("storyteller://e2e-login?server=" + urllib.parse.quote("http://10.0.2.2:8001/", safe="") + "&device_code=x")
    print("sign-in", find("signed in", 30), flush=True)
    link("storyteller:///"); time.sleep(15); shot("00-home")
    go(f"storyteller://book/{BOOK}", r"^Download"); shot("00-book")
    tap(r"^Download"); time.sleep(4); shot("00-downloading"); print(texts(), flush=True)
    for word in ("^Not now$", "^No thanks$", "^No$", "^Skip$"):
        f = find(word)
        if f: tap(word, 1); break
    f = find(r"^Listen to|^Remove", 40); print("downloaded", f, flush=True); shot("00-downloaded")
    go(f"storyteller://listen/{BOOK}?format=audiobook", "^Playback position$"); time.sleep(5)
    check("the player opens", find("^Playback position$", 10)); shot("00-player"); print(texts(), flush=True)

    b = slider("^Playback position$")
    adb("shell", "input", "tap", *at(b, 0.8)); time.sleep(12)  # settle: a new jump starts from here
    ts = texts(); here = times(ts)[0]; print("here", here, ts, flush=True); shot("01-before")
    # An accidental brush, paused
    adb("shell", "input", "swipe", *at(b, 0.8), *at(b, 0.3), "900"); time.sleep(2.5)
    shot("02-after-brush"); f = find(BACK, 3); check("a brush offers the way back", f, f)
    check("to the place before the brush", f and abs(seconds(f[0].split()[2]) - seconds(here)) <= 2, (f and f[0], here))
    away = times(texts()); n = len(posts)
    tap(BACK); time.sleep(2.5); shot("03-back"); ts = texts()
    check("the player is back", abs(seconds(times(ts)[0]) - seconds(here)) <= 2, (times(ts), "was at", away))
    check("the banner is gone", not any(re.search(BACK, t) for t in ts))
    time.sleep(6); check("the server got the place before the brush", len(posts) > n and posts[-1]["href"] == "c1.mp3" and abs(float(posts[-1]["t"][0][2:]) - seconds(here)) <= 2, posts[-3:])

    # Next chapter while playing, then pause there so the jump itself is sent
    # The screen cannot be read while audio plays, so the places to press are read first
    mid = lambda f: (str((f[1][0] + f[1][2]) // 2), str((f[1][1] + f[1][3]) // 2))
    play, following = mid(find("^Play$", 5)), mid(find("^Next track$", 5))
    press = lambda at: adb("shell", "input", "tap", *at)
    press(play); time.sleep(12); press(play); time.sleep(5); here = times(texts())[0]; print("paused at", here, flush=True)
    press(play); time.sleep(2); press(following); time.sleep(2.5); shot("04-next-chapter"); press(play); time.sleep(6)
    f = find(BACK, 3); check("next chapter offers the way back, playing", f, f); print(texts(), flush=True)
    check("the server has the wrong chapter now", posts and posts[-1]["href"] == "c2.mp3", posts[-2:]); shot("04b-paused")
    tap(BACK); time.sleep(3); shot("05-back-from-chapter"); ts = texts()
    check("back in the first chapter", abs(seconds(times(ts)[0]) - seconds(here)) <= 20 and "The long tide" in ts, (times(ts), here))
    time.sleep(6); check("the server has the first chapter again", posts[-1]["href"] == "c1.mp3", posts[-2:])

    # Skip buttons
    time.sleep(6)
    before = times(texts())[0]
    for _ in range(4): tap("^Forward 30 seconds$", 1)
    time.sleep(2); ts = texts(); check("four skips of 30 s move two minutes", 100 <= seconds(times(ts)[0]) - seconds(before) <= 140, (before, times(ts)[0]))
    check("the skip buttons offer nothing", not any(re.search(BACK, t) for t in ts)); shot("06-skips")

    # Previous chapter: Android starts the chapter again
    tap("^Previous track$"); time.sleep(2.5); shot("07-previous"); f = find(BACK, 3); check("previous offers the way back", f, (f, times(texts())))
    t0 = time.time(); time.sleep(45); check("still there after about 50 s", find(BACK), round(time.time() - t0))
    time.sleep(max(0, 64 - (time.time() - t0))); check("gone after a minute", not find(BACK)); shot("08-gone")

    # The mini player on the home screen
    b = slider("^Playback position$"); adb("shell", "input", "tap", *at(b, 0.6)); time.sleep(3)
    f = find("^Dismiss the way back$"); check("it can be dismissed", f); tap("^Dismiss the way back$"); time.sleep(1.5); check("dismissed", not find(BACK))
    tap("^Minimize player$"); time.sleep(3); shot("09-home"); time.sleep(10)
    b = slider("^Mini player progress$"); print("mini", b, flush=True)
    adb("shell", "input", "swipe", *at(b, 0.6), *at(b, 0.2), "600"); time.sleep(2.5); shot("10-mini-player")
    f = find(BACK, 3); check("the mini player offers it too", f, f); tap(BACK); time.sleep(3); shot("11-mini-player-back"); print(texts(), flush=True)
    check("and it goes away", not find(BACK))
except Exception:
    traceback.print_exc(); shot("error"); results.append((False, "the run ended early", traceback.format_exc()[-400:]))
finally:
    (OUT / "results.txt").write_text("\n".join(f"{'PASS' if ok else 'FAIL'} {n}: {s}" for ok, n, s in results))
    (OUT / "posts.json").write_text(json.dumps(posts, indent=1)); (OUT / "requests.txt").write_text("\n".join(map(str, log[-600:])))
    (OUT / "logcat.txt").write_text("\n".join(l for l in adb("logcat", "-d").splitlines() if "ReactNativeJS" in l or "AndroidRuntime" in l)[-150000:])
    print((OUT / "results.txt").read_text(), flush=True)
