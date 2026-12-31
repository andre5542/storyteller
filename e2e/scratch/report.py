"""Scratch: pictures of a book's alignment report."""
import argparse, json, subprocess, sys, zipfile, uuid
from pathlib import Path
HERE = Path(__file__).resolve().parent
for d in ("annotation-sync", "position-relay"): sys.path.insert(0, str(HERE.parent / d))
import relay_book as book
from server import Server
from x3 import log_picture
from PIL import Image

def main():
    a = argparse.ArgumentParser(); a.add_argument("--image"); a.add_argument("--out", type=Path); a.add_argument("--name"); a = a.parse_args()
    out = a.out.resolve(); out.mkdir(parents=True, exist_ok=True)
    audio = out / "ch.mp3"
    subprocess.run(["ffmpeg","-loglevel","error","-y","-f","lavfi","-i","anullsrc=r=22050:cl=mono","-t",str(book.PARAGRAPHS*book.SECONDS),"-b:a","32k",str(audio)],check=True)
    src = book.make_book(out / "a.epub", audio); dst = out / "Relay.epub"
    Image.new("RGB",(600,400),(60,90,130)).save(out/"p.png")
    with zipfile.ZipFile(src) as i, zipfile.ZipFile(dst,"w") as o:
        names = [n for n in i.namelist()]
        first = next(n for n in names if n.endswith("ch1.xhtml"))
        for n in names:
            data = i.read(n)
            if n == first:
                t = data.decode(); s = t.index("<body"); s = t.index(">", s)+1
                data = (t[:s] + '<p><img src="p.png" alt="A lighthouse at dusk, drawn in ink"/></p></body></html>').encode()
            if n.endswith(".opf"):
                data = data.decode().replace("<manifest>", '<manifest><item id="pic" href="%s" media-type="image/png"/>' % (str(Path(first).parent.name)+"/p.png" if Path(first).parent.name!="OEBPS" else "p.png")).replace('media-overlay="ch1_overlay"','').encode()
            o.writestr(n, data, zipfile.ZIP_STORED if n=="mimetype" else zipfile.ZIP_DEFLATED)
        o.write(out/"p.png", str(Path(first).parent/"p.png"))
    s = Server(a.image, out/"server-data"); s.start()
    try:
        s.create_admin(); s.login(); s.import_book(dst)
        n = len(book.CHAPTER_TITLES); dur = book.PARAGRAPHS*book.SECONDS
        base = str(Path(first).relative_to("OEBPS")) if first.startswith("OEBPS") else first
        href = lambda c: first.replace("ch1.", f"ch{c}.")
        ctx = lambda t: {"prevSentence": None, "matchedSentence": t, "nextSentence": None}
        ch = [{"href":href(c),"firstMatchedSentenceId":0 if c!=3 else 6,"lastMatchedSentenceId":book.PARAGRAPHS*2-1,"firstMatchedSentenceContext":ctx("a"),"lastMatchedSentenceContext":ctx("b"),"chapterSentenceCount":book.PARAGRAPHS*2,"alignedSentenceCount":book.PARAGRAPHS*2-(6 if c==3 else 0),"audioFiles":[{"filepath":f"ch{c}.mp3","start":0,"end":dur}]} for c in range(2,n)]
        rep = {"chapters":ch,"unalignedChapters":[{"href":href(1),"chapterSentenceCount":0,"reason":"no-text"},{"href":href(n),"chapterSentenceCount":40,"reason":"not-found"}],"audioFiles":[{"filepath":f"ch{c}.mp3","duration":dur} for c in range(1,n+1)],"unalignedAudioFiles":[{"filepath":"ch1.mp3","start":0,"end":dur},{"filepath":f"ch{n}.mp3","start":0,"end":dur}]}
        db = s.db(); db.create_function("uuid",0,lambda:str(uuid.uuid4()))
        db.execute("insert into alignment_report(uuid,book_uuid,report,grade,score,chapters,missing_sentences,muted_chapters,failed_chapters,unaligned_audio,confidence,sentence_coverage,audio_coverage) values(?,?,?,'B',0.86,6,46,0,1,2,0.95,0.86,0.7)",(str(uuid.uuid4()),s.book_uuid,json.dumps(rep))); db.commit(); db.close()
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            b = p.chromium.launch(channel="chrome"); c = b.new_context(viewport={"width":1300,"height":800})
            c.add_cookies([{"name":"st_token","value":s.token,"url":s.base}]); t = c.new_page()
            t.on("console", lambda m: print("console", m.type, m.text[:200]) if m.type=="error" else None)
            t.goto(f"{s.base}/v3", wait_until="networkidle", timeout=90000); t.wait_for_timeout(2500)
            while (g:=t.get_by_role("button",name="Got it")).count(): g.first.click(); t.wait_for_timeout(1200)
            t.goto(f"{s.base}/v3/books/{s.book_uuid}?report=true", wait_until="networkidle", timeout=90000); t.wait_for_timeout(4000)
            t.screenshot(path=str(out/f"report-{a.name}.png")); log_picture(out/f"report-{a.name}.png",1200,80)
            print("TEXT", t.locator("body").inner_text()[:1500].replace("\n"," | "))
            first_row = t.get_by_text(book.CHAPTER_TITLES[0]).first
            if first_row.count():
                first_row.click(timeout=5000); t.wait_for_timeout(3000)
                t.screenshot(path=str(out/f"chapter-{a.name}.png")); log_picture(out/f"chapter-{a.name}.png",1200,80)
            b.close()
    finally: s.stop()
main()
