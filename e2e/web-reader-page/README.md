# The web reader opens on the right page

`run.py` starts one Storyteller server (the Docker image built from this
branch), saves a place in the relay's made-up book the way another device does,
opens the book in Chrome and looks for that paragraph on screen. It does so for
places on the first and on the second page of a chapter, saved in two ways:

- **by its id**, as the app does while it reads out loud
- **by how far**, the share of the chapter's text before it, as the e-readers do

It is there because a chapter is shown before the reader's font size and margins
reach it. Readium turned to the page at once and kept the page number when the
layout changed, so the reader was left on the page before.

Then it opens a read-aloud version of the book, with silent audio, at a place
saved by how far, and picks a chapter in the contents. The audio has to wait at
that paragraph and at the start of that chapter. It used to wait at the start of
the saved place's chapter, and stay there.

```
python3 e2e/web-reader-page/run.py --image storyteller-e2e:local --out e2e-out
```

It uses the book, the browser driver and the server of `../position-relay` and
`../annotation-sync`, and needs Docker, Chrome, ffmpeg and
`pip install argon2-cffi pyyaml pillow playwright`.

`notice.py` opens the home page and `Settings > Changelog` of the same image.
The image is built as the fork's own, so no notice may ask for a release of the
original Storyteller. The test needs the internet: the server gets the list of
releases from GitLab, and without it the test fails.
