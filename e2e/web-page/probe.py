"""Where the web reader opens a book, and what moved the page. Diagnostic."""
import json, sys, time
from pathlib import Path
R = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(R / "position-relay"), str(R / "annotation-sync")]
import relay_book as book
from server import Server
from playwright.sync_api import sync_playwright

HOOK = """(() => {
  if (window === window.top) return
  const t0 = performance.now(); window.__log = []
  const say = (what, extra) => { const d = document.documentElement; window.__log.push([Math.round(performance.now()-t0), what, Math.round(d.scrollLeft), d.scrollWidth, innerWidth, document.querySelectorAll("div[id^='readium-virtual-page']").length, extra||""]) }
  window.__say = say
  const p = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollLeft')
  Object.defineProperty(Element.prototype, 'scrollLeft', {configurable: true, get() { return p.get.call(this) }, set(v) {
    p.set.call(this, v); const s = (new Error().stack||'').split('\\n').slice(2,5).map(l => l.trim().split(' ').slice(1,2).join('')).join('<')
    say('set ' + v, s) }})
  const rm = Element.prototype.remove
  Element.prototype.remove = function () { const v = String(this.id).startsWith('readium-virtual'); if (v) say('before remove virtual'); rm.call(this); if (v) say('removed virtual') }
  const ap = Node.prototype.appendChild
  Node.prototype.appendChild = function (n) { const r = ap.call(this, n); if (String(n.id).startsWith('readium-virtual')) say('added virtual'); return r }
  const gid = Document.prototype.getElementById
  addEventListener('message', e => { try { const d = e.data; if (d && d.key && /go_|focus|activate|update_prop/.test(d.key)) say('msg ' + d.key, d.key.startsWith('go_') ? JSON.stringify(d.data) : '') } catch {} }, true)
  addEventListener('scroll', () => say('scroll'), true)
})()"""
MARKS = """() => [...document.querySelectorAll('p')].filter(p => { const b = p.getBoundingClientRect(); return b.width && b.left >= 0 && b.left < innerWidth }).map(p => p.textContent.slice(0,4))"""

out = Path(sys.argv[2]).resolve(); out.mkdir(parents=True, exist_ok=True)
s = Server(sys.argv[1], out / "data"); s.start(); s.create_admin(); s.login()
s.import_book(book.make_book(out / f"{book.TITLE}.epub"))
cases = []
for name in ("K225", "K219", "K119", "K414", "K325", "K525"):
    cases.append((name + " with id", book.listening_locator(name)))
    l = json.loads(json.dumps(book.listening_locator(name))); del l["locations"]["fragments"]
    cases.append((name + " progression only", l))
bad = 0
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome")
    for title, loc in cases:
        mark = title.split()[0]
        s.request("POST", f"/api/v2/books/{s.book_uuid}/positions", {"locator": loc, "timestamp": int(time.time() * 1000)})
        c = b.new_context(viewport={"width": 1000, "height": 800})
        c.add_init_script("localStorage.setItem('storyteller_dismissed_changelog_version', '9999.0.0')"); c.add_init_script(HOOK)
        c.add_cookies([{"name": "st_token", "value": s.token, "url": s.base}])
        tab = c.new_page()
        tab.goto(f"{s.base}/v3/books/{s.book_uuid}/read?mode=epub", wait_until="networkidle", timeout=90000)
        tab.wait_for_timeout(6000)
        for f in tab.frames[1:]:
            try:
                el = f.frame_element(); box = el.bounding_box()
                if not (el.is_visible() and box and box["width"] > 50): continue
                marks = f.evaluate(MARKS); log = f.evaluate("() => window.__log")
            except Exception as e: print("frame", e); continue
            ok = mark in marks; bad += not ok
            print(f"\n#### {title} ({loc['locations']['progression']:.3f}): {'ok' if ok else 'WRONG PAGE'}, shows {marks[:1]} to {marks[-1:]}", flush=True)
            for line in log: print("   ", line)
        c.close()
    b.close()
s.stop(); print(f"\n{bad} of {len(cases)} opened on the wrong page")
