# Storyteller+

> [!NOTE]
>
> This is a **personal fork** of
> [Storyteller](https://gitlab.com/storyteller-platform/storyteller) with extra
> features in the **Android app**. It is not a mirror and isn't affiliated with
> the Storyteller project. For Storyteller itself, use the
> [official project on GitLab](https://gitlab.com/storyteller-platform/storyteller)
> and please don't report this fork's changes there.

Storyteller+ lets the Android app and your e-readers reach your home Storyteller
server from anywhere, through a Tailscale relay built into the app. The server
is upstream Storyteller, unchanged; all changes are in the Android app
(`applications/mobile`).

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

### Set up the phone

1. **Settings > Tailscale relay**: turn it on and log in to Tailscale.
2. Enter the server's Tailscale IP or MagicDNS name, and save.
3. Under **Who can use it**, turn on **Hotspot**. For Wi-Fi, turn on **Wi-Fi
   network**, tap **Allow location access** (choose Precise), then join the
   network and tap **Share on "name"**.
4. Under **This phone**, turn on **Switch automatically**. If the app's server
   is saved neither as `storyteller.local` nor as the relay's Tailscale address
   (both switch), change it to `http://storyteller.local:8001` (Settings, pencil
   next to the address).
5. In the Tailscale admin console, turn off key expiry for `storyteller-relay`.

### Set up a Kindle

Needs a jailbroken Kindle with KOReader ([guide](https://kindlemodding.org/)).

1. Install the
   [Storyteller plugin](https://github.com/xrishox/Storyteller-Koreader-Plugin)
   in `koreader/plugins/`.
2. Copy [`koreader/2-mdns-local.lua`](../koreader/2-mdns-local.lua) to
   `koreader/patches/` and restart KOReader. It lets the Kindle find `.local`
   names.
3. In the plugin, set the server to `http://storyteller.local:8001` (`http`, not
   `https`) and log in.
4. Join the phone's hotspot or an allowed Wi-Fi network, then download a book
   from the plugin.

Optional: add `http://storyteller.local:8001/opds/v1` as an OPDS catalog, with
the same login, to browse the library.

At home without the phone, publish the name from the server instead, for example
`avahi-publish -a -R storyteller.local <server's home IP>`.

## Other changes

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

## Install

Download the APK from
[Releases](https://github.com/andre5542/storyteller/releases), or add this
repository to [Obtainium](https://github.com/ImranR98/Obtainium) to get updates.
To use it in Android Auto, turn on "Unknown sources" in Android Auto's developer
settings.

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
