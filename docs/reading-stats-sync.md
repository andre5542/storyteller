# Reading and listening stats

With this API, the KOReader plugin, CrossInk, the Storyteller app, and the web
reader send the time that you read or listen. The server adds it up for each
user and book. It only exists in this fork. The reading position does not use
it.

## Before you use it

`GET /api/v2/server/capabilities` has `"stats": { "version": 1 }` on a server
with this API. If it is missing, do not send sessions.

All requests need the same sign-in as the rest of the API, a session cookie or
`Authorization: Bearer <token>`. The user needs the "read books" permission.

## The session

A session is the time that a user reads or listens to one book on one device
without a long pause. The device makes a UUID when the session starts, and keeps
it. A session can last one day at most.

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

| Field                                         | Meaning                                                                                                                                                                                                     |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`                                        | `read` or `listen`. If the audio plays while the text is on the screen, use `listen` with the format `readaloud`.                                                                                           |
| `format`                                      | `ebook`, `audiobook`, or `readaloud`. If it is missing, `read` means the ebook and `listen` means the audiobook.                                                                                            |
| `seconds`                                     | The active time in real seconds, without the pauses. 30 minutes at 1.5x is 1800 seconds. The server limits it to the time between `started` and `ended`, plus one minute.                                   |
| `utcOffset`                                   | The minutes east of UTC when the session started, such as `-300` for Toronto in winter. It puts the session on the right day. If it is missing, the server uses the time zone of the request for the stats. |
| `startProgression`, `endProgression`, `pages` | Optional. The progressions go from 0 to 1.                                                                                                                                                                  |

## Send sessions

`PUT /api/v3/stats/sessions` takes up to 500 sessions:

```json
{ "sessions": [ ... ] }
```

The answer has one result for each session, in the same order:

```json
{
  "results": [
    { "uuid": "0b6f8d1e-...", "status": "created" },
    { "uuid": "1c7a...", "status": "rejected", "error": "..." }
  ]
}
```

The `status` is `created`, `updated`, `unchanged`, or `rejected`. After one of
the first three, the device can forget the session.

A device can send a session again while it is still open, with a later `ended`
and more `seconds`. The server keeps the larger values, so it never counts time
twice, and an old version that arrives late changes nothing. The server rejects
a session that changes its book or its `kind`.

Devices cannot delete sessions, so there is no list of changes to follow.

## Read the stats

`GET /api/v3/stats/summary?timeZone=America/Toronto` returns:

| Field               | Content                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| `today`, `week`     | The seconds read, listened, and in total. The week starts on Monday.                               |
| `allTime`           | The same, and the number of sessions and days                                                      |
| `streak`            | `current`, `longest`, `minimumMinutes`, and `todayCounts`                                          |
| `days`              | One entry for each day with any time, the oldest first                                             |
| `books`             | For each book, the time, sessions, first and last day, devices, and formats, the most recent first |
| `devices`           | The time for each device, the most used first                                                      |
| `hours`, `weekdays` | The time by the hour and weekday when the sessions started                                         |

A session counts for the day on which it started. If two devices are open at the
same time, each minute counts once, for the session that started first.

A day counts for the streak if the user reads and listens for 5 minutes or more.
To change this, send `{ "statsStreakMinimumMinutes": 10 }` to
`PUT /api/v2/user/settings`. If yesterday counted, the streak stays until the
end of today.

### Time left in a book

`GET /api/v3/stats/time-left?book=<uuid>&progression=0.42` returns the minutes
that the rest of the book takes this user, for example
`{ "read": 220, "listen": null }`. `progression` is the place now, from 0 to 1.

The server adds up the time and the progress of the user's sessions in this
book, so a session needs `startProgression` and `endProgression` to count.
Reading and listening are apart. Jumps and steps back do not count. The answer
is `null` until there are 2 sessions, 15 minutes, and 2% of the book.
