# Reading stats across devices, in emulators

`run.py` starts one Storyteller server (the Docker image built from this branch)
with one user and the small test book, then has three emulated devices read it
and send their reading time:

1. **KOReader** (Linux build under Xvfb, with the Storyteller plugin and the
   test driver in `../annotation-sync/koreader/e2edriver.koplugin`): downloads
   the book through the plugin, turns four pages 30 seconds apart, sends the
   session, and opens the plugin's menu for a picture.
2. **X3** (CrossInk simulator, driven by `tools/regression/run.py` from the
   CrossInk repo, with `Reading Stats` on): a picture of `Sync Server`, then it
   downloads the book, reads four pages 30 seconds apart and closes it, which
   syncs and sends the session.
3. **App** (x86_64 build with `EXPO_PUBLIC_E2E=1` in an Android emulator, driven
   by Maestro): downloads the book, swipes through four pages 30 seconds apart
   and closes the reader, which sends the session.
4. **Server**: each device's session is in the database with about the time
   read, and the summary (`/api/v3/stats/summary`) lists all three devices,
   today's time and the book.
5. **Time left**: nothing on a few pages, then about right once three made-up
   evenings are added, with a jump through the book left out.
6. **Web reader**: Chrome opens the book in the web reader, turns pages 15
   seconds apart and goes to another page, which sends the session.
7. **Pictures**: the web Stats page, the app's Stats screen (and its home menu
   entry), and the book's page in both, with the time left.

Every picture is copied into `screens/` in the output folder, and the report is
written to `report.md` and the CI run's summary. A failed check doesn't stop the
run.

The server, device drivers and helpers are the highlight sync test's
(`../annotation-sync`). CI: `.github/workflows/e2e-reading-stats.yml`. Locally
(Linux with Docker, Xvfb, adb, Maestro and a running emulator):

```sh
python3 e2e/reading-stats/run.py --image storyteller-e2e:local \
  --koreader path/to/squashfs-root --plugin path/to/storyteller.koplugin \
  --crossink path/to/crossink --x3-program path/to/crossink/.pio/build/simulator/program \
  --apk path/to/app-release.apk
```

Leave out a device's options to skip that device's steps.
