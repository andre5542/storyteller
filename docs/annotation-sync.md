# Annotation sync

This API syncs highlights, notes, and bookmarks between the KOReader plugin,
CrossInk, the Storyteller app, and the web reader. It only exists in this fork.
The reading position does not use it.

## Before you use it

`GET /api/v2/server/capabilities` has `"annotations": { "version": 1 }` on a
server with this API. If it is missing, do not send annotations. The same
version of a device then also works with upstream servers.

All requests need the same sign-in as the rest of the API, a session cookie or
`Authorization: Bearer <token>`. The user needs the "read books" permission.

## The annotation

The device makes a UUID when the user creates the annotation, and never changes
it. For each change, it sends the whole annotation again.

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

| Field              | Meaning                                                                                                                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`             | `highlight`, `bookmark`, or `note`. A note can have highlighted text or not.                                                                                                                  |
| `format`           | The copy of the book that the references are for: `ebook` or `readaloud`                                                                                                                      |
| `references`       | The place, in the same forms as v3 progress: `#char=N`, `#crengine(...)`, `#epubcfi(...)`, an element id, or only the path of the chapter. Send what the device has. A bookmark has no `end`. |
| `quote`            | The highlighted text                                                                                                                                                                          |
| `prefix`, `suffix` | Optional. A few words before and after, which help if the same text is in the book twice.                                                                                                     |
| `note`             | Plain text                                                                                                                                                                                    |
| `color`, `style`   | The device's own names. The server stores them unchanged, and each device shows the nearest that it has.                                                                                      |
| `progression`      | Optional, from 0 to 1. It helps to place an annotation that has no good reference.                                                                                                            |
| `readium`          | Optional, for the Storyteller app: `{ "href": "OEBPS/ch1.xhtml", "progression": 0.25, "cssSelector": "..." }`. Here, `progression` is the place in the chapter.                               |

A bookmark can use `suffix` for the text that comes directly after it. The X3
sends the first words of its page, because it only knows the chapter. The server
then puts the bookmark at that text, and if it is there more than once, at the
one nearest to the device's position.

## Send changes

`PUT /api/v3/annotations` takes up to 200 annotations:

```json
{ "annotations": [ ... ] }
```

The answer has one result for each annotation, in the same order:

```json
{
  "results": [
    { "uuid": "...", "status": "created", "annotation": { ... } },
    { "uuid": "...", "status": "rejected", "error": "..." }
  ]
}
```

The `status` is one of these:

- `created` or `updated`
- `unchanged`: the server already had this version or a newer one
- `deleted`
- `rejected`: the server did not accept it. The others are not affected.

You can send the same annotation twice without harm. These rules apply:

- A deletion always wins. To delete, send the annotation with the time in
  `deleted`. You can leave out its content. A later edit from another device
  does not bring it back.
- If nobody deleted it, the newest `modified` wins. If the times are equal, the
  server keeps its version.
- The server never merges two annotations with different UUIDs, even for the
  same text.
- When a device syncs for the first time, it sends the annotations that it
  already has.
- When the user removes a book from a device, the device must not send
  deletions.

## Get changes

`GET /api/v3/annotations/changes?since=<cursor>&limit=<n>` returns what changed
after `since`, the oldest change first, with the deletions:

```json
{ "annotations": [ ... ], "cursor": "123", "more": false }
```

Start with `since=0`. Keep `cursor`, and send it as `since` the next time. If
`more` is `true`, ask again immediately. To get one book, add
`book=<book uuid>`.

Each annotation has three more fields:

- `anchor` says if the server found the text: `pending` (not tried yet),
  `exact`, `relocated` (found at another place, and the references now point
  there), or `unanchored` (not in the server's copy).
- `locations` has the references for each copy of the book on the server, such
  as `{ "ebook": { "start": [...], "end": [...] }, "readaloud": { ... } }`.
- `readium` has a position for each copy, for the app.

The server looks for the text after it answers. When it finds it, the annotation
gets a new revision, so the next request for changes returns it with its
`locations`. A device also gets its own annotations back in this way. It must
update its copy and not add a second one.

## List, delete, and export

The web and the app use these:

- `GET /api/v3/annotations?book=&kind=highlight,note&search=&device=&sort=created|modified|book&limit=&offset=`
  lists the annotations of all books, with each `bookTitle` and the `total`.
- `DELETE /api/v3/annotations/<uuid>` deletes one everywhere.
- `GET /api/v3/annotations/export?format=markdown|csv&book=` downloads them.

## Good to know

- There is no common list of colors yet. The server keeps the original names, so
  one can be added later.
- CrossInk does not sync the notes and colors of its clippings.
- The tables have other names than the `highlight`, `bookmark`, and `note`
  tables that upstream proposed, so the two do not conflict.
