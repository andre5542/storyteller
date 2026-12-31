# Storyteller+

> [!NOTE]
>
> This is my fork of
> [Storyteller](https://gitlab.com/storyteller-platform/storyteller), a
> self-hosted server that lines up ebooks with their audiobooks. It is not
> affiliated with the Storyteller project, so do not report its problems there.

With this fork, you can read and listen away from home without an open port on
your router. The Android app, Storyteller+, contains a Tailscale relay that
connects to your server, and your e-readers can use it too. The server syncs
highlights, notes, bookmarks, and reading time, not only your reading position.

[ereader-setup](https://github.com/andre5542/ereader-setup) shows how the
server, the app, and the e-readers fit together.

The app also works with the original server. The features marked with \* need
this fork's server.

<img src="../docs/images/highlight-sync.png" width="700" alt="A sentence highlighted on the Kindle shows in the Storyteller+ app and on the website's Highlights page" />

_Highlight sync\*, with a test book._

<img src="../docs/images/storyteller-stats.png" width="700" alt="Reading stats: this week, the streak, a calendar of 12 months, and the time for each book and device" />

_Reading stats\* from all your devices, with made-up data._

## What is different

### App changes

- Sync works as in KOReader. You choose what happens when the server is ahead or
  behind, `Take me back` undoes a jump, and a history lets you go to an earlier
  place.
- Highlights, notes, and bookmarks sync, and so do your reading statistics.\*
- The library has sorts, filters, and a compact list, for large collections.
- Android Auto shows chapter names and covers, and has a speed button.
- A book can have more than one audiobook, and you choose the one that the phone
  plays.\*
- You can add books from Project Gutenberg to your server.\*
- You can upload a book from the phone to the server.

### Server changes

- It syncs highlights, notes, bookmarks, and reading time between the app, the
  web reader, the Kindle, and CrossInk.
- It has pages for reading statistics and highlights, and a log of each position
  that a device sends.
- E-readers that cannot read WebP get JPEG covers.
- It has an API for [WatchShelf](https://github.com/andre5542/WatchShelf), a
  Garmin watch app. On a real watch, books download over home Wi-Fi and play,
  but nobody has played a whole book yet.
- It fixes problems with uploads, covers, positions, and older EPUBs.

[Changes in detail](../docs/fork-changes.md) lists everything, and explains how
to build and test the code.

## Install

Add `https://github.com/andre5542/storyteller` to
[Obtainium](https://github.com/ImranR98/Obtainium), which installs the app and
keeps it up to date. Or download the APK from
[Releases](https://github.com/andre5542/storyteller/releases). It installs next
to the Play Store app and does not replace it.

By default, you get the stable release. For the untested Nightly builds, turn on
_Include prereleases_ in Obtainium. See
[Release channels](../docs/release-channels.md).

The server image is `ghcr.io/andre5542/storyteller:latest`, for x86-64. The
[server guide](https://github.com/andre5542/ereader-setup/blob/main/docs/server.md)
explains how to install or upgrade it.

To use Android Auto, turn on "Unknown sources" in Android Auto's developer
settings.

## Tailscale relay

```mermaid
flowchart LR
  subgraph away["Hotspot, or a Wi-Fi network you allow"]
    kindle["E-reader<br/>http://storyteller.local:8001"]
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

- You do not need the Tailscale app on the phone.
- An e-reader on the phone's hotspot, or on a Wi-Fi network that you allow,
  opens `http://storyteller.local:8001`. You install nothing on it for the
  relay. A Kindle needs
  [a small patch](https://github.com/andre5542/ereader-setup/blob/main/docs/devices.md#kindle)
  to find `.local` names.
- The relay only shares the ports that you list, on one server. By default,
  these are `8001` for Storyteller and `5758` for KOSync or BookBridge. Devices
  on mobile data or a VPN cannot use it.
- At home, the server can answer to the same name, and the phone then stays
  quiet.
  [Publish the name](https://github.com/andre5542/ereader-setup/blob/main/docs/server.md#publish-storytellerlocal)
  to use this.

### Set up the phone

1. In `Settings > Tailscale relay`, turn on the relay and log in to Tailscale.
2. Enter the server's Tailscale IP address or MagicDNS name, and save.
3. Under `Who can use it`, turn on `Hotspot`.
4. If you want to use Wi-Fi too, turn on `Wi-Fi network`, tap
   `Allow location access`, and choose Precise. Then join the network and tap
   `Share on "name"`. Android only shows the names of networks to apps that have
   this access.
5. Under `This phone`, turn on `Switch automatically`. The app then uses the
   relay when it is connected.
6. If the app's server address is not `http://storyteller.local:8001` or the
   server's Tailscale address, change it to the first one.
7. In the Tailscale admin console, turn off key expiry for `storyteller-relay`.

To connect a Kindle or an Xteink, see
[Devices](https://github.com/andre5542/ereader-setup/blob/main/docs/devices.md).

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
