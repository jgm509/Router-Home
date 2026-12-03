# Router Home

A simple, phone-friendly web interface for OpenWrt routers, installed next to LuCI at `http://<router>/home`.

Everyday tasks without the expert screens: internet status and live speed, connected devices (rename, pause, bedtime schedule, fixed address), WiFi and QR sharing, internet connections (including joining another WiFi network), data usage, DNS, VPN (WireGuard, Tailscale, Proton VPN), AdGuard Home, 4G/5G modem and eSIM profiles, Thread, Bluetooth LE and Zigbee on routers with a smart-home radio, fan and status light, firmware updates, and full backups that bring your apps back after an update.

LuCI stays available for everything else.

## Made with AI

Most of Router Home's code is written by an AI assistant (Claude, by Anthropic). I decide what it should do, test each version on my own routers, report what breaks, and sign the releases. The AI also tests its changes on a simulated router (`dev/`) and in an OpenWrt test system before I get them. Bugs can still slip through: please report anything that looks wrong in an issue or on the forum.

## Try it online

**[Open the demo](https://jgm509.github.io/Router-Home/)**: the real Router Home pages with a pretend router in your browser. Click everywhere; nothing is real and nothing leaves the page. Any password signs in.

The demo is built by `dev/demo/build-demo.sh` and published by `.github/workflows/demo.yml` on every push to main and every release. One-time setup: repository Settings → Pages → Source: "GitHub Actions". The pretend router is `dev/mock-core.js` (the same one the tests use, through `dev/mock-router.js`).

## Install

On the router, over SSH (`ssh root@192.168.1.1`):

```sh
wget -O- https://raw.githubusercontent.com/jgm509/router-home/main/home-ui/install.sh | sh
```

It installs what Router Home needs, checks the download's signature and sets everything up. Then open `http://192.168.1.1/home` and sign in with the router's root password.

- **Updates:** Router Home checks GitHub once a day and shows a banner when a new version is out. System → Software → **Update Router Home** installs it in one tap. Settings are kept. You can turn the check off on that same screen.
- **Signed releases:** since 3.2.2, online updates install only if they're signed with the Router Home release key. The router checks them against the key it already has. A `home-ui.tar.gz` you pick yourself on that screen isn't checked, so only use files you trust.
- **In your own firmware build:** copy `home-ui/` to `package/home-ui` and select it in `make menuconfig` (Administration → home-ui).
- **Android app:** download it from the [Releases](https://github.com/jgm509/router-home/releases) page.

More details: [home-ui/README.md](home-ui/README.md#install).

## What's new in 3.2.6

- Networks: Save on a network without wired ports (a WiFi-only guest or game network) failed with "uci.set: Not found". The router answers an update with nothing in it that way; Router Home no longer sends one.
- Interfaces: networks made in Networks show under their own name ("Game", not "net") next to the home network, not as an internet connection.
- When a setting really is missing, the message says which one.
- Pausing a device now works on every network. Pause rules (and a person's pause, screen time and Boost) only matched the home network, so a device on a guest or game network was never paused. Rules you already have are fixed when you update.
- Clients: forget devices under "Seen before", one at a time ("Forget this device") or all at once ("Forget all"). The router drops their address lease, saved name and fixed address, pause rules and screen-time limit. A device that connects again shows up as new.

## What's new in 3.2.5

The first release since 3.2.4. It brings together everything from the test builds listed below:
Proton VPN through burrow (Proton, NordVPN, Mullvad, any WireGuard), firmware updates from the OpenWrt update server, alerts, WiFi schedule, screen time, live connections, usage history, speed to the router, two internet connections, country blocking, USB drive sharing, mesh WiFi, routers on this network, pull down to reload, and an online demo.

### Test build 3.4.8

- Mesh WiFi: the join code also carries the main router's WiFi name, password and security. A joining router uses them on its own WiFi (on by default), so phones move between the routers by themselves. Leaving the mesh puts its own back.
- Mesh WiFi: the page lists every router in the mesh and how many there are: the main router first, this router, routers linked directly (with signal) and ones reached through another router, with names and addresses (tap to open).

### Test build 3.4.7

- Mesh WiFi: the join code also carries the channel width, and the joining router uses the same one (mesh routers only link at the same channel and width). Older join codes still work.
- Mesh WiFi: a mesh on a 5 GHz radio at 160 MHz uses 80 MHz instead; 160 MHz there overlaps radar channels and the mesh kept dropping.
- Routers on this network: each mesh neighbour shows once (newer iw printed extra signal lines), with its name, address and whether it's linked; tap it to open its Router Home. Routers that got an address from this one are found even if it hasn't talked to them lately.

### Test build 3.4.6

- Mesh WiFi, joining: if the router hasn't reached the main router 3 minutes after joining (no mesh neighbour, or as an access point no address from the main router), the join is undone and the router goes back to its own address and settings.

### Test build 3.4.5

- Mesh support install (full WiFi daemon) is safe on any firmware: the router copies the basic daemon's files and package records first, installs only the libraries it doesn't have (never a newer libc or other core package from the server), and on failure puts the copy back, with no download. 3.4.4 and before could leave the router with no WiFi when the server's daemon didn't match a self-built firmware.

### Test build 3.4.4

- USB drive sharing is hidden on routers without a USB port (no USB controller, or a model known to have no port: Spectrum SAX1V1K, Askey SBE1V1K and CBE1V1K). If you soldered a USB port onto the SBE's or CBE's board, run `touch /etc/home-ui/usb-port` to show it again.

### Test build 3.4.3

- Mesh WiFi: a radio that brings the internet in over WiFi (wwan) can no longer carry a mesh too. While the mesh ran, the radio couldn't search for the internet router again, so the internet stayed down. The page marks that radio and picks the other one.

### Test build 3.4.2

- Going back to a page puts you where you were on it, instead of at the top.
- Pull down at the top of any page to load it again with fresh data from the router.

### Test build 3.4.1

- Firmware updates: on a development snapshot, the latest stable release is offered too. Library names with a date (libubox20261103) and a second WiFi daemon are no longer sent to the server, which made the build fail. If the server still cannot add an app, the firmware is built without it. A warning appears when the firmware was built on your own computer.
- Alerts: a short internet drop (from 20 seconds) on wan or wwan is reported too.
- Speed to the router works (it never could download its test file).
- Mesh WiFi on a radio that also brings the internet in over WiFi (wwan) keeps that WiFi's channel. If the internet does not come back within 90 seconds, the mesh is removed again by itself.
- Connection check: "Show the changes" lists each changed setting (OpenWrt has no diff command, so only the file name showed).

### Test build 3.4.0

- **Firmware updates per router** (System → Software → Check for a new OpenWrt version): asks the OpenWrt Attended Sysupgrade server for a newer release for your exact model and builds an image with your installed apps already in it. Settings are kept.
- **Alerts** on your phone (ntfy or Telegram): a new device joins, the internet comes back after an outage, a VPN tunnel drops, a new OpenWrt version is out.
- **Mesh WiFi**: create a mesh on one router and join it from another with a code (802.11s). The joining router can become an access point of the main one.
- **WiFi schedule**: WiFi off at night, back on in the morning, per day and per network.
- **Screen time**: a daily internet allowance per device; the device is paused until midnight when it is used up.
- **Two internet connections** (mwan3): a backup that takes over by itself, or both at once.
- **Block countries** (banIP), **USB drive sharing** (ksmbd), **Live connections**, **Usage history** per device, **Speed to the router** (find weak WiFi spots) and **Routers on this network**.
- VPN: Proton VPN is replaced by burrow, which handles Proton VPN, NordVPN and Mullvad.

All new pages are under More → Home network extras.

### Test build 3.3.0

- **People** (Interfaces → People): group a few devices under a name — a child, a guest — and pause them all with one tap, or give them one bedtime. A person's devices show as paused on the Clients page too.
- **Internet speed** (Interfaces → Internet speed): shaping with one-tap use cases — Gaming, Streaming, Web surfing — plus **Boost**, which marks one device's traffic so it jumps the queue for an hour or two. "Use my last speed test" fills in your speeds.
- **Dynamic DNS** (Interfaces → Dynamic DNS): a name that follows your address, with the usual providers and an Update now button.
- **Insights** on Data usage: your most looked-up website names today (from AdGuard Home) and your last speed test.
- **Search**: the magnifying glass on the Dashboard, or the Search row in the router menu, finds any page by name or by what it does.
- **Security check** can now fix everything at once with **Fix all**, and watches three more things: a newer Router Home, AdGuard Home turned off, and a WiFi password shorter than 12 characters.
- One-tap pause on every device row on the Clients page.
- The phone's Back button now closes an open device, network or settings panel instead of jumping to the previous tab.

### First changes after 3.2.4

- **Live speed per device** on Clients, updated every 2 seconds, and **Top talkers right now** on the Dashboard. Devices on a cable need nlbwmon.
- **Network map**: Clients can be shown grouped by WiFi band, cable, and devices seen before.
- **Wake up** a sleeping computer from its device page (Wake-on-LAN).
- **Speed test** (More → Speed test): ping, download and upload.
- **Last 24 hours** chart of internet use, hour by hour (needs vnstat).
- vnStat now works as soon as it's installed: Router Home adds your connections to it and keeps its history across restarts and firmware updates.
- Fix: devices got no address on a new Guest, Smart home or custom network. Saving an older network fixes it too.

## What's here

| Folder | What it is |
|---|---|
| [`home-ui/`](home-ui/) | The OpenWrt package: web pages, router-side scripts, settings ([README](home-ui/README.md)) |
| [`home-ui/addons/`](home-ui/addons/) | Add-ons for router-specific lights, fans and modems ([how to write one](home-ui/ADDONS.md)) |
| [`home-ui/tools/`](home-ui/tools/) | Release tools: set the version, sign and pack a release ([how](home-ui/README.md#making-a-release)) |
| [`dev/`](dev/) | A simulated router to try and develop the pages on a computer ([README](dev/README.md)) |
| [`android/`](android/) | A small Android app that opens Router Home in its own window ([README](android/README.md)) |

## Works on

Any OpenWrt router (23.05 or newer, with apk or opkg). It needs `luci-base` but not the full LuCI; the installer adds what's missing. Pages for hardware a router doesn't have hide themselves. Tested on the Askey CBE1V1K and SBE1V1K (IPQ9574) and the Spectrum SAX1V1K (IPQ8074). Reports from other routers are welcome; please open an issue with your model and what worked.

## Disclaimer

Router Home is an independent project. It is not affiliated with or endorsed by OpenWrt, Proton AG, Nord Security, Mullvad VPN AB, Tailscale, AdGuard, Silicon Labs, Askey, Spectrum or any router maker. Use it at your own risk; LuCI remains installed as the fallback.

## License

MIT, see [home-ui/LICENSE](home-ui/LICENSE). Includes the QR code generator by Kazuhiko Arase (MIT).
