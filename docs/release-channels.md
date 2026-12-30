# Release channels

Every push to `main` that changes the app builds a signed APK and publishes it
as a Nightly, a GitHub pre-release such as `v2.13.1-b47`. Nightlies are not
tested. The release that GitHub marks as Latest is the stable one.

| Channel | In Obtainium                                          |
| ------- | ----------------------------------------------------- |
| Stable  | Leave _Include prereleases_ off, the default          |
| Nightly | Open the app's page and turn on _Include prereleases_ |

Both channels use the same signed file, so you can change the channel without a
new installation.

## Make a Nightly stable

1. Test the Nightly on a phone.
2. In GitHub, open `Actions > Promote release > Run workflow`. Leave `tag` empty
   for the newest pre-release, or enter a tag such as `v2.13.1-b47`.

This marks the release as Latest and names it `Storyteller <version>`. It does
not build again, so the stable file is the one that you tested. You can also
edit the release on GitHub and select "Set as the latest release".

To publish a new build directly as stable, run `Build Android APK` with `stable`
selected.

If a merge made no release, run `Build Android APK` on `main` by hand. GitHub
sometimes does not start the workflow.
