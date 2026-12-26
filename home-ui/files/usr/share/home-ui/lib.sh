# Router Home: helpers shared by its shell scripts (. /usr/share/home-ui/lib.sh).
# Only commands that stock OpenWrt has: it ships no timeout, od, stat, diff, pkill or nohup
# (dev/check-commands.sh looks for them before each release).

RUN=${RUN:-/tmp/home-ui}
mkdir -p "$RUN" 2>/dev/null
have() { command -v "$1" >/dev/null 2>&1; }

# t <seconds> <command…>: run with a time limit; 124 when it ran out. Works for functions too.
# (The timer is a program of its own: it must not hold on to the caller's output, or a page waits for it.)
t() {
	local s="$1" p w r; shift
	{ "$@" <&3 3<&- & } 3<&0
	p=$!
	( exec sh -c 'i=0; while [ $i -lt "$2" ]; do sleep 1; kill -0 "$1" 2>/dev/null || exit 0; i=$((i + 1)); done
		c="$(pgrep -P "$1" 2>/dev/null)"; kill "$1" $c 2>/dev/null; sleep 1; kill -9 "$1" $c 2>/dev/null' timer "$p" "$s" ) >/dev/null 2>&1 </dev/null 3<&- &
	w=$!
	wait $p 2>/dev/null; r=$?
	case $r in 143|137) r=124 ;; *) kill $w 2>/dev/null ;; esac
	return $r
}

# rand_hex <bytes>
rand_hex() { hexdump -v -n "$1" -e '/1 "%02x"' /dev/urandom; }

jesc() { printf '%s' "$1" | awk 'BEGIN{ORS=""} {gsub(/\\/,"\\\\"); gsub(/"/,"\\\""); gsub(/\t/,"\\t"); gsub(/\r/,""); gsub(/[\001-\037]/,""); if (NR>1) printf "\\n"; print}'; }

# the home network's device and address (br-lan on most routers, but not on all)
lan_dev() {
	local d; d="$(ifstatus lan 2>/dev/null | jsonfilter -e '@.l3_device' 2>/dev/null)"
	[ -n "$d" ] || d="$(uci -q get network.lan.device)"
	echo "${d:-br-lan}"
}
dev_net() { ip -4 -o addr show dev "$1" 2>/dev/null | awk '{print $4; exit}'; }	# 192.168.1.1/24
lan_ip() { local a; a="$(dev_net "$(lan_dev)")"; [ -n "$a" ] || a="$(uci -q get network.lan.ipaddr | cut -d' ' -f1)"; echo "${a%%/*}"; }

# little memory (128 MB or less) or little free storage: fewer copies and lighter checks
is_small() {
	[ "$(awk '/^MemTotal:/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 999)" -le 130 ] && return 0
	local f; f="$(df -kP /overlay 2>/dev/null | awk 'NR==2{print $2}')"
	[ -n "$f" ] && [ "$f" -lt 6144 ]
}

ip2n() { local a="${1%%/*}" IFS=.; set -- $a; [ $# = 4 ] || { echo 0; return; }; echo $(( ($1 << 24) + ($2 << 16) + ($3 << 8) + $4 )); }
n2ip() { echo "$(( ($1 >> 24) & 255 )).$(( ($1 >> 16) & 255 )).$(( ($1 >> 8) & 255 )).$(( $1 & 255 ))"; }
mask2bits() { case "$1" in *.*) local n b=0; n="$(ip2n "$1")"; while [ $n -gt 0 ]; do b=$((b + (n & 1))); n=$((n >> 1)); done; echo $b ;; *) echo "${1:-24}" ;; esac; }
# cidr_hit <a/bits> <b/bits>: do two address ranges overlap?
cidr_hit() {
	local a b m; a="${1#*/}"; b="${2#*/}"
	case "$1" in */*) ;; *) a=32 ;; esac; case "$2" in */*) ;; *) b=32 ;; esac
	m=$a; [ "$b" -lt "$m" ] && m=$b
	[ "$m" -gt 0 ] || return 0
	[ $(( $(ip2n "$1") >> (32 - m) )) = $(( $(ip2n "$2") >> (32 - m) )) ]
}

is_vpn_proto() { case "$1" in wireguard|amneziawg|openvpn|openconnect|vpnc|openfortivpn|sstp|softether|tailscale|zerotier|unet|gre*|vti*|xfrm) return 0 ;; esac; return 1; }

# every internet connection that is up, best priority first: metric|name|proto|device|gateway|address/bits
uplinks() {
	local i st gw proto m
	for i in $(ubus list 'network.interface.*' 2>/dev/null | sed 's/^network\.interface\.//'); do
		st="$(ifstatus "$i" 2>/dev/null)"
		gw="$(echo "$st" | jsonfilter -e '@.route[@.target="0.0.0.0"].nexthop' 2>/dev/null | head -n1)"
		[ -n "$gw" ] || continue
		proto="$(echo "$st" | jsonfilter -e '@.proto' 2>/dev/null)"
		is_vpn_proto "$proto" && continue
		m="$(echo "$st" | jsonfilter -e '@.route[@.target="0.0.0.0"].metric' 2>/dev/null | head -n1)"
		[ -n "$m" ] || m="$(echo "$st" | jsonfilter -e '@.metric' 2>/dev/null)"
		echo "${m:-0}|$i|$proto|$(echo "$st" | jsonfilter -e '@.l3_device' 2>/dev/null)|$gw|$(echo "$st" | jsonfilter -e '@["ipv4-address"][0].address' -e '@["ipv4-address"][0].mask' 2>/dev/null | tr '\n' '/' | sed 's#/$##')"
	done | sort -n
}

# the interfaces of the internet zone (up or not, without VPNs)
wan_ifaces() {
	local z n
	for z in $(uci -q show firewall | sed -n "s/^firewall\.\([^.]*\)\.name='wan'$/\1/p"); do
		for n in $(uci -q get "firewall.$z.network"); do
			[ -n "$(uci -q get "network.$n")" ] || continue
			is_vpn_proto "$(uci -q get "network.$n.proto")" || echo "$n"
		done
	done
}

# the device a packet to the internet leaves by (nothing: no way out)
out_dev() { ip route get "${1:-1.1.1.1}" 2>/dev/null | sed -n 's/.* dev \([^ ]*\).*/\1/p' | head -n1; }

# dns_ask [server] [port]: does it answer a name nobody can have remembered? DNS_WHY says why not
DNS_WHY=""
dns_ask() {
	local o n
	n="rh$(rand_hex 4).${DNS_ZONE:-example.com}"
	o="$(t 6 nslookup -type=a -timeout=2 -retry=2 ${2:+-port=$2} "$n" $1 2>&1)"
	case "$o" in
	*NXDOMAIN*|*Name:*|*"No answer"*) DNS_WHY=""; return 0 ;;
	*SERVFAIL*) DNS_WHY=servfail ;;
	*REFUSED*) DNS_WHY=refused ;;
	*) DNS_WHY=silent ;;
	esac
	return 1
}

# ---------- who owns what ----------
# dev_owner <device>: "<app>|<id>|<name to show>" of the VPN or app behind a network device; nothing for a plain one
dev_owner() {
	local d="$1" i
	case "$d" in
	tailscale*) echo "tailscale||Tailscale"; return ;;
	zt*) echo "zerotier||ZeroTier"; return ;;
	wt*) echo "netbird||NetBird"; return ;;
	docker*|veth*) echo "docker||Docker"; return ;;
	esac
	for i in $(uci -q show burrow | sed -n "s/^burrow\.\([^.=]*\)=instance$/\1/p"); do
		[ "$(uci -q get "burrow.$i.interface" || echo "pv_$i")" = "$d" ] && { echo "burrow|$i|the VPN “$i”"; return; }
	done
	for i in $(ubus list 'network.interface.*' 2>/dev/null | sed 's/^network\.interface\.//'); do
		[ "$i" = "$d" ] || [ "$(ifstatus "$i" 2>/dev/null | jsonfilter -e '@.l3_device' 2>/dev/null)" = "$d" ] || continue
		is_vpn_proto "$(uci -q get "network.$i.proto")" && { echo "$(uci -q get "network.$i.proto")|$i|the VPN “$i”"; return; }
	done
	case "$d" in
	tun*|tap*|ovpn*) echo "openvpn|$d|OpenVPN ($d)" ;;
	wg*|awg*) echo "wireguard|$d|the VPN “$d”" ;;
	esac
}

# does this WireGuard interface want all traffic?
wg_all() {
	local s
	for s in $(uci -q show network | sed -n "s/^network\.\([^.=]*\)=\(amnezia\)\{0,1\}wireguard_$1$/\1/p; s/^network\.\([^.=]*\)=amneziawg_$1$/\1/p"); do
		[ "$(uci -q get "network.$s.route_allowed_ips")" = 1 ] && [ "$(uci -q get "network.$s.disabled")" != 1 ] || continue
		uci -q get "network.$s.allowed_ips" | tr ' ' '\n' | grep -qE '^(0\.0\.0\.0/[01]|128\.0\.0\.0/1|::/0)$' && return 0
	done
	return 1
}

# the zones home devices may go to, and whether a zone holds only VPNs
fwd_dests() { local s; for s in $(uci -q show firewall | sed -n "s/^firewall\.\([^.=]*\)=forwarding$/\1/p"); do [ "$(uci -q get "firewall.$s.src")" = "${1:-lan}" ] && [ "$(uci -q get "firewall.$s.enabled")" != 0 ] && uci -q get "firewall.$s.dest"; done; }
# Do large things really get through, there and back? A ping that is too big proves little: most lines behind another
# router carry 1492 bytes, and websites adapt to that by themselves.
#   0 = yes, 1 = no: small ones work and large ones hang, 2 = can't tell
big_ok() {
	local w="$RUN/big.$$" x u; mkdir -p "$w"; x="$(awk 'BEGIN {while (n++ < 300) printf "routerhome"}')"
	big_ask() { case "$(t 9 uclient-fetch -T 7 -O /dev/null "$1" 2>&1)" in *'HTTP error'*|*edirected*|*'riting to'*|*ownload\ completed*) return 0 ;; esac; return 1; }
	for u in http://1.1.1.1/ http://downloads.openwrt.org/; do
		( big_ask "$u" && : > "$w/small" ) & ( big_ask "$u?x=$x" && : > "$w/up" ) &
	done
	( big_ask http://downloads.openwrt.org/no-such-page && : > "$w/site" ) &	# that site answers at all: its name is found
	for u in http://downloads.openwrt.org/ https://www.cloudflare.com/; do
		( [ "$(t 9 uclient-fetch -q -T 7 -O - "$u" 2>/dev/null | wc -c)" -ge 4000 ] && : > "$w/down" ) &
	done
	wait
	if [ -f "$w/up" ] && [ -f "$w/down" ]; then set -- 0; elif [ -f "$w/small" ] && { [ ! -f "$w/up" ] || [ -f "$w/site" ]; }; then set -- 1; else set -- 2; fi
	rm -rf "$w"; return "$1"
}
zone_of() { local s n; for s in $(uci -q show firewall | sed -n "s/^firewall\.\([^.=]*\)=zone$/\1/p"); do for n in $(uci -q get "firewall.$s.network"); do [ "$n" = "$1" ] && { echo "$s"; return; }; done; done; }
zone_vpns() {	# the VPNs in the zone with this name, nothing when it holds anything else
	local s n d out=""
	for s in $(uci -q show firewall | sed -n "s/^firewall\.\([^.=]*\)=zone$/\1/p"); do
		[ "$(uci -q get "firewall.$s.name")" = "$1" ] || continue
		for n in $(uci -q get "firewall.$s.network"); do is_vpn_proto "$(uci -q get "network.$n.proto")" || [ -n "$(dev_owner "$n")" ] || return 0; out="$out $n"; done
		for d in $(uci -q get "firewall.$s.device"); do [ -n "$(dev_owner "$d")" ] || return 0; out="$out $d"; done
	done
	echo $out
}
# a kill switch on purpose: home devices may go to a VPN and to no internet line. Prints the VPNs.
killswitch() {
	local d v out=""
	for d in $(fwd_dests lan); do
		v="$(zone_vpns "$d")"
		if [ -n "$v" ]; then out="$out $v"
		elif [ "$d" = wan ]; then return 1; fi
	done
	[ -n "$out" ] && echo $out
}

# port_owner <port> [udp|tcp]: the program that listens there
port_owner() {
	netstat -ln${2:+$(echo "$2" | cut -c1)}p 2>/dev/null | awk -v p=":$1" '$4 ~ p"$" { n = split($NF, a, "/"); if (n > 1) { print a[2]; exit } }' | sed 's/:$//'
}
# ---------- the apps that can clash (usr/share/home-ui/apps.txt) ----------
APPS=${APPS:-/usr/share/home-ui/apps.txt}
INITD=${INITD:-/etc/init.d}
apps() { grep -v '^[#=]' "$APPS" 2>/dev/null | grep '|'; }
# app_by <column> <value>: the line of an app; columns: 1 id, 3 package, 4 service, 5 program
app_by() {
	apps | awk -F'|' -v c="$1" -v v="$2" '{ n = split($c, a, " "); for (i = 1; i <= n; i++) { p = a[i]
		if (p == v || (p ~ /\*$/ && index(v, substr(p, 1, length(p) - 1)) == 1)) { print; exit } } }'
}
app_name() { local l; l="$(app_by 1 "$1")"; l="${l#*|}"; echo "${l%%|*}"; }
# the service of a program: AdGuardHome -> adguardhome
svc_of() { local s; for s in $(app_by 5 "$1" | cut -d'|' -f4) "$1"; do [ -x "$INITD/$s" ] && { echo "$s"; return; }; done; }
svc() { [ -x "$INITD/$1" ] && "$INITD/$1" "$2" >/dev/null 2>&1; }
svc_running() {	# svc_running <service> [program]
	ubus call service list "{\"name\":\"$1\"}" 2>/dev/null | jsonfilter -e "@['$1'].instances[*].running" 2>/dev/null | grep -q true && return 0
	[ -n "$2" ] && pidof $2 >/dev/null 2>&1
}
uc() { [ "$(uci -q get "$1")" = 1 ]; }
# app_on <id>: is this app really doing something? A service can be on while its own switch is off
app_on() {
	local l s i
	case "$1" in
	wireguard|amneziawg) for i in $(uci -q show network | sed -n "s/^network\.\([^.=]*\)\.proto='$1'$/\1/p"); do uc "network.$i.disabled" || [ "$(uci -q get "network.$i.auto")" = 0 ] || return 0; done; return 1 ;;
	burrow) for i in $(uci -q show burrow | sed -n "s/^burrow\.\([^.=]*\)=instance$/\1/p"); do uc "burrow.$i.enabled" && return 0; done; return 1 ;;
	qmi|mbim|ncm) for i in $(uci -q show network | sed -n "s/^network\.\([^.=]*\)\.proto='$1'$/\1/p"); do uc "network.$i.disabled" || return 0; done; return 1 ;;
	rhsched) uc home-ui.wifisched.enabled; return ;;
	rhforce) uci -q show firewall | grep -q "home_ui_force_dns='1'"; return ;;
	familydns) [ -x /usr/sbin/family-dns-update ] || [ -x /usr/bin/family-dns-update ]; return ;;
	esac
	l="$(app_by 1 "$1")"
	i=1; for s in $(echo "$l" | cut -d'|' -f4); do [ -x "$INITD/$s" ] && { "$INITD/$s" enabled 2>/dev/null || svc_running "$s" "$(echo "$l" | cut -d'|' -f5)"; } && i=0; done; [ $i = 0 ] || return 1
	case "$1" in
	sqm) uci -q show sqm | grep -q "\.enabled='1'" ;;
	banip) uc banip.global.ban_enabled ;; adblock) uc adblock.global.adb_enabled ;; adblockfast) uc adblock-fast.config.enabled ;;
	pbr) uc pbr.config.enabled ;; travelmate) uc travelmate.global.trm_enabled ;; chrony|openssh|nginx) : ;;
	mwan3) uci -q show mwan3 | grep -q "\.enabled='1'" ;;
	sysntpd) [ "$(uci -q get system.ntp.enabled)" != 0 ] ;;
	esac
}
# job_on <job> <id>: on, and doing this job
job_on() {
	app_on "$2" || return 1
	case "$1:$2" in
	tunnel:wireguard|tunnel:amneziawg) local i; for i in $(uci -q show network | sed -n "s/^network\.\([^.=]*\)\.proto='$2'$/\1/p"); do ! uc "network.$i.disabled" && [ "$(uci -q get "network.$i.auto")" != 0 ] && wg_all "$i" && return 0; done; return 1 ;;
	tunnel:tailscale) t 5 tailscale debug prefs 2>/dev/null | grep -qE '"ExitNode(ID|IP)": *"[^"]' ;;
	tunnel:singbox|tunnel:xray|tunnel:v2raya|tunnel:hev) return 0 ;;
	tunnel:burrow) local i; for i in $(uci -q show burrow | sed -n "s/^burrow\.\([^.=]*\)=instance$/\1/p"); do uc "burrow.$i.enabled" && uc "burrow.$i.auto_routing" && return 0; done; return 1 ;;
	tunnel:*) local d; for d in $(ip route show 2>/dev/null | sed -n 's/^\(default\|0\.0\.0\.0\/1\) .*dev \([^ ]*\).*/\2/p'); do case "$(dev_owner "$d")" in "$2|"*) return 0 ;; esac; done; return 1 ;;
	forcedns:doh) [ "$(uci -q get https-dns-proxy.config.force_dns)" != 0 ] ;;
	forcedns:adblock) uc adblock.global.adb_nftforce ;;
	forcedns:adblockfast) [ "$(uci -q get adblock-fast.config.force_dns)" != 0 ] ;;
	dhcp:dnsmasq) [ "$(uci -q get dhcp.odhcpd.maindhcp)" != 1 ] && [ "$(uci -q get dhcp.lan.ignore)" != 1 ] ;;
	dhcp:odhcpd) uc dhcp.odhcpd.maindhcp ;;
	esac
}
# the kill switch of a VPN set up in Router Home: open the way past it again (the page's Net.killSwitch closes it)
ks_open() {	# <interface>: 0 when there was one
	local s z cf="${CFG_DIR:-/etc/config}/firewall" all
	all="$(uci -q show firewall)"; echo "$all" | grep -q "\.home_ui_ks='$1'" || return 1
	cp "$cf" "$RUN/ks.$1.fw"; UNDO="$UNDO cat $RUN/ks.$1.fw > $cf; svc firewall reload;"
	z="$(echo "$all" | sed -n "s/^firewall\.\([^.=]*\)\.name='wan'$/\1/p" | head -n1)"
	for s in $(echo "$all" | sed -n "s/^firewall\.\([^=]*\)\.home_ui_ks_off='$1'$/\1/p"); do uci -q delete "firewall.$s.enabled"; uci -q delete "firewall.$s.home_ui_ks_off"; done
	[ -n "$z" ] && { uci -q del_list "firewall.$z.network=$1"; uci add_list "firewall.$z.network=$1"; }
	while s="$(uci -q show firewall | sed -n "s/^firewall\.\([^=]*\)\.home_ui_ks='$1'$/\1/p" | tail -n1)"; [ -n "$s" ]; do uci delete "firewall.$s" || break; done
	uci commit firewall; svc firewall reload
}
# turn one app off (UNDO knows how to turn it on again)
turn_off() {
	local id="$1" s i y=""
	case "$id" in
	wireguard|amneziawg) for i in $(uci -q show network | sed -n "s/^network\.\([^.=]*\)\.proto='$id'$/\1/p"); do wg_all "$i" && [ "$(uci -q get "network.$i.auto")" != 0 ] || continue
			ks_open "$i"
			uci set "network.$i.auto=0"; uci commit network; ifdown "$i" >/dev/null 2>&1; UNDO="$UNDO ifup $i;"; y=1; done ;;
	burrow) for i in $(uci -q show burrow | sed -n "s/^burrow\.\([^.=]*\)=instance$/\1/p"); do uc "burrow.$i.enabled" || continue
			ubus -t 60 call burrow disconnect "{\"instance\":\"$i\"}" >/dev/null 2>&1 || { uci set "burrow.$i.enabled=0"; uci commit burrow; }; UNDO="$UNDO ubus -t 60 call burrow connect '{\"instance\":\"$i\"}';"; y=1; done ;;
	tailscale) i="$(t 5 tailscale debug prefs 2>/dev/null | jsonfilter -e '@.ExitNodeID' -e '@.ExitNodeIP' 2>/dev/null | grep . | head -n1)"
		[ -n "$i" ] && t 10 tailscale set --exit-node= >/dev/null 2>&1 && { UNDO="$UNDO t 10 tailscale set --exit-node=$i;"; y=1; } ;;
	rhsched) uci set home-ui.wifisched.enabled=0; uci commit home-ui; "${JOBS:-/usr/libexec/home-ui}/plus" apply >/dev/null 2>&1; y=1 ;;
	rhforce) for s in $(uci -q show firewall | sed -n "s/^firewall\.\([^.=]*\)\.home_ui_force_dns='1'$/\1/p"); do uci -q delete "firewall.$s"; done; uci commit firewall; y=1 ;;
	*) for s in $(app_by 1 "$id" | cut -d'|' -f4); do
			[ -x "$INITD/$s" ] || continue
			"$INITD/$s" enabled 2>/dev/null && UNDO="$UNDO svc $s enable;"; UNDO="$UNDO svc $s start;"; svc "$s" stop; svc "$s" disable; y=1
		done ;;
	esac
	[ -n "$y" ]
}
# optional apps that can stand between home devices and the internet, and are on now: id|name|service
# (Tailscale isn't one of them: it may be the way you reach the router. Only its exit node is turned off.)
net_apps() {
	local id name pk ini prog jobs ports opt s
	apps | while IFS='|' read -r id name pk ini prog jobs ports opt; do
		[ "$opt" = off ] && [ "$id" != tailscale ] || continue
		case " $jobs " in *" dns "*|*" dnsup "*|*" forcedns "*|*" ads "*|*" tunnel "*|*" line "*|*" filter "*|*" portal "*|*" watchdog "*|*" shaper "*|*" dhcp "*) ;; *) continue ;; esac
		for s in $ini; do
			[ -x "$INITD/$s" ] || continue
			"$INITD/$s" enabled 2>/dev/null || svc_running "$s" "$prog" || continue
			echo "$id|$name|$s"
		done
	done
}

# ---- packages: judged by what is there, not by the exit code. apk also reports an error when only a script inside a
# package complained, or when some other package on the router has an old problem.
pkg_has() {	# is this package installed?
	if have apk; then apk info -e "$1" >/dev/null 2>&1; else opkg status "$1" 2>/dev/null | grep -q '^Status:.* installed$'; fi
}
# The router's own programs can't look up names (its DNS app is off, or resolv.conf names a dead server)? Downloads then
# use the provider's and public servers for the moment. dns_own puts it back.
dns_own() { [ -n "$RSAVE" ] || return 0; rm -f "$RESOLV"; [ -e "$RSAVE" ] && cp -P "$RSAVE" "$RESOLV"; rm -f "$RSAVE"; RSAVE=""; }
# asks like every program does (servers in resolv.conf, IPv4 and IPv6); nslookup is more forgiving
names_ok() { case "$(t 12 ping -c 1 -W 1 downloads.openwrt.org 2>&1)" in *PING*) return 0 ;; esac; return 1; }
dns_borrow() {
	names_ok && return 1
	RESOLV="${RESOLV:-/tmp/resolv.conf}"; mkdir -p "$RUN"; RSAVE="$RUN/resolv.saved"; rm -f "$RSAVE"; cp -P "$RESOLV" "$RSAVE" 2>/dev/null
	trap 'dns_own; exit 1' INT TERM; trap dns_own EXIT
	{ grep -h '^nameserver' "${RESAUTO:-/tmp/resolv.conf.d/resolv.conf.auto}" 2>/dev/null | grep -vE ' (127\.|::1)' | head -n 1; printf 'nameserver 1.1.1.1\nnameserver 9.9.9.9\n'; } > "$RUN/resolv.n"
	rm -f "$RESOLV"; mv "$RUN/resolv.n" "$RESOLV"
	names_ok && return 0
	dns_own; return 1
}
# The parts that came with the firmware and only fit together: updating one of them alone can stop the router from starting.
fw_core() {	# names on stdin, the core ones on stdout
	local l="$RUN/fw.names"
	if [ ! -s "$l" ]; then mkdir -p "$RUN"
		{ sed -n 's/^P://p' "${ROMFS:-/rom}/lib/apk/db/installed"; sed -n 's/^Package: //p' "${ROMFS:-/rom}/usr/lib/opkg/status"; } > "$l" 2>/dev/null; fi
	awk -v l="$l" 'BEGIN {while ((getline x < l) > 0) {rom[x] = 1; n++}}
		{c = 0}
		/^(base-files|busybox|kernel|libc|libgcc.*|musl|procd.*|ubus|ubusd|ubox|ubi-utils|rpcd.*|uhttpd.*|netifd|uci|libuci.*|libubox.*|libubus.*|libuclient.*|libustream.*|uclient-fetch|apk.*|opkg|firewall4|fstools|fwtool|jshn|jsonfilter|logd|mtd|dnsmasq.*|odhcp.*|nftables.*|dropbear|wpad.*|hostapd.*|wpa-supplicant.*|wireless-regdb|iw|iwinfo|libiwinfo.*|ucode.*|libucode.*|urandom-seed|urngd|getrandom|openwrt-keyring|ca-bundle|luci-base|luci-mod-.*|usign|uboot-.*|block-mount|zram-swap)$/ {c = 1}
		/^kmod-|-firmware/ {c = !n || ($0 in rom)}
		/^lib/ {if ($0 in rom) c = 1}
		c'
}
# A part of the firmware that was updated on its own: which of its files differ from the firmware's? (settings don't count)
rom_diff() {	# <package>: the changed files
	local r="${ROMFS:-/rom}" f c l; l="$r/lib/apk/packages/$1.list"; [ -f "$l" ] || l="$r/usr/lib/opkg/info/$1.list"
	[ -f "$l" ] || return
	c="$(cat "$r/lib/apk/packages/$1.conffiles" "$r/usr/lib/opkg/info/$1.conffiles" 2>/dev/null) "
	while read -r f; do
		case "$f" in ''|/etc/config/*|/etc/uci-defaults/*|/lib/apk/*|/usr/lib/opkg/*) continue ;; esac
		echo "$c" | grep -qxF "$f" && continue
		[ -f "$r$f" ] && ! cmp -s "$r$f" "${ROOTFS:-}$f" && echo "$f"
	done < "$l"
}
rom_back() {	# <package>: put the firmware's own files back; the newer ones stay in $RUN/newer until the next restart
	local r="${ROMFS:-/rom}" f n=1
	for f in $(rom_diff "$1"); do mkdir -p "$RUN/newer${f%/*}"; cp -p "${ROOTFS:-}$f" "$RUN/newer$f" 2>/dev/null
		cp -p "$r$f" "${ROOTFS:-}$f.rh-new" && mv "${ROOTFS:-}$f.rh-new" "${ROOTFS:-}$f" && n=0; done
	return $n
}
# why dnsmasq doesn't start, from the log: its last word is always "FAILED to start up", the reason comes before that
dnsmasq_why() { logread 2>/dev/null | grep 'dnsmasq\[' | grep -v 'FAILED to start' | grep -iE '\.crit|error|failed|bad |illegal|cannot|can.t|duplicate' | tail -n 1 | sed 's/.*dnsmasq\[[0-9]*\]: //' | cut -c1-160; }
pkg_kmod() { sed -n 's/^ *\(kmod-[A-Za-z0-9_.+-]*\) (no such package).*/\1/p; s/.*breaks:.*\[\(kernel\)[=~].*/kernel/p; s/.*cannot find dependency \(kmod-[A-Za-z0-9_-]*\).*/\1/p; s/.*kernel .*is not compatible.*/kernel/p' "$1" | sort -u; }
pkg_net() { grep -qiE 'unexpected end of file|temporary error|wget: exited with error|failed to send request|dns lookup|network unreachable|network error|timed out|unable to connect|wget returned|failed to download|connection (refused|reset|aborted)|bad archive|v2 package integrity|checksum' "$1"; }
pkg_why() {	# <log file>: the real reason in plain words
	local l k; l="$(grep -iE 'error|not found|unsatisfiable|no space|cannot|collected errors|unable|unexpected|no such package' "$1" 2>/dev/null | grep -viE '^[0-9]+ errors?;')"; k="$(pkg_kmod "$1" 2>/dev/null | tr '\n' ' ' | sed 's/ $//; s/ /, /g')"
	if [ -n "$k" ]; then
		[ "$k" = kernel ] && k="another version of the kernel" || k="$k, a part of the kernel"
		echo "It needs $k. That must match your firmware exactly, and the package servers have none that does. Update OpenWrt first. If you build the firmware yourself, add it to your build."; return
	fi
	case "$(echo "$l" | tr 'A-Z' 'a-z')" in
	*'no space'*|*'only have'*) echo "There is not enough free space on the router." ;;
	*'unable to lock'*|*'could not lock'*) echo "Another install is still running. Try again in a minute." ;;
	*'no such package'*|*'unknown package'*) echo "The package servers don't have $(sed -n 's/^ *\([A-Za-z0-9_.+-]*\) (no such package).*/\1/p; s/.*Unknown package .\([A-Za-z0-9_.+-]*\).*/\1/p' "$1" | head -n 3 | tr '\n' ' ' | sed 's/ $//; s/ /, /g; s/^$/it/') for this router." ;;
	*'unable to select'*|*'unsatisfiable'*|*'conflicts'*) echo "It doesn't fit with what is installed: $(grep -iE 'conflicts|breaks|satisf' "$1" | tail -n 1 | sed 's/^[ *]*//' | cut -c1-140)" ;;
	*) if pkg_net "$1"; then echo "The download from the package server failed or broke off. Try again in a few minutes. If it keeps happening, run the Connection check."
		elif [ -z "$l" ]; then echo "The router gave no reason."
		else echo "$l" | tail -n 1 | sed 's/^ERROR: *//; s/^[ *]*//' | cut -c1-160; fi ;;
	esac
}
