# Annotation sync (fork addition)

Highlights, notes and bookmarks sync between a user's devices through the
server: the KOReader plugin, CrossInk on the X3, the Storyteller app and the
web. This page is the contract devices follow. Position sync is not part of it
and works exactly as in upstream Storyteller.

## Is it available?

`GET /api/v2/server/capabilities` includes `"annotations": { "version": 1 }` on
servers that have this API. A device should only sync annotations when it sees
that flag, so the same device build keeps working with upstream servers.

All endpoints need the same sign-in as the rest of the API (session cookie or
`Authorization: Bearer <token>`) and the user's "read books" permission.

## The annotation

Every annotation has a UUID that the device makes when the annotation is created
and keeps forever. A device sends the whole annotation each time it changes.

```json
{
  "uuid": "6f1c1f0e-3a3c-4c55-9a59-0d7c1e1f0a11",
  "book": "<book uuid>",
  "kind": "highlight",
  "format": "ebook",
  "created": "2026-12-14T20:57:00.000Z",
  "modified": "2026-12-14T20:58:00.000Z",
  "deleted": null,
  "device": { "id": "https://example.com/devices/kindle", "name": "Kindle" },
  "progression": 0.42,
  "chapter": "Loomings",
  "quote": "Call me Ishmael.",
  "prefix": "Chapter 1. ",
  "suffix": " Some years ago",
  "note": "Famous first line",
  "color": "yellow",
  "style": "lighten",
  "references": {
    "start": ["OEBPS/ch1.xhtml#crengine(/body/DocFragment[3]/body/p/text().0)"],
    "end": ["OEBPS/ch1.xhtml#crengine(/body/DocFragment[3]/body/p/text().16)"]
  }
}
```

- `kind` is `highlight`, `note` (a note with or without highlighted text) or
  `bookmark`.
- `format` says which copy of the book the references point into: `ebook` or
  `readaloud`.
- `references` use the same forms as v3 progress: `#char=N`, `#crengine(...)`,
  `#epubcfi(...)`, an element id, or just the chapter's path. Send what the
  device has; `end` is optional (bookmarks have none).
- `quote` is the highlighted text. `prefix` and `suffix` are optional: a few
  words before and after, which help when the same text appears twice.
- `color` and `style` are the device's own names, stored as sent. Each device
  shows the closest thing it has (an X3 shows every highlight the same way).
- `note` is plain text.
- `progression` (0 to 1) is optional and helps place annotations that have no
  usable reference.
- `readium` is optional, for Readium readers (the Storyteller app):
  `{ "href": "OEBPS/ch1.xhtml", "progression": 0.25, "cssSelector": "..." }`,
  where `progression` is how far into the chapter the annotation starts. The
  server finds highlighted text near that spot and puts bookmarks there.
- A bookmark can name the text right after it as `suffix` (the X3 sends its
  page's first words, since it only knows the chapter). The server puts the
  bookmark where that text is, the copy closest to the device's position.

## Sending changes

`PUT /api/v3/annotations` with up to 200 annotations:

```json
{ "annotations": [ ... ] }
```

The answer has one result per annotation, in the same order:

```json
{
  "results": [
    { "uuid": "...", "status": "created", "annotation": { ... } },
    { "uuid": "...", "status": "rejected", "error": "..." }
  ]
}
```

`status` is `created`, `updated`, `unchanged` (the server already had the same
or a newer copy), `deleted` or `rejected`. A rejected annotation doesn't stop
the others. Sending the same annotation twice is harmless.

Rules:

- **A deletion wins.** Once an annotation is deleted on any device, it stays
  deleted, even if another device later sends an edit of it. To delete, send the
  annotation with `deleted` set to the time of deletion (content can be left
  out).
- **Otherwise the newer edit wins**, by `modified`. A tie keeps the server's
  copy.
- **Two highlights of the same passage stay two highlights.** The server never
  merges annotations with different UUIDs.
- Removing a book from a device must not send deletions.
- Existing annotations on a device are sent the first time it syncs.

## Getting changes

`GET /api/v3/annotations/changes?since=<cursor>&limit=<n>` returns everything
that changed after `since`, oldest change first, deletions included:

```json
{ "annotations": [ ... ], "cursor": "123", "more": false }
```

Start with `since=0`. Keep `cursor` and send it as `since` next time. While
`more` is true, ask again straight away. `book=<book uuid>` limits the answer to
one book.

Each annotation comes back with `anchor` and `locations`:

- `anchor` is `pending` (not checked yet), `exact` (the device's references
  match the text), `relocated` (the server found the text somewhere else and
  moved the references there) or `unanchored` (the text isn't in the server's
  copy of the book).
- `locations` has references for every copy of the book the server has, for
  example `{ "ebook": { "start": [...], "end": [...] }, "readaloud": { ... } }`,
  with `char`, `crengine` and `epubcfi` forms where they could be worked out.
- `readium` has a Readium position for every copy of the book, in the same form
  as above, so Readium readers can open the right spot.

The server checks new annotations in the background, right after it answers.
When it has placed one, the annotation gets a new revision, so it shows up in
the next changes request with its `locations` filled in. A device's own
annotations come back to it this way; it should update its copy, not add a
second one.

## Listing, deleting and exporting (web and app)

- `GET /api/v3/annotations?book=&kind=highlight,note&search=&device=&sort=created|modified|book&limit=&offset=`
  lists live annotations across all books, with each one's `bookTitle`, and
  `total`.
- `DELETE /api/v3/annotations/<uuid>` deletes one everywhere.
- `GET /api/v3/annotations/export?format=markdown|csv&book=` downloads them.

## Choices that can still change

These were picked as the easiest to change later and are open for review:

1. **Order of devices:** server first, then the web page and the KOReader
   plugin, then the app, then the X3. Each device is independent, so the order
   can change freely.
2. **Colours:** stored exactly as each device names them; no shared palette yet.
   Mapping can be added later without losing anything, because the original
   names are kept.
3. **X3 bookmarks:** the X3 keeps the server's ID for each bookmark in a sync
   record beside its bookmark file, which has no IDs. Clipping notes and colours
   stay on the other devices.
4. **Upstream:** this API stays in the fork. Its tables don't clash with
   upstream's proposed `highlight`, `bookmark` and `note` tables, so either can
   be adopted later.
