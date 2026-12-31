# Changes in detail

This page lists what this fork adds to Storyteller. The
[README](../.github/README.md) has the short version, with the setup of the
relay.

## App

<img src="images/storyteller-app.png" height="400" alt="Storyteller+: the books that you are reading, that you can start, and that you added recently" />

_The home screen in an Android emulator, with test books._

### Position sync

- By default, the app goes to the place of the device that saved last. For each
  direction, server ahead and server behind, you can choose `Silently`,
  `Prompt`, or `Never`. With `Prompt`, the question waits until you open the
  book.
- After a sync moves you, the app offers `Take me back` for a minute. Later, you
  can still find it in the book's Contents.
- The book page and Contents show when the book last synced. `Sync now` syncs it
  immediately.
- `Settings > View sync history` lists each change of place and its cause, such
  as a page turn or the server. `Restore` goes back to one of them. `History` in
  Contents shows one book, with `Fetch sync status` and `Push sync status`.
- While you listen, the app sends your place about once a minute, when you
  pause, and when you leave the app. This also works with the screen off and in
  Android Auto.
- Before playback starts, the app gets newer progress from an e-reader.
- The app sends the place of a book when it changes. It asks the server about
  the other downloaded books every 3 minutes, not every 3 seconds as before. The
  open book is still checked every few seconds.
- The original app got a new sync for Storyteller 3 servers in December 2026.
  Its code is here, but this fork does not use it. It follows the server without
  a question, has no `Take me back` or history, and only checks the open book.
- The app gets the library in pages of 100 books, and gets a cover only when you
  scroll to it.

### Library and books

- In `All books`, you can sort by title, author, date added, or last read. You
  can filter by status, format, or `On device`, show covers or a compact list,
  and jump with an A–Z bar.
- `Browse Project Gutenberg` adds free books to the server. This needs the
  fork's server.
- `Upload to server` sends a book from the phone. The original server can save
  it without its cover and still report success, and this fork's server fixes
  that.
- If a book has more than one audiobook, `Audio version` chooses which one this
  phone plays. `Add audio version` uploads one, and `Make main` makes it the
  main one for all devices. This needs the fork's server.
- A book can have the reading status None. This needs Storyteller 3 or the
  fork's server. With an older server, the status stays on the phone.
- Books with a comma or one of `+ & = @ $ :` in their file names open. The
  original app shows "Web page not available". If you downloaded such a book
  before this fix, delete it and download it again.

### Playback and connection

- In Android Auto and the media controls, chapters have their names, read-alouds
  have their cover, and there is a speed button.
- Read-alouds keep their place in the car. Before, playback could start again
  from 0% and send that to the server.
- Downloads continue in the background, with a notification.
- An icon on the home screen shows if the server answers.
- You can change the address of a server and keep your login, books, and
  downloads. If you log out, the app only removes the books of that server.

## Server changes

The server needs this fork's image, `ghcr.io/andre5542/storyteller`. The
[server guide](https://github.com/andre5542/ereader-setup/blob/main/docs/server.md#running-the-forks-server-image)
explains the upgrade.

The image follows upstream's `main` branch, which is the Storyteller 3 beta, and
adds its own tables to the database. The last update from upstream is of
December 31, 2026. Upstream's Storyteller 3 image ignores those tables, so you
can switch between the two images. Do not switch to 2.14 or older, because those
versions cannot read a database from Storyteller 3.

The server does not announce the releases of the original Storyteller. Before,
it showed "A new version (v2.14.28) is available", which is one of the versions
that cannot read the database. `Settings > Changelog` still lists them.

### Sync

- Highlights, notes, and bookmarks sync between the app, the web reader,
  KOReader, and CrossInk. [Annotation sync](annotation-sync.md) describes the
  API.
- Reading and listening time adds up from all your devices.
  [Reading stats](reading-stats-sync.md) describes the API.
- The web reader asks which place to keep if another device saved a newer one
  while the book was open. It also opens on the right page. Before, it could
  open one page early.
- In a read-aloud book, the web reader starts the audio at the page that you
  see. Before, it started at the top of the chapter if you had read without
  audio, and it did not follow a tap in the contents while paused.
- `Sync log`, under Reading stats, shows each position that the server received
  in the last 180 days, from which device, and if the server accepted it. A
  place that is sent again without a change is not in the log.
- Each format has its own percentage for the same place. Before, the audiobook
  got the percentage of the text. A book with notes at the end then seemed to
  jump ahead when you listened to it on a watch, but the place was the same.
- If a newer position cannot be converted for another format, the server removes
  the old position of that format. Before, it sent the old one as if it were
  current.
- The server answers "no position" for the ebook of a book that only has a
  read-aloud. Before, it gave an error.
- When you link a Kindle, the page that you must open has the address that the
  Kindle used. Before, it was `http://0.0.0.0:8001/device`.

### Language

- The web interface is available in French. Open the menu at your name, then
  `English`, and choose French. The translation comes from upstream, and this
  fork adds the French for its own pages.

### Books

- A book can have several audiobooks, and each one keeps its own read-aloud. If
  you merge two books that both have audio, the server keeps both, and the
  versions that they already had. E-readers, older apps, and upstream
  Storyteller only see the main one.
- **Merging keeps what you did with each book**: when you merge books, their
  highlights, notes, bookmarks, reading time, rating and shelves move to the
  book that stays. It keeps the status that you set last. The book with the text
  is the one that stays, so e-readers that have it keep syncing.
- The server can search Project Gutenberg and add a book from it.
- Uploaded books get their cover and manifest, and the server reports a step
  that fails.
- OPDS links ask for JPEG covers, for readers that cannot show WebP, such as
  CrossInk on the X3 and X4. The apps and browsers still get WebP.
- A date of January 1, 101 is what Calibre writes when a book has no date. The
  server now imports it as no date.
- Audiobook titles are imported without `(Unabridged)` at the end. If the title
  in the file is a web address, the server uses the file name.
- EPUB 2 books that already have an item with the id `nav` are imported. Before,
  the server skipped them.

### Alignment

- With `Take over when that server is down`, the server does the transcription
  itself if
  [the other computer](https://github.com/andre5542/ereader-setup/blob/main/docs/server.md#on-another-computer)
  does not answer. It is off by default. It uses a small model, about 190 MB for
  each language, so a language that has no small model still fails.
- After an upgrade from Storyteller 2, the server imports the old alignment
  reports again if they are missing.

### Statistics and diagnostics

<img src="images/storyteller-stats.png" width="700" alt="Reading stats: this week, the streak, a calendar of 12 months, and the time for each book and device" />

_Reading stats, with made-up data._

- Reading stats shows the days that you read, your streaks, a calendar of 12
  months, and the time for each device and book.
- Reading and listening in the web reader counts, with the same rules as in the
  app. Time in another browser tab is not reading, but the audio still counts.
- **Time left**: the page of a book says how long the rest takes at your own
  pace, on the web and in the app. It appears after 2 sessions and 15 minutes in
  that book. CrossInk does not send its place in the book with the time yet, so
  reading on the X3 does not count here.
- `Download for AI` in Reading stats makes a Markdown file that you can give to
  an AI assistant to get book recommendations. It has your library, ratings,
  reviews, highlights, and reading time. It does not have your email address,
  device names, tokens, or settings. The API address is
  `GET /api/v3/export/llm?timeZone=America/Toronto`, and there is
  [a sample](samples/reading-profile-sample.md).
- `Settings > Logs` can download one text file with the server log and the
  position updates of the last 3 days.
- `Settings > Server` shows the version, the commit, and the build date.

### Garmin watch

This is still a test. On a real Forerunner 255S Music, books download over home
Wi-Fi and play, but nobody has played a whole book yet.

`/api/watch` is the API for
[WatchShelf](https://github.com/andre5542/WatchShelf), so the watch needs no
other server. It lists your audiobooks, cuts them into small AAC files with
ffmpeg, and saves your place for the other devices. The
[install guide](https://github.com/andre5542/WatchShelf/blob/main/docs/storyteller-install.md)
explains the setup.

A watch cannot look up `storyteller.local`, and it downloads over its own Wi-Fi,
not through the phone. With the relay in the app, the watch asks the phone which
address to use just before a sync (a test). The phone answers with the first one
that works:

1. The phone's hotspot, if you share the relay there.
2. The server, if the phone is on the same Wi-Fi.
3. The phone's address on this Wi-Fi, if you share the relay there.

This never turns sharing on. Only the phone itself can ask, at `127.0.0.1:8011`.

You can change these environment variables:

| Variable                      | Default |
| ----------------------------- | ------- |
| `WATCH_AUDIO_BITRATE_KBPS`    | 96      |
| `WATCH_AUDIO_CHANNELS`        | 1       |
| `WATCH_TRANSCODE_CONCURRENCY` | 2       |
| `WATCH_TRANSCODE_TIMEOUT_MS`  | 90000   |
| `WATCH_HOME_URL`              | not set |

`WATCH_HOME_URL` is for a watch that signs in through the relay on a phone (a
test). The watch downloads over its own Wi-Fi, so it needs the address of the
server on your home network. The server sends that address when the watch signs
in, but in Docker it cannot find it. Set it there, for example to
`http://192.168.1.20:8001`. Use the IP address, not a `.local` name, because a
real watch did not reach a `.local` name.

The watch also gets a token for these downloads, because others on your Wi-Fi
can read plain `http://`. The token only gets audio and syncs your place. You
can revoke it in your list of API tokens.

## Build and test

You need Node 24 and Yarn 4:

```sh
corepack enable
yarn install
yarn check:types
yarn test:mobile                           # app tests
(cd applications/web && yarn vitest run)   # server tests
```

Some server and library tests need files from Git LFS and fail until you run
`git lfs pull`. [CI](../.github/workflows/checks.yml) leaves them out.

GitHub Actions builds the [app](../.github/workflows/build-android.yml) and the
[server image](../.github/workflows/build-server.yml) from `main` when their
code changes. The relay is a Go library in
`applications/mobile/modules/tailscale/go`, which uses Tailscale's
[`tsnet`](https://tailscale.com/kb/1244/tsnet).
