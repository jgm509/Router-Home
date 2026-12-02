# Router Home (home-ui)

A simple, phone-friendly web interface for OpenWrt, served at **http://192.168.1.1/home**.
LuCI stays installed for advanced settings (System → Advanced settings, or the "Simple mode" entry in LuCI's top bar, next to Log out, to come back).

One package for any OpenWrt router (23.05 or newer, with apk or opkg). Pages for hardware a router doesn't have (modem, eSIM, fan, status light) hide themselves. Tested on the Askey CBE1V1K and SBE1V1K (IPQ9574) and the Spectrum SAX1V1K (IPQ8074).

## What it does

Since 3.0 the layout follows the card style of the YALA app: a bottom bar with **Interfaces · Clients · Dashboard · Wireless · More**, a dashboard with live traffic, system vitals, clients and radios, and **themes** (Automatic, Light, Dark, Black, Midnight) with seven accent colors (More → Appearance; saved per phone or computer).

- **More**: system monitoring (CPU, memory, load, every temperature sensor), storage (overlay and mounts), realtime charts (CPU, memory, traffic of any port; 1–5 s, 30 s–5 min), network tools (ping, traceroute, DNS lookup, neighbours/ARP and routes), services (start, stop, restart, start at boot) and scheduled tasks (cron, with plain-language schedules), packages (installed, find and install, updates; works with apk and opkg; core packages can't be removed), lights (every LED: on, off, trigger, brightness; night mode now or every night), and Thread, Bluetooth LE and Zigbee on the Askey SBE1V1K / EBE1V1K / CBE1V1K (EFR32MG21 radio). It needs the radio UART in the device tree. Router Home tests the radio to find its firmware and uses the matching programs: the **stock** firmware (Thread + Bluetooth LE; `cpcd` 4.2, `otbr-cpc`, `cpc-hci-bridge`, or a private kit made from your own stock firmware, never shipped), a **multiprotocol** build from Simplicity SDK 2025.6 or newer (Thread + Bluetooth LE + Zigbee; `cpcd` 4.9+, otbr-agent with the CPC bus from the same SDK, `cpc-hci-bridge`, `zigbeed`, which serves EZSP on the LAN at port 9999 for Zigbee2MQTT or ZHA), or **OpenThread RCP** (Thread only; the `openthread-br` package). Thread border router: new network, join, share dataset, scan; Bluetooth LE: scan and advertising. A Thread interface set up by hand in the network settings can be moved to Router Home, which keeps the network across restarts.
- **Home**: connection status (same colors as the front light), live download/upload, devices online, carrier signal, and the devices using the most internet right now.
- **Devices**: rename, fixed address, pause internet now, bedtime schedule, live speed per device (WiFi devices every 2 seconds from the WiFi driver; devices on a cable need nlbwmon), a map view grouped by WiFi band and cable, and **Wake up** (Wake-on-LAN; installs `etherwake` the first time).
- **WiFi**: network name/password/security, which bands, share with a QR code, add a network; per radio: channel, width, power, country, recommended settings.
- **Internet**: every connection with status, reconnect/stop/start, edit (DHCP, fixed, PPPoE, modem APN/roaming), priority (main/backup), add a connection (port, PPPoE, fixed, modem, or **join a WiFi network** as uplink with a scan), delete.
- **Data usage**: per connection (since start, or monthly with vnstat, plus the last 24 hours hour by hour) and per device per period (needs nlbwmon).
- **Mobile & eSIM** (routers with a 4G/5G modem; ModemManager, or a modem add-on): carrier, 5G/LTE signal, APN, eSIM profiles (list, switch, rename, delete, download with an activation code).
- **DNS**: provider, Cloudflare, Cloudflare for families, Google, Quad9, AdGuard or custom.
- **VPN**: import a WireGuard .conf, create a WireGuard server and add devices with a QR code; Tailscale connect/sign-in, share home network, exit node, firewall setup.
- **VPN services** (when [burrow](https://github.com/Aladex/burrow) is installed: `burrow` plus `burrow-proton`, `burrow-nord`, `burrow-mullvad` and/or `burrow-wireguard`): Proton VPN (sign-in with 2FA; the password is checked in the browser), NordVPN (access token), Mullvad (account number) and any WireGuard `.conf`; several accounts and several tunnels side by side; per tunnel connect/disconnect, country or city, change server, every home device through it, kill switch, the service's DNS (Mullvad's blocking resolvers too), Secure Core/Tor/Double VPN/Multihop, automatic server changes and reconnect, plan and devices, VPN address check.
- **Networks** (Internet → Networks): separate Guest, Smart home or custom networks, each with its own WiFi, addresses, DHCP and firewall zone. Choose whether it gets internet, the router's settings (this page, LuCI, SSH), whether home devices can reach it and whether it can reach them. Move LAN ports to it, or carry it on a tagged VLAN. Deleting puts the ports back.
- **Firewall** (Internet → Firewall): port forwarding with a device picker (also from a device's page; can give the device a fixed address), traffic rules (open a port on the router, block a device, custom), zones (networks, router access, NAT, MSS clamping, which zones can reach which), UPnP (install, on/off, secure mode, open ports list). Every change is applied with automatic rollback.
- **Security check** (Internet → Security check): admin password, router reachable from the internet, open SSH/web ports, DMZ, port forwards, WiFi without a password or with old security, WPS, guest networks with router access, UPnP, SSH on every network, with one-tap fixes.
- **Connection check** (Internet → Connection check, or “Find the problem” on Home when offline): checks the uplink (WAN cable, PPPoE sign-in, WiFi uplink password/signal, mobile), same address range as upstream, the upstream router, the internet, name lookups (dnsmasq, AdGuard Home, DNS servers that don't answer, DHCP option 6), the router's own downloads, clock, firewall zone/NAT/forwarding and VPNs, with one-tap fixes.
- **Last working settings**: while the internet works, Router Home keeps a copy of the settings (the last 3) whenever they change, from Router Home, LuCI or the command line. Go back to one with a tap, see what changed since, and (on by default) go back automatically when the internet stays down 10 minutes after a settings change. Undo is always possible. Settings: `/etc/config/home-ui-guard`, copies in `/etc/home-ui/good`.
- **Reset settings, keep WiFi** (System → Maintenance): puts the network, DHCP/DNS and firewall back to OpenWrt's defaults (router at 192.168.1.1) and switches off DNS/VPN apps, but keeps WiFi names and passwords, the admin password, apps, Router Home, device names and (optionally) the internet connection. Undo from Connection check.
- **AdGuard Home** (Internet → AdGuard Home, when installed; needs `curl`): blocking on/off and pause, statistics, query log (tap a site to always block or allow it), your own block/allow list and all custom rules, blocklists (presets like AdGuard DNS filter, HaGeZi, OISD, or any URL; on/off, update), blocked services with an allowed-hours schedule, per-device rules (own services and schedule, safe search, blocking off), upstream DNS with presets, test and local names, DNS rewrites, safe browsing / parental control / safe search, and “Every device uses AdGuard Home” (redirects DNS and blocks DoT). Router Home signs in to AdGuard Home's API with your AdGuard Home user and keeps it in `/etc/home-ui/agh.auth` (root only).
- **Modem tools** (Internet → Mobile, with ModemManager): signal details per band, carrier aggregation and cells (with `qmi-utils`), band locking for 4G and 5G with one-tap “Use all bands”, SMS (read, send, delete), the clock from the mobile network (also automatic when the clock is more than 5 minutes off), and location (GPS) for modems whose GPS needs the vendor tool: install your own `stockgnss.tar.gz` (made from your router's stock firmware; never shipped with Router Home), kept through firmware updates.
- **Help**: a “?” next to complicated settings explains them in plain words with a recommendation.
- **Fan**: found automatically with a `pwm-fan` or `gpio-fan` driver: automatic or manual speed, live temperatures, full speed above 85 °C in manual mode. Fans on a plain GPIO pin (described by an add-on, needs `gpiod-tools`) get software PWM with RPM readout.
- **Status light**: shows whether the internet works on the router's status LED, found automatically from the device tree (`led-running` / `led-failsafe`) or LED names; off until turned on.
- **Add-ons** (System → Add-ons): small folders that add a router's light, fan or modem when Router Home can't find it alone. Add-ons made for a router model are set up automatically on it. See [ADDONS.md](ADDONS.md).
- **System**: name, time zone, admin password, front light, firmware update, backup/restore, log, restart, factory reset.
- **Full backup** (System → Back up → Back up everything): the normal OpenWrt settings backup plus the apps you installed, Router Home itself, sign-ins (VPN services, Tailscale) and files you added by hand. Apps still in the OpenWrt feeds are listed and reinstalled (latest version) after a restore; apps that aren't in the feeds are saved in the file and put back only if they are newer than what the new firmware has. Restoring works from Router Home or from LuCI: a one-shot boot hook (`/etc/uci-defaults/95-home-ui-restore`) finishes the job once the router is online, then restarts once. If it is still waiting (no internet yet, or a package source failed), it keeps trying at every start, and the banner in Router Home has a **Continue** button to run it right away. A firmware update from Router Home with "Keep apps" does the same automatically. Log: `/etc/home-ui/restore/log`.

## Install

On the router, over SSH (`ssh root@192.168.1.1`):

```
wget -O- https://raw.githubusercontent.com/jgm509/router-home/main/home-ui/install.sh | sh
```

It installs what Router Home needs (with apk or opkg), downloads the latest release and installs it. Run it again to update; your settings are kept. Then open `http://192.168.1.1/home` and sign in with the router's root password.

Without internet on the router: download `home-ui.tar.gz` and `install.sh` from the [latest release](https://github.com/jgm509/router-home/releases/latest), copy both to the router's `/tmp` (`scp -O`), then run `sh /tmp/install.sh /tmp/home-ui.tar.gz`.

## Add it to your build

1. Copy the `home-ui` folder into your OpenWrt tree as `package/home-ui`.
2. Add one line to your build configuration:
   ```
   CONFIG_PACKAGE_home-ui=y
   ```
   (or `make menuconfig` → Administration → home-ui).
3. Optional extras the pages use if present:
   ```
   CONFIG_PACKAGE_wireguard-tools=y
   CONFIG_PACKAGE_kmod-wireguard=y
   CONFIG_PACKAGE_luci-proto-wireguard=y
   CONFIG_PACKAGE_tailscale=y
   CONFIG_PACKAGE_luci-mod-dashboard=y
   ```
4. `make defconfig && make -j$(nproc)`

## Install as an app (PWA)

System → More → **Install as an app**. Browsers only make a full app (own window, opens while the router restarts) from a secure address. On plain http://192.168.1.1, enable the browser setting "Insecure origins treated as secure" (chrome://flags or brave://flags) for that address first; otherwise you get a home-screen shortcut that opens in a tab.

## Updating

Router Home checks GitHub once a day for a newer release and says so on the dashboard; System → Software → **Update Router Home** then installs it in one tap. The check only asks GitHub for the latest version number and can be turned off in that same screen. You can also run the installer again, or pick a `home-ui.tar.gz` file there (`.tgz` and `.tar` work too). Settings are kept; you sign in again afterwards.

Releases are signed. Since 3.2.2 an online update (from the app or the installer) is installed only if `home-ui.tar.gz` matches the checksum GitHub lists for it and carries a `home-ui.tar.gz.sig` made with the Router Home release key. The router checks it with `usign` against the public key it already has (`/usr/share/home-ui/release.pub`), never one from the download, so even someone who took over the GitHub account couldn't push an update. A file you pick yourself isn't checked: only install files you trust.

### Making a release

```sh
tools/make-key.sh            # once, ever: makes ~/router-home-keys/release.sec (keep it private and backed up)
tools/make-release.sh 3.2.2  # sets the version, packs the add-ons, signs; files land in release/
```

Attach the three files in `release/` (`home-ui.tar.gz`, `home-ui.tar.gz.sig`, `install.sh`) to a GitHub release tagged `v3.2.2`. The tools use the `usign` an OpenWrt build tree already has (`staging_dir/host/bin/usign`), or `USIGN=/path/to/usign`.

## Files

| Path | What it is |
|---|---|
| `www/home/index.html`, `app.css` | Page shell and styles (light and dark) |
| `www/home/core.js` | Login, ubus calls, safe UCI apply with rollback, UI kit, navigation, PWA install |
| `www/home/data.js` | Shared loaders: WiFi radios, connections, connected devices |
| `www/home/home.js` | Home page: status light, live speed, at a glance |
| `www/home/devices.js` | Devices: rename, fixed address, pause, bedtime schedule |
| `www/home/wifi.js` | WiFi networks, radios, QR sharing |
| `www/home/network.js` | Internet connections, Mobile & eSIM, DNS, VPN (WireGuard, Tailscale) |
| `www/home/burrow.js` | VPN services section (uses the `burrow` rpcd object from burrow; Proton sign-in uses the SRP code burrow-proton installs) |
| `www/home/system.js` | System: name, time zone, password, light, fan, updates, backup, log |
| `www/home/qr.js` | QR code generator (Kazuhiko Arase, MIT) |
| `www/home/sw.js`, `manifest.webmanifest`, `icons/` | Installable app (PWA) |
| `usr/libexec/rpcd/home-ui` | Backend for things UCI can't do: online check, LEDs, modem, eSIM, Tailscale, WireGuard keys, fan, WiFi info, self-update |
| `usr/libexec/home-ui/esim-job` | Runs lpac in the background (ModemManager paused meanwhile) |
| `usr/libexec/home-ui/self-update` | Installs a new home-ui.tar.gz from the app |
| `usr/libexec/home-ui/speedtest` | Speed test (More → Speed test): ping, download and upload, run in the background with `curl` |
| `usr/libexec/home-ui/sysx` | System pages: monitoring, storage, network tools, services, cron, packages, lights |
| `usr/sbin/home-ui-fan`, `usr/sbin/home-ui-fan-gpio`, `etc/init.d/home-ui-fan`, `etc/config/fan` | Fan control service (driver fans, GPIO fans) |
| `usr/sbin/home-ui-light`, `etc/init.d/home-ui-light`, `etc/config/home-ui-light`, `usr/share/home-ui/light.sh` | Status light for any router |
| `usr/share/home-ui/addons.sh`, `usr/libexec/home-ui/addon`, `usr/share/home-ui/addons/`, `usr/share/home-ui/catalog/` | Add-ons: helpers, installer, installed add-ons, add-ons shipped with Router Home |
| `addons/` (source only) | Add-on sources; `pack.sh` packs them into the catalog when the package or a release is built |
| `usr/share/rpcd/acl.d/home-ui.json` | Permissions |
| `usr/share/luci/menu.d/home-ui.json`, `www/luci-static/resources/view/home-ui/open.js` | "Simple mode" link in LuCI |
| `etc/config/home-ui` | Small settings file (WireGuard server public address) |
| `usr/share/home-ui/version` | Installed version |

Every change goes through UCI with rpcd's safe apply: if the router can't confirm the change within 30 seconds (for example you lost the connection), it puts the old settings back by itself.

## Developing on a computer

`dev/` (in the source bundle) has a simulated router so you can work on the pages without touching a real one:

```
node dev/mock-router.js home-ui/files/www 8088 askey,cbe1v1k   # any board name
# open http://localhost:8088/home/  (password: test)
```

`dev/test-*.js` are Playwright scripts that click through the pages and check for errors.
