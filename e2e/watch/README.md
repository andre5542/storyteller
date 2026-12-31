# Garmin watch API against a real server

`run.py` starts the Storyteller server (the Docker image built from this branch)
with one user and a generated two-chapter MP3 audiobook. Then it makes the
requests the WatchShelf / StoryShelf watch app makes (see `source/AbsApi.mc` in
andre5542/WatchShelf), in the same order and shape:

1. **Sign-in:** the health preflight (exactly `ok`, text/plain), then
   `device/start`, `device/token` while pending, the code approved,
   `device/token` again for the token.
2. **Library:** `libraries`, `list`, `continue`, `authors`.
3. **Download:** `files`, then a 15 s and a 180 s `transcode` chunk
   (`fmt=m4a3`), each checked with ffprobe.
4. **Position:** the watch saves 42 s, and Storyteller's own progress API shows
   it. A newer position wins over an older one flushed late, and the watch reads
   the newer one back.
5. **Download token:** it fetches audio and the position, and nothing else.
6. **Refusals:** a wrong token, and a speed that isn't offered.

`place.py` follows one place from the phone app to the watch and back, in a book
with a readaloud, an audiobook, and notes that nobody reads out: with six MP3
files, and with one M4B. Its report is `place/report.md`.

The report of `run.py` is `report.md` in the output folder (and the CI run's
summary), next to the server's log and the downloaded chunks.

```sh
python3 e2e/watch/run.py --image storyteller-e2e:local --out e2e-out
python3 e2e/watch/place.py --image storyteller-e2e:local --out e2e-out/place
```

Needs Docker, ffmpeg and `pip install argon2-cffi`. CI:
`.github/workflows/e2e-watch.yml`.
