# Reading and listening stats (fork addition)

Each of a user's devices (the KOReader plugin, CrossInk on the X3, the
Storyteller app and the web reader) sends the reading and listening sessions it
measures. The server adds them up into one set of stats per user, with reading
and listening counted toward the same book. This page is the contract devices
follow. Position sync and the older position-history Stats page are not part of
it and keep working as they do.

## Is it available?

`GET /api/v2/server/capabilities` includes `"stats": { "version": 1 }` on
servers that have this API. A device should only send sessions when it sees that
flag, so the same device build keeps working with upstream servers.

All endpoints need the same sign-in as the rest of the API (session cookie or
`Authorization: Bearer <token>`) and the user's "read books" permission.

## The session

A session is one stretch of reading or listening to one book on one device. The
device makes a UUID when the session starts and keeps it.

```json
{
  "uuid": "0b6f8d1e-6a1c-4f1e-9d6b-2c1f3e4a5b6c",
  "book": "<book uuid>",
  "kind": "listen",
  "format": "audiobook",
  "device": { "id": "https://example.com/device/phone", "name": "Phone" },
  "started": "2026-12-16T22:00:00.000Z",
  "ended": "2026-12-16T22:47:00.000Z",
  "seconds": 2700,
  "utcOffset": -300,
  "startProgression": 0.41,
  "endProgression": 0.47,
  "pages": null
}
```

- `kind` is `read` or `listen`. Read-along (text on screen with the audio
  playing in the app) is `listen` with `format: "readaloud"`.
- `format` is `ebook`, `audiobook` or `readaloud`. Without it, reading is in the
  ebook and listening in the audiobook.
- `seconds` is active time in real clock seconds, with idle pauses left out by
  the device. Listening at 1.5x for 30 minutes is 1800 seconds, not 2700. The
  server caps it at the time between `started` and `ended`, plus a minute for
  rounding.
- `utcOffset` is minutes east of UTC on the device when the session started
  (Toronto in winter is `-300`). It puts the session on the day it happened
  where the reader was. Without it, the server uses the time zone the stats are
  asked for.
- `startProgression` and `endProgression` (0 to 1) and `pages` are optional.
- A session can last at most a day.

## Sending sessions

`PUT /api/v3/stats/sessions` with up to 500 sessions:

```json
{ "sessions": [ ... ] }
```

The answer has one result per session, in the same order:

```json
{
  "results": [
    { "uuid": "0b6f8d1e-...", "status": "created" },
    { "uuid": "1c7a...", "status": "rejected", "error": "..." }
  ]
}
```

`status` is `created`, `updated`, `unchanged` or `rejected`. A device may send a
session again while it is still open, with a later `ended` and a larger
`seconds`: the server keeps the larger total and the later end, so a resend or a
retried batch never adds time twice. An older copy that arrives late changes
nothing. A session can't move to another book or switch between reading and
listening; a resend that tries is rejected. A device can drop a session from its
outbox once it has a `created`, `updated` or `unchanged` result.

Sessions are only added, never deleted by devices, so there is no changes feed
to follow as there is for annotations.

## Reading the stats

`GET /api/v3/stats/summary?timeZone=America/Toronto` answers with:

- `today` and `week` (from Monday): seconds read, listened and in total.
- `allTime`: the same, plus the number of sessions and of days with any time.
- `streak`: `current`, `longest`, `minimumMinutes` and `todayCounts`. A day
  counts toward the streak once reading and listening that day reach the
  minimum. The streak stays alive through today while yesterday counted.
- `days`: one entry per day with any time, oldest first, with `streakDay`.
- `books`: per book, seconds read and listened, sessions, average session
  length, first and last day, devices and seconds per format, most recent first.
- `devices`: seconds per device, most used first.
- `hours` (0 to 23) and `weekdays` (Monday first): seconds by when sessions
  started.

When two devices are open at the same moment, a minute is only counted once:
sessions are taken in order of their start, and a later one only adds the part
of its time that earlier sessions didn't cover. A session counts toward the day
it started on.

## The streak minimum

The minimum is 5 minutes. A user can change it with their own settings:
`PUT /api/v2/user/settings` with `{ "statsStreakMinimumMinutes": 10 }`.
