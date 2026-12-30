# Storyteller+ changes in detail

The [README](../.github/README.md) has the short version.

## Tailscale relay

- **No Tailscale app needed**: Storyteller+ joins your tailnet itself and passes
  connections to your server.
- **E-readers away from home**: devices on the phone's hotspot, or on a Wi-Fi
  network you allow, reach the server at `http://storyteller.local:8001`, with
  nothing to install on them.
- **One address everywhere**: with **Switch automatically** on, the app keeps
  `http://storyteller.local:8001` as its server and goes through the relay
  (`127.0.0.1:8001`) whenever the relay is connected, at home too. With the
  relay off or disconnected, it uses `storyteller.local` directly, which needs
  the server to publish that name (see the `avahi-publish` note below).
- **Only what you share**: just the ports you set (by default `8001` and `5758`,
  for Storyteller and KOSync/BookBridge) on the one server you set are
  reachable. Mobile data and VPN networks never get access.
- **Wi-Fi allowlist**: allowing a Wi-Fi network needs location access, because
  Android shows Wi-Fi names only to apps that have it. The relay never uses your
  location.
- **Quiet at home**: where another device already answers `storyteller.local`
  (your server, say), the phone stays quiet.

## Position sync

Modeled on KOReader's progress sync.

- **Follows the server by default**: when another device is further ahead or
  behind, the app moves to its position. A setting per direction (server ahead,
  server behind) chooses **Silently**, **Prompt** or **Never**. With Prompt, the
  question waits until that book is open.
- **Take me back**: after a sync moves a book, the reader and player offer "Take
  me back (X%)" for a minute, and the Contents sheet keeps the way back.
- **Sync status and Sync now**: a status line ("Synced at 45.3%, 2 min ago",
  "Can't reach the server") on the book page and in Contents, with **Sync now**
  to push and check the server at once.
- **Sync history and rollback**: every position change is recorded with its
  cause (page turn, playback, server, ...). **Settings > View sync history**, or
  **History** in a book's Contents, lists them with big backward jumps
  highlighted; **Restore** puts an old position back as the newest one.
- **Fetch / Push sync status** in a book's sync history: fetch always asks
  before moving; push sends this phone's position as the newest.
- **Lighter library sync**: the library is read in pages of 100 and covers load
  as they scroll into view, instead of one huge response and a download of every
  cover. Older servers that ignore paging still work.

- **The web reader asks too**: when another device saved a newer place in the
  open book, the web reader asks which one to keep, on coming back to the tab or
  at the next page turn, instead of replacing it.

## Other app changes

- **The web reader opens on the right page**: it turns to the saved place again
  once the chapter's font size and margins are in, and finds the page of a place
  that an e-reader saved. Before, it could open one page early.
- **Android Auto chapter names and covers**: queue entries are named after the
  book's chapters instead of repeating the title, and read-aloud books show
  their cover in Android Auto, on the lock screen and in the notification.
- **Format filter** in the Library: Ebook, Audiobook and Read-aloud chips, next
  to the reading-status and On device filters.
- **Browse Project Gutenberg** from the home screen and add its books to the
  server. Needs this fork's server; with plain Storyteller the Browse entry is
  hidden.
- **Upload to server** on the page of a book imported on the phone. If the
  server has no cover for it, the app sends the phone's. Works with plain
  Storyteller, but plain Storyteller can save an uploaded book without the cover
  and manifest it normally extracts, and still report success. This fork's
  server fixes that.
- **None reading status**, matching the server. Needs Storyteller 3 (upstream's
  current beta) or this fork's server; older servers refuse it, so it stays on
  the phone.
- **Audio versions**: when the server has more than one audiobook for a book (a
  narrated recording and a text to speech one, say), an **Audio version** picker
  on the book page chooses which one this phone plays, and each version keeps
  its own downloads. **Add audio version** uploads one, and **Make main** makes
  a version the book's main audiobook. Needs this fork's server.
- **Read-alouds keep their place** in the car: playback no longer jumps back to
  the start and pushes 0% to the server and e-readers.
- **Library for big collections** (home > All books): sort by title, author,
  date added or last read; filter by reading status or "On device"; switch
  between covers and a compact list; jump with an A–Z bar. Collections, series,
  authors, narrators and tags each have their own A–Z list.
- **Background sync while listening**: the position syncs about once a minute,
  on pause and when you leave the app, also with the screen off and in Android
  Auto. Before playback starts, newer progress from an e-reader wins.
- **Server status**: a cloud icon in the home screen header, and a line per
  server in Settings.
- **Edit a server's address** without losing the login, books or downloads.
  Logging out removes only that server's books.
- **Playback speed button** in Android Auto and the media notification.
- **Downloads continue in the background**, with a notification.
- **Books with commas in their file names open.** Upstream shows "Web page not
  available" after the cover for Calibre-split books named like
  `Author,First-Title_split_000.html`. The same goes for `+ & = @ $ :` in file
  names. Books downloaded before the fix need to be removed and downloaded
  again.

It installs as **Storyteller+** (`io.github.andre5542.storyteller`), next to the
Play Store app.

## Server changes

These need the fork's server image, `ghcr.io/andre5542/storyteller`. See
[ereader-setup's server notes](https://github.com/andre5542/ereader-setup/blob/main/docs/server.md#running-the-forks-server-image).

The server follows upstream's `main` branch (the Storyteller 3 beta) and adds
three tables to the database (the sync log and two for audio versions), plus its
own migrations (`130` and up). Upstream's Storyteller 3 image ignores them, so
you can switch between this image and upstream's both ways; on upstream, a book
plays only its main audiobook. Don't switch to Storyteller 2.14 or older:
Storyteller 3 changes the database in ways 2.14 can't read back, such as
encrypting saved passwords and API keys.

- **Project Gutenberg catalog**: the server lists and searches Project Gutenberg
  and adds a chosen book to the library. The app's Browse Project Gutenberg uses
  it.
- **Takes over when the transcription server is down**: with **Settings >
  Processing > On another server**, a book fails when that server can't be
  reached. Turn on **Take over when that server is down** and this server
  transcribes it itself, on its processor. Off by default. It always uses the
  small QuartzNet model (about 190 MB to download per language, the first time)
  and never the 1.3 GB one, so a language without a small model still fails.
  Tracks the other server had finished are kept when it ran the same model.
- **Uploads keep their cover**: books uploaded from the app or the web get their
  cover and manifest. Upstream can leave them out and still report success. This
  server adds them, and reports any step that still fails.
- **Reading stats page**: active days, current and longest streak, a 12-month
  calendar, active days per device and per format, and per-book progress, built
  from the position history.
- **Sync log** (Reading stats > Sync log): one row per position update the
  server receives, with the device, the position before and after, and whether
  it was accepted. Filter by book; big backward jumps are highlighted. Rows are
  kept 180 days.
- **JPEG covers for e-readers**: OPDS cover links ask for JPEG, and requests
  whose `Accept` header prefers JPEG get it, so readers without a WebP decoder
  (CrossInk on the X3/X4, KOReader) show covers. Browsers and the apps still get
  WebP.
- **Cover caching fix**: covers whose format depends on `Accept` are no longer
  cached as immutable for a year, so a reader can't get stuck with the wrong
  format.
- **Read-aloud progress 500 fixed**: asking for the ebook position of a book
  that only has a read-aloud EPUB returns 404 (no position) instead of a server
  error.
- **Linking shows the right address**: when a Kindle asks to be linked, the page
  to open is the address the Kindle reached the server at. From the Docker image
  it was `http://0.0.0.0:8001/device`, which opens nowhere.
- **No stale positions**: when a newer position can't be converted to another
  format, that format's old position is dropped instead of being served as
  current.
- **Alignment reports from Storyteller 2 come back**: on the update from
  Storyteller 2.x, upstream can fail to bring over the alignment reports of
  books aligned before it, which leaves them without a grade. This server
  imports them again from the report file in each book's folder, once, on start.
- **Audio versions**: a book can hold several audiobooks. The web book page
  lists them, uploads another with **Add audio version**, and **Make main**
  swaps one in as the main audiobook, keeping one read-aloud per version.
  Merging two books that both have audio keeps the second as a version. Older
  apps, OPDS, e-readers and upstream Storyteller see only the main audiobook.
- **Reading profile for AI recommendations** (Reading stats > **Download for
  AI**, or `GET /api/v3/export/llm?timeZone=America/Toronto`): one Markdown file
  to upload to Claude, Gemini or ChatGPT and ask for book recommendations. It
  holds the signed-in user's own data: what they're reading, have read and want
  to read, their ratings, scores and reviews, highlights and notes, reading and
  listening time, and every book in their library (series, year, language,
  formats including narrated or text-to-speech audio and read-along, tags,
  collections, ratings from other sites and a short description). It leaves out
  email addresses, file paths, device names and ids, tokens and server settings.
  Markdown because assistants read it well and it costs far fewer tokens than
  JSON; there's a short note at the top telling the assistant how to read it. A
  sample built from test data is in
  [docs/samples/reading-profile-sample.md](samples/reading-profile-sample.md).
  The app's Reading stats screen shares the same file.
- **Diagnostics download** in Settings > Logs: one small text file with the
  build, every device's position updates and the server log for the last 3 days
  (kept under 2 MiB), to attach to a message.
- **Server version** in Settings > Server: the version, commit and build date of
  the running image.
- **EPUB 2 import fix**: books that already have an item with the id `nav` are
  no longer skipped when the server upgrades them to EPUB 3.
- **Garmin watch API** (`/api/watch`): the routes the WatchShelf watch app
  (github.com/andre5542/WatchShelf) talks to, served by Storyteller itself, so a
  Garmin music watch needs no separate helper container. On the watch, enter
  this server's HTTPS address followed by `/api/watch`, then either your
  Storyteller username and password or, with no typing, the device code the
  watch shows, approved on Storyteller's own `/device` page (the standard device
  sign-in, wrapped at `/api/watch/device/start` and `/device/token`). It lists
  audiobooks (all, continue listening, by author, series or collection), cuts
  small AAC chunks with ffmpeg (speed baked in, since Garmin's player has no
  speed control), and saves positions through the standard v3 progress, so every
  other device follows. Books that are one `.m4b` save positions too. Optional
  settings: `WATCH_AUDIO_BITRATE_KBPS` (default 96), `WATCH_AUDIO_CHANNELS` (1),
  `WATCH_TRANSCODE_CONCURRENCY` (2), `WATCH_TRANSCODE_TIMEOUT_MS` (90000).
  Nearly all of it is new files under `src/watch` and `src/app/api/watch`.
- **Watch downloads at home** (a test): a watch that signs in through a phone's
  relay loses it during a download, which uses the watch's own Wi-Fi. When the
  watch app asks, the sign-in also gives it this server's home address and a
  separate token. That token only fetches audio and exchanges the position,
  because the home address is plain http, which others on the Wi-Fi can read. It
  is in your list of API tokens, and you can revoke it there. In Docker, set
  `WATCH_HOME_URL` to the server's home address, for example
  `http://192.168.1.20:8001`.

## How it's built

[GitHub Actions](../.github/workflows/build-android.yml) builds and signs the
APK on every push to `main` that touches the app, and publishes it as a Nightly
pre-release. [Another workflow](../.github/workflows/build-server.yml) builds
the server image, and [Checks](../.github/workflows/checks.yml) runs type
checks, lint, format and most tests on every pull request and push to `main`.
The Tailscale relay is a Go library
([`tsnet`](https://tailscale.com/kb/1244/tsnet)) in
`applications/mobile/modules/tailscale/go`, bound with gomobile.

## Build and test locally

Use Node 24, the version CI uses, and Yarn 4 through Corepack:

```sh
corepack enable
yarn install
yarn check:types   # type checks
yarn test:mobile   # phone app tests
(cd applications/web && yarn vitest run)   # server tests
```

Some server and library tests read audio and EPUB fixtures stored in Git LFS, so
they fail until you run `git lfs pull`; CI leaves those out (see
[checks.yml](../.github/workflows/checks.yml)).
