# One reading position across every device, every night

`run.py` starts one Storyteller server (the Docker image built from this branch)
with one user and one made-up book, then hands the book from device to device.
Each one must open it where the one before it left:

1. **Kindle** (KOReader's Linux build with the Storyteller plugin): downloads
   the book, goes to chapter 2 and closes it.
2. **X3** (CrossInk simulator): downloads the book, takes the server's position,
   reads three pages, closes it.
3. **App** (Android emulator): downloads the book, reads three pages, closes it.
4. **Web reader** (Chrome): opens the book, reads three pages, closes it.
5. **Kindle**: takes the server's position, then goes _back_ to chapter 1 and
   keeps that place.
6. **X3**, 7. **app**, 8. **web reader** and 9. **Kindle** only open and close
   the book. The position must still be where step 5 left it.

Then someone listens on the phone while a device has the same book open:

10. **X3** is open, and turned one page, when the listening goes on to the end
    of chapter 2. Closing the book must ask, and leave that place on the server.
11. **Web reader** is open when the listening goes on into chapter 4, then turns
    a page. It must ask, go to the place that was heard, and leave that place on
    the server.
12. **Kindle** and 13. **X3** open the book where the listening stopped.

The listening is not played: the test saves the position the app saves while it
reads a paragraph out. The made-up book has no audio, so turning a place in a
recording into a place in the text is not covered here but in
`applications/web/src/progress/__tests__`.

After each step the server's position is checked too, in both of the forms it
keeps: the one the X3 reads and the one the app, the web reader and the KOReader
plugin read.

## How it knows where a device is

Each paragraph of the book (`relay_book.py`) starts with a mark that names it:
`K305` is chapter 3, paragraph 5. The test reads the marks off each device's
screen, so it checks what a reader would see and not what the device says it
did. Devices have different page sizes and hand over the top of a page, so up to
4 paragraphs beside the page still counts as the same place (`SLACK` in
`judge.py`); a page of the book holds more than that.

## When it fails

The run's summary starts with what went wrong, in words, for example:

> The X3 lost the position when it opened the book, in step 2. The Kindle
> (KOReader) had left at K212 in “Paper Boats”, and the X3 opened on K101 to
> K106 in “Low Tide”, 36 paragraphs back.

- **lost the position when it opened the book**: the device did not take the
  server's position, or put it in the wrong place.
- **did not pass on its position when it closed the book**: the server did not
  get the page the device was on.
- **did not get through ...**: the device or its emulator stopped, so nothing is
  known about its position. Run it again before looking for a sync bug.

Each step is judged from where the position really is when it starts, so one
lost position does not make the later steps fail too. Pictures of every device's
first and last page are in `screens/` in the `e2e-position-relay` artifact, with
all logs.

## Running it

CI: `.github/workflows/e2e-position-relay.yml`, every night on `main`, by hand
from the Actions tab (with a CrossInk or plugin branch if you like), and on pull
requests that change the test. Locally (Linux with Docker, Xvfb, adb, Maestro
and a running emulator):

```sh
python3 e2e/position-relay/run.py --image storyteller-e2e:local \
  --koreader path/to/squashfs-root --plugin path/to/storyteller.koplugin \
  --crossink path/to/crossink --x3-program path/to/crossink/.pio/build/simulator/program \
  --apk path/to/app-release.apk
```

The test's own judgement is tested without devices:

```sh
python3 -m unittest discover -s e2e/position-relay -p 'test_*.py'
```
