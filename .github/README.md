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
  Logging out of a server only removes that server's books (upstream could wipe
  the whole library).
- **Playback speed button** in Android Auto and the media notification.
- **Downloads keep going in the background**, with a notification, instead of
  failing with "Software caused connection abort".
- **Built-in Tailscale relay** (Settings > Tailscale relay): the app joins your
  tailnet by itself and forwards your server's port, so the app works without
  the Tailscale app, and e-readers on the phone's hotspot or an allowed Wi-Fi
  network, like a Kindle with KOReader, can sync through the phone. See
  [Tailscale relay](#tailscale-relay).

It installs as **Storyteller+** (`io.github.andre5542.storyteller`), next to the
Play Store app.

## Tailscale relay

```mermaid
flowchart LR
  subgraph away["Hotspot, or a Wi-Fi network you allow"]
    kindle["Kindle with KOReader<br/>http://storyteller.local:8001"]
  end
  subgraph phone["Phone"]
    relay["Storyteller+ relay<br/>answers storyteller.local"]
  end
  subgraph home["Home"]
    server["Storyteller server :8001"]
  end
  kindle --> relay
  relay == "Tailscale, encrypted" ==> server
```

Storyteller+ can join your tailnet by itself and pass connections through to
your server. The app then works without the Tailscale app, and e-readers on the
phone's hotspot, or on a Wi-Fi network you allow, reach the server at
`http://storyteller.local:8001` without running Tailscale themselves.

- It forwards only the server and ports you set (`8001` for Storyteller),
  nothing else on your tailnet.
- You choose who can connect: this phone, the hotspot, and Wi-Fi networks you
  allow by name. Mobile data and VPNs never are.
- Allowing Wi-Fi networks by name needs location access, because Android only
  shows Wi-Fi names to apps that have it. The relay never reads your location.
- If another device already answers `storyteller.local` on a network (your
  server at home, for example), the phone leaves the name to it there.

### Set up the phone

1. Open **Settings > Tailscale relay**, turn it on and log in to Tailscale.
2. Enter your server's Tailscale address (IP or MagicDNS name) and save.
3. Under **Who can use it**, turn on **Hotspot**. For Wi-Fi, turn on **Wi-Fi
   network**, join the network, and tap **Share on "network name"**.
4. In the Tailscale admin console, turn off key expiry for `storyteller-relay`.

### Set up a Kindle

You need a jailbroken Kindle with KOReader
([guide](https://kindlemodding.org/)).

1. Install the
   [Storyteller plugin](https://github.com/xrishox/Storyteller-Koreader-Plugin)
   in `koreader/plugins/`.
2. Copy [`koreader/2-mdns-local.lua`](../koreader/2-mdns-local.lua) to
   `koreader/patches/` and restart KOReader. The Kindle can't look up `.local`
   names without it.
3. In the plugin's settings, set the server to `http://storyteller.local:8001`
   and log in with your Storyteller account. Use `http://`, not `https://`.
4. Optional: add `http://storyteller.local:8001/opds/v1` as an OPDS catalog,
   with the same login, to browse the library.
5. Join the phone's hotspot (or an allowed Wi-Fi network) on the Kindle, then
   download a book from the plugin and read.

At home, without the phone, point `storyteller.local` at the server itself, for
example with Avahi on the server:
`avahi-publish -a -R storyteller.local <server's home IP>`.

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
