# Release channels (Storyteller+ app)

Every push to `main` that touches the app builds a signed APK
(`.github/workflows/build-android.yml`) and publishes it as a **Nightly**: a
GitHub _pre-release_ titled `Nightly <version>`, tagged `v<version>-b<run>`.
Nightlies are untested builds. The release marked **Latest** is the stable one.

| Channel | What it is                            | How to get it                                                   |
| ------- | ------------------------------------- | --------------------------------------------------------------- |
| Nightly | Newest build of `main`, a pre-release | Obtainium: open the app's page, turn on **Include prereleases** |
| Stable  | The release marked Latest             | Obtainium with Include prereleases off (the default)            |

The APK is the same signed file either way, so switching Include prereleases on
or off never needs a reinstall.

## Promoting a nightly to stable

After testing a nightly, go to Actions > **Promote release** > Run workflow.
Leave `tag` empty to promote the newest pre-release, or give a tag such as
`v1.2.3-b57`. This clears the pre-release flag, marks it Latest and renames it
from `Nightly …` to `Storyteller …`. No rebuild: the stable APK is the exact
file that was tested. (Editing the release on GitHub and ticking "Set as the
latest release" does the same.)

To publish a build straight to stable instead, run **Build Android APK** with
"stable" ticked.

## If a merge made no release

Pushes to `main` have sometimes not started workflows. Run **Build Android APK**
by hand on `main`.
