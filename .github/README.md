# Storyteller+

> [!NOTE]
>
> This is a **personal fork** of
> [Storyteller](https://gitlab.com/storyteller-platform/storyteller) with extra
> features in the **Android app**. It is not a mirror and isn't affiliated with
> the Storyteller project. For Storyteller itself, use the
> [official project on GitLab](https://gitlab.com/storyteller-platform/storyteller)
> and please don't report this fork's changes there.

## What's different

All changes are in the Android app (`applications/mobile`); the server is
upstream Storyteller, unchanged.

- **Background sync while listening**: with the screen off (and in Android
  Auto), the position is saved and synced about once a minute, on pause, and
  when leaving the app. Before playback starts, the app checks the server so
  newer progress from an e-reader wins.
- **Server connection indicator**: a cloud icon in the library header, and a
  status line per server in Settings.
- **Edit a server's address** without losing the login, books or downloads.
  Logging out of a server only removes that server's books (upstream could
  wipe the whole library).
- **Playback speed button** in Android Auto and the media notification.
- **Downloads keep going in the background**, with a notification, instead of
  failing with "Software caused connection abort".
- **Built-in Tailscale relay** (Settings > Tailscale relay): the app joins your
  tailnet by itself and forwards chosen ports to your server, so the app works
  without the Tailscale VPN, and e-readers on the phone's hotspot (Kindle with
  KOReader, Xteink...) can sync through the phone.

It installs as **Storyteller+** (`io.github.andre5542.storyteller`), next to
the Play Store app.

## Install

Download the APK from [Releases](../../releases), or add this repository to
[Obtainium](https://github.com/ImranR98/Obtainium) to get updates. To use it in
Android Auto, turn on "Unknown sources" in Android Auto's developer settings.

## How it's built

[GitHub Actions](workflows/build-android.yml) builds and signs the APK on every
push to `main` that touches the app, and publishes it as a release. The
Tailscale relay is a Go library ([`tsnet`](https://tailscale.com/kb/1244/tsnet))
in `applications/mobile/modules/tailscale/go`, bound with gomobile.

---

_The rest of this page is upstream Storyteller's README._

# Storyteller

<!-- prettier-ignore -->
[![Join our Discord at https://discord.gg/KhSvFqcrza](https://dcbadge.limes.pink/api/server/KhSvFqcrza)](https://discord.gg/KhSvFqcrza)

<table>
  <tbody>
    <tr>
      <td align="center" width="14.28%">
        <img height="500" src="../applications/docs/static/img/league-of-dragons-text.png" />
      </td>
      <td align="center" width="14.28%">
        <img height="500" src="../applications/docs/static/img/league-of-dragons-audio.png" />
      </td>
    </tr>
  </tbody>
</table>

Want to get started?
[Head over to the documentation site](https://storyteller-platform.dev/docs/welcome)!

Storyteller is a self-hosted platform for creating and reading ebooks with
synced narration. It's made of three components: the API server, the web
interface, and the mobile apps. Together, these components allow you to take
audiobooks and ebooks that you already own and automatically synchronize them,
as well as read or listen to (or both!) the resulting synced books.

## Contributing

Please take a look at our
[guidelines for developing Storyteller](https://storyteller-platform.dev/contributing/contributing-overview/)
before contributing.

## How it works

Check out the docs to learn more about
[how Storyteller's forced alignment algorithm works](https://storyteller-platform.dev/docs/the-algorithm).

## Contributors

<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://gitlab.com/smoores"><img src="https://gitlab.com/uploads/-/system/user/avatar/2464265/avatar.png?width=192" width="100" height="100" alt="Shane Friedman's digital avatar"/><br /><sub><b>Shane Friedman</b></sub></a><br /><sub>Engineer</sub></td>
      <td align="center" valign="top" width="14.28%"><a href="https://www.sarahmitrano.com/"><img src="../readme-assets/sarah-headshot.png" width="100" height="100" alt="Sarah Mitrano's headshot"/><br /><sub><b>Sarah Mitrano</b></sub></a><br /><sub>Designer (mobile apps)</sub></td>
    </tr>
  </tbody>
</table>
