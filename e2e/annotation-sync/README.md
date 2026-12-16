# Highlight and bookmark sync across devices, in emulators

`run.py` starts one Storyteller server (the Docker image built from this branch)
with one user and one small test book (`book.py`), then has three emulated
devices read that book and sync with it, in this order:

1. **KOReader** (Linux build under Xvfb, with the Storyteller plugin and the
   test driver in `koreader/e2edriver.koplugin`): downloads the book through the
   plugin, highlights a line in yellow with a note, bookmarks chapter 2, syncs.
2. **X3** (CrossInk simulator, driven by `tools/regression/run.py` from the
   CrossInk repo): downloads the book from Storyteller, opens it (which syncs),
   checks that KOReader's highlight arrived as a clipping and its bookmark as a
   bookmark, clips a line, bookmarks the page (holding Confirm), closes the book
   (which syncs again).
3. **App** (x86_64 build with `EXPO_PUBLIC_E2E=1` in an Android emulator, driven
   by Maestro): signs in through a test-only link, downloads the book, checks
   both highlights and both bookmarks arrived, highlights a word, changes its
   colour, deletes KOReader's highlight and bookmark, adds a bookmark in chapter
   3 (the X3 has bookmarked the first page).
4. **KOReader offline**: with the server stopped, highlights a line and adds a
   note to the X3's clipping; once the server is back, syncs, checks the app's
   edits and deletes arrived, then deletes the app's highlight.
5. **X3 offline**: clips another line and removes its bookmark, with the server
   down.
6. **X3 back online**: syncs; KOReader's offline highlight and the app's
   bookmark arrive, the deleted ones go away, the offline clipping and the
   bookmark deletion are sent.
7. **App** and **KOReader** (step 8): everything from the other two arrived.
8. **Web reader** (step 9): opens the book and pages through it until a synced
   highlight is drawn.

After each step the script reads the server's annotation feed and the device's
own state (KOReader's annotations, the X3's clipping files, the app's Highlights
and Bookmarks lists) and records a check. A failed check doesn't stop the run,
so the report lists everything that works and everything that doesn't. It is
written to `report.md` and the CI run's summary.

CI: `.github/workflows/e2e-annotation-sync.yml`. Locally (Linux with Docker,
Xvfb, adb, Maestro and a running emulator):

```sh
python3 e2e/annotation-sync/run.py --image storyteller-e2e:local \
  --koreader path/to/squashfs-root --plugin path/to/storyteller.koplugin \
  --crossink path/to/crossink --x3-program path/to/crossink/.pio/build/simulator/program \
  --apk path/to/app-release.apk
```

Leave out a device's options to skip that device's steps.
