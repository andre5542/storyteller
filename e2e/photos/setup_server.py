"""Puts the nine test books on the server, with a reading place in some."""
import json, time

STATE = {"Alice in Wonderland": ("Reading", None), "Moby-Dick": ("Reading", .12), "Frankenstein": ("Reading", .64), "Jane Eyre": ("Reading", .31),
         "Pride and Prejudice": ("Read", 1), "Treasure Island": ("Read", 1), "Dracula": ("To read", None), "The Time Machine": ("To read", None),
         "Les Misérables": ("To read", None)}


def import_all(request, books, seen_as):
    """`seen_as` is where the server sees the folder `books`."""
    ids = {}
    for title in STATE:
        d = books / title
        epubs = [p for p in d.glob("*.epub") if "readaloud" not in p.name]
        audio = sorted(d.glob("*.m4a"))
        r = request("POST", "/api/v2/books", {"paths": [f"{seen_as}/{title}/{p.name}" for p in epubs] + [f"{seen_as}/{title}/{p.name}" for p in audio],
                                             "importMode": "copy", "epub2Strategy": "replace"}, timeout=300)
        ids[title] = r["uuid"]
        for p in d.glob("*readaloud*.epub"):
            r = request("POST", f"/api/v2/books/{r['uuid']}/replace-asset", {"format": "readaloud", "path": f"{seen_as}/{title}/{p.name}", "importMode": "copy"}, timeout=300)
        print("   imported", title, r["uuid"], [k for k in ("ebook", "audiobook", "readaloud") if r.get(k)], flush=True)
    names = {s["name"]: s["uuid"] for s in request("GET", "/api/v2/statuses")}
    now = int(time.time() * 1000)
    for i, (title, (status, p)) in enumerate(STATE.items()):
        if p:
            ch = min(5, int(p * 5) + 1)
            request("POST", f"/api/v2/books/{ids[title]}/positions", {"timestamp": now - 86400000 - i * 3600000, "locator": {
                "href": f"OEBPS/ch{ch:02d}.xhtml", "type": "application/xhtml+xml", "locations": {"progression": min(1, p * 5 - ch + 1), "totalProgression": p}}})
        request("PUT", f"/api/v2/books/{ids[title]}/status", {"status": names[status]})
    return ids
