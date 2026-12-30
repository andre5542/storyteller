#!/usr/bin/env python3
"""Nine public-domain test books for the pictures: Alice in full (with a
read-aloud edition and a silent audiobook, chapter by chapter), and eight with
one page of filler and a short silent recording. Plain covers, made here.

    make_books.py <carroll-alice.txt> <out dir>
"""
import hashlib, html, io, json, re, subprocess, sys, zipfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

BOOKS = [("Moby-Dick", "Herman Melville", (28, 63, 95)), ("Pride and Prejudice", "Jane Austen", (176, 92, 104)),
         ("Frankenstein", "Mary Shelley", (38, 70, 52)), ("The Time Machine", "H. G. Wells", (201, 140, 60)),
         ("Les Misérables", "Victor Hugo", (92, 58, 110)), ("Alice in Wonderland", "Lewis Carroll", (222, 190, 205)),
         ("Dracula", "Bram Stoker", (110, 24, 34)), ("Jane Eyre", "Charlotte Brontë", (70, 95, 120)),
         ("Treasure Island", "R. L. Stevenson", (20, 95, 95))]
CPS = 15  # characters read in a second


def font(size):
    for f in ("/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
              "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf"):
        if Path(f).exists():
            return ImageFont.truetype(f, size)
    return ImageFont.load_default(size)


def cover(title, author, c):
    W, H = 800, 1200
    im = Image.new("RGB", (W, H), c); d = ImageDraw.Draw(im); ink = (255, 255, 255) if sum(c) < 460 else (30, 30, 30)
    d.rectangle([36, 36, W - 36, H - 36], outline=ink, width=6); d.rectangle([56, 56, W - 56, H - 56], outline=ink, width=2)
    d.ellipse([W / 2 - 130, 620, W / 2 + 130, 880], outline=ink, width=5); d.line([W / 2 - 200, 750, W / 2 + 200, 750], fill=ink, width=4)
    size = 104 if max(d.textlength(w, font=font(104)) for w in title.split()) < 660 else 84
    y = 200
    for w in title.split():
        d.text(((W - d.textlength(w, font=font(size))) / 2, y), w, fill=ink, font=font(size)); y += 118
    d.text(((W - d.textlength(author, font=font(46))) / 2, 1010), author, fill=ink, font=font(46))
    b = io.BytesIO(); im.save(b, "JPEG", quality=88); return b.getvalue()


def typo(p):
    """The plain-text conventions of the source as real typography."""
    p = html.escape(" ".join(p.split()), quote=False)
    p = re.sub(r"(^|[\s(\-])'(?=[\w\-])", r"\1‘", p)
    p = p.replace("'", "’").replace("--", "—")
    # Outer single quotes are speech.
    p = re.sub(r"\b([A-Z]{2,}(?: [A-Z]{2,})*)\b(?!\.)", lambda m: f"<i>{m[1].lower()}</i>" if m[1] not in ("I", "II") else m[1], p)
    return p


def alice(txt):
    t = Path(txt).read_text(encoding="latin-1").replace("\r", "")
    t = re.sub(r"\n\s*CHAPTER XII\s*\n+\s*Alice's Evidence", "\nCHAPTER XII. Alice's Evidence", t)
    parts = re.split(r"\nCHAPTER ([IVX]+)\. (.+)\n", t)[1:]
    chapters = []
    for i in range(0, len(parts), 3):
        paras = [typo(p) for p in re.split(r"\n\s*\n", parts[i + 2]) if re.search(r"[A-Za-z]", p)]
        chapters.append((typo(parts[i + 1]), paras))
    return chapters


CSS = ("body{line-height:1.35} h1{font-size:1.4em;text-align:center;margin:1.2em 0 1em} "
       "p{margin:0;text-indent:1.3em;text-align:justify}")


def epub(path, title, author, jpeg, chapters, audio=None):
    """`audio` is [(file, [seconds per block])]: adds a media overlay."""
    man, spine, nav, files, dur = [], [], [], {}, 0
    for i, (name, paras) in enumerate(chapters, 1):
        blocks = [f'<h1 id="s0">{name}</h1>'] + [f'<p id="s{n}">{p}</p>' for n, p in enumerate(paras, 1)]
        files[f"OEBPS/ch{i:02d}.xhtml"] = (
            '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">'
            f'<head><title>{name}</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body>\n' + "\n".join(blocks) + "\n</body></html>")
        ov = f' media-overlay="smil{i:02d}"' if audio else ""
        man.append(f'<item id="ch{i:02d}" href="ch{i:02d}.xhtml" media-type="application/xhtml+xml"{ov}/>')
        spine.append(f'<itemref idref="ch{i:02d}"/>'); nav.append(f'<li><a href="ch{i:02d}.xhtml">{name}</a></li>')
        if audio:
            f, secs = audio[i - 1]; at = 0; pars = []
            for n, s in enumerate(secs):
                pars.append(f'<par id="p{n}"><text src="../ch{i:02d}.xhtml#s{n}"/><audio src="../Audio/{f.name}" clipBegin="{at:.3f}s" clipEnd="{at + s:.3f}s"/></par>'); at += s
            dur += at
            files[f"OEBPS/smil/ch{i:02d}.smil"] = ('<?xml version="1.0" encoding="UTF-8"?>\n<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0"><body>'
                f'<seq id="seq" epub:textref="../ch{i:02d}.xhtml">' + "".join(pars) + "</seq></body></smil>")
            man.append(f'<item id="smil{i:02d}" href="smil/ch{i:02d}.smil" media-type="application/smil+xml"/>')
            man.append(f'<item id="aud{i:02d}" href="Audio/{f.name}" media-type="audio/mp4"/>')
            nav_dur = f'<meta property="media:duration" refines="#smil{i:02d}">{at:.3f}s</meta>'; files.setdefault("_d", []).append(nav_dur)
    d = "".join(files.pop("_d", [])) + (f'<meta property="media:duration">{dur:.3f}s</meta>' if audio else "")
    opf = f'''<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:md5:{hashlib.md5(title.encode()).hexdigest()}</dc:identifier><dc:title>{title}</dc:title><dc:creator id="a">{author}</dc:creator>
<meta refines="#a" property="role" scheme="marc:relators">aut</meta><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta><meta name="cover" content="cov"/>{d}</metadata>
<manifest><item id="cov" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/><item id="css" href="style.css" media-type="text/css"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>{"".join(man)}</manifest>
<spine>{"".join(spine)}</spine></package>'''
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("mimetype", "application/epub+zip", zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        z.writestr("OEBPS/content.opf", opf); z.writestr("OEBPS/cover.jpg", jpeg); z.writestr("OEBPS/style.css", CSS)
        z.writestr("OEBPS/nav.xhtml", '<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>' + "".join(nav) + "</ol></nav></body></html>")
        for n, x in files.items(): z.writestr(n, x)
        for f, _ in audio or []: z.write(f, f"OEBPS/Audio/{f.name}", zipfile.ZIP_STORED)


def silence(path, seconds, title, author, track, name):
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", f"{seconds:.3f}",
                    "-c:a", "aac", "-b:a", "8k", "-metadata", f"album={title}", "-metadata", f"artist={author}", "-metadata", f"album_artist={author}",
                    "-metadata", f"title={name}", "-metadata", f"track={track}", str(path)], check=True)


def main():
    out = Path(sys.argv[2]); plan = []
    for title, author, color in BOOKS:
        d = out / title; d.mkdir(parents=True, exist_ok=True); j = cover(title, author, color)
        plain = lambda s: html.unescape(re.sub(r"<[^>]+>", "", s))
        if title.startswith("Alice"):
            chapters = alice(sys.argv[1]); audio = []
            for i, (name, paras) in enumerate(chapters, 1):
                secs = [round(max(1, len(plain(x)) / CPS), 3) for x in [name, *paras]]
                f = d / f"{i:02d}.m4a"; silence(f, sum(secs), title, author, i, plain(name)); audio.append((f, secs))
            epub(d / f"{title} (readaloud).epub", title, author, j, chapters, audio)
        else:
            chapters = [(f"Chapter {n}", [f"{title}, chapter {n}, paragraph {k}. " + "A page of filler for a picture. " * 8 for k in range(30)]) for n in range(1, 6)]
            silence(d / "01.m4a", 60, title, author, 1, title)
        epub(d / f"{title}.epub", title, author, j, chapters)
        plan.append({"title": title, "author": author, "chapters": [[plain(n), [plain(p) for p in ps]] for n, ps in chapters]})
    (out / "books.json").write_text(json.dumps(plan))


main()
