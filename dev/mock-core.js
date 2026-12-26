// The pretend router behind Router Home's tests and its online demo: answers the ubus calls the
// pages make, from data kept in memory. Runs in Node (dev/mock-router.js) and in a browser (the
// GitHub Pages demo, dev/demo/demo.js). Nothing here touches a real router.
(function (root) {
'use strict';
const ENV = (typeof process !== 'undefined' && process.env) || {};
const BOARD = root.MOCK_BOARD || 'askey,cbe1v1k';
const SID = 'a'.repeat(32);
let cfgn = 100;

const PV = { session: ENV.PV_SESSION || 'no_session', enabled: false, applying: 0, gw: 'CH#12', cc: 'ch', city: 'ch-zurich' };
const TS = { routes: ['192.168.1.0/24', '192.168.5.0/24'] };   // tailscale advertised routes (home + one extra, for testing)
const uci = {
	protonvpn: { main: { '.type': 'instance', enabled: '1', interface: 'protonvpn', hop_mode: 'standard', killswitch: '0', vpn_dns: 'off', rotation_enabled: '0', rotation_mode: 'interval', rotation_interval: '360' } },
	network: {
		loopback: { '.type': 'interface', proto: 'static', device: 'lo', ipaddr: '127.0.0.1' },
		brlan: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2', 'lan3', 'lan4'] },
		lan: { '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: '192.168.1.1', netmask: '255.255.255.0', ip6assign: '60' },
		wan: { '.type': 'interface', proto: 'dhcp', device: 'eth0', metric: '10' },
		wan6: { '.type': 'interface', proto: 'dhcpv6', device: 'eth0' },
		wwan: { '.type': 'interface', proto: 'modemmanager', device: '/sys/devices/platform/soc@0/28000000.pcie/pci0000:00/0000:00:00.0/0000:01:00.0', apn: 'internet', iptype: 'ipv4v6', metric: '20', allow_roaming: '1' },
		protonvpn: { '.type': 'interface', proto: 'wireguard', private_key: 'kEYkEYkEYkEYkEYkEYkEYkEYkEYkEYkEYkEYkEYkEYk=', protonvpn_country_code: 'ca' },
		vpn: { '.type': 'interface', proto: 'wireguard', private_key: 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=', addresses: ['10.64.12.7/32'], dns: ['10.64.0.1'] },
		cfg900: { '.type': 'wireguard_vpn', description: 'server', public_key: 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=', endpoint_host: 'ca-tor-wg-001.example.net', endpoint_port: '51820', allowed_ips: ['0.0.0.0/0', '::/0'], route_allowed_ips: '1', persistent_keepalive: '25' }
	},
	wireless: {
		radio0: { '.type': 'wifi-device', type: 'mac80211', path: 'pci1', band: '6g', channel: '37', htmode: 'EHT160', country: 'CA' },
		radio1: { '.type': 'wifi-device', type: 'mac80211', path: 'pci2', band: '5g', channel: '36', htmode: 'EHT80', country: 'CA' },
		radio2: { '.type': 'wifi-device', type: 'mac80211', path: 'pci3', band: '2g', channel: 'auto', htmode: 'EHT20', country: 'CA' },
		default_radio0: { '.type': 'wifi-iface', device: 'radio0', network: 'lan', mode: 'ap', ssid: 'HomeWiFi', encryption: 'sae', key: 'example-pass-1', ieee80211w: '2' },
		default_radio1: { '.type': 'wifi-iface', device: 'radio1', network: 'lan', mode: 'ap', ssid: 'HomeWiFi', encryption: 'sae-mixed', key: 'example-pass-1', wps_pushbutton: '1' },
		default_radio2: { '.type': 'wifi-iface', device: 'radio2', network: 'lan', mode: 'ap', ssid: 'HomeWiFi', encryption: 'sae-mixed', key: 'shortpass' }
	},
	dhcp: {
		cfg01: { '.type': 'dnsmasq', domain: 'lan', local: '/lan/', noresolv: '0' },
		lan: { '.type': 'dhcp', interface: 'lan', start: '100', limit: '150' },
		cfg02: { '.type': 'host', name: 'printer', mac: 'AA:BB:CC:00:00:05', ip: '192.168.1.50', dns: '1' }
	},
	firewall: {
		cfg10: { '.type': 'defaults', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' },
		cfg11: { '.type': 'zone', name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' },
		cfg12: { '.type': 'zone', name: 'wan', network: ['wan', 'wan6', 'wwan', 'vpn'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1' },
		cfg13: { '.type': 'rule', name: 'Pause internet: kids-tablet', src: 'lan', dest: '*', src_mac: ['de:ad:be:ef:00:07'], proto: 'all', target: 'REJECT' },
		cfg14: { '.type': 'forwarding', src: 'lan', dest: 'wan' },
		cfg15: { '.type': 'rule', name: 'Allow-DHCP-Renew', src: 'wan', proto: 'udp', dest_port: '68', target: 'ACCEPT', family: 'ipv4' },
		cfg16: { '.type': 'rule', name: 'Allow-Ping', src: 'wan', proto: 'icmp', icmp_type: 'echo-request', family: 'ipv4', target: 'ACCEPT' },
		cfg17: { '.type': 'rule', name: 'Allow-IGMP', src: 'wan', proto: 'igmp', family: 'ipv4', target: 'ACCEPT' },
		cfg18: { '.type': 'redirect', name: 'Game server', src: 'wan', src_dport: '25565', dest: 'lan', dest_ip: '192.168.1.146', dest_port: '25565', proto: ['tcp'], target: 'DNAT' },
		cfg19: { '.type': 'rule', name: 'Pause person: Emma', src: 'lan', dest: '*', src_mac: ['a4:c3:f0:11:22:33'], proto: 'all', target: 'REJECT' }
	},
	sqm: { cfg50: { '.type': 'queue', enabled: '1', interface: 'wan', download: '475000', upload: '50000', qdisc: 'cake', script: 'layer_cake.qos', linklayer: 'ethernet', overhead: '44', squash_dscp: '0', squash_ingress: '0' } },
	ddns: { cfg60: { '.type': 'service', service_name: 'duckdns.org', lookup_host: 'home.duckdns.org', domain: 'home.duckdns.org', username: 'gael', password: 'secret', enabled: '1', interface: 'wan', check_interval: '10' } },
	system: { cfg20: { '.type': 'system', hostname: BOARD.includes('cbe') ? 'CBE1V1K' : 'SBE1V1K', zonename: 'Asia/Hong Kong', timezone: 'HKT-8' } },
	'cbe-led': { main: { '.type': 'led', enabled: '1', brightness: '96', interval: '15' } },
	'sbe-led': { main: { '.type': 'led', enabled: '1', interval: '15' } },
	'home-ui': { cfg40: { '.type': 'person', name: 'Emma', mac: ['de:ad:be:ef:00:07', 'a4:c3:f0:11:22:33'] } },
	dropbear: { cfg30: { '.type': 'dropbear', PasswordAuth: 'on', RootPasswordAuth: 'on', Port: '22' } },
	upnpd: ENV.UPNP ? { config: { '.type': 'upnpd', enabled: '0', secure_mode: '1', internal_iface: 'lan' } } : undefined
};
if (!uci.upnpd) delete uci.upnpd;


const AGH = { signed: !!ENV.AGH_SIGNED, prot: !ENV.AGH_OFF, rules: ['||tiktok.com^', '@@||example.org^$important', '! comment'],
	filters: [{ id: 1, name: 'AdGuard DNS filter', url: 'https://adguardteam.github.io/HostlistsRegistry/assets/filter_1.txt', enabled: true, rules_count: 61234, last_updated: '2026-10-20T10:00:00Z' }],
	ids: ['tiktok'], schedule: { time_zone: 'America/Toronto' }, rewrites: [{ domain: 'nas.lan', answer: '192.168.1.10' }],
	ups: ['https://dns.quad9.net/dns-query', '[/lan/]127.0.0.1:54', '[/in-addr.arpa/]127.0.0.1:54', '[/ip6.arpa/]127.0.0.1:54'], mode: 'load_balance',
	clients: [], sb: true, pc: false, ss: false };
function aghCall(m, path, body) {
	const b = body ? JSON.parse(body) : null; const p = path.split('?')[0];
	const ok = d => [0, { status: 200, data: d === undefined ? 'OK' : d }];
	switch (m + ' ' + p) {
	case 'GET /control/status': return ok({ protection_enabled: AGH.prot, version: 'v0.107.57', running: true });
	case 'POST /control/protection': AGH.prot = b.enabled; return ok();
	case 'GET /control/stats': return ok({ time_units: 'hours', num_dns_queries: 18234, num_blocked_filtering: 2311, avg_processing_time: 0.012, top_blocked_domains: [{ 'tiktok.com': 312 }, { 'doubleclick.net': 201 }, { 'app-measurement.com': 99 }] });
	case 'GET /control/querylog': return ok({ data: [
		{ question: { name: 'www.youtube.com', type: 'A' }, client: '192.168.1.162', client_info: { name: 'Phone' }, time: new Date().toISOString(), reason: 'NotFilteredNotFound' },
		{ question: { name: 'www.youtube.com', type: 'A' }, client: '192.168.1.146', client_info: { name: 'Laptop' }, time: new Date().toISOString(), reason: 'NotFilteredNotFound' },
		{ question: { name: 'www.youtube.com', type: 'A' }, client: '192.168.1.162', client_info: { name: 'Phone' }, time: new Date().toISOString(), reason: 'NotFilteredNotFound' },
		{ question: { name: 'www.youtube.com', type: 'A' }, client: '192.168.1.133', client_info: { name: 'kids-tablet' }, time: new Date().toISOString(), reason: 'NotFilteredNotFound' },
		{ question: { name: 'www.google.com', type: 'A' }, client: '192.168.1.162', client_info: { name: 'Phone' }, time: new Date().toISOString(), reason: 'NotFilteredNotFound' },
		{ question: { name: 'www.google.com', type: 'A' }, client: '192.168.1.146', client_info: { name: 'Laptop' }, time: new Date().toISOString(), reason: 'NotFilteredNotFound' },
		{ question: { name: 'www.google.com', type: 'A' }, client: '192.168.1.162', client_info: { name: 'Phone' }, time: new Date().toISOString(), reason: 'NotFilteredNotFound' },
		{ question: { name: 'www.netflix.com', type: 'A' }, client: '192.168.1.120', client_info: { name: 'chromecast' }, time: new Date().toISOString(), reason: 'NotFilteredNotFound' },
		{ question: { name: 'www.netflix.com', type: 'A' }, client: '192.168.1.120', client_info: { name: 'chromecast' }, time: new Date().toISOString(), reason: 'NotFilteredNotFound' },
		{ question: { name: 'tiktok.com', type: 'A' }, client: '192.168.1.162', client_info: { name: 'Phone' }, time: new Date().toISOString(), reason: 'FilteredBlockedService', service_name: 'TikTok' },
		{ question: { name: 'tiktok.com', type: 'A' }, client: '192.168.1.133', client_info: { name: 'kids-tablet' }, time: new Date().toISOString(), reason: 'FilteredBlockedService', service_name: 'TikTok' },
		{ question: { name: 'github.com', type: 'A' }, client: '192.168.1.146', client_info: { name: 'Laptop' }, time: new Date().toISOString(), reason: 'NotFilteredNotFound' }].filter(e => !path.includes('blocked') || e.reason.startsWith('Filtered')) });
	case 'GET /control/filtering/status': return ok({ enabled: true, filters: AGH.filters, whitelist_filters: [], user_rules: AGH.rules });
	case 'POST /control/filtering/set_rules': AGH.rules = b.rules; return ok();
	case 'GET /control/filtering/check_host': return ok(path.includes('tiktok') ? { reason: 'FilteredBlackList', rules: [{ text: '||tiktok.com^' }] } : { reason: 'NotFilteredNotFound', rules: [] });
	case 'POST /control/filtering/add_url': AGH.filters.push({ id: AGH.filters.length + 1, name: b.name, url: b.url, enabled: true, rules_count: 1000 }); return ok();
	case 'POST /control/filtering/remove_url': AGH.filters = AGH.filters.filter(f => f.url !== b.url); return ok();
	case 'POST /control/filtering/set_url': AGH.filters.forEach(f => { if (f.url === b.url) f.enabled = b.data.enabled; }); return ok();
	case 'POST /control/filtering/refresh': return ok({ updated: 1 });
	case 'GET /control/blocked_services/all': return ok({ blocked_services: [['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['instagram', 'Instagram'], ['fortnite', 'Fortnite'], ['roblox', 'Roblox']].map(([id, name]) => ({ id, name })) });
	case 'GET /control/blocked_services/get': return ok({ ids: AGH.ids, schedule: AGH.schedule });
	case 'PUT /control/blocked_services/update': AGH.ids = b.ids; AGH.schedule = b.schedule; return ok();
	case 'GET /control/clients': return ok({ clients: AGH.clients, auto_clients: [] });
	case 'POST /control/clients/add': AGH.clients.push(b); return ok();
	case 'POST /control/clients/update': AGH.clients = AGH.clients.map(c => c.name === b.name ? b.data : c); return ok();
	case 'POST /control/clients/delete': AGH.clients = AGH.clients.filter(c => c.name !== b.name); return ok();
	case 'GET /control/dns_info': return ok({ upstream_dns: AGH.ups, upstream_mode: AGH.mode, bootstrap_dns: ['9.9.9.10'] });
	case 'POST /control/dns_config': if (b.upstream_dns) AGH.ups = b.upstream_dns; if (b.upstream_mode) AGH.mode = b.upstream_mode; return ok();
	case 'POST /control/test_upstream_dns': return ok(Object.fromEntries(b.upstream_dns.map(u => [u, 'OK'])));
	case 'GET /control/rewrite/list': return ok(AGH.rewrites);
	case 'POST /control/rewrite/add': AGH.rewrites.push(b); return ok();
	case 'POST /control/rewrite/delete': AGH.rewrites = AGH.rewrites.filter(r => r.domain !== b.domain); return ok();
	case 'GET /control/safebrowsing/status': return ok({ enabled: AGH.sb });
	case 'GET /control/parental/status': return ok({ enabled: AGH.pc });
	case 'GET /control/safesearch/status': return ok({ enabled: AGH.ss, google: true });
	case 'PUT /control/safesearch/settings': AGH.ss = b.enabled; return ok();
	}
	if (/^POST \/control\/(safebrowsing|parental)\/(enable|disable)$/.test(m + ' ' + p)) { const [, k, v] = p.match(/control\/(\w+)\/(\w+)/); AGH[k === 'safebrowsing' ? 'sb' : 'pc'] = v === 'enable'; return ok(); }
	return [0, { status: 404, data: 'not found' }];
}

function sectionsOut(cfg) {
	const out = {}; let i = 0;
	for (const [k, v] of Object.entries(cfg)) out[k] = Object.assign({ '.anonymous': k.startsWith('cfg'), '.name': k, '.index': i++ }, v);
	return out;
}

const clients = {
	'a4:c3:f0:11:22:33': { name: 'Phone', ip: '192.168.1.162', radio: 0, signal: -48, rate: 2401900, txrate: 2161800, mhz: 160 },
	'3c:22:fb:44:55:66': { name: 'Laptop', ip: '192.168.1.146', radio: 1, signal: -57, rate: 1200900, txrate: 1080000, mhz: 80 },
	'b8:27:eb:77:88:99': { name: 'chromecast', ip: '192.168.1.120', radio: 2, signal: -71, rate: 86000, txrate: 72000, mhz: 20 },
	'de:ad:be:ef:00:07': { name: 'kids-tablet', ip: '192.168.1.133', radio: 1, signal: -66, rate: 433000, txrate: 390000, mhz: 80 },
	'aa:bb:cc:00:00:05': { name: 'printer', ip: '192.168.1.50', wired: true },
	'00:11:32:aa:bb:cc': { name: 'nas', ip: '192.168.1.10', wired: true }
};

let fan = { mode: 'auto', speed: 50 };
let bytes = { rx: 1e9, tx: 2e8 };
/* per-device counters for data_usage: they grow a little on every call, so
 * the live per-device rates on the Clients page have something to measure */
let nlbwDev = [
	['a4:c3:f0:11:22:33', 900, 48318382080, 1, 2147483648, 1],
	['3c:22:fb:44:55:66', 300, 9663676416, 1, 805306368, 1],
	['b8:27:eb:77:88:99', 120, 1073741824, 1, 104857600, 1],
	['02:11:22:33:44:55', 20, 52428800, 1, 10485760, 1]];
const nlbwBump = [48e6, 12e6, 86e6, 2e6]; /* bytes per call, down */
const nlbwBumpUp = [2e6, 8e6, 1e6, 0.5e6]; /* bytes per call, up */
/* fake vnstat: monthly totals + the last 24 hourly buckets (uplink wwan0) */
function mockVnstat() {
	const now = new Date();
	const hours = [];
	for (let i = 23; i >= 0; i--) {
		const d = new Date(now.getTime() - i * 3600e3);
		const evening = d.getHours() >= 18 && d.getHours() <= 23;
		/* the shape vnStat 2 prints: id is a database row number, the hour is in time */
		hours.push({ id: 100 + i, date: { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() }, time: { hour: d.getHours(), minute: 0 },
			rx: (evening ? 900e6 : 180e6) + Math.floor(Math.random() * 400e6), tx: (evening ? 90e6 : 25e6) + Math.floor(Math.random() * 40e6) });
	}
	return { jsonversion: '2', interfaces: [{ id: 'wwan0', name: 'wwan0',
		traffic: { month: [{ id: 0, date: { year: 2026, month: 11 }, rx: 64424509440, tx: 4294967296 }], hour: hours } }] };
}
let esim = { job: { state: 'idle' }, profiles: { type: 'lpa', payload: { code: 0, message: 'success', data: [
	{ iccid: '8900000000000000001', profileState: 'enabled', profileNickname: null, serviceProviderName: 'Example Mobile', profileName: 'Example Plan', profileClass: 'operational' },
	{ iccid: '8901260123456789012', profileState: 'disabled', profileNickname: 'Old Spectrum', serviceProviderName: 'Spectrum Mobile', profileName: 'Spectrum', profileClass: 'operational' }
] } } };

/* MOCK_GAME=1: a separate "Game" network (192.168.10.1/24, zone game) and a
 * tailscale zone allowed into lan and wan only, like after "Set up the firewall" */
if (ENV.MOCK_GAME) {
	uci.network.game = { '.type': 'interface', proto: 'static', device: 'br-game', ipaddr: '192.168.10.1', netmask: '255.255.255.0' };
	uci.network.tailscale = { '.type': 'interface', proto: 'none', device: 'tailscale0' };
	uci.firewall.cfg90 = { '.type': 'zone', name: 'game', network: ['game'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', home_ui_net: 'game' };
	uci.firewall.cfg91 = { '.type': 'zone', name: 'tailscale', network: ['tailscale'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT', masq: '1' };
	uci.firewall.cfg92 = { '.type': 'forwarding', src: 'tailscale', dest: 'lan' };
	uci.firewall.cfg93 = { '.type': 'forwarding', src: 'tailscale', dest: 'wan' };
	TS.routes = ['192.168.1.0/24', '192.168.10.0/24'];
}

function ifaceDump() {
	return { interface: [
		{ interface: 'loopback', up: true, proto: 'static', l3_device: 'lo', 'ipv4-address': [{ address: '127.0.0.1', mask: 8 }], route: [] },
		{ interface: 'lan', up: true, proto: 'static', uptime: 86000, l3_device: 'br-lan', device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], 'ipv6-prefix-assignment': [], route: [], 'dns-server': [] },
		{ interface: 'wan', up: false, proto: 'dhcp', device: 'eth0', autostart: true, errors: [], route: [] },
		{ interface: 'wan6', up: false, proto: 'dhcpv6', device: 'eth0', route: [] },
		{ interface: 'wwan', up: true, proto: 'modemmanager', uptime: 5400, l3_device: 'wwan0', device: '/sys/devices/...', metric: 20,
			'ipv4-address': [{ address: '10.181.44.12', mask: 30 }], 'ipv6-address': [{ address: '2605:8d80:1::5', mask: 64 }],
			route: [{ target: '0.0.0.0', mask: 0, nexthop: '10.181.44.13', metric: 20 }], 'dns-server': ['10.177.0.34', '10.177.0.210'] },
		{ interface: 'vpn', up: true, proto: 'wireguard', uptime: 5300, l3_device: 'vpn', 'ipv4-address': [{ address: '10.64.12.7', mask: 32 }], route: [] }
	].concat(ENV.MOCK_GAME ? [{ interface: 'game', up: true, proto: 'static', uptime: 7000, l3_device: 'br-game', device: 'br-game', 'ipv4-address': [{ address: '192.168.10.1', mask: 24 }], route: [] }] : []) };
}

function wirelessStatus() {
	const out = {};
	const bands = { radio0: ['6g', 37, 6135, 'EHT160'], radio1: ['5g', 36, 5180, 'EHT80'], radio2: ['2g', 6, 2437, 'EHT20'] };
	for (const r of ['radio0', 'radio1', 'radio2']) {
		const c = uci.wireless[r];
		const ifs = Object.entries(uci.wireless).filter(([k, v]) => v['.type'] === 'wifi-iface' && v.device === r && v.disabled !== '1');
		const iw = { channel: c.channel === 'auto' ? bands[r][1] : +c.channel, frequency: bands[r][2], txpower: 23, country: 'CA',
			htmodes: ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'VHT160', 'HE20', 'HE40', 'HE80', 'HE160', 'EHT20', 'EHT40', 'EHT80', 'EHT160'].concat(r === 'radio0' ? ['EHT320'] : []).filter(m => bands[r][0] !== '2g' || /20|40/.test(m)),
			hwmodes: ['ax', 'be'] };
		out[r] = { up: c.disabled !== '1', pending: false, autostart: true, disabled: c.disabled === '1', config: c,
			interfaces: ifs.map(([k, v], i) => ({ section: k, ifname: `wl${r.slice(-1)}.${i}-ap${i}`, config: v, iwinfo: iw })) };
	}
	return out;
}

function freqlist(dev) {
	const n = dev.match(/wl(\d)/); const r = n ? +n[1] : 0;
	const res = [];
	if (r === 0) for (let c = 1; c <= 233; c += 4) res.push({ band: 6, channel: c, mhz: 5950 + 5 * c, restricted: false, active: c === 37 });
	if (r === 1) for (const c of [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165]) res.push({ band: 5, channel: c, mhz: 5000 + 5 * c, restricted: c >= 52 && c <= 144, active: c === 36 });
	if (r === 2) for (let c = 1; c <= 11; c++) res.push({ band: 2, channel: c, mhz: 2407 + 5 * c, restricted: false, active: c === 6 });
	return { results: res };
}

/* settings, the way rpcd handles them: changes are staged for this page, "apply" makes them live and puts the
 * old ones back unless "confirm" comes in time */
const clone = x => JSON.parse(JSON.stringify(x));
let staged = {}, pending = null;
const view = c => staged[c] || uci[c];
const stage = c => staged[c] || (staged[c] = clone(uci[c] || {}));
function rollback() {
	if (!pending) return;
	clearTimeout(pending.timer);
	for (const c in pending.old) { if (pending.old[c] === undefined) delete uci[c]; else uci[c] = pending.old[c]; }
	staged = pending.delta; pending = null;
	NET.offline = false;
	if (WATCH.state === 'pending') WATCH.state = 'undone';
}
/* what the tests can make go wrong (POST /debug/set): breaks: 'network' = applying that config cuts the internet;
 * cut: seconds the phone can't reach the router after an apply; join: seconds until a device joins the new WiFi
 * or address; state: 'nodns' | 'portal' | 'offline' */
const NET = { breaks: '', cut: 0, join: 0, state: '', cutUntil: 0, offline: false };
const WATCH = { state: 'none' };
function netTest() {
	const st = NET.offline ? 'offline' : NET.state || 'online';
	return { state: st, online: st === 'online', at: Date.now() / 1000 | 0, ms: st === 'online' ? 38.4 : null, ping: st === 'offline' ? 0 : 1, web: st === 'online' || st === 'nodns' ? 1 : 0, dns: st === 'nodns' ? 0 : 1,
		why: st === 'nodns' ? 'silent' : '', url: st === 'portal' ? 'http://portal.hotel/login' : '', device: 'wwan0', via_modem: true, modem: true, wifi: false };
}

function ubus(object, method, a) {
	switch (`${object}.${method}`) {
	case 'home-ui.net_test': case 'home-ui.online': return [0, netTest()];
	case 'home-ui.apply_watch': WATCH.state = 'pending'; WATCH.kind = a.kind; WATCH.arg = a.arg; WATCH.wait = a.wait; return [0, { ok: true }];
	case 'home-ui.apply_state': return [0, { state: WATCH.state }];
	case 'uci.changes': return [0, { changes: Object.fromEntries(Object.keys(staged).map(c => [c, [['set', c]]])) }];
	case 'uci.revert': delete staged[a.config]; return [0];
	case 'uci.rollback': if (!pending) return [5]; rollback(); return [0];
	case 'session.login': return a.password === 'test' ? [0, { ubus_rpc_session: SID, timeout: 3600 }] : [6];
	case 'session.access': return [0, { access: true }];
	case 'session.destroy': return [0];
	case 'uci.get': return view(a.config) ? [0, { values: sectionsOut(view(a.config)) }] : [4];
	// like rpcd: a section that is not there, or no values at all, is "Not found" (4) — the real router's
	// answer to an empty update broke Save on a network without wired ports (3.2.6)
	case 'uci.set':
		if (!view(a.config) || !view(a.config)[a.section] || !Object.keys(a.values || {}).length) return [4];
		Object.assign(stage(a.config)[a.section], a.values); return [0];
	case 'uci.add': { const n = a.name || ('cfg' + (cfgn++)); stage(a.config)[n] = Object.assign({ '.type': a.type }, a.values); return [0, { section: n }]; }
	case 'uci.delete': if (!view(a.config) || !view(a.config)[a.section]) return [4]; if (a.options) { if (!a.options.some(o => o in view(a.config)[a.section])) return [4]; /* like the real one */ for (const o of a.options) delete stage(a.config)[a.section][o]; } else delete stage(a.config)[a.section]; return [0];
	case 'uci.apply': {
		if (pending && a.rollback) return [6];
		const old = {}, names = Object.keys(staged);
		for (const c of names) { old[c] = uci[c]; uci[c] = clone(staged[c]); }
		if (names.includes(NET.breaks)) NET.offline = true;
		if (NET.cut) NET.cutUntil = Date.now() + NET.cut * 1000;
		if (a.rollback) pending = { old, delta: staged, timer: setTimeout(rollback, a.timeout * 1000) };
		staged = {};
		if (WATCH.state === 'pending') { WATCH.wait = a.timeout; if (NET.join) setTimeout(() => { if (pending && WATCH.state === 'pending') { clearTimeout(pending.timer); pending = null; WATCH.state = 'kept'; } }, NET.join * 1000); }
		return [0];
	}
	case 'uci.commit': return [0];
	case 'home-ui.full_backup':
		if (a.action === 'start' || a.action === 'snapshot') { PV.fb = Date.now(); return [0, { state: 'running', message: 'Starting…' }]; }
		if (!PV.fb) return [0, { state: 'idle' }];
		if (Date.now() - PV.fb < 3000) return [0, { state: 'running', message: 'Copying apps that are not in the OpenWrt feeds…' }];
		return [0, { state: 'done', message: 'Backup ready', feed: 'tailscale adguardhome nano ', nonfeed: 'protonvpn-wireguard luci-app-protonvpn ', skipped: '', extra_files: 14, size: 1843200, homeui: '1.8.0' }];
	case 'home-ui.wifi_scan': return [0, { results: [
		{ ssid: 'Neighbour-5G', bssid: '11:22:33:44:55:66', channel: 44, signal: -61, encryption: { enabled: true, wpa: [2, 3], authentication: ['psk', 'sae'], ciphers: ['ccmp'] } },
		{ ssid: 'Phone_Hotspot', bssid: '11:22:33:44:55:67', channel: 149, signal: -48, encryption: { enabled: true, wpa: [3], authentication: ['sae'], ciphers: ['ccmp'] } },
		{ ssid: 'Hotel Guest', bssid: '11:22:33:44:55:68', channel: 36, signal: -72, encryption: { enabled: false } },
		{ ssid: 'Neighbour-5G', bssid: '11:22:33:44:55:69', channel: 44, signal: -80, encryption: { enabled: true, wpa: [2], authentication: ['psk'] } }] }];
	case 'home-ui.data_usage': {
		nlbwDev.forEach((r, i) => { r[2] += nlbwBump[i]; r[4] += nlbwBumpUp[i]; });
		const v = mockVnstat();
		return [0, { nlbw: true, uptime: 273600, periods: ['2026-09-01', '2026-10-01'],
		devices: { columns: ['mac', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts'], data: nlbwDev },
		ifaces: [{ name: 'eth0', rx: 64424509440, tx: 4294967296 }, { name: 'br-lan', rx: 4080218931, tx: 60129542144 }, { name: 'wwan0', rx: 2147483648, tx: 214748364 }, { name: 'tailscale0', rx: 10485760, tx: 5242880 }],
		vnstat: v, vnstat_hours: v, vnstat_state: 'ok' }];
	}
	case 'home-ui.rates':
		nlbwDev.forEach((r, i) => { r[2] += nlbwBump[i]; r[4] += nlbwBumpUp[i]; });
		return [0, { nlbw: true, devices: { columns: ['mac', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts'], data: nlbwDev } }];
	case 'home-ui.stations': {
		/* WiFi byte counters that grow like a live download */
		const t = Date.now() / 1000, st = {};
		Object.entries(clients).filter(([, c]) => !c.wired).forEach(([m, c], i) => { st[m.toLowerCase()] = [Math.round(t * 40000 * (i + 1)), Math.round(t * 900000 * (i + 1))]; });
		return [0, { stations: st }];
	}
	case 'home-ui.wol': return [0, { ok: true }];
	case 'home-ui.speedtest': return [0, { started: true }];
	case 'home-ui.speedtest_status': { const now = Math.floor(Date.now() / 1000); return [0, { state: 'done', ping_ms: 11.4, down_bps: 487000000, up_bps: 52000000, at: now, history: [
		{ ping_ms: 11.4, down_bps: 487000000, up_bps: 52000000, at: now },
		{ ping_ms: 12.1, down_bps: 461000000, up_bps: 49000000, at: now - 3600 },
		{ ping_ms: 9.8, down_bps: 502000000, up_bps: 54000000, at: now - 86400 },
		{ ping_ms: 14.2, down_bps: 448000000, up_bps: 47000000, at: now - 172800 } ] }]; }
	case 'home-ui.sqm_status': return [0, { installed: true, enabled: '1', interface: 'wan', download: 475000, upload: 50000, script: 'layer_cake.qos', qdisc: 'cake', running: true, boosts: [{ mac: 'a4:c3:f0:11:22:33', label: 'Phone', until: Math.floor(Date.now() / 1000) + 3600 }] }];
	case 'home-ui.sqm_set': return [0, { ok: true }];
	case 'home-ui.sqm_boost': return [0, { ok: true, until: a.on ? Math.floor(Date.now() / 1000) + (+a.minutes || 0) * 60 : 0 }];
	case 'home-ui.ddns_status': return [0, { installed: true, wan_ip: '1.2.3.4', services: [{ name: 'cfg60', service: 'duckdns.org', domain: 'home.duckdns.org', enabled: true, ago: 5400, running: true, extra: '', error: '', ip: '1.2.3.4', log: '2026-11-26 12:00:01 : #> 200 OK\n2026-11-26 12:00:01 : #> home.duckdns.org updated' }] }];
	case 'home-ui.update_check': return [0, { newer: true, latest: '3.3.0', current: '3.2.5' }];
	case 'home-ui.led_info':
		if (ENV.LIGHT === 'generic') return [0, { kind: 'generic', enabled: !!PV.light, brightness: null, description: 'Green: online · red: no internet', leds: 'green:status, red:status', colors: [{ id: 'ok', label: 'Online', css: '#2fbf71' }, { id: 'bad', label: 'No internet', css: '#ff4d55' }] }];
		return [0, { kind: 'addon', enabled: true, brightness: 96, description: 'Blue: WAN · white: 5G', colors: [{ id: 'blue', label: 'WAN', css: '#3b7cff' }, { id: 'white', label: '5G', css: '#f2f5f8' }, { id: 'red', label: 'Offline', css: '#ff4d55' }] }];
	case 'home-ui.led_set': PV.light = a.enabled; return [0, { ok: true }];
	case 'home-ui.led_test': return [0, { ok: true }];
	case 'home-ui.addon_list': return [0, { board: BOARD, addons: (PV.addons || ['askey-cbe1v1k-light']).map(id => ({ id, name: id === 'qmi-modem' ? 'QMI modem status (uqmi)' : 'Askey CBE1V1K front light', version: '1.0.0', description: 'Drives the front LED.', author: 'Router Home contributors', boards: id === 'qmi-modem' ? '* ' : 'askey,cbe1v1k ', provides: id === 'qmi-modem' ? 'modem' : 'led', active: true })),
		catalog: [{ id: 'askey-cbe1v1k-light', name: 'Askey CBE1V1K front light', version: '1.0.0', description: 'Drives the front LED.', boards: 'askey,cbe1v1k ', fits: BOARD === 'askey,cbe1v1k', installed: (PV.addons || ['askey-cbe1v1k-light']).includes('askey-cbe1v1k-light') },
			{ id: 'spectrum-sax1v1k-fan', name: 'Spectrum SAX1V1K fan', version: '1.0.0', description: 'Fan on GPIO 27.', boards: 'spectrum,sax1v1k ', fits: BOARD === 'spectrum,sax1v1k', installed: false },
			{ id: 'qmi-modem', name: 'QMI modem status (uqmi)', version: '1.0.0', description: 'Modem status through uqmi.', boards: '* ', fits: true, installed: (PV.addons || []).includes('qmi-modem') }] }];
	case 'home-ui.addon_install': PV.addons = (PV.addons || ['askey-cbe1v1k-light']).concat(a.catalog || 'my-addon'); return [0, { ok: true, id: a.catalog || 'my-addon', name: a.catalog || 'My add-on', version: '1.0.0' }];
	case 'home-ui.addon_remove': PV.addons = (PV.addons || ['askey-cbe1v1k-light']).filter(x => x !== a.id); return [0, { ok: true }];
	case 'home-ui.restore_dismiss': PV.dismissed = true; return [0, { ok: true }];
	case 'home-ui.restore_status': if (ENV.RESTORE === 'done') return [0, { state: 'done', message: 'Everything was restored', done_age: 3600, dismissed: !!PV.dismissed, log: 'restore finished\n    conflicts: wpad-mbedtls-2026.12.03~96e58eab-r5[hostapd=2026.08.07~831364bf-r4] wpad-basic-mbedtls-2026.08.07~831364bf-r4' }];
		return [0, ENV.RESTORE ? { state: 'running', message: 'Waiting for internet to reinstall: tailscale adguardhome', done_age: 0, log: '2026-10-14 08:00:01 restore started\n2026-10-14 08:00:02 Router Home 1.8.0 put back (firmware had 1.6.0)' } : { state: 'none' }];
	case 'protonvpn.session_state': return [0, PV.session === 'active' ? { state: 'active', session_expires_at: Date.now() / 1000 + 86400 * 29 } : { state: PV.session, action_required: 're_login' }];
	case 'protonvpn.instances': {
		const on = uci.protonvpn.main.enabled === '1';
		return [0, { instances: [{ instance: 'main', configured: true, enabled: on, fixed: false, interface: 'protonvpn', hop_mode: uci.protonvpn.main.hop_mode,
			state: on ? 'connected' : 'disconnected', location: on ? { country: PV.cc, city: PV.city } : {}, gateway: on ? PV.gw : null, latest_handshake_seconds: on ? 12 : null,
			session: { state: PV.session }, certificate: { present: true, days_left: 360, expired: false }, action_required: null,
			rotation: { enabled: uci.protonvpn.main.rotation_enabled === '1', next_run: Date.now() / 1000 + 3600 * 5 }, routing: { mode: uci.protonvpn.main.auto_routing === '1' ? 'auto' : 'none' } }] }];
	}
	case 'protonvpn.locations': return [0, { available: true, state: 'ready', countries: [
		{ code: 'ca', name: 'Canada', display_name: 'Canada', standard_count: 120, secure_core_count: 6, tor_count: 0, standard_load: 31, cities: [
			{ code: 'ca-calgary', name: 'Calgary', standard_count: 70, standard_load: 35 }, { code: 'ca-montreal', name: 'Montreal', standard_count: 40, standard_load: 22 }, { code: 'ca-vancouver', name: 'Vancouver', standard_count: 10, standard_load: 48 }] },
		{ code: 'ch', name: 'Switzerland', display_name: 'Switzerland', standard_count: 80, secure_core_count: 20, tor_count: 2, standard_load: 18, cities: [{ code: 'ch-zurich', name: 'Zurich', standard_count: 80, standard_load: 18 }] },
		{ code: 'us', name: 'United States', display_name: 'United States', standard_count: 900, secure_core_count: 30, tor_count: 0, standard_load: 44, cities: [{ code: 'us-new-york', name: 'New York', standard_count: 300, standard_load: 50 }, { code: 'us-chicago', name: 'Chicago', standard_count: 200, standard_load: 39 }] }] }];
	case 'protonvpn.account': return [0, PV.session === 'active' ? { plan: 'Proton Plus', tier: 2, max_connect: 10, devices_used: 3 } : { error: 'not logged in' }];
	case 'protonvpn.auth_info': return [0, { version: 4, salt: 'c2FsdA==', modulus: 'bW9k', server_ephemeral: 'ZXBo', srp_session: 'abc' }];
	case 'protonvpn.auth_finish': PV.session = a.client_proof === 'needs2fa' ? 'needs_2fa' : 'active'; return [0, PV.session === 'needs_2fa' ? { twofa: true } : { ok: true }];
	case 'protonvpn.set_totp': if (a.code !== '123456') return [0, { error: 'Incorrect code' }]; PV.session = 'active'; return [0, { ok: true }];
	case 'protonvpn.logout': PV.session = 'no_session'; uci.protonvpn.main.enabled = '0'; return [0, { ok: true }];
	case 'protonvpn.apply_start': PV.applying = Date.now(); return [0, { started: true }];
	case 'protonvpn.apply_status': if (!PV.applying) return [0, { state: 'idle' }];
		if (Date.now() - PV.applying < 3000) return [0, { state: 'running' }];
		uci.protonvpn.main.enabled = '1'; { const l = [].concat(uci.protonvpn.main.locations || []); if (l[0]) { PV.cc = l[0].split('-')[0]; PV.city = l[0].includes('-') ? l[0] : PV.cc + '-x'; PV.gw = PV.cc.toUpperCase() + '#' + (10 + Math.floor(Math.random() * 80)); } }
		return [0, { state: 'done', result: { state: 'success', gateway: PV.gw } }];
	case 'protonvpn.disconnect': uci.protonvpn.main.enabled = '0'; PV.applying = 0; return [0, { ok: true }];
	case 'protonvpn.rotate_now': PV.gw = PV.cc.toUpperCase() + '#' + (10 + Math.floor(Math.random() * 80)); return [0, { server: PV.gw }];
	case 'protonvpn.external_ip': return [0, { ip: '149.88.20.7', interface: 'protonvpn' }];
	case 'protonvpn.refresh_locations': return [0, { started: true }];
	case 'protonvpn.refresh_status': return [0, { state: 'done' }];
	case 'uci.confirm': if (!pending) return [5]; clearTimeout(pending.timer); pending = null; if (WATCH.state === 'pending') WATCH.state = 'kept'; return [0];
	case 'home-ui.modem_extra': {
		const ME = PV.me = PV.me || { cur: ['any'], sms: [{ index: 0, sms: { sms: { content: { number: '+15551234567', text: 'Your data plan is 80% used.' }, properties: { state: 'received', 'pdu-type': 'deliver', timestamp: '2026-10-26T10:00:00-04:00' } } } }], gps: false, job: null };
		const SUP = ['eutran-2', 'eutran-4', 'eutran-5', 'eutran-12', 'eutran-13', 'eutran-66', 'eutran-71', 'ngran-2', 'ngran-5', 'ngran-66', 'ngran-71', 'ngran-77'];
		switch (a.action) {
		case 'info': return [0, { modem: { modem: { generic: { 'supported-bands': SUP, 'current-bands': ME.cur[0] === 'any' ? SUP : ME.cur } } }, signal: { modem: { signal: { lte: { rsrp: '-97.0', rsrq: '-11.0', rssi: '-68.0', snr: '9.2' }, '5g': { rsrp: '-101.0', rsrq: '-12.0', snr: '5.0' } } } }, qmicli: true,
			rf: "[/dev/wwan0mbim0] Band Information:\n\tRadio Interface:   'lte'\n\tActive Band Class: 'eutran-66'\n\tActive Channel:    '66786'\n\tRadio Interface:   '5gnr'\n\tActive Band Class: 'ngran-71'\n\tActive Channel:    '126900'\n",
			ca: "[/dev/wwan0mbim0] Successfully got carrier aggregation info\nPrimary Cell Info\n\tPhysical Cell ID: '123'\n\tRX Channel: '66786'\n\tDL Bandwidth: '20'\n\tLTE Band: 'eutran-66'\nSecondary Cell Info\n\tPhysical Cell ID: '310'\n\tRX Channel: '5110'\n\tLTE Band: 'eutran-12'\n", cell: "Intrafrequency LTE Info\n" + Array.from({ length: 40 }, (_, i) => `\tCell [${i}]:\n\t\tPhysical Cell ID: '${100 + i}'\n\t\tRSRP: '-${90 + i}.0'\n`).join(''), sysprefs: '' }];
		case 'bands': ME.cur = a.bands === 'any' ? ['any'] : a.bands.split('|'); if (a.bands !== 'any') ME.trial = { t: Date.now() }; return [0, { ok: true, trial: a.bands !== 'any' }];
		case 'trial_status': { if (!ME.trial) return [0, { state: 'idle' }]; const left = 180 - Math.floor((Date.now() - ME.trial.t) / 1000); return [0, ME.trial.end ? { state: ME.trial.end, what: 'bands' } : { state: 'running', what: 'bands', left, reg: left > 175 ? 'searching' : 'home', operator: 'Rogers', net: false }]; }
		case 'trial_keep': ME.trial.end = 'kept'; return [0, { ok: true }];
		case 'trial_back': ME.trial.end = 'back'; ME.cur = ['any']; return [0, { ok: true }];
		case 'sms_list': return [0, { messages: ME.sms }];
		case 'sms_send': ME.sms.push({ index: ME.sms.length + 10, sms: { sms: { content: { number: a.number, text: a.text }, properties: { state: 'sent', 'pdu-type': 'submit', timestamp: new Date().toISOString() } } } }); return [0, { ok: true }];
		case 'sms_delete': ME.sms = ME.sms.filter(m => m.index !== a.index); return [0, { ok: true }];
		case 'time': return [0, { time: { modem: { time: { current: new Date().toISOString() } } }, router: '2026-10-24 12:00:00 EDT' }];
		case 'time_set': return [0, { ok: true, changed: true, time: new Date().toString() }];
		case 'band_test': ME.bt = { t: Date.now(), list: a.bands.split('|') }; return [0, { started: true }];
		case 'band_test_stop': ME.bt = null; return [0, { ok: true }];
		case 'band_test_status': { if (!ME.bt) return [0, { state: 'idle' }]; const step = Math.min(ME.bt.list.length, 1 + Math.floor((Date.now() - ME.bt.t) / 2000));
			const res = ME.bt.list.slice(0, step - 1).map((b, i) => i % 3 === 1 ? { band: b, ok: false, why: 'no service' } : { band: b, ok: true, rsrp: -80 - i * 3, rsrq: -10, sinr: 15 - i * 2, nr_rsrp: i ? null : -100, nr_sinr: null });
			if (Date.now() - ME.bt.t > ME.bt.list.length * 2000) return [0, { state: 'done', results: ME.bt.list.map((b, i) => i % 3 === 1 ? { band: b, ok: false, why: 'no service' } : { band: b, ok: true, rsrp: -80 - i * 3, rsrq: -10, sinr: 15 - i * 2, nr_rsrp: null, nr_sinr: null }) }];
			return [0, { state: 'running', step, total: ME.bt.list.length, band: ME.bt.list[step - 1], results: res }]; }
		case 'gps_status': if (ME.job && ME.job.state === 'running' && Date.now() - ME.job.t > 4000) ME.job = { state: 'done', lat: 45.0, lon: -75.0, alt: 80, time: Date.now() / 1000 | 0 }; return [0, { tool: ME.gps, qrtr: true, job: ME.job }];
		case 'gps_get': ME.job = { state: 'running', t: Date.now() }; return [0, { started: true }];
		case 'gps_install': ME.gps = true; return [0, { ok: true }];
		case 'gps_remove': ME.gps = false; ME.job = null; return [0, { ok: true }];
		}
		return [0, { error: 'unknown' }];
	}
	case 'home-ui.agh': if (a.action === 'info') return [0, { installed: true, running: true, curl: true, signed_in: AGH.signed, port: 3000, config: '/etc/adguardhome/adguardhome.yaml' }];
		if (a.action === 'login') { if (a.pass !== 'test') return [0, { error: 'Wrong user name or password' }]; AGH.signed = true; return [0, { ok: true }]; }
		if (a.action === 'logout') { AGH.signed = false; return [0, { ok: true }]; }
		if (!AGH.signed) return [0, { error: 'signin' }];
		return aghCall(a.method, a.path, a.body);
	case 'home-ui.soft_reset': PV.softreset = a; return [0, { ok: true, address: NET.address || '192.168.1.1' }];
	case 'home-ui.diagnose': {
		if (a.action === 'start') { PV.diag = Date.now(); return [0, { started: true }]; }
		const F = PV.fixes || {}, ms = Date.now() - (PV.diag || 0);
		const first = F.dns_default ? null : { level: 'bad', id: 'dns_servers', title: 'The DNS servers you chose don\'t answer', text: 'The router only asks: 1.2.3.4, 5.6.7.8. Others do answer.', fix: 'dns_default', fix_label: 'Use normal DNS', link: 'network/dns' };
		if (PV.diag && ms < 3500) return [0, { state: 'running', step: 'Testing…', done: Math.floor(ms / 350), of: 14, checks: ms > 1500 && first ? [first] : [] }];
		const bad = [NET.diag === 'portal' ? { level: 'bad', id: 'portal', title: 'A sign-in page is in the way', text: 'Like in a hotel or a café, this network wants you to sign in first.', url: 'http://portal.hotel/login' } : null,
			F['newip:wwan'] === 'ok' ? null : { level: 'bad', id: 'ping', title: 'The upstream router ignores this router', text: 'It never answers, even though the connection is up with address 192.168.2.98.', fix: 'newip:wwan', fix_label: 'Get a new address' }, first].filter(Boolean);
		const none = NET.diag === 'ok' || (!bad.length);
		return [0, { ok: none, net: none ? 'online' : 'offline', took: 4, time: '2026-10-18 12:09:17', epoch: (Date.now() / 1000 | 0) - (NET.diag ? 0 : 2 * 86400),
			tested: ['Connections', 'Internet line', 'From a home device\'s side (firewalls, DNS redirects)', 'Website names', 'Addresses for devices', 'The router itself'], skipped: none ? [] : ['Large packets, secure websites and IPv6: they need the internet first'],
			checks: (none ? [] : bad).concat([{ level: 'ok', id: 'uplink', title: 'Your internet lines', text: 'wwan: works.' }, none ? { level: 'ok', id: 'dns', title: 'Website names are found', text: 'Asked: 192.168.2.1.' } : null,
				{ level: 'warn', id: 'vpn_pv', title: 'The VPN “home” is on but not connected', text: 'Its server (203.0.113.9:51820) last answered 14 minutes ago.', fix: 'vpn_off', fix_label: 'Turn off the VPN', link: 'network/vpn' },
				none ? null : { level: 'info', id: 'changed', title: 'Settings changed since the internet last worked (2026-10-19 08:10:12)', text: 'Changed: dhcp network', fix: 'goback', fix_label: 'Go back to working settings' }].filter(Boolean)) }];
	}
	case 'home-ui.clash': {
		if (a.action !== 'list') return [0, /adguard/i.test(a.text) ? { name: 'AdGuard Home', ask: [{ job: 'dns', what: 'Answer website names', others: 'dnsmasq', why: 'The second one can\'t start. If dnsmasq is the one that loses, devices get no address either.' }] }
			: /pbr/.test(a.text) ? { name: 'pbr', ask: [{ job: 'line', what: 'Choose the internet line', others: 'mwan3', why: 'The first rules win. The settings of the other one are ignored.' }] } : { name: '', ask: [] }];
		if (!NET.clash) return [0, { jobs: [{ id: 'ads', what: 'Block ads and sites', state: 'fine', why: '', win: '', apps: [{ id: 'adguardhome', name: 'AdGuard Home', runs: true, off: true, ports: '', fix: '', label: '' }] },
			{ id: 'dns', what: 'Answer website names', state: 'fine', why: '', win: 'adguardhome', apps: [{ id: 'dnsmasq', name: 'dnsmasq', runs: true, off: false, ports: '54', fix: '', label: '' }, { id: 'adguardhome', name: 'AdGuard Home', runs: true, off: true, ports: '53', fix: '', label: '' }] }], notes: [], left: [] }];
		return [0, { jobs: [{ id: 'dns', what: 'Answer website names', state: 'clash', why: 'The second one can\'t start. If dnsmasq is the one that loses, devices get no address either.', win: 'dnsmasq', apps: [{ id: 'dnsmasq', name: 'dnsmasq', runs: true, off: false, ports: '53', fix: '', label: '' }, { id: 'unbound', name: 'Unbound', runs: false, off: true, ports: '', fix: 'dns_behind:unbound', label: 'dnsmasq first, Unbound behind it' }] },
			{ id: 'line', what: 'Choose the internet line', state: 'clash', why: 'The first rules win. The settings of the other one are ignored.', win: 'mwan3', apps: [{ id: 'mwan3', name: 'mwan3', runs: true, off: true, ports: '', fix: '', label: '' }, { id: 'pbr', name: 'pbr', runs: true, off: true, ports: '', fix: '', label: '' }] },
			{ id: 'filter', what: 'Block traffic', state: 'all', why: '', win: '', apps: [{ id: 'firewall', name: 'OpenWrt\'s firewall', runs: true, off: false, ports: '', fix: '', label: '' }, { id: 'banip', name: 'banIP', runs: true, off: true, ports: '', fix: '', label: '' }] }],
			notes: [{ id: 'watchcat', title: 'watchcat restarts the router when a ping fails', text: 'One test address that is silent for some hours is enough, even when the internet works.', fix: 'app_off:watchcat', label: 'Turn off watchcat' }],
			left: [{ id: 'dead_dns', title: 'DNS points to a program that isn\'t there', text: 'dnsmasq asks port 5053 on this router, where nothing answers.', fix: 'clean:dns', label: 'Remove it' }] }];
	}
	case 'home-ui.diag_fix': {
		if (a.id !== 'status') { PV.fixRun = { id: a.id, at: Date.now() }; return [0, { started: true }]; }
		const r = PV.fixRun; if (!r) return [0, { state: 'idle' }]; if (Date.now() - r.at < 1200) return [0, { state: 'running' }];
		PV.fixes = PV.fixes || {}; const no = r.id.startsWith('newip') && !PV.fixes[r.id]; PV.fixes[r.id] = no ? 'no' : 'ok';
		if (no) return [0, { ok: true, helped: false, message: 'New address: 192.168.2.99. The internet still doesn\'t work, so that change was taken back.' }];
		PV.fixes['newip:wwan'] = 'ok';
		return [0, { ok: true, helped: true, message: 'Name lookups are back to normal. The internet works.' }];
	}
	case 'home-ui.outages': { const t = Date.now() / 1000 | 0; return [0, NET.noOutages || PV.noOutages ? { open: null, list: [] } : { open: null, list: [
		{ start: t - 90000, end: t - 88200, state: 'offline', id: 'ping_provider', cause: 'Your provider has a problem', who: 'provider', changed: '' },
		{ start: t - 400000, end: t - 399300, state: 'nodns', id: 'dns_servers', cause: 'The DNS servers you chose don\'t answer', who: 'router', changed: 'dhcp ' },
		{ start: t - 900000, end: t - 899700, state: 'offline', id: 'nolink_wan', cause: 'No cable on “wan”', who: 'line', changed: '' }, { start: t - 1900000, end: t - 1899700, state: 'offline', id: '', cause: '', who: 'unknown', changed: '' }] }]; }
	case 'home-ui.guard_info': return [0, { enabled: PV.genabled !== false, auto_recover: PV.gauto !== false, wait: PV.gwait || 10, points: (PV.points = PV.points || [{ id: '1792400000', uplink: 'wl0.1-sta0', why: 'auto', pinned: false }, { id: '1792300000', uplink: 'phy0-sta0', why: 'before installing AdGuard Home', pinned: true }, { id: '1791700000', uplink: 'wan', why: 'auto', pinned: false }]),
		changed: 'dhcp network ', diff: "### dhcp\n+\toption noresolv '1'\n+\tlist server '1.2.3.4'\n### network\n-\toption peerdns '1'\n+\toption peerdns '0'", undo: !!ENV.RECOVERED, recovered_at: ENV.RECOVERED && !PV.gdismiss ? 1792430000 : undefined, now: Date.now() / 1000 | 0 }];
	case 'home-ui.guard_set': if (a.enabled != null) PV.genabled = a.enabled; if (a.auto_recover != null) PV.gauto = a.auto_recover; if (a.wait) PV.gwait = a.wait; return [0, { ok: true }];
	case 'home-ui.guard_action': if (a.action === 'dismiss') PV.gdismiss = true;
		if (['pin', 'unpin', 'delete'].includes(a.action)) { PV.points = (PV.points || []).filter(p => a.action !== 'delete' || p.id !== a.id).map(p => p.id === a.id ? Object.assign({}, p, { pinned: a.action === 'pin' }) : p); return [0, { ok: true }]; }
		if (a.action === 'restore') PV.restored = a; return [0, a.action === 'save' ? { error: "the internet doesn't work right now" } : { ok: true }];
	case 'home-ui.security_info': return [0, { root_password: !ENV.NOPW, dropbear: true, upnp_installed: !!uci.upnpd, listening: 'tcp 0.0.0.0:22;tcp 0.0.0.0:80;' }];
	case 'home-ui.upnp_status': return [0, { installed: !!uci.upnpd, luci_app: !!uci.upnpd, running: !!(uci.upnpd && uci.upnpd.config.enabled === '1'), leases: uci.upnpd && uci.upnpd.config.enabled === '1' ? [{ proto: 'UDP', ext: 3074, ip: '192.168.1.146', port: 3074, expires: 0, desc: 'Xbox' }] : [] }];
	case 'home-ui.sysx': {
		const X = PV.x = PV.x || { inst: { 'home-ui': 1, stunnel: 1, 'base-files': 0, busybox: 0, dnsmasq: 0, 'luci-base': 0, 'openssl-sftp-avahi-service-with-a-long-name': 0 } };
		const FEED = { 'lighttpd-mod-wstunnel': 'Websocket tunneling module', stunnel: 'Stunnel is a program that allows you to encrypt arbitrary TCP connections inside SSL (Secure Sockets Layer) available on both Unix and Windows. Stunnel can allow you to secure non-SSL aware daemons and protocols (like POP, IMAP, LDAP, etc) by having Stunnel provide the encryption, requiring no changes to the daemon\'s code.',
			'aria2-openssl': 'lightweight download utility (OpenSSL dependencies)', 'libopenssl-afalg': 'This package adds an engine that enables hardware acceleration through the AF_ALG kernel interface. See https://www.openssl.org/docs/man3.0/man5/config.html#Engine-Configuration-Module and https://openwrt.org/docs/techref/hardware/cryptographic.hardware.accelerators The engine_id is \'afalg\'', 'openssl-util': 'The OpenSSL Project is a collaborative effort to develop a robust, commercial-grade, full-featured, and Open Source toolkit. This package contains the OpenSSL command-line utility.' };
		for (let i = 0; i < 14; i++) FEED['openssh-tool-' + i] = 'OpenSSH helper ' + i;
		switch (a.action) {
		case 'stat': return [0, { cpu: [Date.now() / 10 | 0, Date.now() / 14 | 0], cpus: 4, mem: { MemTotal: 1e9, MemFree: 4e8, MemAvailable: 6e8, Buffers: 1e7, Cached: 1e8, SwapTotal: 0, SwapFree: 0 }, load: [0.4, 0.3, 0.2], uptime: 499000, procs: 160, temps: [{ name: 'cpu0-thermal', path: 'thermal_zone0', temp: 61000 }, { name: 'ath12k_hwmon', path: 'hwmon3/temp1_input', temp: 72000 }] }];
		case 'storage': return [0, { mounts: [{ device: '/dev/root', mount: '/rom', type: 'squashfs', size: 3e7, used: 3e7, avail: 0 }, { device: '/dev/mmcblk0p29', mount: '/overlay', type: 'f2fs', size: 5e8, used: 9e7, avail: 4e8 }, { device: '/dev/disk/by-uuid/0f3c9b1e-very-long-device-name-55aa', mount: '/mnt/a_drive_with_a_very_long_name_from_the_factory', type: 'ext4', size: 1e12, used: 4e11, avail: 6e11 }], overlay: '/dev/mmcblk0p29 f2fs' }];
		case 'tables': return [0, { neigh: '192.168.1.50 dev br-lan lladdr 2e:27:39:c1:4d:46 REACHABLE\nfe80::1234:5678:9abc:def0 dev br-lan lladdr 2e:27:39:c1:4d:46 STALE', route: 'default via 192.168.2.1 dev wl0.1-sta0 proto static src 192.168.2.98 metric 20\n192.168.1.0/24 dev br-lan proto kernel scope link src 192.168.1.1', route6: 'fe80::/64 dev br-lan proto kernel metric 256 pref medium' }];
		case 'services': return [0, { services: ['adguardhome', 'cron', 'dnsmasq', 'dropbear', 'firewall', 'network', 'rpcd', 'stunnel', 'sysntpd', 'a-service-with-a-really-long-name-inside'].map((n, i) => ({ name: n, enabled: i !== 0, running: i % 3 !== 0, kind: 'procd' })) }];
		case 'service': return [0, { ok: true }];
		case 'cron-get': return [0, { text: '* * * * * /usr/bin/uplink-watchdog\n* * * * * /usr/libexec/home-ui/plus watch >/dev/null 2>&1\n0 4 * * 1 reboot', enabled: true }];
		case 'night-get': return [0, { enabled: false, off: '23:00', on: '07:00', now: false }];
		case 'leds': return [0, { leds: [{ name: 'green:status', brightness: 255, max: 255, trigger: 'default-on', triggers: ['none', 'timer', 'default-on', 'heartbeat', 'netdev'], section: '' }, { name: 'blue:wan-with-a-long-name', brightness: 0, max: 255, trigger: 'none', triggers: ['none', 'timer', 'default-on', 'heartbeat', 'netdev'], section: '' }], night: false }];
		case 'pkg-list': return [0, { manager: 'apk', packages: Object.keys(X.inst).map(n => ({ name: n, version: '1.0-r1', user: !!X.inst[n] })) }];
		case 'pkg-search': return [0, { packages: Object.keys(FEED).filter(n => (n + FEED[n]).toLowerCase().includes((a.text || '').toLowerCase())).map(n => ({ name: n, version: '3.5.10-r1', description: FEED[n] })) }];
		case 'pkg-upgradable': return [0, { core: ['busybox', 'base-files', 'apk-mbedtls', 'ath12k-firmware-qcn9274'], packages: ['apk-mbedtls', 'ath12k-firmware-qcn9274', 'base-files', 'bluez-libs', 'bluez-utils', 'busybox'].map(n => ({ name: n, version: '5.88-r1' })) }];
		case 'pkg': X.job = { at: Date.now(), a: a.trigger, n: (a.names || '').split(' ').filter(Boolean) }; return [0, { started: true }];
		case 'pkg-status': { const J = X.job; if (!J) return [0, { state: 'idle' }]; if (Date.now() - J.at < 2000) return [0, { state: 'running', message: `Installing ${J.n}…`, log: '' }];
			if (NET.pkg === 'kmod') return [0, { state: 'failed', help: 'system/updates', message: 'It needs kmod-wireguard, a part of the kernel. That must match your firmware exactly, and the package servers have none that does. Update OpenWrt first. If you build the firmware yourself, add it to your build.', log: 'ERROR: unable to select packages:\n  kmod-wireguard (no such package):\n    required by: wireguard-tools-1.0.20260223-r5[kmod-wireguard]' }];
			if (NET.pkg === 'net') return [0, { state: 'failed', message: 'It didn\'t work. The package server can\'t be reached. Is the router online?' }];
			for (const n of J.n) if (J.a === 'remove') delete X.inst[n]; else X.inst[n] = 1;
			return [0, { state: 'done', message: NET.pkg === 'note' ? 'openssl-util-3.5.10-r1.post-install: script exited with error 1' : '' }]; }
		default: return [0, { state: 'idle' }];
		}
	}
	case 'home-ui.pkg_install': PV.pkg = Date.now(); return [0, { started: true }];
	case 'home-ui.pkg_status': if (PV.pkg && Date.now() - PV.pkg > 3000) { uci.upnpd = { config: { '.type': 'upnpd', enabled: '0', secure_mode: '1', internal_iface: 'lan' } }; return [0, { state: 'done', message: 'Installed' }]; } return [0, PV.pkg ? { state: 'running', message: 'Installing…' } : { state: 'idle' }];
	case 'home-ui.info': return [0, { version: '1.3.0', board: BOARD, hostname: uci.system.cfg20.hostname, led: BOARD.includes('cbe') ? 'cbe' : 'sbe', modem: BOARD.includes('cbe'), lpac: true, adguard: true, tailscale: true, wireguard: true, modemmanager: true, doh: false, luci: true, protonvpn: true, protonvpn_login: true }];
	case 'home-ui.tailscale_status': return [0, { status: { BackendState: 'Running', Self: { HostName: 'home-router', TailscaleIPs: ['100.101.102.103'] }, Peer: { a: { ID: 'n1', HostName: 'cottage', TailscaleIPs: ['100.99.1.2'], ExitNodeOption: true, Online: true }, b: { ID: 'n2', HostName: 'old-pc', TailscaleIPs: ['100.99.1.3'], ExitNodeOption: true, Online: false } } }, prefs: { AdvertiseRoutes: TS.routes, ExitNodeID: TS.exit || '' }, login_url: '' }];
	case 'home-ui.try': return [0, a.kind === 'dns' ? (/1\.2\.3\.4/.test(a.text) ? { ok: '', bad: a.text } : { ok: a.text, bad: '' }) : { answers: !NET.wgdead }];
	case 'home-ui.backup_fit': return [0, a.action === 'check' ? (NET.fit ? { same: false, from: 'spectrum,sax1v1k', here: 'askey,sbe1v1k', wifi: 'radio0 radio1', ports: 'eth0 lan4' } : { same: true }) : { ok: true, off: 'iptv', wifi: '' }];
	case 'home-ui.get_online': { if (a.action === 'start') { PV.on = Date.now(); return [0, { started: true }]; } const m = Date.now() - (PV.on || 0); if (!PV.on) return [0, { state: 'idle' }]; return [0, m < 4000 ? { state: 'running', step: 'It works. Turning on mwan3 again…', done: 1, of: 3 } : { ok: true, message: 'You\'re online. This breaks the internet and stays off: CrowdSec.', off: 'CrowdSec', back: 'mwan3, banIP' }]; }
	case 'home-ui.tailscale':
		if (a.action === 'use_exit') { TS.exit = a.routes ? 'n1' : ''; return [0, a.routes === '100.99.1.3' ? { error: 'The internet does not work through that device, so your own line is used again.' } : { ok: true }]; }
		if (a.action === 'set') { TS.routes = (a.routes ? a.routes.split(',') : []).concat(a.exit_node ? ['0.0.0.0/0'] : []); return [0, { ok: true }]; }
		if (a.action === 'up') return [0, { ok: true, login_url: '' }];
		return [0, { ok: true }];
	case 'home-ui.neigh': return [0, { alive: NET.alive || '', neigh: (NET.more || '') + Object.entries(clients).map(([m, c]) => `${c.ip} dev br-lan lladdr ${m} ${c.wired && c.name === 'nas' ? 'STALE' : 'REACHABLE'}`).join('\n') + (NET.strays || []).filter(x => !(PLUS.forgot || []).includes(x.mac)).map(x => `\nfe80::${x.mac.slice(-5)} dev br-lan lladdr ${x.mac} STALE`).join('') + '\n10.181.44.13 dev wwan0 lladdr 11:22:33:44:55:66 REACHABLE' + ((PLUS.forgot || []).includes('7a:11:22:33:44:55') ? '' : '\n192.168.1.77 dev br-lan lladdr 7a:11:22:33:44:55 STALE'), fdb_ok: true, fdb: Object.entries(clients).filter(([, c]) => c.wired && c.name !== 'nas').map(([m]) => m).join('\n') }];
	case 'home-ui.modem_status': if (ENV.SIMPLE_MODEM) return [0, { simple: { carrier: 'Example Mobile', state: 'connected', tech: 'lte', quality: 64, registration: 'home', lte: { rsrp: -95, rsrq: -11, sinr: 12.4 }, ip: '10.20.30.40', imei: '350000000000001', model: 'EM7455' } }];
		/* falls through */
	case 'home-ui.modem_status__mm': return [0, {
		modem: { modem: { generic: { manufacturer: 'Askey', model: 'NMQ2210', state: 'connected', 'access-technologies': ['lte', '5gnr'], 'signal-quality': { value: '72', recent: 'yes' }, bearers: ['/org/freedesktop/ModemManager1/Bearer/0'] },
			'3gpp': { 'operator-name': 'Rogers', imei: '359876543210987', 'registration-state': 'roaming' } } },
		signal: { modem: { signal: { '5g': { rsrp: '-94.00', rsrq: '-11.00', snr: '8.50' }, lte: { rsrp: '-88.00', rsrq: '-9.00', snr: '12.00' } } } },
		bearer: { bearer: { 'ipv4-config': { address: '10.181.44.12' } } } }];
	case 'home-ui.modem_list': return [0, { modems: [{ path: '/org/freedesktop/ModemManager1/Modem/0', device: '/sys/devices/.../0000:01:00.0', model: 'NMQ2210', manufacturer: 'Askey' }] }];
	case 'home-ui.esim_status': {
		if (esim.job.state === 'running' && Date.now() > esim.until) {
			const act = esim.job.action;
			if (act === 'enable') esim.profiles.payload.data.forEach(p => p.profileState = p.iccid === esim.iccid ? 'enabled' : 'disabled');
			esim.job = { state: 'done', action: act, result: { type: 'lpa', payload: { code: 0, message: 'success', data: null } } };
		}
		return [0, { job: esim.job, profiles: esim.profiles }];
	}
	case 'home-ui.esim': esim.job = { state: 'running', action: a.action, step: a.action === 'download' ? 'Downloading profile from smdp (this can take a minute)' : 'Reading eSIM profiles' }; esim.until = Date.now() + 5000; esim.iccid = a.iccid; return [0, { started: true }];
	case 'home-ui.tailscale_status': return [0, { status: { BackendState: 'Running', Self: { HostName: 'cbe1v1k', TailscaleIPs: ['100.101.12.5'] } }, prefs: { AdvertiseRoutes: ['192.168.1.0/24'] }, login_url: '' }];
	case 'home-ui.tailscale': return [0, { ok: true }];
	case 'home-ui.wg_keys': return [0, { private: a.private || 'UIJWZ0vU4ZHKqHtq1u6Yt7eqQ7Ut1mJ5Mh2lJc8M4m0=', public: 'Gq4cLx2lXy0Jp6RaJfQWz5rJ8i2pTgq9n9V6u8bCq3s=' }];
	case 'home-ui.wg_status': return [0, { dump: `vpn\tPRIV\tPUB\t0\toff\nvpn\txTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=\t(none)\t203.0.113.7:51820\t0.0.0.0/0,::/0\t${Math.floor(Date.now() / 1000) - 40}\t512000000\t42000000\t25` }];
	case 'home-ui.log': return [0, { log: 'Mon Oct 12 21:00:01 2026 daemon.info ModemManager[1234]: <info> modem is connected\nMon Oct 12 21:00:05 2026 user.notice cbe-led: status: white (wwan0)\nMon Oct 12 21:01:12 2026 daemon.info hostapd: wl0.0-ap0: STA a4:c3:f0:11:22:33 WPA: pairwise key handshake completed (RSN)' }];
	case 'home-ui.self_update': return [0, { ok: true, old: '1.2.2', new: '1.3.0' }];
	case 'home-ui.fan_status': if (BOARD.startsWith('spectrum')) return [0, { available: true, kind: 'pwm', soft: true, mode: fan.mode, speed: fan.speed, safety_temp: 85, pwm: fan.mode === 'manual' ? Math.round(fan.speed * 2.55) : 153, rpm: fan.mode === 'manual' ? Math.round(fan.speed * 55) : 3420,
		temps: [{ name: 'cpu0-thermal', temp: 71200 }, { name: 'cpu1-thermal', temp: 70900 }, { name: 'nss-top-thermal', temp: 68000 }, { name: 'wcss-phyb-thermal', temp: 66000 }] }];
		return [0, { available: true, mode: fan.mode, speed: fan.speed, safety_temp: 85, pwm: fan.mode === 'manual' ? Math.round(fan.speed * 2.55) : 72,
		temps: [{ name: 'cpu0-thermal', temp: 58200 }, { name: 'cpu1-thermal', temp: 57900 }, { name: 'top-glue-thermal', temp: 61400 }, { name: 'nss-top-thermal', temp: 63000 }, { name: 'ddrss-thermal', temp: 49000 }, { name: 'ath12k_hwmon 0001:01:00.0', temp: 71000 }, { name: 'ath12k_hwmon 0002:01:00.0', temp: 66000 }] }];
	case 'home-ui.fan_set': fan.mode = a.mode; fan.speed = a.speed; return [0, { ok: true }];
	case 'home-ui.flush_device': case 'home-ui.led_test': case 'home-ui.led_set': case 'home-ui.restart_service': return [0, { ok: true }];
	case 'luci-rpc.getWirelessDevices': return [0, wirelessStatus()];
	case 'network.wireless.status': return [6];
	case 'unused.network.wireless.status': { const w = wirelessStatus(); for (const r of Object.values(w)) for (const i of r.interfaces) delete i.iwinfo; return [0, w]; }
	case 'home-ui.wifi_info': { const w = wirelessStatus(); const o = {}; for (const r of Object.values(w)) for (const i of r.interfaces) { const iw = i.iwinfo; const width = (r.config.htmode || '').replace(/\D/g, ''); o[i.ifname] = `Interface ${i.ifname}\n\tifindex 9\n\ttype AP\n\tssid ${i.config.ssid}\n\tchannel ${iw.channel} (${iw.frequency} MHz), width: ${width} MHz, center1: ${iw.frequency} MHz\n\ttxpower ${iw.txpower}.00 dBm`; } const st = wirelessStatus(); for (const r of Object.values(st)) for (const i of r.interfaces) delete i.iwinfo; return [0, { status: st, iw: o }]; }
	case 'luci-rpc.getDHCPLeases': return [0, { dhcp_leases: Object.entries(clients).filter(([, c]) => c.name !== 'nas' && !c.nolease).map(([m, c]) => ({ macaddr: m, ipaddr: c.ip, hostname: c.name, expires: 30000 })).concat((NET.strays || []).filter(x => x.ip && !(PLUS.forgot || []).includes(x.mac)).map(x => ({ macaddr: x.mac, ipaddr: x.ip, hostname: x.name, expires: 9000 }))), dhcp6_leases: [] }];
	case 'luci-rpc.getHostHints': { const o = {}; for (const [m, c] of Object.entries(clients)) o[m.toUpperCase()] = { ipaddrs: [c.ip], name: c.name }; for (const x of NET.strays || []) if (x.name) o[x.mac.toUpperCase()] = { ipaddrs: [], name: x.name }; return [0, o]; }
	case 'luci-rpc.getNetworkDevices': return [0, { eth0: {}, lan1: {}, lan2: {}, lan3: {}, 'br-lan': {}, wwan0: {}, lo: {} }];
	case 'iwinfo.assoclist': {
		const r = +((a.device.match(/wl(\d)/) || [])[1]);
		return [0, { results: Object.entries(clients).filter(([, c]) => !c.wired && c.radio === r).map(([m, c]) => ({ mac: m.toUpperCase(), signal: c.signal, connected_time: 3600, inactive: 10, rx: { rate: c.rate, mhz: c.mhz, eht: true, nss: 2 }, tx: { rate: c.txrate, mhz: c.mhz } })) }];
	}
	case 'iwinfo.info': { const w = wirelessStatus(); const r = w['radio' + ((a.device.match(/wl(\d)/) || a.device.match(/radio(\d)/) || [])[1])]; return [0, Object.assign({}, r && r.interfaces[0] && r.interfaces[0].iwinfo, NET.oldwifi ? { htmodes: ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80'] } : {})]; }
	case 'iwinfo.freqlist': return [0, freqlist(a.device)];
	case 'iwinfo.txpowerlist': return [0, { results: [0, 5, 10, 15, 20, 23].map(d => ({ dbm: d, mw: Math.round(10 ** (d / 10)) })) }];
	case 'network.device.status': { bytes.rx += 2e6 + Math.random() * 18e6; bytes.tx += 3e5 + Math.random() * 3e6; return [0, { statistics: { rx_bytes: bytes.rx, tx_bytes: bytes.tx } }]; }
	case 'network.interface.dump': return [0, ifaceDump()];
	case 'system.board': return [0, { hostname: uci.system.cfg20.hostname, model: BOARD.includes('cbe') ? 'Askey CBE1V1K' : 'Askey SBE1V1K', board_name: BOARD, kernel: '6.18.55', release: { description: 'OpenWrt SNAPSHOT r36916-b1d5406cab' } }];
	case 'system.info': return [0, { uptime: 505, load: [3000, 4000, 5000], memory: { total: 1928000000, free: 1300000000, available: 1460000000 } }];
	case 'system.validate_firmware_image': return [0, { valid: true, forceable: true, allow_backup: true }];
	case 'luci.getTimezones': return [0, { 'UTC': { tzstring: 'UTC0' }, 'Europe/Paris': { tzstring: 'CET-1CEST,M3.5.0,M10.5.0/3' }, 'America/Vancouver': { tzstring: 'PST8PDT,M3.2.0,M11.1.0' }, 'Asia/Hong Kong': { tzstring: 'HKT-8' } }];
	case 'luci.setPassword': return [0, { result: true }];
	case 'file.exec': return [0, { code: 0, stdout: '' }];
	case 'file.remove': return [0];
	}
	if (object === 'home-ui' && method === 'plus') return [0, plus(a)];
	if (object === 'home-ui' && method === 'asu') return [0, asu(a)];
	if (object.startsWith('network.interface.')) return [0];
	return [3];
}

/* 3.4.x features (More → Home network extras, firmware update), for the demo and the tests */
const NOW = () => Math.floor(Date.now() / 1000);
const PLUS = { mesh: false };
function hist(base) { const t = NOW() - NOW() % 3600, p = []; let rx = 0, tx = 0; for (let i = 168; i >= 0; i--) { const h = (t / 3600 - i) % 24; const k = h >= 18 && h <= 23 ? 3 : h >= 1 && h <= 6 ? 0.1 : 1; rx += base * k * (0.5 + Math.random()); tx += base * 0.1 * k; p.push([t - i * 3600, rx, tx]); } return p; }
function plus(a) {
	if (a.action === 'line') { const n = Math.floor(Date.now() / 1000), l = []; for (let i = 600; i > 0; i--) { const j = Math.random(), bad = i > 60 && i < 95; l.push([n - i * 60, (1 + j).toFixed(1), 0, bad ? (60 + j * 90).toFixed(1) : (8 + j * 3).toFixed(1), bad ? (j > 0.5 ? 20 : 0) : 0, bad ? (70 + j * 90).toFixed(1) : (14 + j * 4).toFixed(1), bad ? (j > 0.4 ? 20 : 0) : 0].join(' ')); } return { enabled: true, gw: '192.168.2.1', hop: '96.10.1.1', data: NET.noline ? '' : l.join('\n') }; }
	if (a.action === 'phones') return { phones: PV.phones || (PV.phones = [{ id: '8891fb3c', name: 'Google Pixel 9' }]) };
	if (a.action === 'phone-remove') { PV.phones = (PV.phones || []).filter(p => p.id !== a.a); return { ok: true }; }
	if (a.action === 'phone-test') return { ok: true };
	switch (a.action) {
	case 'screentime': return { devices: [{ mac: 'de:ad:be:ef:00:07', name: 'Emma-tablet', limit: 120, used: 47 }, { mac: 'a4:c3:f0:11:22:33', name: 'Phone', limit: 0, used: 95 }] };
	case 'conns': return { conns: [
		{ p: 'tcp', s: '192.168.1.20', sp: '51544', d: '142.250.80.46', dp: '443', b: 18233344, st: 'ESTABLISHED', n: 'Phone' },
		{ p: 'udp', s: '192.168.1.20', sp: '41012', d: '1.1.1.1', dp: '53', b: 2048, st: '', n: 'Phone' },
		{ p: 'tcp', s: '192.168.1.31', sp: '60122', d: '52.94.236.248', dp: '443', b: 734003200, st: 'ESTABLISHED', n: 'Living-room-TV' },
		{ p: 'tcp', s: '192.168.1.44', sp: '49180', d: '157.240.3.35', dp: '443', b: 4404019, st: 'ESTABLISHED', n: 'Emma-tablet' }], total: 4 };
	case 'bwhist': return { nlbw: true, devices: [{ mac: 'aa:bb:cc:00:00:31', name: 'Living-room-TV', points: hist(9e8) }, { mac: 'a4:c3:f0:11:22:33', name: 'Phone', points: hist(1.2e8) }, { mac: 'de:ad:be:ef:00:07', name: 'Emma-tablet', points: hist(6e7) }] };
	case 'mwan-status': return { installed: true, enabled: false, primary: '', backup: '', mode: '', ifaces: [] };
	case 'geo-status': return { installed: false, enabled: false, countries: '', both: false, status: '' };
	case 'usb-status': return { installed: true, automount: true, disks: [{ dev: '/dev/sda1', path: '/mnt/sda1', fs: 'exfat', total: 256e9, free: 190e9, shared: true, name: 'usb', guest: false, user: 'home' }] };
	case 'aps': return { routers: [{ ip: '192.168.1.2', name: 'Upstairs-AP', luci: true, home: true }], mesh: PLUS.mesh ? [{ mac: 'b6:52:46:c7:44:61', signal: -52, via: 'phy1-mesh0', link: 'ESTAB', ip: '192.168.1.2', name: 'Upstairs-AP' }] : [] };
	case 'mesh-status': return { wpad_mesh: true, role: PLUS.mesh ? 'main' : '',
		radios: [{ name: 'radio0', band: '2g', channel: '1', mesh_ok: true, uplink: false }, { name: 'radio1', band: '5g', channel: '36', mesh_ok: true, uplink: false }],
		meshes: PLUS.mesh ? [{ section: 'home_ui_mesh_radio1', id: PLUS.mesh, radio: 'radio1', code: `mesh1|${PLUS.mesh}|••••••••|36|5g|80|Home%20WiFi|••••••••|sae-mixed` }] : [],
		members: PLUS.mesh ? [{ me: true, role: 'main', name: uci.system.cfg20.hostname, ip: '192.168.1.1' }, { mac: 'b6:52:46:c7:44:61', ip: '192.168.1.2', name: 'Upstairs-AP', role: 'node', direct: true, signal: -52, link: 'ESTAB' }] : [] };
	case 'mesh-create': PLUS.mesh = a.b || 'home-mesh'; return { ok: true, code: `mesh1|${PLUS.mesh}|••••••••|36|5g|80|Home%20WiFi|••••••••|sae-mixed` };
	case 'mesh-leave': PLUS.mesh = false; return { ok: true };
	case 'forget': {	// 3.2.6: lease, saved name and the device's own rules
		const ms = String(a.a || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
		if (!ms.length || ms.some(m => !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(m))) return { error: 'not a device address' };
		if (NET.breaks === 'forget') return { ok: true };
		for (const m of ms) { delete clients[m]; PLUS.forgot = (PLUS.forgot || []).concat(m); }
		for (const [k, v] of Object.entries(uci.dhcp || {})) if (v['.type'] === 'host' && String(v.mac || '').toLowerCase().split(' ').some(x => ms.includes(x))) delete uci.dhcp[k];
		for (const [k, v] of Object.entries(uci.firewall || {})) if (v['.type'] === 'rule' && /^(Pause internet|Time limit|Boost:)/.test(v.name || '') && [].concat(v.src_mac || []).every(x => ms.includes(String(x).toLowerCase()))) delete uci.firewall[k];
		return { ok: true };
	}
	case 'speed-prep': return { ok: true, mb: 32 };
	case 'job': return { state: 'done' };
	default: return { ok: true };
	}
}
function asu(a) {
	if (a.action === 'check' && NET.asu === 'snaponly') return { current: 'SNAPSHOT', revision: 'r37940-52d877e4d8', snapshot: true, latest: '25.12.7', not_yet: '25.12.7', snapshot_ok: true, snapshot_revision: 'r39757-cf35f8e669', profile: 'askey_sbe1v1k', packages: 189, server: 'https://sysupgrade.openwrt.org' };
	if (a.action === 'check') return { current: 'SNAPSHOT r38259-7b46f9593e', revision: 'r38259-7b46f9593e', snapshot: true, latest: '25.12.2', newer_branch: '25.12.2', latest_same_branch: 'SNAPSHOT', target: 'qualcommax/ipq807x', profile: 'askey_cbe1v1k', packages: 41, server: 'sysupgrade.openwrt.org', versions: ['25.12.2', '25.12.1', '24.10.5'] };
	if (a.action === 'build') { PV.asu = Date.now(); return { ok: true }; }
	if (a.action === 'status') return PV.asu && Date.now() - PV.asu < 8000 ? { state: 'running', step: 'The update server is building the firmware with your apps…' } : { state: 'error', error: 'This is a demo: no firmware is built.' };
	return { ok: true };
}

// the demo keeps its pretend router across page reloads (sessionStorage): these copy it out and back
function dump() { return JSON.stringify({ uci, PV, PLUS }); }
function load(txt) {
	try {
		const o = JSON.parse(txt);
		for (const k of Object.keys(uci)) delete uci[k];
		Object.assign(uci, o.uci); Object.assign(PV, o.PV); Object.assign(PLUS, o.PLUS);
	} catch (e) { }
}
const api = { ubus, SID, uci, NET, WATCH, PV, clients, dump, load };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MockRouter = api;
})(typeof window !== 'undefined' ? window : globalThis);
