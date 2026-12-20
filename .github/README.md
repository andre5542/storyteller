# Storyteller+

> [!NOTE]
>
> This is a **personal fork** of
> [Storyteller](https://gitlab.com/storyteller-platform/storyteller) with extra
> features in the **Android app** and a few in the **server**. It is not a
> mirror and isn't affiliated with the Storyteller project. For Storyteller
> itself, use the
> [official project on GitLab](https://gitlab.com/storyteller-platform/storyteller)
> and please don't report this fork's changes there.

Storyteller+ lets the Android app and your e-readers reach your home Storyteller
server from anywhere, through a Tailscale relay built into the app. Most changes
are in the Android app (`applications/mobile`); the server (`applications/web`)
adds reading stats, a sync log and some fixes, listed under
[Server changes](#server-changes). The app still works with an upstream
Storyteller server; it just doesn't get those server features. App features that
need this fork's server say so below.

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

- **No Tailscale app needed**: Storyteller+ joins your tailnet itself.
- **E-readers away from home**: devices on the phone's hotspot, or on a Wi-Fi
  network you allow, reach the server at `http://storyteller.local:8001`, with
  nothing to install on them.
- **One address everywhere**: with **Switch automatically** on, the app uses
  `http://storyteller.local:8001` and goes through the relay whenever it is
  connected. Without the relay, the server has to publish that name (see the
  `avahi-publish` note below).
- **Only what you share**: just the ports you set (by default `8001` and `5758`)
  on the one server you set. Mobile data and VPN networks never get access.
  Allowing a Wi-Fi network needs location access, because Android shows Wi-Fi
  names only to apps that have it.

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
   [Storyteller plugin](https://github.com/andre5542/storyteller-koreader-plugin)
   in `koreader/plugins/` as `storyteller.koplugin`. This setup uses that fork
   of
   [xrishox's plugin](https://github.com/xrishox/Storyteller-Koreader-Plugin):
   it reads the positions newer KOReader builds write, and can update itself
   from its GitHub releases.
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

## Position sync

Modeled on KOReader's progress sync: the app follows the server by default, with
**Silently**, **Prompt** or **Never** for when the server is ahead or behind. It
adds **Take me back**, a sync status with **Sync now**, and a sync history with
**Restore**.

## Other app changes

- **Library for big collections**: sorting, filters, a compact list and an A–Z
  bar, plus a Format filter (Ebook, Audiobook, Read-aloud).
- **Android Auto**: chapter names, covers and a playback speed button;
  read-alouds keep their place in the car.
- **Audio versions**: pick which audiobook this phone plays when a book has
  several, upload another, or make one the main audiobook.\*
- **Browse Project Gutenberg** and add its books to the server.\*
- **Upload to server** for books imported on the phone.
- Background downloads and sync, server status, editable server addresses, a
  None reading status, and a fix for books with commas in their file names.

\* Needs this fork's server. Details for every item:
[changes in detail](../docs/fork-changes.md).

It installs as **Storyteller+** (`io.github.andre5542.storyteller`), next to the
Play Store app.

## Server changes

These need the fork's image, `ghcr.io/andre5542/storyteller`
([setup notes](https://github.com/andre5542/ereader-setup/blob/main/docs/server.md#running-the-forks-server-image)).
It follows upstream's `main` (the Storyteller 3 beta), so you can switch between
it and upstream's Storyteller 3 image both ways, but not back to 2.14 or older.

- **Reading stats** page and a **sync log** of every position update.
- **Audio versions**: several audiobooks per book.
- **Project Gutenberg catalog** for the app.
- **JPEG covers** for e-readers without WebP (CrossInk on the X3/X4, KOReader).
- **Fixes**: uploads keep their cover, read-aloud-only books return "no
  position" instead of a server error, no stale positions, and EPUB 2 imports.
- **Diagnostics download** in Settings > Logs, and the server version in
  Settings > Server.
- **Garmin watch API** for the WatchShelf watch app, at `/api/watch`, so a
  Garmin music watch can download and play audiobooks with no extra container.

[Changes in detail](../docs/fork-changes.md), including what the fork adds to
the database.

## Install

Download the APK from
[Releases](https://github.com/andre5542/storyteller/releases), or add this
repository to [Obtainium](https://github.com/ImranR98/Obtainium) to get updates.
To use it in Android Auto, turn on "Unknown sources" in Android Auto's developer
settings.

Obtainium follows the **Stable** release; turn on _Include prereleases_ to get
untested **Nightly** builds of `main`
([release channels](../docs/release-channels.md)). The server image is
`ghcr.io/andre5542/storyteller:latest`, rebuilt when server code on `main`
changes.

## How it's built

GitHub Actions builds the APK and the server image from `main`, and runs checks
on every pull request. The Tailscale relay is a Go library
([`tsnet`](https://tailscale.com/kb/1244/tsnet)) bound with gomobile. To build
and test locally, see
[changes in detail](../docs/fork-changes.md#build-and-test-locally).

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
