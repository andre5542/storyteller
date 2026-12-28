import sys, time
from pathlib import Path
R = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(R / "e2e/position-relay"), str(R / "e2e/annotation-sync")]
import relay_book as book
from server import Server
from playwright.sync_api import sync_playwright
out = Path(sys.argv[2]).resolve(); out.mkdir(parents=True, exist_ok=True)
s = Server(sys.argv[1], out / "server-data"); s.start()
try:
    s.create_admin(); s.login(); s.import_book(book.make_book(out / f"{book.TITLE}.epub"))
    s.request("PUT", f"/api/v2/books/{s.book_uuid}/rating",
              {"rating": 3.6, "dimensions": {"plot": 4, "personal": 3, "pleasure": 5, "purpose": 2, "prose": 4}})
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome")
        c = b.new_context(viewport={"width": 1100, "height": 900})
        c.add_init_script("localStorage.setItem('storyteller_dismissed_changelog_version', '9999.0.0')")
        c.add_cookies([{"name": "st_token", "value": s.token, "url": s.base}])
        t = c.new_page()
        errors = []
        t.on("pageerror", lambda e: errors.append(str(e)))
        t.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        def clear():
            for name in ("Got it",):
                for _ in range(4):
                    g = t.get_by_role("button", name=name)
                    if not g.count(): break
                    g.first.click(); t.wait_for_timeout(1200)
            t.add_style_tag(content="[data-sonner-toaster], .Toastify {display:none !important}")
            print("dialogs left:", t.locator("[role=dialog]").count())
        t.goto(f"{s.base}/v3/books/{s.book_uuid}", wait_until="networkidle", timeout=90000)
        t.wait_for_timeout(3000); clear()
        t.screenshot(path=str(out / "book.png"), full_page=True)
        t.evaluate("""() => { const h=[...document.querySelectorAll('*')].find(e=>e.children.length===0&&/plot/i.test(e.textContent)); h&&h.scrollIntoView({block:'center'}) }""")
        t.wait_for_timeout(1000)
        t.screenshot(path=str(out / "ratings.png"))
        print("radar polygons:", t.locator(".recharts-radar-polygon path, .recharts-polar-grid *").count())
        print("recharts surfaces:", t.locator(".recharts-surface").count(), "errors:", errors[:5])
        t.goto(f"{s.base}/v3/settings?tab=files&section=scanning", wait_until="networkidle", timeout=90000)
        t.wait_for_timeout(5000); clear()
        t.screenshot(path=str(out / "settings-start.png"))
        f = t.locator("#scanIntervalMinutes")
        for _ in range(5):
            if f.count(): break
            t.locator("#enableScheduledScans").click(); t.wait_for_timeout(3000)
        for name, text in (("14", "14"), ("120", "120"), ("7", "7")):
            try:
                f.scroll_into_view_if_needed(timeout=5000)
                f.click(timeout=5000); f.press("Control+a", timeout=5000); t.keyboard.press("Backspace")
                t.wait_for_timeout(500)
                print(name, "after clearing:", f.count() and repr(f.input_value()))
                t.keyboard.type(text, delay=200); t.wait_for_timeout(700)
                print(name, "after typing:", f.count() and repr(f.input_value()))
            except Exception as e:
                print(name, "stopped:", str(e).splitlines()[0])
            t.screenshot(path=str(out / f"interval-{name}.png"))
        b.close()
finally:
    s.dump_logs(out / "server.log"); s.stop()
