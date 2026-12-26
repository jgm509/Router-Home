/* Router Home: internet connections, mobile/eSIM, DNS, VPN */
'use strict';

const Net = (() => {
	const { h, uci, call } = App;

	function friendly(i, cfg) {
		const p = i.proto || (cfg && cfg.proto);
		const n = i.interface || (cfg && cfg['.name']);
		if (Data.isModemProto(p)) return '5G modem' + (n !== 'wwan' && n !== 'modem' ? ` (${n})` : '');
		if (p === 'wireguard') return `VPN · ${n}`;
		if (n === 'wan') return 'WAN port';
		if (n === 'wan6') return 'WAN port · IPv6';
		if (n === 'lan') return 'Home network';
		if (n === 'tailscale') return 'Tailscale';
		if (cfg && cfg.home_ui_label) return cfg.home_ui_label;	/* 3.2.6: a network made in Networks ("Game", not "net") */
		if (/^wwan/.test(n || '') && (p === 'dhcp' || p === 'static')) return 'WiFi uplink' + (n !== 'wwan' ? ` (${n})` : '');
		return n;
	}

	function ipv4(i) {
		const a = (i['ipv4-address'] || [])[0];
		return a ? `${a.address}/${a.mask}` : '';
	}

	async function addToZone(zoneName, network) {
		const fw = await uci.load('firewall');
		const z = uci.sections(fw, 'zone').find(s => s.name === zoneName);
		if (!z) return false;
		const nets = [].concat(z.network || []).join(' ').split(/\s+/).filter(Boolean);
		if (!nets.includes(network)) { nets.push(network); await uci.set('firewall', z['.name'], { network: nets }); }
		return true;
	}
	async function removeFromZones(network) {
		const fw = await uci.load('firewall');
		for (const z of uci.sections(fw, 'zone')) {
			const nets = [].concat(z.network || []).join(' ').split(/\s+/).filter(Boolean);
			if (nets.includes(network)) await uci.set('firewall', z['.name'], { network: nets.filter(n => n !== network) });
		}
	}
	/* Kill switch: the VPN gets a firewall zone of its own, and your networks may go there instead of to the internet
	 * line. Nothing leaks when the VPN is down, because the way past it is closed (IPv4 and IPv6). */
	async function killSwitch(n, on) {
		const [fw, net] = await Promise.all([uci.load('firewall'), uci.load('network')]);
		const fwds = uci.sections(fw, 'forwarding'), wan = uci.sections(fw, 'zone').find(z => z.name === 'wan');
		if (!wan) throw new Error('This router has no “wan” zone in its firewall');
		if (on) {
			const zone = ('ks' + n).replace(/[^A-Za-z0-9_]/g, '').slice(0, 11), srcs = [...new Set(fwds.filter(f => f.dest === 'wan' && f.enabled !== '0' && f.src !== zone).map(f => f.src))];
			const nets = [].concat(wan.network || []).join(' ').split(/\s+/).filter(x => x && x !== n);
			await uci.set('firewall', wan['.name'], { network: nets });
			const z = { name: zone, network: [n], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1', mtu_fix: '1', home_ui_ks: n };
			if ([].concat((net[n] || {}).addresses || []).join(' ').includes(':')) z.masq6 = '1';
			await uci.add('firewall', 'zone', z);
			for (const s of srcs) await uci.add('firewall', 'forwarding', { src: s, dest: zone, home_ui_ks: n });
			for (const f of fwds) if (f.dest === 'wan' && f.enabled !== '0') await uci.set('firewall', f['.name'], { enabled: '0', home_ui_ks_off: n });
		} else {
			for (const f of fwds) { if (f.home_ui_ks === n) await uci.remove('firewall', f['.name']); else if (f.home_ui_ks_off === n) await uci.unset('firewall', f['.name'], ['enabled', 'home_ui_ks_off']); }
			for (const z of uci.sections(fw, 'zone')) if (z.home_ui_ks === n) await uci.remove('firewall', z['.name']);
			const nets = [].concat(wan.network || []).join(' ').split(/\s+/).filter(Boolean);
			if (!nets.includes(n)) await uci.set('firewall', wan['.name'], { network: nets.concat(n) });
		}
	}
	function freeName(netcfg, base) {
		if (!netcfg[base]) return base;
		for (let i = 2; ; i++) if (!netcfg[base + i]) return base + i;
	}
	async function lanSubnet() {
		const ifs = await Data.interfaces();
		const lan = ifs.find(i => i.interface === 'lan');
		const a = lan && (lan['ipv4-address'] || [])[0];
		if (!a) return '192.168.1.0/24';
		const parts = a.address.split('.').map(Number), m = a.mask;
		const ipn = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
		const net = m ? (ipn & ((0xffffffff << (32 - m)) >>> 0)) >>> 0 : 0;
		return [(net >>> 24) & 255, (net >>> 16) & 255, (net >>> 8) & 255, net & 255].join('.') + '/' + m;
	}

	/* ---------- addresses ---------- */
	const list = v => [].concat(v || []).join(' ').split(/\s+/).filter(Boolean);
	const validIp = a => /^\d{1,3}(\.\d{1,3}){3}$/.test(a || '') && a.split('.').every(x => +x <= 255);
	const ip2n = a => a.split('.').reduce((n, x) => n * 256 + (+x), 0);
	const n2ip = n => [24, 16, 8, 0].map(s => Math.floor(n / 2 ** s) % 256).join('.');
	/* "255.255.255.0", "24" or "/24" -> 24; null when it isn't a mask */
	function maskBits(m) {
		m = String(m == null ? '' : m).trim().replace(/^\//, '');
		if (/^\d{1,2}$/.test(m)) return +m <= 32 ? +m : null;
		if (!validIp(m)) return null;
		const b = ip2n(m).toString(2).padStart(32, '0');
		return !/^1*0*$/.test(b) ? null : b.indexOf('0') < 0 ? 32 : b.indexOf('0');
	}
	const bitsMask = b => n2ip(b ? 2 ** 32 - 2 ** (32 - b) : 0);
	/* first and last number of the range an address is in */
	function range(ip, bits) { const size = 2 ** (32 - bits), a = Math.floor(ip2n(ip) / size) * size; return [a, a + size - 1]; }
	/* "192.168.1.1/24" -> { ip, bits }; bits when there is none: 32 */
	function cidr(s, bits) { const [ip, b] = String(s).split('/'); return { ip, bits: b != null && b !== '' ? +b : bits == null ? 32 : bits }; }
	function overlap(a, b) {
		a = cidr(a); b = cidr(b);
		if (!validIp(a.ip) || !validIp(b.ip)) return false;
		const [a0, a1] = range(a.ip, a.bits), [b0, b1] = range(b.ip, b.bits);
		return a0 <= b1 && b0 <= a1;
	}
	/* the addresses in an interface's settings: "option" or "list" (OpenWrt 25.12), with or without /24 */
	const addrsOf = cfg => list(cfg && cfg.ipaddr).map(a => cidr(a, maskBits(cfg.netmask) == null ? 24 : maskBits(cfg.netmask))).filter(a => validIp(a.ip));

	const isVpn = p => /^(wireguard|amneziawg|openvpn|openconnect|vpnc|openfortivpn|sstp|softether|tailscale|zerotier|unet|xfrm)$|^(gre|vti)/.test(p || '');

	/* every address range the router knows about: home, separate networks, internet lines, VPNs (also the
	 * networks behind them), Docker: [{ name, label, cidr }] */
	async function ranges(netcfg, ifaces) {
		const [nc, ifs, devs] = await Promise.all([netcfg || uci.load('network'), ifaces || Data.interfaces(), call('luci-rpc', 'getNetworkDevices')]);
		const out = [], seen = new Set();
		const add = (name, label, ip, bits) => {
			const c = `${ip}/${bits}`;
			if (!validIp(ip) || !(bits >= 8) || /^(127|0)\./.test(ip) || seen.has(name + c)) return;
			seen.add(name + c); out.push({ name, label, cidr: c, ip, bits });
		};
		for (const i of uci.sections(nc, 'interface')) {
			const n = i['.name'], label = friendly({ interface: n, proto: i.proto }, i);
			for (const a of addrsOf(i)) add(n, label, a.ip, a.bits);
			for (const a of list(i.addresses)) { const c = cidr(a); add(n, label, c.ip, c.bits); }
			if (isVpn(i.proto)) for (const p of uci.sections(nc, `${i.proto}_${n}`)) for (const a of list(p.allowed_ips)) { const c = cidr(a); add(n, label, c.ip, c.bits); }
		}
		const own = new Set();
		for (const i of ifs) {
			for (const d of [i.device, i.l3_device]) if (d) own.add(d);
			for (const a of i['ipv4-address'] || []) add(i.interface, friendly(i, nc[i.interface]), a.address, a.mask);
		}
		for (const d in devs || {}) if (!own.has(d)) for (const a of (devs[d] && devs[d].ipaddrs) || [])
			add(d, /^docker|^br-[0-9a-f]{12}$/.test(d) ? 'Docker' : /^tailscale/.test(d) ? 'Tailscale' : d, a.address, maskBits(a.netmask) || 32);
		return out;
	}
	/* a free home-style range, as the router's own address in it */
	function freeNet(used) {
		const free = a => !used.some(u => overlap(u.cidr, a + '/24'));
		for (let t = 10; t <= 250; t += 10) if (free(`192.168.${t}.1`)) return `192.168.${t}.1`;
		for (let t = 1; t < 255; t++) if (free(`10.77.${t}.1`)) return `10.77.${t}.1`;
		return null;
	}

	/* the interfaces that bring the internet in (the wan zone, without VPNs) */
	async function lines(netcfg) {
		const fw = await uci.load('firewall');
		const z = uci.sections(fw, 'zone').find(s => s.name === 'wan') || {};
		return list(z.network).filter(n => netcfg[n] && !isVpn(netcfg[n].proto));
	}
	/* A VPN that carries everything needs its own place in the route list. With the same priority as the internet
	 * line it replaces the line's route: when the VPN stops, no way out is left. So: the VPN 5, the lines 10, 20… */
	const VPN_METRIC = '5';
	const metricOf = c => +(c && c.metric) || 0;
	async function vpnClash(netcfg, vpn) { return (await lines(netcfg)).filter(n => netcfg[n].proto !== 'dhcpv6').some(n => metricOf(netcfg[n]) === metricOf(vpn)); }
	async function roomForVpn(netcfg) {
		const ups = (await lines(netcfg)).filter(n => netcfg[n].proto !== 'dhcpv6');
		if (ups.every(n => metricOf(netcfg[n]) > +VPN_METRIC)) return;
		ups.sort((a, b) => metricOf(netcfg[a]) - metricOf(netcfg[b]));
		for (let i = 0; i < ups.length; i++) await uci.set('network', ups[i], { metric: String((i + 1) * 10) });
	}

	return { friendly, ipv4, addToZone, removeFromZones, freeName, killSwitch, lanSubnet, list, validIp, ip2n, n2ip, maskBits, bitsMask, range, cidr, overlap, addrsOf, isVpn,
		ranges, freeNet, lines, VPN_METRIC, vpnClash, roomForVpn };
})();

App.register('network', {
	async render(page, args) {
		const sub = args[0];
		if (sub === 'mobile') return renderMobile(page);
		if (sub === 'dns') return renderDns(page);
		if (sub === 'vpn') return renderVpn(page);
		if (sub === 'usage') return renderUsage(page);
		if (sub === 'lans') return Lans.render(page);
		if (sub === 'check') return Diag.render(page);
		if (sub === 'clashes') return Diag.clashes(page);
		if (sub === 'adguard') return Agh.render(page, args);
		if (sub === 'firewall') return Firewall.render(page);
		if (sub === 'security') return Firewall.renderSecurity(page);
		if (sub === 'people') return People.render(page);
		if (sub === 'qos') return Qos.render(page);
		if (sub === 'ddns') return Ddns.render(page);
		return renderOverview(page);
	}
});

function backLink(label) {
	const [bh, bl] = App.backTo('#/network', label || 'Interfaces');
	return App.h('a', { href: bh, class: 'hint back-link' }, App.icon('back'), bl);
}

/* ======================= overview ======================= */

async function renderOverview(page) {
	const { h, row, group, sectionTitle, every, uci, fmt } = App;
	const conns = h('div', h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }));
	const pg = path => App.pagesIn('internet').concat(App.pagesIn('fix'), App.pagesIn('usage')).find(p => p[2] === path);
	const more = ['network/check', 'network/mobile', 'network/usage'].map(pg).filter(Boolean).map(p => App.pageRow(p))
		.concat(App.GROUPS.filter(g => ['internet', 'privacy', 'nets'].includes(g[0])).map(g => row({ icon: g[3], label: g[1], sub: g[2], href: '#/more/' + g[0] })));
	page.append(
		h('h1', { class: 'page-title' }, 'Interfaces'),
		App.info.ap ? App.note(h('span', `This router works as an access point: the main router${App.info.ap_main ? ' (' : ''}`, App.info.ap_main ? h('a', { href: 'http://' + App.info.ap_main, target: '_blank', rel: 'noopener' }, App.info.ap_main) : '', `${App.info.ap_main ? ')' : ''} gives out addresses and does the firewall. Pages that only make sense there are hidden here.`)) : null,
		sectionTitle(['Connections', App.explain('Connections', 'The connection marked “In use” carries your traffic. Another one takes over when that connection drops (cable out, modem off).', 'To also switch when your provider fails while the cable is fine, turn on More → Internet → Two internet lines.')], h('a', { class: 'link', href: '#', onclick: e => { e.preventDefault(); openAddConnection(load); } }, 'Add connection')),
		conns,
		sectionTitle('Settings'),
		group(...more.filter(Boolean))
	);

	async function load() {
		const [ifaces, netcfg] = await Promise.all([Data.interfaces(), uci.load('network')]);
		const up = Data.uplink(ifaces);
		/* 3.2.6: networks made in Networks (guest, smart home, "Game") are local networks like the home
		 * network, not internet connections: listed after it, by their own name, and opened in Networks */
		const ownNet = i => (netcfg[i.interface] || {}).home_ui_net === '1';
		const shown = ifaces.filter(i => i.interface !== 'loopback' && i.interface !== 'lan' && !ownNet(i) && !(i.interface || '').endsWith('_6') && !(i.interface || '').endsWith('_4'));
		const lan = ifaces.find(i => i.interface === 'lan');
		const rows = shown.map(i => {
			const cfg = netcfg[i.interface] || {};
			const state = i.up ? 'on' : (cfg.disabled === '1' || cfg.auto === '0' ? '' : 'warn');
			const subText = i.up ? [Data.PROTO_NAME[i.proto] || i.proto, Net.ipv4(i) || ((i['ipv6-address'] || [])[0] || {}).address, i.uptime ? 'for ' + fmt.duration(i.uptime) : ''].filter(Boolean).join(' · ')
				: (cfg.auto === '0' || cfg.disabled === '1' ? 'Stopped' : (ifaceErrorText(i) || 'Not connected'));
			return row({
				icon: Data.isModemProto(i.proto) ? 'antenna' : i.proto === 'wireguard' ? 'vpn' : 'globe',
				iconColor: i.up ? 'var(--online)' : null,
				label: Net.friendly(i, cfg), sub: subText,
				right: up && up.interface === i.interface ? h('span', { class: 'badge blue' }, 'In use') : h('span', { class: 'dot ' + state }),
				onClick: () => openInterface(i, cfg, load)
			});
		});
		if (lan) rows.push(row({ icon: 'home', label: 'Home network', sub: `Router address ${Net.ipv4(lan)}`, onClick: () => openInterface(lan, netcfg.lan || {}, load) }));
		for (const i of ifaces.filter(ownNet)) {
			const cfg = netcfg[i.interface] || {};
			rows.push(row({ icon: 'wifi', label: cfg.home_ui_label || i.interface, sub: `Separate network · router address ${Net.ipv4(i) || cfg.ipaddr || '—'}`,
				right: h('span', { class: 'dot ' + (i.up ? 'on' : 'warn') }), href: '#/network/lans' }));
		}
		conns.replaceChildren(group(...rows));
	}
	every(10000, load);
}

function openInterface(i, cfg, reload) {
	const { h, row, group, field, input, password, select, toggle, btn, busy, uci, rpc, call, sheet, confirm, toast, fmt, sectionTitle, hint, note, sleep } = App;
	const name = i.interface;
	const p = i.proto || cfg.proto;
	const core = ['lan', 'wan', 'wan6', 'loopback'].includes(name);
	const dns = [].concat(i['dns-server'] || []);
	const route4 = (i.route || []).find(r => r.target === '0.0.0.0' && r.mask === 0);

	sheet(Net.friendly(i, cfg), close => {
		const editor = settingsEditor(p, cfg, name);
		const PRIO = [['', 'Normal'], ['10', 'Main connection'], ['20', 'Backup (used only if the main one fails)'], ['30', 'Last resort']];
		if (cfg.metric && !PRIO.some(x => x[0] === cfg.metric)) PRIO.push([cfg.metric, `Priority ${cfg.metric}`]);
		const metric = select(PRIO, cfg.metric || '', {});
		const saveBtn = btn('Save', () => busy(saveBtn, async () => {
			const vals = await editor.values();
			if (name === 'lan' && p === 'static') {
				const from = Net.addrsOf(cfg)[0], to = editor.parse();
				if (from && (from.ip !== to.ip || from.bits !== to.bits)) return moveHome(from, to, vals);
			}
			if (!core || name === 'wan' || name === 'wan6') vals.metric = metric.value || undefined;
			await uci.set('network', name, vals);
			if (!metric.value && cfg.metric) await uci.unset('network', name, ['metric']);
			for (const k of editor.unset || []) if (cfg[k] != null && vals[k] == null) await uci.unset('network', name, [k]);
			if (await uci.apply('Saving… this connection restarts')) { close(); reload(); }
		}));
		/* a new router address: every device at home moves with it */
		async function moveHome(from, to, vals) {
			const used = await Net.ranges(null, null), mine = [name, i.device, i.l3_device];
			const hit = used.find(u => !mine.includes(u.name) && Net.overlap(u.cidr, `${to.ip}/${to.bits}`));
			if (hit) throw new Error(`“${hit.label}” already uses these addresses (${hit.cidr}). Two networks can't share them. Free: ${Net.freeNet(used)}.`);
			if (!await confirm(`Move the router to ${to.ip}?`, 'WiFi switches off and on, and every device gets a new address. Fixed addresses and port forwards move along. This page then opens at the new address. If no device gets there within 3 minutes, the old address comes back.', 'Move')) return;
			const lost = await stageLanMove(from, to);
			await uci.set('network', name, vals);
			for (const k of editor.unset || []) if (cfg[k] != null && vals[k] == null) await uci.unset('network', name, [k]);
			if (lost.length && !await confirm('Some fixed addresses don\'t fit', `The new network is smaller. These devices get a new automatic address: ${lost.join(', ')}.`, 'Go on')) { await uci.revertAll(); return; }
			if (await uci.apply('Moving…', { wait: 180, address: to.ip, watch: 'address', arg: `${to.ip}/${to.bits} ${from.ip}/${from.bits}` })) { close(); reload(); }
		}

		const restart = btn('Reconnect', () => busy(restart, async () => {
			await rpc('file', 'exec', { command: '/sbin/ifup', params: [name] });
			toast('Reconnecting…'); close(); setTimeout(reload, 3000);
		}), 'secondary');
		const stopStart = btn(i.up ? 'Stop' : 'Start', () => busy(stopStart, async () => {
			await rpc('file', 'exec', { command: i.up ? '/sbin/ifdown' : '/sbin/ifup', params: [name] });
			toast(i.up ? 'Stopped' : 'Starting…'); close(); setTimeout(reload, 2000);
		}), 'secondary');
		const del = !core ? btn('Delete connection', async () => {
			if (!await confirm(`Delete ${Net.friendly(i, cfg)}?`, 'Its settings are removed. You can add it again later.', 'Delete', true)) return;
			await busy(null, async () => {
				await Net.removeFromZones(name);
				if (p === 'wireguard') {
					const nc = await uci.load('network');
					for (const s of uci.sections(nc, 'wireguard_' + name)) await uci.remove('network', s['.name']);
				}
				const wl = await uci.load('wireless');
				for (const w of uci.sections(wl, 'wifi-iface'))
					if (w.mode === 'sta' && [].concat(w.network || []).join(' ').split(/\s+/).includes(name)) await uci.remove('wireless', w['.name']);
				await uci.remove('network', name);
				if (await uci.apply()) { close(); reload(); }
			});
		}, 'secondary small') : null;

		const wbox = h('div');
		uci.load('wireless').then(wl => {
			const sta = uci.sections(wl, 'wifi-iface').find(w => w.mode === 'sta' && [].concat(w.network || []).join(' ').split(/\s+/).includes(name));
			if (sta) wbox.replaceChildren(sectionTitle('WiFi network'), group(row({ icon: 'wifi', label: sta.ssid || '(no name)',
				sub: sta.disabled === '1' ? 'Turned off · tap to change' : 'Tap to change the network or password', onClick: () => { close(); openWifiUplink(reload, { name, sta, cfg }); } })));
		});
		return h('div',
			wbox,
			h('div', { class: 'group' }, h('dl', { class: 'kv' },
				h('dt', 'Status'), h('dd', i.up ? `Connected for ${fmt.duration(i.uptime)}` : (ifaceErrorText(i) || 'Not connected')),
				h('dt', 'Type'), h('dd', Data.PROTO_NAME[p] || p),
				Net.ipv4(i) ? [h('dt', 'Address'), h('dd', Net.ipv4(i))] : null,
				(i['ipv6-address'] || []).length ? [h('dt', 'IPv6'), h('dd', i['ipv6-address'].map(a => a.address).join(', '))] : null,
				(i['ipv6-prefix'] || []).length ? [h('dt', 'IPv6 prefix'), h('dd', i['ipv6-prefix'].map(a => `${a.address}/${a.mask}`).join(', '))] : null,
				route4 ? [h('dt', 'Gateway'), h('dd', route4.nexthop)] : null,
				dns.length ? [h('dt', 'DNS'), h('dd', dns.join(', '))] : null,
				(i.l3_device || i.device) ? [h('dt', 'Device'), h('dd', { class: 'mono' }, i.l3_device || i.device)] : null)),
			h('div', { class: 'btn-row' }, restart, name !== 'lan' ? stopStart : null),
			p === 'wireguard' ? note(h('span', 'Peers and keys for this VPN are on the ', h('a', { href: '#/network/vpn' }, 'VPN page'), '.')) : null,
			editor.node ? [sectionTitle('Settings'), editor.node] : null,
			name !== 'lan' && name !== 'loopback' && p !== 'wireguard' ? [sectionTitle(['Priority', App.explain('Priority',
				'When the router has more than one internet connection (cable, mobile, WiFi uplink), the one with the highest priority carries your traffic.',
				'The others stay connected in the background and take over when the main connection drops, then hand back when it returns.',
				'If the cable is fine but the provider has an outage, the router can\'t see that by itself: turn on More → Internet → Two internet lines for that.',
				{ rec: 'Make your fastest unlimited connection the main one and mobile data the backup.' })]), h('div', { class: 'group' }, field('Use this connection as', metric)),
				hint('Lower priority connections wait in the background and take over when the main one drops.')] : null,
			editor.node || name !== 'lan' ? h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), saveBtn) : null,
			del ? h('div', { class: 'btn-row', style: { justifyContent: 'center' } }, del) : null);
	});
}

/* settings form for each connection type. returns { node, values(), unset, device(port) } */
function settingsEditor(proto, cfg, name) {
	const { h, field, input, password, select, toggle, row, group, hint } = App;
	const list = v => [].concat(v || []).join(' ').split(/\s+/).filter(Boolean);
	const okDns = x => Net.validIp(x) || (x.includes(':') && /^[0-9a-fA-F:.]+$/.test(x));
	const readDns = el => el.value.trim().split(/[\s,]+/).filter(Boolean);

	/* which DNS servers come with this connection: the provider's, or others. Never none: then no device can
	 * open a website by name */
	const dnsPart = () => {
		const f = {};
		const peer = toggle(cfg.peerdns !== '0', () => { f.el.hidden = peer.checked; }, 'Use the provider\'s DNS');
		const dns = input({ value: list(cfg.dns).join(' '), placeholder: 'For example: 1.1.1.1 9.9.9.9' });
		f.el = field('DNS servers', dns); f.el.hidden = peer.checked;
		return { node: [row({ icon: 'dns', label: 'Use the provider’s DNS', sub: 'Turn off to use other servers. The DNS page can also choose them for all connections', right: peer }), f.el],
			values() {
				if (peer.checked) return { peerdns: '1' };
				const l = readDns(dns);
				if (!l.length || !l.every(okDns)) throw new Error('Enter at least one DNS server, for example 1.1.1.1. Without one, no website opens by name.');
				return { peerdns: '0', dns: l };
			} };
	};
	/* some providers want the connection inside a VLAN: "wan" becomes "wan.35" */
	const vlanPart = () => {
		const m = /^(.+)\.(\d+)$/.exec(cfg.device || '');
		const vid = input({ value: m ? m[2] : '', inputmode: 'numeric', placeholder: 'Usually empty' });
		const node = field('VLAN ID', vid);
		/* older routers with a switch chip: "eth0.2" is the WAN port itself there, not a VLAN of the provider */
		let sw = false;
		App.uci.load('network').then(nc => { if (App.uci.sections(nc, 'switch_vlan').length) { sw = true; node.hidden = true; } }).catch(() => {});
		return { node, base: m ? m[1] : cfg.device,
			device(port) {
				if (sw) return cfg.device || port;
				const v = vid.value.trim();
				if (!v) return port;
				if (!(/^\d+$/.test(v) && +v >= 1 && +v <= 4094)) throw new Error('The VLAN ID is a number from 1 to 4094');
				return `${port}.${+v}`;
			} };
	};
	const vlanHint = 'Some fibre and DSL providers need a VLAN ID (for example 7, 35 or 835). Leave it empty unless yours names one.';

	if (proto === 'static') {
		const cur = Net.addrsOf(cfg), first = cur[0] || {}, lan = name === 'lan';
		const ip = input({ value: first.ip || '', inputmode: 'decimal' });
		const mask = input({ value: first.ip ? Net.bitsMask(first.bits) : '255.255.255.0', inputmode: 'decimal' });
		const gw = input({ value: cfg.gateway || '', inputmode: 'decimal', placeholder: lan ? 'Leave empty' : 'The provider\'s router' });
		const dns = input({ value: list(cfg.dns).join(' '), placeholder: lan ? 'Leave empty' : 'For example: 1.1.1.1 9.9.9.9' });
		const parse = () => {
			let [a, b] = ip.value.trim().split('/');
			const bits = Net.maskBits(b != null ? b : mask.value);
			if (!Net.validIp(a)) throw new Error('Enter an address like 192.168.1.1');
			if (bits == null || bits < 8 || bits > (lan ? 29 : 31)) throw new Error('Enter a netmask like 255.255.255.0');
			const [from, to] = Net.range(a, bits), n = Net.ip2n(a);
			if (bits < 31 && (n === from || n === to)) throw new Error(`${a} can't be used in this network. For example, ${Net.n2ip(from + 1)} can.`);
			return { ip: a, bits };
		};
		return {
			node: h('div', { class: 'group' }, field('Address', ip), field('Netmask', mask), field('Gateway', gw), field('DNS servers', dns)),
			unset: ['gateway', 'dns', 'netmask'],
			parse,
			async values() {
				const a = parse(), v = {};
				/* written the way it was: 25.12 keeps "192.168.1.1/24" in a list, older versions address and mask apart */
				if (Array.isArray(cfg.ipaddr) || String(cfg.ipaddr || '').includes('/')) v.ipaddr = [`${a.ip}/${a.bits}`, ...list(cfg.ipaddr).slice(1)];
				else { v.ipaddr = a.ip; v.netmask = Net.bitsMask(a.bits); }
				const g = gw.value.trim(), d = readDns(dns);
				if (g && !Net.validIp(g)) throw new Error('Enter a gateway like 192.168.1.254');
				if (!lan) {
					if (!g) throw new Error('Enter the gateway your provider gave you');
					if (!Net.overlap(`${g}/32`, `${a.ip}/${a.bits}`)) throw new Error('The gateway must be in the same network as the address');
					if (!d.length) throw new Error('Enter at least one DNS server, for example 1.1.1.1. With a fixed address, no provider sends one.');
				}
				if (!d.every(okDns)) throw new Error('Enter DNS servers as addresses, separated by spaces');
				if (g) v.gateway = g;
				if (d.length) v.dns = d;
				return v;
			}
		};
	}
	if (proto === 'pppoe') {
		const user = input({ value: cfg.username || '' });
		const [pw, peek] = password(cfg.password || '');
		const d = dnsPart(), v = vlanPart();
		return { node: h('div', h('div', { class: 'group' }, field('Username', user), field('Password', [pw, peek]), v.node, d.node), hint(vlanHint)),
			unset: ['dns'], device: v.device,
			async values() {
				if (!user.value.trim()) throw new Error('Enter the username from your provider');
				const o = Object.assign({ username: user.value.trim(), password: pw.value }, d.values());
				if (cfg.device) o.device = v.device(v.base);
				return o;
			} };
	}
	if (proto === 'modemmanager') {
		const apn = input({ value: cfg.apn || '', placeholder: 'From your carrier, for example: internet' });
		const user = input({ value: cfg.username || '', placeholder: 'Usually empty' });
		const [pw, peek] = password(cfg.password || '', { placeholder: 'Usually empty' });
		const ipt = select([['ipv4v6', 'IPv4 and IPv6'], ['ipv4', 'IPv4 only'], ['ipv6', 'IPv6 only']], cfg.iptype || 'ipv4v6');
		const roam = toggle(cfg.allow_roaming === '1', null, 'Allow roaming');
		return {
			node: h('div', h('div', { class: 'group' }, field('APN', apn), field('APN username', user), field('APN password', [pw, peek]), field('IP version', ipt)),
				h('div', { class: 'group', style: { marginTop: '12px' } }, row({ icon: 'globe', label: 'Allow roaming', sub: 'Needed for travel eSIMs that use partner networks', right: roam }))),
			unset: ['username', 'password'],
			async values() {
				const v = { apn: apn.value.trim(), iptype: ipt.value, allow_roaming: roam.checked ? '1' : '0' };
				if (user.value.trim()) { v.username = user.value.trim(); v.auth = cfg.auth || 'both'; }
				if (pw.value) v.password = pw.value;
				return v;
			}
		};
	}
	if (proto === 'dhcp') {
		const d = dnsPart(), wifi = !cfg.device && name, v = vlanPart();	/* no device of its own: a WiFi uplink */
		return { node: h('div', h('div', { class: 'group' }, wifi ? null : v.node, d.node), wifi ? null : hint(vlanHint)),
			unset: ['dns'], device: v.device,
			async values() { return Object.assign(cfg.device ? { device: v.device(v.base) } : {}, d.values()); } };
	}
	return { node: null, async values() { return {}; } };
}

/* everything that mentions a home address, moved to the new range with the same last number: fixed addresses,
 * port forwards, rules, names. (Stages only; the caller applies.) from, to: { ip, bits } */
async function stageLanMove(from, to) {
	const { uci } = App;
	const [f0, f1] = Net.range(from.ip, from.bits), [t0, t1] = Net.range(to.ip, to.bits);
	const move = ip => {
		if (!Net.validIp(ip)) return ip;
		const n = Net.ip2n(ip);
		if (n < f0 || n > f1) return ip;
		if (ip === from.ip) return to.ip;
		const x = t0 + (n - f0);
		return x > t0 && x < t1 ? Net.n2ip(x) : null;	/* null: doesn't fit in the new range */
	};
	const lost = [];
	const [dhcp, fw, web, net] = await Promise.all([uci.load('dhcp'), uci.load('firewall'), uci.load('uhttpd'), uci.load('network')]);
	const fix = async (config, s, keys) => {
		for (const k of keys) {
			if (s[k] == null) continue;
			const old = [].concat(s[k]), now = old.map(v => String(v).split(/([\s,]+)/).map(p => {
				const m = /^(!?)(\d+\.\d+\.\d+\.\d+)(.*)$/.exec(p); if (!m) return p;
				const x = move(m[2]); return x === null ? null : m[1] + x + m[3]; }));
			if (now.some(p => p.includes(null))) { lost.push(s.name || s['.name']); if (s['.type'] === 'host') await uci.unset(config, s['.name'], [k]); continue; }
			const val = now.map(p => p.join(''));
			if (val.join('|') !== old.join('|')) await uci.set(config, s['.name'], { [k]: Array.isArray(s[k]) ? val : val[0] });
		}
	};
	for (const s of uci.sections(dhcp, 'host')) await fix('dhcp', s, ['ip']);
	for (const s of uci.sections(dhcp, 'domain')) await fix('dhcp', s, ['ip']);
	for (const s of uci.sections(dhcp, 'dhcp')) await fix('dhcp', s, ['dhcp_option']);
	for (const s of uci.sections(dhcp, 'dnsmasq')) await fix('dhcp', s, ['listen_address']);
	for (const s of uci.sections(fw, 'redirect')) await fix('firewall', s, ['dest_ip', 'src_ip', 'src_dip']);
	for (const s of uci.sections(fw, 'rule')) await fix('firewall', s, ['dest_ip', 'src_ip']);
	for (const s of uci.sections(fw, 'nat')) await fix('firewall', s, ['dest_ip', 'src_ip', 'snat_ip']);
	for (const s of uci.sections(web, 'uhttpd')) await fix('uhttpd', s, ['listen_http', 'listen_https']);
	for (const s of uci.sections(net, 'route')) await fix('network', s, ['gateway']);
	return lost;
}

async function openAddConnection(reload) {
	const { h, row, group, field, input, password, select, btn, busy, uci, call, sheet, sectionTitle, hint, note, info } = App;
	const [netdevs, netcfg, modems] = await Promise.all([call('luci-rpc', 'getNetworkDevices'), uci.load('network'), call('home-ui', 'modem_list')]);
	const ports = Object.keys(netdevs || {}).filter(n => !/^(lo|br-|wl|phy|wwan|mhi|tailscale|wg|ifb|teql|gre|sit|ip6|erspan|tun)/.test(n) && !n.includes('.')).sort();

	sheet('Add a connection', close => {
		const body = h('div');
		const choose = () => body.replaceChildren(group(
			(info.modemmanager) ? row({ icon: 'antenna', label: 'Mobile modem', sub: 'Use the 5G modem with an APN', onClick: modemForm }) : null,
			row({ icon: 'wifi', label: 'WiFi network', sub: 'Use another WiFi network as internet (hotspot, another router, hotel)', onClick: () => { close(); openWifiUplink(reload); } }),
			row({ icon: 'globe', label: 'Internet through a port', sub: 'Automatic address (DHCP), the most common', onClick: () => portForm('dhcp') }),
			row({ icon: 'link', label: 'PPPoE', sub: 'DSL or fibre with a username and password', onClick: () => portForm('pppoe') }),
			row({ icon: 'edit', label: 'Fixed address', sub: 'An address your provider gave you', onClick: () => portForm('static') }),
			row({ icon: 'vpn', label: 'VPN', sub: 'WireGuard or Tailscale', href: '#/network/vpn', onClick: () => close() })
		));

		const metricSel = () => select([['10', 'Main connection'], ['20', 'Backup'], ['30', 'Last resort']], '20');

		function modemForm() {
			const ms = (modems && modems.modems) || [];
			const apn = input({ placeholder: 'From your carrier, for example: internet' });
			const metric = metricSel();
			const save = btn('Add modem connection', () => busy(save, async () => {
				if (!ms.length) throw new Error('No modem found yet. Wait 2 minutes after boot and try again.');
				const n = Net.freeName(netcfg, 'wwan');
				await uci.add('network', 'interface', { proto: 'modemmanager', device: ms[0].device, apn: apn.value.trim(), iptype: 'ipv4v6', metric: metric.value, allow_roaming: '0' }, n);
				await Net.addToZone('wan', n);
				if (await uci.apply('Adding connection…')) { close(); reload(); }
			}));
			body.replaceChildren(
				ms.length ? note(`Found ${ms[0].manufacturer || ''} ${ms[0].model || 'modem'}.`) : note('No modem found yet. It can take 2 minutes after the router starts.', 'warn'),
				h('div', { class: 'group' }, field('APN', apn), field('Use this connection as', metric)),
				hint('Your carrier lists the APN on its website. For many travel eSIMs you also need to turn on roaming afterwards.'),
				h('div', { class: 'actions' }, btn('Back', choose, 'secondary'), save));
		}

		function portForm(proto) {
			const port = select(ports.map(p => [p, p === (netcfg.wan && netcfg.wan.device) ? `${p} (WAN port)` : p]), (netcfg.wan && netcfg.wan.device) || ports[0]);
			const ed = settingsEditor(proto, {}, '');
			const metric = metricSel();
			const save = btn('Add connection', () => busy(save, async () => {
				const vals = await ed.values();
				const n = Net.freeName(netcfg, 'wan');
				await uci.add('network', 'interface', Object.assign({ proto, device: ed.device ? ed.device(port.value) : port.value, metric: metric.value }, vals), n);
				await Net.addToZone('wan', n);
				if (await uci.apply('Adding connection…')) { close(); reload(); }
			}));
			body.replaceChildren(
				h('div', { class: 'group' }, field('Port', port), field('Use this connection as', metric)),
				ed.node ? [h('div', { style: { height: '12px' } }), ed.node] : null,
				hint('A port can only be used by one connection. If it is a LAN port, remove it from the home network in the advanced settings first.'),
				h('div', { class: 'actions' }, btn('Back', choose, 'secondary'), save));
		}
		choose();
		return body;
	});
}

/* ---------- WiFi uplink (the router joins another WiFi network) ---------- */

function encFromScan(e) {
	if (!e || !e.enabled) return 'none';
	const auth = [].concat(e.authentication || []);
	const wpa = [].concat(e.wpa || []);
	if (auth.includes('owe')) return 'owe';
	if (auth.includes('sae') && auth.includes('psk')) return 'sae-mixed';
	if (auth.includes('sae')) return 'sae';
	if (auth.includes('psk')) return wpa.includes(2) || wpa.includes(3) ? 'psk2' : 'psk';
	if (auth.includes('802.1x') || auth.includes('eap')) return 'eap';
	return 'psk2';
}
const STA_SECURITY = [['sae-mixed', 'WPA2/WPA3'], ['psk2', 'WPA2'], ['sae', 'WPA3'], ['psk', 'WPA (old)'], ['owe', 'Enhanced open (OWE)'], ['none', 'Open, no password']];

async function openWifiUplink(reload, existing) {
	const { h, row, group, field, input, password, select, btn, busy, uci, call, sheet, hint, note, sectionTitle, toast } = App;
	const [radios, netcfg] = await Promise.all([Data.wireless(), uci.load('network')]);
	if (!radios.length) return toast('This router has no WiFi radios', { bad: true });
	const sta = existing && existing.sta;
	const cur = existing ? (sta.device || radios[0].name) : ((radios.find(r => r.band === '5g') || radios[0]).name);
	sheet(existing ? 'WiFi uplink' : 'Join a WiFi network', close => {
		const radio = select(radios.map(r => [r.name, `${r.bandName}${r.disabled ? ' (WiFi off)' : ''}`]), cur);
		const ssid = input({ value: sta ? sta.ssid || '' : '', placeholder: 'Network name' });
		const [pw, peek] = password(sta ? sta.key || '' : '', { autocomplete: 'new-password' });
		const sec = select(STA_SECURITY, sta ? (sta.encryption || 'none') : 'sae-mixed');
		const metric = select([['10', 'Main connection'], ['20', 'Backup'], ['30', 'Last resort']], (existing && existing.cfg && existing.cfg.metric) || '10');
		const pwField = field('Password', [pw, peek]);
		const showPw = () => { pwField.hidden = sec.value === 'none' || sec.value === 'owe'; };
		sec.onchange = showPw; showPw();
		const found = h('div');
		const scan = btn('Find networks', () => busy(scan, async () => {
			found.replaceChildren(h('div', { class: 'skeleton' }));
			const r = await App.rpc('home-ui', 'wifi_scan', { radio: radio.value });
			const seen = {};
			const nets = (r.results || []).filter(n => n.ssid && !seen[n.ssid] && (seen[n.ssid] = 1)).sort((a, b) => (b.signal || -100) - (a.signal || -100));
			if (!nets.length) { found.replaceChildren(note('No networks found on this band. Try another band, or type the name.')); return; }
			found.replaceChildren(group(...nets.slice(0, 25).map(n => row({ icon: 'wifi', label: n.ssid,
				sub: `${n.signal ? n.signal + ' dBm' : ''}${n.channel ? ' · channel ' + n.channel : ''} · ${(STA_SECURITY.find(x => x[0] === encFromScan(n.encryption)) || ['', 'Secured'])[1]}`,
				right: Data.signalBars(n.signal),
				onClick: () => {
					ssid.value = n.ssid;
					const e = encFromScan(n.encryption);
					if (e === 'eap') { toast('This network needs an enterprise login (802.1X), which Router Home can\'t set up. Use the advanced settings.', { bad: true }); return; }
					sec.value = e; showPw();
					found.replaceChildren();
					(sec.value === 'none' || sec.value === 'owe' ? ssid : pw).focus();
				} }))));
		}), 'secondary small');
		const save = btn(existing ? 'Save' : 'Connect', () => busy(save, async () => {
			if (!ssid.value.trim()) throw new Error('Enter or pick the network name');
			const needPw = !(sec.value === 'none' || sec.value === 'owe');
			if (needPw && pw.value.length < 8) throw new Error('The password must be at least 8 characters');
			const w = { device: radio.value, mode: 'sta', ssid: ssid.value.trim(), encryption: sec.value };
			if (needPw) w.key = pw.value;
			let n;
			if (existing) {
				n = existing.name;
				await uci.set('wireless', sta['.name'], w);
				if (!needPw && sta.key) await uci.unset('wireless', sta['.name'], ['key']);
				if (sta.disabled === '1') await uci.unset('wireless', sta['.name'], ['disabled']);
				await uci.set('network', n, { metric: metric.value });
			} else {
				n = Net.freeName(netcfg, 'wwan');
				await uci.add('network', 'interface', { proto: 'dhcp', metric: metric.value }, n);
				await uci.addWifi(Object.assign(w, { network: n }));
				await Net.addToZone('wan', n);
			}
			/* the radio must be on for the router to join */
			const rc = radios.find(r => r.name === radio.value);
			if (rc && rc.disabled) await uci.unset('wireless', rc.name, ['disabled']);
			if (await uci.apply(existing ? 'Saving… WiFi restarts for a moment' : 'Connecting… WiFi restarts for a moment')) { close(); reload && reload(); }
		}));
		return h('div',
			h('div', { class: 'group' }, field('Band', radio)),
			h('div', { class: 'btn-row' }, scan), found,
			h('div', { class: 'group', style: { marginTop: '12px' } }, field('Network name', ssid), field('Security', sec), pwField, field('Use this connection as', metric)),
			hint('Your own WiFi on this band switches to the same channel as the network you join. Pick a band where the other network is strong; 5 GHz is usually best. If the network has a sign-in page (hotel, café), open any website on a device at home to accept it.'),
			h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), save));
	});
}

/* ======================= data usage ======================= */

async function renderUsage(page) {
	const { h, row, group, sectionTitle, hint, note, call, rpc, fmt, uci, select, every, info } = App;
	const body = h('div', h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }));
	page.append(backLink(), h('h1', { class: 'page-title' }, 'Data usage'), body);
	let period = '';
	let clients = null;
	const both = (d, u) => `↓ ${fmt.bytes(d)} · ↑ ${fmt.bytes(u)}`;
	const bar = (v, max) => h('div', { style: { height: '4px', borderRadius: '2px', marginTop: '6px', background: 'var(--accent)', width: Math.max(2, Math.round(v / (max || 1) * 100)) + '%' } });

	async function load() {
		const [u, ifaces, netcfg] = await Promise.all([call('home-ui', 'data_usage', { period }), Data.interfaces(), uci.load('network')]);
		if (!clients) clients = await Data.clients().catch(() => []);
		if (!u) { body.replaceChildren(note('The router didn\'t answer with the counters. Go back and open it again; if it keeps happening, restart the router once (More → This router → Restart or reset).', 'warn')); return; }
		const kids = [];

		/* ---- connections ---- */
		const stat = {}; for (const x of u.ifaces || []) stat[x.name] = x;
		const vn = {};
		for (const vi of (u.vnstat && u.vnstat.interfaces) || []) {
			const months = (vi.traffic && (vi.traffic.month || vi.traffic.months)) || [];
			const last = months[months.length - 1];
			/* vnStat started counting this connection during this month: say since when */
			const c = vi.created && vi.created.date, ld = last && last.date, since = c && ld && c.year === ld.year && c.month === ld.month
				? 'Since ' + new Date(c.year, c.month - 1, c.day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'This month';
			if (last) vn[vi.name || vi.id] = { since, rx: last.rx * (u.vnstat.jsonversion === '1' ? 1024 : 1), tx: last.tx * (u.vnstat.jsonversion === '1' ? 1024 : 1) };
		}
		const shown = ifaces.filter(i => i.interface !== 'loopback' && !(i.interface || '').endsWith('_6') && !(i.interface || '').endsWith('_4') && (i.l3_device || i.device));
		const seenDev = {};
		const rows = [];
		for (const i of shown) {
			const dev = i.l3_device || i.device;
			if (seenDev[dev]) continue; seenDev[dev] = 1;
			const s = stat[dev]; if (!s) continue;
			const lan = i.interface === 'lan';
			/* for the home network the router sends what devices download */
			const down = lan ? s.tx : s.rx, up = lan ? s.rx : s.tx;
			const month = vn[dev];
			rows.push(row({ icon: lan ? 'home' : i.proto === 'wireguard' ? 'vpn' : Data.isModemProto(i.proto) ? 'antenna' : /^wwan/.test(i.interface) ? 'wifi' : 'globe',
				label: Net.friendly(i, netcfg[i.interface]),
				sub: month ? `${month.since} ${both(lan ? month.tx : month.rx, lan ? month.rx : month.tx)}` : both(down, up),
				value: fmt.bytes((month ? month.rx + month.tx : down + up)) }));
		}
		kids.push(sectionTitle('Connections'), rows.length ? group(...rows) : h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No counters yet.')),
			hint(Object.keys(vn).length ? 'Monthly totals from vnstat.' : (u.vnstat_state === 'starting' || u.vnstat_state === 'ok') ? `Since the router started ${fmt.duration(u.uptime)} ago. vnStat is installed and counting; its monthly totals show here within 15 minutes.` : `Since the router started ${fmt.duration(u.uptime)} ago. Install vnstat to keep monthly totals across restarts.`));

		/* ---- last 24 hours (vnstat hourly buckets, uplink only) ---- */
		const upIf = Data.uplink(ifaces);
		const upDev = upIf && (upIf.l3_device || upIf.device);
		const vhis = ((u.vnstat_hours && u.vnstat_hours.interfaces) || []);
		const vi = vhis.find(x => (x.name || x.id) === upDev) || vhis[0];
		const hmult = u.vnstat_hours && u.vnstat_hours.jsonversion === '1' ? 1024 : 1;
		/* 24 slots, one per hour up to now; vnStat only lists hours that had
		 * traffic. An entry: {date: {year, month, day}, time: {hour}, rx, tx} */
		const raw = (vi && vi.traffic && (vi.traffic.hour || vi.traffic.hours)) || [];
		const byKey = {};
		const keyOf = (y, mo, d, hr) => `${y}-${mo}-${d}-${hr}`;
		for (const e of raw) {
			const dt = e.date || {}, hr = e.time ? e.time.hour : e.hour;
			if (dt.year == null || hr == null) continue;
			byKey[keyOf(dt.year, dt.month, dt.day, hr)] = e;
		}
		const now = new Date();
		const hours = [];
		for (let k = 23; k >= 0; k--) {
			const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() - k);
			const e = byKey[keyOf(t.getFullYear(), t.getMonth() + 1, t.getDate(), t.getHours())];
			hours.push({ hour: t.getHours(), rx: e ? (+e.rx || 0) * hmult : 0, tx: e ? (+e.tx || 0) * hmult : 0, has: !!e });
		}
		if (hours.some(x => x.has)) {
			const totals = hours.map(x => x.rx + x.tx);
			const maxH = Math.max(...totals, 1);
			const label = x => `${String(x.hour).padStart(2, '0')}:00–${String((x.hour + 1) % 24).padStart(2, '0')}:00`;
			kids.push(sectionTitle('Last 24 hours'));
			kids.push(h('div', { class: 'card' },
				h('div', { class: 'hist' }, ...hours.map((x, i) =>
					h('div', { class: 'hist-bar', role: 'button', tabindex: '0',
						style: { height: (totals[i] ? Math.max(3, Math.round(totals[i] / maxH * 100)) : 0) + '%' },
						title: `${label(x)} · ↓ ${fmt.bytes(x.rx)} · ↑ ${fmt.bytes(x.tx)}`,
						onclick: () => App.toast(`${label(x)}: ↓ ${fmt.bytes(x.rx)} · ↑ ${fmt.bytes(x.tx)}`) }))),
				h('div', { class: 'hist-labels' }, ...hours.map((x, i) => h('span', i % 6 === 0 || i === hours.length - 1 ? `${x.hour}h` : '')))));
			kids.push(hint('Hour by hour on the internet connection, from vnStat. Tap a bar for its numbers.'));
		}

		/* ---- insights: last speed test + top sites today ---- */
		const [st, ql] = await Promise.all([
			call('home-ui', 'speedtest_status', {}).catch(() => null),
			info.adguard ? rpc('home-ui', 'agh', { action: 'call', method: 'GET', path: '/control/querylog?limit=500&response_status=all' }).catch(() => null) : null
		]);
		const lastTest = (st && st.history && st.history[0]) || (st && st.state === 'done' ? st : null);
		let topSites = [];
		if (ql && !ql.error && ql.data && Array.isArray(ql.data.data)) {
			const today = new Date().toDateString();
			const counts = {};
			for (const e of ql.data.data) {
				if (!e.time || new Date(e.time).toDateString() !== today) continue;
				const name = (e.question && e.question.name || '').toLowerCase().replace(/\.$/, '');
				if (!name) continue;
				counts[name] = (counts[name] || 0) + 1;
			}
			topSites = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);
		}
		if (lastTest || topSites.length) {
			kids.push(sectionTitle('Insights'));
			if (lastTest) {
				kids.push(group(row({
					icon: 'gauge', label: 'Last speed test',
					sub: `↓ ${fmt.rateText(+lastTest.down_bps || 0)} · ↑ ${fmt.rateText(+lastTest.up_bps || 0)} · ${Math.round(+lastTest.ping_ms || 0)} ms · ${new Date((+lastTest.at || 0) * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`,
					href: '#/more/tools'
				})));
			}
			if (topSites.length) {
				const maxC = topSites[0][1];
				kids.push(group(...topSites.map(([name, n]) => {
					const r = row({ icon: 'globe', label: name, sub: `${n} lookups today`, value: String(n) });
					r.querySelector('.main').appendChild(bar(n, maxC));
					return r;
				})));
				kids.push(hint('Most looked-up website names today, from AdGuard Home. It is the closest the router gets to "which apps are busy" — OpenWrt does not watch app traffic itself.'));
			}
		}

		/* ---- devices ---- */
		kids.push(sectionTitle('Devices'));
		if (!u.nlbw) {
			kids.push(note('To count data per device, install nlbwmon (System → Software in the advanced settings, or apk add nlbwmon). It keeps monthly totals for every device.', 'warn'));
		} else {
			const periods = [...(u.periods || [])].sort().reverse();
			if (periods.length > 1) {
				const sel = select(periods.map((p, n) => [n === 0 ? '' : p, n === 0 ? `Current period (since ${new Date(p + 'T00:00').toLocaleDateString([], { month: 'short', day: 'numeric' })})` : `From ${new Date(p + 'T00:00').toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })}`]), period, { 'aria-label': 'Period' });
				sel.onchange = () => { period = sel.value; body.style.opacity = .5; load().finally(() => { body.style.opacity = 1; }); };
				kids.push(h('div', { class: 'group' }, h('label', { class: 'field' }, h('span', 'Period'), sel)));
			}
			const cols = (u.devices && u.devices.columns) || [];
			const ci = n => cols.indexOf(n);
			const names = {}; for (const c of clients || []) names[c.mac] = c;
			const list = ((u.devices && u.devices.data) || []).map(r => ({ mac: String(r[ci('mac')] || '').toLowerCase(), down: +r[ci('rx_bytes')] || 0, up: +r[ci('tx_bytes')] || 0 }))
				.filter(d => d.mac && d.mac !== '00:00:00:00:00:00')
				.map(d => Object.assign(d, { total: d.down + d.up })).sort((a, b) => b.total - a.total);
			const max = list.length ? list[0].total : 1;
			const sum = list.reduce((a, d) => a + d.total, 0);
			if (!list.length) kids.push(h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No traffic counted yet in this period.')));
			else {
				kids.push(group(...list.slice(0, 60).map(d => {
					const c = names[d.mac];
					const r = row({ icon: c ? (c.kind === 'cable' ? 'cable' : c.kind === 'tv' ? 'tv' : c.kind === 'laptop' ? 'laptop' : 'phone') : 'devices',
						label: c ? c.label : d.mac, sub: both(d.down, d.up), value: fmt.bytes(d.total) });
					r.querySelector('.main').appendChild(bar(d.total, max));
					return r;
				})));
				kids.push(hint(`${list.length} device${list.length === 1 ? '' : 's'} · ${fmt.bytes(sum)} in total. Counted by nlbwmon; traffic between devices at home isn't included.`));
			}
		}
		body.replaceChildren(...kids);
	}
	await load();
	every(30000, () => period ? null : load());
}

/* ======================= mobile & eSIM ======================= */

async function renderMobile(page) {
	const { h, row, group, sectionTitle, hint, note, every, call, btn, busy, info, uci } = App;
	const status = h('div', h('div', { class: 'skeleton' }));
	const trialBox = h('div');
	const settings = h('div');
	const esim = h('div', h('div', { class: 'skeleton' }));
	const toolsBox = h('div');
	/* shown whenever ModemManager runs, even while the modem is briefly away (eSIM change, restart) */
	if (info.modemmanager && !info.modem_addon && typeof Modem !== 'undefined') { toolsBox.append(Modem.tools()); toolsBox.lastRefresh = Date.now(); }
	page.append(backLink(), h('h1', { class: 'page-title' }, 'Mobile & eSIM'), trialBox, status, sectionTitle(['Connection', App.explain('Mobile connection',
		'The APN is the name of your carrier\'s data gateway. Most SIMs work with the carrier\'s standard APN; a wrong APN connects to the network but gives no internet.',
		'IP type: IPv4v6 gets both kinds of address and works with most carriers.',
		{ rec: 'Use the APN from your carrier\'s website, and IPv4v6.' })]), settings, toolsBox,
		sectionTitle('eSIM profiles', info.lpac ? h('a', { class: 'link', href: '#', onclick: e => { e.preventDefault(); openAddProfile(refreshEsim); } }, 'Add profile') : null), esim);

	/* a new SIM, eSIM or band lock is on trial for a few minutes: no service, and the old one comes back */
	const TRIAL = { esim: 'eSIM profile', slot: 'SIM slot', bands: 'band choice' };
	let trialTimer = null, lastTrial = '';
	async function loadTrial() {
		if (!info.modemmanager || info.modem_addon) return;
		const t = await call('home-ui', 'modem_extra', { action: 'trial_status' });
		clearTimeout(trialTimer);
		if (!t || t.state !== 'running') {
			if (t && lastTrial === 'running') App.toast(t.state === 'kept' ? `The new ${TRIAL[t.what] || 'choice'} works` : `No service: back to the old ${TRIAL[t.what] || 'choice'}`, { bad: t.state !== 'kept' });
			lastTrial = t ? t.state : ''; trialBox.replaceChildren(); return;
		}
		lastTrial = 'running';
		const act = (label, action, cls) => { const b = btn(label, () => busy(b, async () => { await App.rpc('home-ui', 'modem_extra', { action }); await App.sleep(1500); loadTrial(); }), cls); return b; };
		const reg = t.reg === 'home' || t.reg === 'roaming';
		trialBox.replaceChildren(note(h('div', h('strong', t.back ? `Going back to the old ${TRIAL[t.what]}…` : `Trying the new ${TRIAL[t.what] || 'choice'}`),
			t.back ? null : h('div', reg ? `Connected to ${t.operator || 'the network'}, but no internet yet.${t.what === 'bands' ? '' : ' Another carrier often needs another APN (below).'}` : 'Looking for a network…'),
			t.back ? null : h('div', `Without internet, the old one comes back in ${Math.floor(Math.max(0, t.left) / 60)}:${String(Math.max(0, t.left) % 60).padStart(2, '0')}.`),
			t.back ? null : h('div', { class: 'btn-row' }, act('Keep it', 'trial_keep', 'small'), act('Go back now', 'trial_back', 'secondary small'))), 'warn'));
		trialTimer = setTimeout(() => { if (trialBox.isConnected) loadTrial(); }, 4000);
	}

	let showIds = false;
	async function loadStatus() {
		loadTrial();
		const m = await call('home-ui', 'modem_status');
		if (m && m.simple) return drawSimple(m.simple);
		const mm = m && m.modem && m.modem.modem;
		if (!mm) {
			status.replaceChildren(note((m && m.error) || 'No modem found yet. It can take 2 minutes after the router starts.', 'warn'),
				h('div', { class: 'btn-row' }, restartMM()));
			return;
		}
		/* the tools' summaries (bands, messages) catch up once the modem is back, e.g. after an eSIM change */
		if (toolsBox.firstChild && toolsBox.firstChild.refresh && Date.now() - (toolsBox.lastRefresh || 0) > 60000) { toolsBox.lastRefresh = Date.now(); toolsBox.firstChild.refresh(); }
		const g = mm.generic || {}, op = mm['3gpp'] || {};
		const sig = (m.signal && m.signal.modem && m.signal.modem.signal) || {};
		const nr = sig['5g'] || {}, lte = sig.lte || {};
		const val = v => v && v !== '--' ? v : null;
		const num = v => val(v) ? String(Math.round(parseFloat(v) * 10) / 10).replace('-', '−') : '—';
		const q = +(g['signal-quality'] && g['signal-quality'].value) || 0;
		/* 5G non-standalone reports a 5G leg even when it has no usable 5G signal (e.g. −156 dBm) */
		const nrDead = val(nr.rsrp) && (parseFloat(nr.rsrp) <= -140 || (val(nr.snr) && parseFloat(nr.snr) <= -20));
		const techs = (g['access-technologies'] || []).map(mmVal).filter(t => t && !(nrDead && t === '5gnr'));
		const bearer = m.bearer && m.bearer.bearer;
		const ip4 = bearer && bearer['ipv4-config'] && bearer['ipv4-config'].address;
		/* what the modem is doing, in plain words (with the reason netifd gave, if it gave up) */
		const ifs = await Data.interfaces().catch(() => []);
		const errs = [].concat(...ifs.filter(i => Data.isModemProto(i.proto)).map(i => (i.errors || []).map(e => e.code)));
		const P = modemPlain(mm, errs), lock = mmBandLock(g);
		const model = [mmVal(g.manufacturer), mmVal(g.model)].filter((x, i) => x && !(i === 0 && /^generic$/i.test(x))).join(' ');
		const top = [];
		if (P.detail) top.push(note(P.detail, P.level === 'bad' ? 'bad' : 'warn'));
		if (P.slot) {
			const sb = btn(`Use SIM slot ${P.slot}`, () => busy(sb, async () => {
				const r = await App.rpc('home-ui', 'modem_extra', { action: 'sim_slot', slot: P.slot });
				if (r && r.error) throw new Error(r.error);
				App.toast('Switching… the modem restarts and needs about a minute');
			}), 'small');
			top.push(h('div', { class: 'btn-row' }, sb));
		}
		status.replaceChildren(...top, h('div', { class: 'group' }, h('dl', { class: 'kv' },
			h('dt', 'Carrier'), h('dd', mmVal(op['operator-name']) || '—'),
			h('dt', 'State'), h('dd', P.level === 'bad' || P.level === 'warn' ? { class: P.level === 'bad' ? 'bad-text' : 'warn-text' } : null, P.state),
			P.online ? [h('dt', 'Network'), h('dd', techName(techs) + (nrDead ? ' (5G not reachable now)' : '')),
				h('dt', 'Signal'), h('dd', q ? [Data.signalBars(q >= 75 ? -50 : q >= 50 ? -60 : q >= 25 ? -70 : -80), ` ${q}%`] : '—')] : null,
			P.online && val(nr.rsrp) ? (nrDead ? [h('dt', '5G signal'), h('dd', 'None right now (using LTE)')] : [h('dt', '5G signal'), h('dd', `${num(nr.rsrp)} dBm`), h('dt', '5G quality'), h('dd', [val(nr.rsrq) ? `RSRQ ${num(nr.rsrq)} dB` : null, val(nr.snr) ? `SINR ${num(nr.snr)} dB` : null].filter(Boolean).join(' · ') || '—')]) : null,
			P.online && val(lte.rsrp) ? [h('dt', 'LTE signal'), h('dd', `${num(lte.rsrp)} dBm`), h('dt', 'LTE quality'), h('dd', [val(lte.rsrq) ? `RSRQ ${num(lte.rsrq)} dB` : null, val(lte.snr) ? `SINR ${num(lte.snr)} dB` : null].filter(Boolean).join(' · ') || '—')] : null,
			P.online ? [h('dt', 'Registration'), h('dd', ({ home: 'Home network', roaming: 'Roaming', searching: 'Searching…', denied: 'Refused by the carrier', idle: 'Not registered', unknown: 'Not registered' })[mmVal(op['registration-state'])] || mmVal(op['registration-state']) || '—')] : null,
			lock ? [h('dt', 'Bands'), h('dd', `Locked to ${lock}`)] : null,
			P.online && ip4 ? [h('dt', 'Mobile address'), h('dd', ip4)] : null,
			h('dt', 'IMEI'), h('dd', h('a', { href: '#', onclick: e => { e.preventDefault(); showIds = !showIds; e.target.textContent = showIds ? (mmVal(op.imei) || '—') : 'Show'; } }, showIds ? (mmVal(op.imei) || '—') : 'Show')),
			h('dt', 'Model'), h('dd', model || '—'))),
			P.online ? hint('RSRP above −90 dBm is good, below −110 dBm is weak. Moving the router near a window often helps.') : null,
			h('div', { class: 'btn-row' }, restartMM()));
	}
	/* status from a modem add-on (format in ADDONS.md) */
	function drawSimple(x) {
		const num = v => v != null && v !== '' ? String(Math.round(parseFloat(v) * 10) / 10).replace('-', '−') : '—';
		const q = +x.quality || 0;
		const blk = (n, b) => b && b.rsrp != null ? [h('dt', `${n} signal`), h('dd', `${num(b.rsrp)} dBm`), h('dt', `${n} quality`), h('dd', `RSRQ ${num(b.rsrq)} dB · SINR ${num(b.sinr)} dB`)] : null;
		status.replaceChildren(h('div', { class: 'group' }, h('dl', { class: 'kv' },
			h('dt', 'Carrier'), h('dd', x.carrier || '—'),
			h('dt', 'State'), h('dd', x.state === 'connected' ? 'Connected' : (x.state || '—')),
			h('dt', 'Network'), h('dd', techName(x.tech ? [x.tech] : [])),
			h('dt', 'Signal'), h('dd', Data.signalBars(q >= 75 ? -50 : q >= 50 ? -60 : q >= 25 ? -70 : q ? -80 : 0), ` ${q}%`),
			blk('5G', x.nr), blk('LTE', x.lte),
			h('dt', 'Registration'), h('dd', ({ home: 'Home network', roaming: 'Roaming', searching: 'Searching…', denied: 'Refused by the carrier', idle: 'Not registered' })[x.registration] || x.registration || '—'),
			x.ip ? [h('dt', 'Mobile address'), h('dd', x.ip)] : null,
			x.imei ? [h('dt', 'IMEI'), h('dd', h('a', { href: '#', onclick: e => { e.preventDefault(); showIds = !showIds; e.target.textContent = showIds ? x.imei : 'Show'; } }, showIds ? x.imei : 'Show'))] : null,
			x.model ? [h('dt', 'Model'), h('dd', x.model)] : null)),
			hint('RSRP above −90 dBm is good, below −110 dBm is weak. Moving the router near a window often helps.'));
	}
	function restartMM() {
		const b = btn('Restart modem service', () => busy(b, async () => {
			await App.rpc('home-ui', 'restart_service', { name: 'modemmanager' });
			App.toast('Restarting… the modem reconnects in about a minute');
		}), 'secondary small');
		return b;
	}

	async function loadSettings() {
		const netcfg = await uci.load('network');
		const mi = uci.sections(netcfg, 'interface').filter(s => Data.isModemProto(s.proto));
		const ifs = await Data.interfaces();
		settings.replaceChildren(mi.length ? group(...mi.map(s => {
			const st = ifs.find(i => i.interface === s['.name']) || { interface: s['.name'], proto: s.proto };
			return row({ icon: 'antenna', label: `APN: ${s.apn || 'not set'}`, sub: `${st.up ? 'Connected' : 'Not connected'} · roaming ${s.allow_roaming === '1' ? 'allowed' : 'off'}`,
				onClick: () => openInterface(st, s, () => { loadSettings(); loadStatus(); }) });
		})) : h('div', h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No mobile connection is set up yet.')),
			h('div', { class: 'btn-row' }, btn('Set up mobile connection', () => openAddConnection(loadSettings), 'small'))));
	}

	/* ---- eSIM ---- */
	let polling = null;
	async function refreshEsim(startList) {
		if (!info.lpac) {
			esim.replaceChildren(note('eSIM management needs the lpac package (built with QMI over QRTR). Add it to your firmware build.', 'warn'));
			return;
		}
		if (startList) await App.rpc('home-ui', 'esim', { action: 'list' });
		const st = await call('home-ui', 'esim_status');
		const job = (st && st.job) || { state: 'idle' };
		const prof = st && st.profiles && st.profiles.payload;
		const kids = [];
		if (job.state === 'running') {
			kids.push(note(h('span', h('span', { class: 'spinner' }), ' ', job.step || 'Working…', '. Mobile data is paused until this finishes.')));
			if (!polling) polling = setTimeout(() => { polling = null; refreshEsim(); }, 2500);
		} else if (job.state === 'error') {
			kids.push(note(job.error, 'bad'));
		} else if (job.state === 'done' && job.result && job.result.payload && job.result.payload.code !== 0) {
			kids.push(note(`The eSIM said: ${esimError(job.result.payload)}`, 'bad'));
		} else if (job.state === 'done' && job.action && job.action !== 'list' && job.action !== 'chip') {
			kids.push(note({ enable: 'Profile switched. The modem needs about a minute to register on the new network.', disable: 'Profile turned off.', delete: 'Profile deleted.', nickname: 'Profile renamed.', download: 'Profile downloaded. Tap it and choose “Use this profile” to switch to it.' }[job.action] || 'Done.'));
		}
		const list = (prof && prof.code === 0 && Array.isArray(prof.data)) ? prof.data : null;
		if (list) {
			kids.push(list.length ? group(...list.map(p => row({
				icon: 'sim', iconColor: p.profileState === 'enabled' ? 'var(--online)' : null,
				label: p.profileNickname || p.serviceProviderName || p.profileName || 'Profile',
				sub: `${p.serviceProviderName || ''}${p.profileNickname && p.profileName ? ' · ' + p.profileName : ''} · ICCID …${String(p.iccid || '').slice(-6)}`,
				right: p.profileState === 'enabled' ? h('span', { class: 'badge good' }, 'In use') : null,
				onClick: job.state === 'running' ? null : () => openProfile(p, refreshEsim)
			}))) : h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No profiles on the eSIM. Use “Add profile” with the code from your carrier.')));
		} else if (job.state !== 'running') {
			kids.push(h('div', { class: 'group' }, h('div', { class: 'empty' }, 'Profiles haven\'t been read yet.')));
		}
		const rb = btn(list ? 'Read profiles again' : 'Read profiles', () => busy(rb, () => refreshEsim(true)), 'secondary small', { disabled: job.state === 'running' });
		kids.push(h('div', { class: 'btn-row' }, rb), hint('Reading or changing the eSIM pauses mobile data for about 30 seconds.'));
		esim.replaceChildren(...kids);
	}

	await Promise.all([loadStatus(), loadSettings(), refreshEsim()]);
	every(15000, loadStatus);
}

function techName(t) {
	t = [].concat(t || []);
	const n = [];
	if (t.includes('5gnr')) n.push('5G');
	if (t.includes('lte')) n.push('LTE');
	if (t.some(x => /umts|hspa/.test(x))) n.push('3G');
	return n.join(' + ') || (t.join(', ').toUpperCase() || '—');
}

function esimError(p) {
	const m = String(p.message || '') + (p.data ? ' ' + (typeof p.data === 'string' ? p.data : JSON.stringify(p.data)) : '');
	if (/es10b_ProfileDownload|matchingId|MatchingID|refused/i.test(m)) return 'The activation code was refused. It may already have been used; ask the carrier for a new one. (' + m + ')';
	if (/catBusy|disallowedByPolicy/i.test(m)) return 'The eSIM refused the change. Turn off the active profile first. (' + m + ')';
	if (/euicc_init/i.test(m)) return 'The eSIM didn\'t answer: it is still busy, often right after a change it already made. The list below may be out of date. Restart the router, then tap “Read profiles again” before trying anything else. (' + m + ')';
	if (/NotInDisabledState|profileNotInDisabled/i.test(m)) return 'This profile is in use. Switch to another profile first, then delete it. (' + m + ')';
	if (/curl|tls|ssl|http/i.test(m)) return 'The router could not reach the carrier\'s server. Check that the router has internet through another connection. (' + m + ')';
	return m || 'unknown error';
}

function openProfile(p, refresh) {
	const { h, row, group, field, input, btn, busy, rpc, sheet, confirm, sectionTitle, hint } = App;
	const run = async (action, extra) => {
		await rpc('home-ui', 'esim', Object.assign({ action, iccid: p.iccid }, extra || {}));
		refresh();
	};
	sheet(p.profileNickname || p.serviceProviderName || 'Profile', close => {
		const nick = input({ value: p.profileNickname || '', placeholder: p.serviceProviderName || 'Name', maxlength: 64 });
		const en = p.profileState === 'enabled';
		const use = btn(en ? 'Turn off this profile' : 'Use this profile', async () => {
			if (!await confirm(en ? 'Turn off this profile?' : 'Switch to this profile?', en ? 'The modem will have no mobile service until you turn a profile on.' : 'The modem switches carriers. Mobile data stops for about a minute.', en ? 'Turn off' : 'Switch', en)) return;
			await busy(use, () => run(en ? 'disable' : 'enable')); close();
		}, en ? 'secondary' : '');
		const ren = btn('Rename', () => busy(ren, async () => { await run('nickname', { name: nick.value.trim() }); close(); }), 'secondary');
		const del = btn('Delete profile', async () => {
			if (!await confirm('Delete this profile?', 'This can\'t be undone. You will need a new activation code from the carrier to get it back.', 'Delete', true)) return;
			await busy(del, () => run('delete')); close();
		}, 'danger small', { disabled: en, title: en ? 'Turn it off first' : null });
		return h('div',
			h('div', { class: 'group' }, h('dl', { class: 'kv' },
				h('dt', 'Carrier'), h('dd', p.serviceProviderName || '—'),
				h('dt', 'Profile'), h('dd', p.profileName || '—'),
				h('dt', 'State'), h('dd', en ? 'In use' : 'Off'),
				h('dt', 'ICCID'), h('dd', { class: 'mono' }, p.iccid || '—'))),
			h('div', { class: 'btn-row' }, use),
			sectionTitle('Name'),
			h('div', { class: 'group' }, field('Nickname', nick)),
			h('div', { class: 'btn-row' }, ren),
			sectionTitle('Remove'),
			hint(en ? 'Turn the profile off before deleting it.' : 'Deleting removes the profile from the eSIM for good.'),
			h('div', { class: 'btn-row' }, del));
	});
}

function openAddProfile(refresh) {
	const { h, field, input, btn, busy, rpc, sheet, hint, note } = App;
	sheet('Add an eSIM profile', close => {
		const code = h('textarea', { placeholder: 'LPA:1$smdp.example.com$ABCD-1234', rows: 3, autocapitalize: 'off', spellcheck: 'false' });
		const conf = input({ placeholder: 'Only if the carrier gave you one' });
		const go = btn('Download profile', () => busy(go, async () => {
			const c = code.value.trim();
			if (!/^(LPA:)?1\$[^$]+\$/i.test(c)) throw new Error('The code should start with LPA:1$ followed by the server address');
			await rpc('home-ui', 'esim', { action: 'download', code: c, confirm: conf.value.trim() });
			close(); refresh();
		}));
		return h('div',
			note('The router needs internet (WAN port or the current profile) to download a new profile.'),
			h('div', { class: 'group' }, field('Activation code', code), field('Confirmation code', conf)),
			hint('The activation code is the text inside the carrier\'s QR code. Most carrier emails also show it as text, or a QR reader app on your phone can copy it.'),
			h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), go));
	});
}

/* ======================= DNS ======================= */

const DNS_PRESETS = [
	['isp', 'Your internet provider', 'The default. Uses whatever your provider hands out.', []],
	['cloudflare', 'Cloudflare', 'Fast and private.', ['1.1.1.1', '1.0.0.1', '2606:4700:4700::1111', '2606:4700:4700::1001']],
	['cloudflare-sec', 'Cloudflare, blocks malware', 'Stops known malicious sites.', ['1.1.1.2', '1.0.0.2', '2606:4700:4700::1112', '2606:4700:4700::1002']],
	['cloudflare-family', 'Cloudflare for families', 'Blocks malware and adult content.', ['1.1.1.3', '1.0.0.3', '2606:4700:4700::1113', '2606:4700:4700::1003']],
	['google', 'Google', 'Fast and reliable.', ['8.8.8.8', '8.8.4.4', '2001:4860:4860::8888', '2001:4860:4860::8844']],
	['quad9', 'Quad9', 'Blocks malware, privacy focused.', ['9.9.9.9', '149.112.112.112', '2620:fe::fe', '2620:fe::9']],
	['adguard', 'AdGuard', 'Blocks most ads and trackers for every device.', ['94.140.14.14', '94.140.15.15', '2a10:50c0::ad1:ff', '2a10:50c0::ad2:ff']],
	['custom', 'Custom', 'Enter your own servers.', null]
];

async function renderDns(page) {
	const { h, row, group, sectionTitle, hint, note, btn, busy, uci, input, field, info } = App;
	const dhcp = await uci.load('dhcp');
	let dm = uci.sections(dhcp, 'dnsmasq')[0];
	if (!dm) { page.append(backLink(), h('h1', { class: 'page-title' }, 'DNS'), note('The DNS service (dnsmasq) isn\'t set up on this router.', 'warn')); return; }
	const servers = [].concat(dm.server || []).filter(s => !s.startsWith('/'));
	const current = dm.noresolv === '1' && servers.length
		? (DNS_PRESETS.find(p => p[3] && p[3].length && p[3].slice(0, 2).every(x => servers.includes(x))) || DNS_PRESETS[DNS_PRESETS.length - 1])[0]
		: 'isp';
	let choice = current;
	const custom = input({ value: current === 'custom' ? servers.join(' ') : '', placeholder: 'For example: 1.1.1.1 9.9.9.9' });
	const customField = field('DNS servers', custom); customField.hidden = choice !== 'custom';
	const radios = DNS_PRESETS.map(([id, label, sub]) => {
		const r = h('input', { type: 'radio', name: 'dns', value: id, checked: id === choice, style: { width: '20px', height: '20px', accentColor: 'var(--accent)' },
			onchange: () => { choice = id; customField.hidden = id !== 'custom'; } });
		return h('label', { class: 'row', style: { cursor: 'pointer' } }, r, h('span', { class: 'main' }, h('div', { class: 'label' }, label), h('div', { class: 'sub' }, sub)));
	});
	const save = btn('Save', () => busy(save, async () => {
		let list = [];
		if (choice === 'custom') {
			list = custom.value.trim().split(/[\s,]+/).filter(Boolean);
			if (!list.length || !list.every(x => /^[0-9a-fA-F.:#]+$/.test(x))) throw new Error('Enter one or more server addresses separated by spaces');
		} else if (choice !== 'isp') list = DNS_PRESETS.find(p => p[0] === choice)[3];
		/* ask them something first */
		const four = list.filter(x => !x.includes(':'));
		if (list.length) {
			const r = await App.call('home-ui', 'try', { kind: 'dns', text: (four.length ? four : list).slice(0, 8).join(' ') }).catch(() => null);
			if (r && r.ok === '') { if (!await App.confirm('These servers don\'t answer', 'With them, your devices would find no websites. Nothing is saved yet.', 'Save anyway', true)) return; }
			else if (r && r.bad && choice === 'custom' && !await App.confirm('One of them doesn\'t answer', `No answer from ${r.bad.split(' ').join(', ')}. The others work.`, 'Save anyway')) return;
		}
		/* an encrypted DNS app writes its own servers here, and puts the old ones back when it stops: stop it first */
		for (const a of up.filter(x => x.off)) {
			if (!await App.confirm(`Turn off ${a.name}?`, 'It chooses the DNS servers itself and would overwrite your choice.', 'Turn off')) return;
			const r = await Diag.runFix('app_off:' + a.id);
			if (r && r.ok === false) throw new Error(r.message);
			dm = uci.sections(await uci.load('dhcp'), 'dnsmasq')[0];
		}
		const keep = [].concat(dm.server || []).filter(s => s.startsWith('/'));
		if (list.length) await uci.set('dhcp', dm['.name'], { server: keep.concat(list), noresolv: '1' });
		else {
			if (keep.length) await uci.set('dhcp', dm['.name'], { server: keep, noresolv: '0' });
			else { await uci.unset('dhcp', dm['.name'], ['server']); await uci.set('dhcp', dm['.name'], { noresolv: '0' }); }
			/* a line with "Use the provider's DNS" off and no other server would leave the router with none at all */
			const netcfg = await uci.load('network');
			for (const n of await Net.lines(netcfg)) if (netcfg[n].peerdns === '0' && !Net.list(netcfg[n].dns).length) await uci.unset('network', n, ['peerdns']);
		}
		await uci.apply();
	}));
	const hu = (await uci.load('home-ui').catch(() => ({}))) || {};
	const backup = App.toggle((hu.main || {}).dns_backup === '1', async e => {
		if (!hu.main) await uci.add('home-ui', 'home-ui', {}, 'main'), hu.main = {};
		await uci.set('home-ui', 'main', { dns_backup: e.target.checked ? '1' : '0' });
		await App.rpc('uci', 'commit', { config: 'home-ui' }); App.toast('Saved');
	}, 'Backup DNS');
	const upBox = h('div');
	let up = [];
	App.call('home-ui', 'clash', { action: 'list' }).then(r => {
		const j = (r && r.jobs || []).find(x => x.id === 'dnsup'); up = j ? j.apps : [];
		if (up.length) upBox.replaceChildren(note(`${up.map(a => a.name).join(' and ')} chooses the DNS servers now. If you save another choice here, it is turned off first.`));
	}).catch(() => { });
	page.append(backLink(), h('h1', { class: 'page-title' }, 'DNS'),
		hint('DNS turns website names into addresses. The router answers for every device at home, so a change here applies to all of them.'),
		sectionTitle(['Who answers', App.explain('DNS servers',
				'Your internet provider\'s DNS is used by default. Public DNS services can be faster, more private, or block ads and malware for every device.',
				'If you run AdGuard Home or another blocker on the router, it already answers for your devices; keep this as it is unless its instructions say otherwise.',
				{ rec: 'Cloudflare (1.1.1.1) or Quad9 (9.9.9.9, also blocks known dangerous sites). With AdGuard Home, leave this alone.' })]),
		h('div', { class: 'group' }, radios, customField),
		info.adguard ? note(h('span', 'AdGuard Home answers name lookups on this router. Set its servers in ', h('a', { href: '#/network/adguard/settings' }, 'AdGuard Home → Settings'), '.')) : null,
		upBox,
		h('div', { class: 'btn-row' }, save),
		info.adguard ? null : group(row({ icon: 'refresh', label: 'Backup when they stop answering', sub: 'Public servers (1.1.1.1, 9.9.9.9) help out until yours work again', right: backup })),
		sectionTitle('Device names'),
		hint('Devices you name on the Devices page can be reached by name, for example printer.lan.'));
}

/* ======================= VPN ======================= */

/* An IPv4/IPv6 address or CIDR, normalised; a bare address becomes /32 (or
 * /128 for IPv6). Returns null when it isn't a valid address or range. */
function normalizeRoute(v) {
	v = (v || '').trim();
	if (!v) return null;
	let ip = v, bits = null;
	const slash = v.indexOf('/');
	if (slash >= 0) { ip = v.slice(0, slash); bits = v.slice(slash + 1); if (!/^\d+$/.test(bits)) return null; }
	const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (m) {
		if (m.slice(1).some(o => +o > 255)) return null;
		const b = bits === null ? 32 : +bits;
		if (b < 0 || b > 32) return null;
		return ip + '/' + b;
	}
	if (ip.includes(':') && /^[0-9a-fA-F:]+$/.test(ip)) {
		const b = bits === null ? 128 : +bits;
		if (b < 0 || b > 128) return null;
		return ip.toLowerCase() + '/' + b;
	}
	return null;
}

/* Advertised routes that land in a network whose firewall zone doesn't let
 * Tailscale in yet (a separate network like Game or Guest): [{ route, zone }].
 * fw: the firewall config, ifs: Data.interfaces(). IPv4 only. */
function tsBlockedRoutes(list, fw, ifs) {
	const n = s => s.split('.').reduce((v, o) => v * 256 + (+o), 0);
	const zones = App.uci.sections(fw, 'zone'), fwds = App.uci.sections(fw, 'forwarding');
	const out = [];
	for (const r of list) {
		const ip = r.split('/')[0];
		if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) continue;
		for (const i of ifs) for (const a of i['ipv4-address'] || []) {
			if (!(a.mask >= 8)) continue;
			const size = 2 ** (32 - a.mask);
			if (Math.floor(n(ip) / size) !== Math.floor(n(a.address) / size)) continue;
			const z = zones.find(z => [].concat(z.network || []).includes(i.interface));
			if (!z || z.name === 'tailscale') continue;
			if (fwds.some(f => f.src === 'tailscale' && f.dest === z.name && f.enabled !== '0')) continue;
			if (!out.some(o => o.zone === z.name && o.route === r)) out.push({ route: r, zone: z.name });
		}
	}
	return out;
}

async function renderVpn(page) {
	const { h, row, group, sectionTitle, hint, note, btn, busy, uci, call, every, info, fmt } = App;
	const wgBox = h('div', h('div', { class: 'skeleton' }));
	const tsBox = h('div');
	const pvBox = h('div', h('div', { class: 'skeleton' }));   /* VPN services (burrow) */
	page.append(backLink(), h('h1', { class: 'page-title' }, 'VPN'),
		info.burrow ? [sectionTitle(['VPN services', App.explain('VPN services',
				'Connect the router to Proton VPN, NordVPN, Mullvad or any WireGuard file through burrow. Sign in once per account, then add a tunnel and choose where it connects.',
				'Each tunnel can carry every home device, with a kill switch that blocks the internet while the VPN is down.',
				{ rec: 'One tunnel with “Every home device” on is the simple setup.' })]), pvBox] : null,
		sectionTitle(['WireGuard', App.explain('WireGuard',
				'WireGuard connects the router to a VPN service, or lets you reach your home from outside with your own VPN server.',
				'To connect to a VPN provider, get a WireGuard configuration file from them and add it here.',
				{ rec: 'To reach home from outside, Tailscale is the easiest: no port to open and it works behind mobile networks.' })], info.wireguard ? h('a', { class: 'link', href: '#', onclick: e => { e.preventDefault(); openAddVpn(loadWg); } }, 'Add VPN') : null), wgBox,
		sectionTitle(['Tailscale', App.explain('Tailscale',
				'Tailscale links your phone, laptop and the router into a private network, wherever they are. You can reach your home devices and this page from anywhere, without opening ports.',
				'As an exit node, the router can carry your phone\'s traffic when you are away, as if you were at home.',
				'Sharing your home network (subnet routes) lets every Tailscale device reach your home devices; approve the route in the Tailscale admin page afterwards.',
				{ rec: 'Use Tailscale instead of port forwarding to manage the router or reach home devices from outside.' })]), tsBox);
	const loadPv = () => info.burrow ? Burrow.render(pvBox, loadPv) : null;

	async function loadWg() {
		if (!info.wireguard) {
			wgBox.replaceChildren(note('WireGuard isn\'t installed. Add wireguard-tools and kmod-wireguard (and luci-proto-wireguard for the advanced settings) to your firmware build.', 'warn'));
			return;
		}
		const [netcfg, st, ifs, pvcfg] = await Promise.all([uci.load('network'), call('home-ui', 'wg_status'), Data.interfaces(), info.burrow ? uci.load('burrow') : {}]);
		const dump = parseWg(st && st.dump);
		/* tunnels managed by burrow are shown in the VPN services section */
		const managed = new Set(info.burrow ? Burrow.managedInterfaces(pvcfg) : []);
		const wgs = uci.sections(netcfg, 'interface').filter(s => /^(wireguard|amneziawg)$/.test(s.proto) && !managed.has(s['.name']) && s.vpn_type !== 'burrow' && !Object.keys(s).some(k => k.startsWith('burrow_')));
		if (!wgs.length) {
			wgBox.replaceChildren(h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No WireGuard VPN yet.')),
				h('div', { class: 'btn-row' }, btn('Add VPN', () => openAddVpn(loadWg), 'small')));
			return;
		}
		const clash = [];
		for (const s of wgs) {
			const ps = uci.sections(netcfg, s.proto + '_' + s['.name']);
			if (ps.some(p => p.route_allowed_ips === '1' && Net.list(p.allowed_ips).some(a => /^(0\.0\.0\.0\/[01]|128\.0\.0\.0\/1)$/.test(a))) && await Net.vpnClash(netcfg, s)) clash.push(s);
		}
		const fixClash = e => { e.preventDefault(); busy(null, async () => {
			await Net.roomForVpn(netcfg);
			for (const s of clash) await uci.set('network', s['.name'], { metric: Net.VPN_METRIC });
			if (await uci.apply('Saving…')) loadWg();
		}); };
		wgBox.replaceChildren(clash.length ? note(h('span', `“${clash.map(s => s['.name']).join('”, “')}” and your internet line have the same priority. When the VPN stops, no way to the internet is left. `,
			h('a', { href: '#', onclick: fixClash }, 'Fix it')), 'warn') : '', group(...wgs.map(s => {
			const n = s['.name'], d = dump[n] || { peers: [] };
			const peers = uci.sections(netcfg, s.proto + '_' + n);
			const server = !!s.listen_port && peers.every(p => !p.endpoint_host);
			const live = d.peers.filter(p => p.handshake && Date.now() / 1000 - p.handshake < 180).length;
			const st = ifs.find(i => i.interface === n);
			return row({ icon: 'vpn', iconColor: live ? 'var(--online)' : null,
				label: n, sub: server ? `Home VPN server · ${peers.length} device${peers.length === 1 ? '' : 's'} · ${live} connected now`
					: `${st && st.up ? (live ? 'Connected' : 'Waiting for the server') : 'Off'}${peers[0] && peers[0].endpoint_host ? ' · ' + peers[0].endpoint_host : ''}`,
				right: h('span', { class: 'dot ' + (live ? 'on' : st && st.up ? 'warn' : '') }),
				onClick: () => openWg(s, peers, d, server, loadWg) });
		})));
	}

	async function loadTs() {
		if (!info.tailscale) {
			tsBox.replaceChildren(note('Tailscale isn\'t installed. Add the tailscale package to your firmware build to use it.', 'warn'));
			return;
		}
		const t = await call('home-ui', 'tailscale_status');
		const s = (t && t.status) || {};
		const prefs = (t && t.prefs) || {};
		const state = s.BackendState || 'Stopped';
		const self = s.Self || {};
		const lan = await Net.lanSubnet();
		const routes = [].concat(prefs.AdvertiseRoutes || []).filter(r => r !== '0.0.0.0/0' && r !== '::/0');
		const exitNode = [].concat(prefs.AdvertiseRoutes || []).includes('0.0.0.0/0');
		const fw = await uci.load('firewall');
		const hasZone = uci.sections(fw, 'zone').some(z => z.name === 'tailscale');
		const ifs = await Data.interfaces().catch(() => []);
		const kids = [];
		if (state === 'Running') {
			const shareLan = App.toggle(routes.includes(lan), null, 'Share home network');
			const exitT = App.toggle(exitNode, null, 'Exit node');
			/* other devices on Tailscale that offer their internet */
			const exits = Object.values(s.Peer || {}).filter(x => x.ExitNodeOption && (x.TailscaleIPs || [])[0]);
			const nowExit = exits.find(x => x.ID === prefs.ExitNodeID || x.ExitNode);
			const exitSel = App.select([['', 'Off'], ...exits.map(x => [x.TailscaleIPs[0], `${x.HostName}${x.Online ? '' : ' (offline)'}`])], nowExit ? nowExit.TailscaleIPs[0] : '', { 'aria-label': 'Send my traffic through', style: { maxWidth: '150px' }, onchange: () => busy(null, async () => {
				const was = nowExit ? nowExit.TailscaleIPs[0] : '', v = exitSel.value;
				if (v && !await App.clashAsk('turn', 'tailscale', 'Use it anyway')) { exitSel.value = was; return; }
				App.toast(v ? 'Testing the internet through that device…' : 'Back to your own line…', { sticky: true });
				const r = await App.rpc('home-ui', 'tailscale', { action: 'use_exit', routes: v }, { limit: 60, allowFail: true });
				if (r && r.error) { exitSel.value = was; throw new Error(r.error); }
				App.toast(v ? 'Your traffic goes through that device now' : 'Off'); loadTs();
			}) });
			let extra = routes.filter(r => r !== lan);   // advertised routes beyond the home network
			const clients = await Data.clients().catch(() => []);
			const apply = async (msg) => {
				const all = [...(shareLan.checked ? [lan] : []), ...extra];
				await App.rpc('home-ui', 'tailscale', { action: 'set', routes: all.join(','), exit_node: exitT.checked });
				/* a route into a separate network (Game, Guest…) also needs the firewall to let Tailscale in */
				const blocked = hasZone ? tsBlockedRoutes(all, await uci.load('firewall'), ifs) : [];
				if (blocked.length && await letTsIn(blocked)) { loadTs(); App.toast((msg || 'Saved') + '. Tailscale can now reach that network; approve the route in the Tailscale admin console.'); return; }
				App.toast(msg || 'Saved. Approve the change in the Tailscale admin console.');
			};
			shareLan.onchange = () => apply(); exitT.onchange = () => apply();
			kids.push(group(
				row({ icon: 'vpn', iconColor: 'var(--online)', label: 'Connected', sub: `${self.HostName || ''} · ${(self.TailscaleIPs || [])[0] || ''}` }),
				row({ icon: 'home', label: 'Share home network', sub: `Tailscale devices can reach ${lan}`, right: shareLan }),
				row({ icon: 'globe', label: 'Use as exit node', sub: 'Other devices can send all their internet through home', right: exitT })),
				exits.length || prefs.ExitNodeID ? group(row({ icon: 'globe', label: 'Send my traffic through', sub: 'Every device at home then uses the internet of that device. If it goes offline, your own line takes over by itself.', right: exitSel })) : null,
				hint('After turning these on, approve them in the Tailscale admin console (Machines → this router → Edit route settings).'),
				!hasZone ? note(h('span', 'Tailscale devices can\'t reach your home network until the firewall allows it. ', h('a', { href: '#', onclick: e => { e.preventDefault(); setupTsFirewall(); } }, 'Set up the firewall'))) : null);
			const blockedNow = hasZone ? tsBlockedRoutes(routes, fw, ifs) : [];
			if (blockedNow.length) kids.push(note(h('span', `Tailscale devices can't reach ${blockedNow.map(b => b.route).join(', ')} yet: the firewall keeps them out of that network. `,
				h('a', { href: '#', onclick: e => { e.preventDefault(); busy(null, async () => { if (await letTsIn(blockedNow)) loadTs(); }); } }, 'Let Tailscale in')), 'warn'));

			/* advertise other routes: a device, another network, or any IP range */
			const routeLabel = r => {
				if (/\/32$/.test(r)) { const ip = r.slice(0, -3); const c = clients.find(d => (d.ips || []).includes(ip)); return c ? (c.label || c.name || ip) : ip; }
				return r;
			};
			const routesBox = h('div');
			const drawRoutes = () => {
				routesBox.replaceChildren(extra.length
					? group(...extra.map(r => row({ icon: /\/32$/.test(r) ? 'devices' : 'globe', label: routeLabel(r), sub: r,
						right: btn('Remove', () => busy(null, async () => { extra = extra.filter(x => x !== r); drawRoutes(); await apply('Removed'); }), 'secondary small') })))
					: h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No other routes yet.')));
			};
			drawRoutes();
			const devSel = App.select([['', 'Pick a device…'], ...clients.filter(c => (c.ips || []).length).map(c => [c.ips[0], `${c.label || c.name || c.ips[0]} (${c.ips[0]})`])], '', { 'aria-label': 'Device' });
			const ipIn = App.input({ placeholder: '192.168.5.0/24, or an address', inputmode: 'decimal' });
			devSel.onchange = () => { if (devSel.value) ipIn.value = devSel.value; };
			const addR = btn('Add route', () => busy(addR, async () => {
				const v = normalizeRoute(ipIn.value);
				if (!v) throw new Error('Enter an address like 10.0.0.9, or a network like 192.168.5.0/24');
				if (v === '0.0.0.0/0' || v === '::/0') throw new Error('To send all internet through home, use the Exit node switch above');
				if (v === lan) shareLan.checked = true;
				else if (!extra.includes(v)) extra.push(v);
				ipIn.value = ''; devSel.value = '';
				drawRoutes(); await apply('Added');
			}), 'small');
			kids.push(sectionTitle(['Advertise other routes', App.explain('Advertise other routes',
					'Let your Tailscale devices reach more than the home network: another subnet, a single device, or any IP range this router can reach.',
					'Enter a network in CIDR form like 192.168.5.0/24, or a single address like 10.0.0.9 (added as /32). Pick a device to fill in its address.',
					{ rec: 'Approve each new route in the Tailscale admin console afterwards, the same as the home network.' })]),
				routesBox,
				h('div', { class: 'group' }, App.field('A device', devSel), App.field('IP or network', ipIn)),
				h('div', { class: 'btn-row' }, addR));

			const down = btn('Disconnect', () => busy(down, async () => { await App.rpc('home-ui', 'tailscale', { action: 'down' }); loadTs(); }), 'secondary small');
			const out = btn('Sign out', () => busy(out, async () => { await App.rpc('home-ui', 'tailscale', { action: 'logout' }); loadTs(); }), 'secondary small');
			kids.push(h('div', { class: 'btn-row' }, down, out));
		} else {
			const url = t && t.login_url;
			kids.push(group(row({ icon: 'vpn', label: state === 'NeedsLogin' ? 'Sign in needed' : state === 'Stopped' ? 'Not connected' : state,
				sub: 'Connect this router to your Tailscale account' })));
			if (url && state === 'NeedsLogin') kids.push(note(h('span', 'Open this link and sign in to add the router: ', h('a', { href: url, target: '_blank', rel: 'noopener' }, url))));
			const up = btn('Connect', () => busy(up, async () => {
				const r = await App.rpc('home-ui', 'tailscale', { action: 'up' });
				if (r.login_url) window.open(r.login_url, '_blank', 'noopener');
				loadTs();
			}), 'small');
			kids.push(h('div', { class: 'btn-row' }, up));
		}
		tsBox.replaceChildren(...kids);
	}

	/* allow Tailscale into the firewall zones of these routes' networks */
	async function letTsIn(blocked) {
		for (const z of [...new Set(blocked.map(b => b.zone))]) await uci.add('firewall', 'forwarding', { src: 'tailscale', dest: z });
		return uci.apply('Letting Tailscale into that network…');
	}

	async function setupTsFirewall() {
		await busy(null, async () => {
			const netcfg = await uci.load('network');
			if (!netcfg.tailscale) await uci.add('network', 'interface', { proto: 'none', device: 'tailscale0' }, 'tailscale');
			await uci.add('firewall', 'zone', { name: 'tailscale', network: ['tailscale'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT', masq: '1', mtu_fix: '1' });
			for (const [src, dest] of [['tailscale', 'lan'], ['tailscale', 'wan'], ['lan', 'tailscale']])
				await uci.add('firewall', 'forwarding', { src, dest });
			if (await uci.apply('Setting up the firewall…')) loadTs();
		});
	}

	await Promise.all([loadWg(), loadTs(), loadPv()]);
	every(20000, () => Promise.all([loadWg(), loadTs(), loadPv()]));
}

function parseWg(text) {
	const out = {};
	for (const line of (text || '').split('\n')) {
		const f = line.split('\t');
		if (f.length === 5) out[f[0]] = { pub: f[2], port: f[3], peers: [] };
		else if (f.length >= 9 && out[f[0]]) out[f[0]].peers.push({ pub: f[1], endpoint: f[3], allowed: f[4], handshake: +f[5] || 0, rx: +f[6] || 0, tx: +f[7] || 0 });
	}
	return out;
}

function wgClientConfig(peer, server) {
	return [
		'[Interface]',
		`PrivateKey = ${peer.private_key}`,
		`Address = ${[].concat(peer.allowed_ips || [])[0]}`,
		`DNS = ${server.dns}`,
		'',
		'[Peer]',
		`PublicKey = ${server.pub}`,
		`Endpoint = ${server.endpoint}:${server.port}`,
		'AllowedIPs = 0.0.0.0/0, ::/0',
		'PersistentKeepalive = 25',
		''
	].join('\n');
}

async function openWg(s, peers, d, server, reload) {
	const { h, row, group, field, input, btn, busy, uci, rpc, call, sheet, confirm, sectionTitle, hint, note, fmt, qrSvg } = App;
	const n = s['.name'];
	const [ui, fwCfg] = await Promise.all([uci.load('home-ui'), uci.load('firewall')]);
	const meta = ui[n] || {};
	const keys = s.private_key ? await call('home-ui', 'wg_keys', { private: s.private_key }) : null;
	const live = pub => (d.peers.find(p => p.pub === pub) || {});
	const addr = [].concat(s.addresses || [])[0] || '';

	sheet(n, close => {
		const body = h('div');
		const del = btn('Delete VPN', async () => {
			if (!await confirm(`Delete ${n}?`, server ? 'Every device using it loses access.' : 'The router stops using this VPN.', 'Delete', true)) return;
			await busy(del, async () => {
				if (uci.sections(fwCfg, 'zone').some(z => z.home_ui_ks === n)) await Net.killSwitch(n, false);
				for (const p of peers) await uci.remove('network', p['.name']);
				await Net.removeFromZones(n);
				await uci.remove('network', n);
				const fw = await uci.load('firewall');
				for (const r of uci.sections(fw, 'rule')) if (r.name === `Allow WireGuard ${n}`) await uci.remove('firewall', r['.name']);
				if (meta['.name']) await uci.remove('home-ui', n);
				if (await uci.apply()) { close(); reload(); }
			});
		}, 'secondary small');

		if (server) {
			const ep = input({ value: meta.endpoint || '', placeholder: 'Your public address or a dynamic DNS name' });
			const saveEp = btn('Save address', () => busy(saveEp, async () => {
				if (meta['.name']) await uci.set('home-ui', n, { endpoint: ep.value.trim() });
				else await uci.add('home-ui', 'wireguard', { endpoint: ep.value.trim() }, n);
				await uci.apply(); meta.endpoint = ep.value.trim();
			}), 'secondary small');
			const peerRows = peers.map(p => {
				const l = live(p.public_key);
				return row({ icon: 'phone', iconColor: l.handshake && Date.now() / 1000 - l.handshake < 180 ? 'var(--online)' : null,
					label: p.description || 'Device', sub: l.handshake ? `Last seen ${fmt.ago(Date.now() / 1000 - l.handshake)} · ↓${fmt.bytes(l.tx)} ↑${fmt.bytes(l.rx)}` : 'Never connected',
					onClick: () => showPeer(p) });
			});
			const addPeer = btn('Add a device', () => busy(addPeer, async () => {
				const nm = await App.ask('Name this device', 'Name', 'Add', { placeholder: 'For example: Living room TV' });
				if (!nm) return;
				const k = await rpc('home-ui', 'wg_keys', {});
				const base = addr.split('/')[0].split('.').map(Number);
				const used = new Set(peers.map(p => [].concat(p.allowed_ips || [])[0]).filter(Boolean).map(a => +a.split('/')[0].split('.')[3]));
				used.add(base[3]);
				let host = 2; while (used.has(host)) host++;
				const ip = `${base[0]}.${base[1]}.${base[2]}.${host}/32`;
				await uci.add('network', 'wireguard_' + n, { description: nm, public_key: k.public, private_key: k.private, allowed_ips: [ip], route_allowed_ips: '0', persistent_keepalive: '25' });
				if (await uci.apply('Adding device…')) { close(); reload(); showPeer({ description: nm, private_key: k.private, allowed_ips: [ip] }); }
			}), 'small');
			function showPeer(p) {
				if (!p.private_key) return App.sheet(p.description || 'Device', note('This device was added outside this page, so its setup code isn\'t stored here.'));
				if (!meta.endpoint) return App.toast('Save the router\'s public address first', { bad: true });
				const conf = wgClientConfig(p, { pub: keys && keys.public, endpoint: meta.endpoint, port: s.listen_port, dns: addr.split('/')[0] });
				App.sheet(p.description || 'Device', close2 => h('div',
					qrSvg(conf),
					hint('In the WireGuard app tap + → Scan from QR code. On a computer, save the text below as a .conf file and import it.'),
					h('pre', { class: 'code' }, conf),
					h('div', { class: 'actions' },
						btn('Copy', () => { navigator.clipboard && navigator.clipboard.writeText(conf).then(() => App.toast('Copied')); }, 'secondary'),
						p['.name'] ? btn('Remove device', async () => {
							if (!await confirm('Remove this device?', 'It will no longer be able to connect.', 'Remove', true)) return;
							await uci.remove('network', p['.name']); if (await uci.apply()) { close2(); close(); reload(); }
						}, 'danger') : null)));
			}
			body.append(
				h('div', { class: 'group' }, h('dl', { class: 'kv' }, h('dt', 'Type'), h('dd', 'VPN server for your devices'), h('dt', 'Port'), h('dd', 'UDP ' + s.listen_port), h('dt', 'VPN network'), h('dd', addr))),
				sectionTitle('Router\'s public address'),
				h('div', { class: 'group' }, field('Address devices connect to', ep)),
				hint('Your home internet address, or a dynamic DNS name if it changes. On 5G, the carrier usually blocks incoming connections, so this only works through the WAN port or with Tailscale.'),
				h('div', { class: 'btn-row' }, saveEp),
				sectionTitle('Devices'),
				peerRows.length ? group(...peerRows) : h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No devices yet.')),
				h('div', { class: 'btn-row' }, addPeer));
		} else {
			const p = peers[0] || {};
			const l = live(p.public_key);
			const allTraffic = [].concat(p.allowed_ips || []).some(a => a === '0.0.0.0/0');
			body.append(h('div', { class: 'group' }, h('dl', { class: 'kv' },
				h('dt', 'Server'), h('dd', `${p.endpoint_host || '—'}:${p.endpoint_port || ''}`),
				h('dt', 'Last handshake'), h('dd', l.handshake ? fmt.ago(Date.now() / 1000 - l.handshake) : 'Never'),
				h('dt', 'Traffic'), h('dd', `↓ ${fmt.bytes(l.rx)} · ↑ ${fmt.bytes(l.tx)}`),
				h('dt', 'Your VPN address'), h('dd', [].concat(s.addresses || []).join(', ')),
				h('dt', 'Sends'), h('dd', allTraffic && p.route_allowed_ips === '1' ? 'All internet traffic' : 'Only the VPN\'s own network'))),
				allTraffic && p.route_allowed_ips === '1' ? group(row({ icon: 'lock', label: 'Kill switch', sub: 'No internet for your devices while this VPN is down, IPv6 included', right: (() => {
					const on = fwCfg && uci.sections(fwCfg, 'zone').some(z => z.home_ui_ks === n);
					const t = App.toggle(on, async () => {
						const v = t.checked;
						if (v && !l.handshake) { t.checked = false; return App.toast('The VPN isn\'t connected. With the kill switch on, nothing would work.', { bad: true }); }
						try { await Net.killSwitch(n, v); if (!await uci.apply(v ? 'Only through the VPN from now on…' : 'Turning the kill switch off…')) t.checked = !v; } catch (e) { t.checked = !v; App.toast(e.message, { bad: true }); }
					}, 'Kill switch');
					return t; })() })) : null,
				!l.handshake ? hint('No handshake yet usually means a wrong key, a wrong server address or a blocked port.') : null);
		}
		body.append(h('div', { class: 'btn-row', style: { justifyContent: 'center', marginTop: '22px' } }, del));
		return body;
	});
}

function parseWgConf(text) {
	const out = { iface: {}, peers: [] };
	let cur = null;
	for (let line of text.split(/\r?\n/)) {
		line = line.replace(/#.*$/, '').trim();
		if (!line) continue;
		if (/^\[interface\]$/i.test(line)) { cur = out.iface; continue; }
		if (/^\[peer\]$/i.test(line)) { cur = {}; out.peers.push(cur); continue; }
		const m = line.match(/^([A-Za-z]+\d?)\s*=\s*(.+)$/);
		/* Address, DNS and AllowedIPs may be on several lines */
		if (m && cur) { const k = m[1].toLowerCase(), v = m[2].trim(); cur[k] = cur[k] && /^(address|dns|allowedips)$/.test(k) ? cur[k] + ',' + v : v; }
	}
	return out;
}

function openAddVpn(reload) {
	const { h, row, group, field, input, toggle, btn, busy, uci, rpc, sheet, hint, note, sectionTitle } = App;
	sheet('Add a VPN', close => {
		const body = h('div');
		const choose = () => body.replaceChildren(group(
			row({ icon: 'globe', label: 'Connect to a VPN service', sub: 'Use a .conf file from Proton, Mullvad, a friend\'s server…', onClick: clientForm }),
			row({ icon: 'home', label: 'Reach home from anywhere', sub: 'Turn this router into a VPN server for your phone and laptop', onClick: serverForm })));

		function clientForm() {
			const conf = h('textarea', { placeholder: '[Interface]\nPrivateKey = …\nAddress = …\n\n[Peer]\nPublicKey = …\nEndpoint = …\nAllowedIPs = 0.0.0.0/0', rows: 9, spellcheck: 'false' });
			const file = App.filePick({ accept: '.conf,text/plain', onchange: async () => { if (file.files[0]) conf.value = await file.files[0].text(); } });
			const all = toggle(true, null, 'Send all traffic');
			const save = btn('Add VPN', () => busy(save, async () => {
				const c = parseWgConf(conf.value);
				const p = c.peers[0];
				if (!c.iface.privatekey || !c.iface.address || !p || !p.publickey || !p.endpoint) throw new Error('That doesn\'t look like a complete WireGuard config. It needs PrivateKey, Address, and a [Peer] with PublicKey and Endpoint.');
				const netcfg = await uci.load('network');
				const n = Net.freeName(netcfg, 'vpn');
				/* AmneziaWG: WireGuard in disguise. Its extra numbers must match the server's, or nothing connects */
				const AWG = ['jc', 'jmin', 'jmax', 's1', 's2', 's3', 's4', 'h1', 'h2', 'h3', 'h4', 'i1', 'i2', 'i3', 'i4', 'i5'].filter(k => c.iface[k]);
				if (AWG.length && !App.info.amneziawg) throw new Error('This is an AmneziaWG file. Your router doesn\'t have AmneziaWG, and plain WireGuard can\'t connect to that server. Install the amneziawg packages first (they aren\'t in OpenWrt\'s own list), or ask for a normal WireGuard file.');
				const proto = AWG.length ? 'amneziawg' : 'wireguard';
				if (all.checked && !await App.clashAsk('turn', 'wireguard', 'Add it anyway')) return;
				const more = c.peers.filter(x => x.publickey);
				const vals = { proto, private_key: c.iface.privatekey, addresses: c.iface.address.split(/\s*,\s*/) };
				for (const k of AWG) vals['awg_' + k] = c.iface[k];
				if (c.iface.listenport) vals.listen_port = c.iface.listenport;
				if (c.iface.mtu) vals.mtu = c.iface.mtu;
				if (all.checked) { await Net.roomForVpn(netcfg); vals.metric = Net.VPN_METRIC; }
				if (c.iface.dns) vals.dns = c.iface.dns.split(/\s*,\s*/).filter(x => /^[0-9a-fA-F.:]+$/.test(x));
				await uci.add('network', 'interface', vals, n);
				for (const q of more) {
					const ep = (q.endpoint || '').match(/^\[?([^\]]+?)\]?:(\d+)$/);
					const pv = { description: q === p ? 'server' : 'server ' + (more.indexOf(q) + 1), public_key: q.publickey,
						allowed_ips: q.allowedips ? q.allowedips.split(/\s*,\s*/).filter(Boolean) : q === p ? ['0.0.0.0/0', '::/0'] : [], route_allowed_ips: all.checked ? '1' : '0', persistent_keepalive: q.persistentkeepalive || '25' };
					if (q.endpoint) Object.assign(pv, { endpoint_host: ep ? ep[1] : q.endpoint, endpoint_port: ep ? ep[2] : '51820' });
					if (q.presharedkey) pv.preshared_key = q.presharedkey;
					await uci.add('network', proto + '_' + n, pv);
				}
				await Net.addToZone('wan', n);
				if (await uci.apply('Connecting…')) {
					App.toast('Waiting for the VPN server…', { sticky: true });
					const r = await App.call('home-ui', 'try', { kind: 'wg', text: n }).catch(() => null);
					if (r && r.answers === false) {
						const keep = await App.choose('The VPN server doesn\'t answer', hint(`“${n}” is saved, but its server hasn't answered. The file may be old, or used by another device already. Some networks block WireGuard.`), [['off', 'Remove it'], ['keep', 'Keep it', 'secondary']]);
						if (keep === 'off') {
							const left = await uci.load('network');
							for (const s of uci.sections(left, proto + '_' + n)) await uci.remove('network', s['.name']);
							await uci.remove('network', n); await uci.apply('Removing…');
						}
					} else App.toast('Connected');
					close(); reload();
				}
			}));
			body.replaceChildren(
				h('div', { class: 'group' }, field('Paste the config', conf), field('Or pick the file', file)),
				h('div', { style: { height: '12px' } }),
				group(row({ icon: 'globe', label: 'Send all internet through the VPN', sub: 'Every device at home will use it', right: all })),
				hint('Keep the config private: it contains the key to your VPN account.'),
				h('div', { class: 'actions' }, btn('Back', choose, 'secondary'), save));
		}

		function serverForm() {
			const port = input({ value: '51820', inputmode: 'numeric' });
			const net = input({ value: '10.8.0.1/24' });
			const save = btn('Create VPN server', () => busy(save, async () => {
				if (!/^\d+$/.test(port.value) || +port.value < 1 || +port.value > 65535) throw new Error('Enter a port between 1 and 65535');
				if (!/^\d{1,3}(\.\d{1,3}){3}\/\d+$/.test(net.value.trim())) throw new Error('Enter the VPN network like 10.8.0.1/24');
				const [vip, vb] = net.value.trim().split('/');
				if (!Net.validIp(vip) || +vb < 8 || +vb > 30) throw new Error('Enter the VPN network like 10.8.0.1/24');
				if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(vip)) throw new Error('Use a private network: it starts with 10., 192.168. or 172.16.');
				const ifs = await Data.interfaces(), netcfg = await uci.load('network');
				/* a network that is in use already: phones would connect, and reach nothing */
				for (const i of ifs) for (const a of i['ipv4-address'] || []) if (Net.overlap(net.value.trim(), `${a.address}/${a.mask}`)) throw new Error(`“${i.interface}” uses ${a.address}/${a.mask} already. Choose another network, for example 10.8.0.1/24 or 10.77.0.1/24.`);
				for (const o of uci.sections(netcfg, 'interface')) if (o.listen_port === port.value) throw new Error(`The VPN “${o['.name']}” uses port ${port.value} already. Choose another one.`);
				const fwNow = await uci.load('firewall');
				for (const r of uci.sections(fwNow, 'redirect')) if (r.enabled !== '0' && (!r.src || r.src === 'wan') && [].concat(r.src_dport || []).join(' ').split(/\s+/).includes(port.value) && !/^tcp$/i.test([].concat(r.proto || []).join(' '))) throw new Error(`The open port “${r.name || port.value}” sends port ${port.value} to another device. Choose another one.`);
				/* can the internet reach this router at all? */
				const w = Data.uplink(ifs), pub = w && (w['ipv4-address'] || [])[0];
				const hidden = pub && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(pub.address);
				if ((hidden || !pub) && !await App.confirm('Phones can\'t reach this router from outside', `${pub ? `Its internet address ${pub.address} is a private one: another router or your provider stands in between.` : 'It has no IPv4 address on the internet.'} Open UDP port ${port.value} on that other router towards this one, or use Tailscale, which works without open ports.`, 'Create it anyway')) return;
				const k = await rpc('home-ui', 'wg_keys', {});
				const n = Net.freeName(netcfg, 'wghome');
				await uci.add('network', 'interface', { proto: 'wireguard', private_key: k.private, listen_port: port.value, addresses: [net.value.trim()] }, n);
				await Net.addToZone('lan', n);
				await uci.add('firewall', 'rule', { name: `Allow WireGuard ${n}`, src: 'wan', dest_port: port.value, proto: 'udp', target: 'ACCEPT' });
				await uci.add('home-ui', 'wireguard', { endpoint: pub && !hidden ? pub.address : '' }, n);
				if (await uci.apply('Creating VPN server…')) { close(); reload(); }
			}));
			body.replaceChildren(
				note('Devices connected to this VPN act as if they were at home: they can reach your devices and use your internet.'),
				h('div', { class: 'group' }, field('Port (UDP)', port), field('VPN network', net)),
				hint('The defaults are fine for almost everyone. Next you\'ll add each phone or laptop and get a QR code for the WireGuard app.'),
				h('div', { class: 'actions' }, btn('Back', choose, 'secondary'), save));
		}
		choose();
		return body;
	});
}
