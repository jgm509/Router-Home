/* Router Home: shared data loaders */
'use strict';

const Data = (() => {
	const { rpc, call, uci } = App;

	const BAND_NAME = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' };

	function bandOf(radio) {
		const c = radio.config || {};
		if (c.band) return c.band;
		const f = radio.iwinfo && radio.iwinfo.frequency;
		if (f > 5925) return '6g';
		if (f > 4900) return '5g';
		if (f) return '2g';
		if (c.hwmode === '11a') return '5g';
		return '2g';
	}

	/* parse `iw dev X info`: channel, frequency, width, tx power */
	function parseIw(t) {
		const o = {};
		if (!t) return o;
		let m = t.match(/channel (\d+) \((\d+) MHz\)(?:, width: (\d+) MHz)?/);
		if (m) { o.channel = +m[1]; o.frequency = +m[2]; if (m[3]) o.width = +m[3]; }
		m = t.match(/txpower ([\d.]+) dBm/);
		if (m) o.txpower = Math.round(+m[1]);
		m = t.match(/ssid (.+)/);
		if (m) o.ssid = m[1].trim();
		return o;
	}

	/* radios with their interfaces, from netifd + nl80211. This avoids
	 * luci-rpc getWirelessDevices, which asks the radio firmware for
	 * statistics and can take seconds on ath12k. */
	async function wireless() {
		const wi = await call('home-ui', 'wifi_info');
		let st = wi && wi.status;
		const iwmap = (wi && wi.iw) || {};
		/* fallback: the slower LuCI call, which also carries iwinfo details */
		if (!st || !Object.keys(st).length) {
			const lr = await call('luci-rpc', 'getWirelessDevices');
			st = lr || {};
			for (const r of Object.values(st)) for (const i of r.interfaces || []) if (i.ifname && !iwmap[i.ifname] && i.iwinfo)
				iwmap[i.ifname] = { _iwinfo: i.iwinfo };
		}
		const radios = [];
		for (const name of Object.keys(st || {}).sort()) {
			const r = st[name];
			const ifaces = (r.interfaces || []).map(i => {
				const raw = iwmap[i.ifname];
				const iw = raw && raw._iwinfo ? raw._iwinfo : parseIw(raw);
				return { section: i.section, ifname: i.ifname, config: i.config || {}, iwinfo: iw };
			});
			const iw = (ifaces.find(i => i.iwinfo.channel) || {}).iwinfo || {};
			const radio = { name, up: !!r.up, disabled: !!r.disabled, config: r.config || {}, iwinfo: iw, ifaces };
			radio.band = bandOf(radio);
			radio.bandName = BAND_NAME[radio.band] || radio.band;
			for (const i of ifaces) { i.radio = name; i.band = radio.band; }
			radios.push(radio);
		}
		return radios;
	}

	async function interfaces() {
		const r = await call('network.interface', 'dump');
		return (r && r.interface) || [];
	}

	/* the interface currently carrying the default route */
	function uplink(ifaces) {
		let best = null;
		for (const i of ifaces) {
			if (!i.up) continue;
			for (const rt of i.route || []) {
				if (rt.target === '0.0.0.0' && rt.mask === 0) {
					const m = rt.metric != null ? rt.metric : (i.metric || 0);
					if (!best || m < best.metric) best = { iface: i, metric: m };
				}
			}
		}
		if (!best) for (const i of ifaces) {
			if (!i.up) continue;
			for (const rt of i.route || []) if (rt.target === '::' && rt.mask === 0) { best = { iface: i, metric: 0 }; break; }
			if (best) break;
		}
		return best && best.iface;
	}

	const isModemProto = p => p === 'modemmanager' || p === 'qmi' || p === 'mbim' || p === 'ncm' || p === '3g';

	function kindOfName(name) {
		const n = (name || '').toLowerCase();
		if (/iphone|ipad|pixel|android|galaxy|sm-|oneplus|xiaomi|redmi|huawei|phone|motorola|moto/.test(n)) return 'phone';
		if (/tv|roku|chromecast|fire|shield|appletv|bravia|webos|tizen/.test(n)) return 'tv';
		if (/mac|book|laptop|desktop|pc|win|thinkpad|surface|lenovo|dell|hp-|asus/.test(n)) return 'laptop';
		return 'devices';
	}

	function parseNeigh(text, lanDevs) {
		const out = {};
		for (const line of (text || '').split('\n')) {
			const m = line.match(/^(\S+) dev (\S+)(?: lladdr (\S+))?.* (\S+)$/);
			if (!m || !m[3]) continue;
			if (lanDevs.length && !lanDevs.includes(m[2])) continue;
			const mac = m[3].toLowerCase();
			const e = out[mac] || (out[mac] = { ips: [], ip6s: [], fresh: [], state: 'STALE' });
			(m[1].includes(':') ? e.ip6s : e.ips).push(m[1]);
			/* STALE entries linger for minutes after a device leaves */
			if (/REACHABLE|DELAY|PROBE|PERMANENT/.test(m[4])) { e.state = 'REACHABLE'; if (/REACHABLE/.test(m[4])) e.fresh.push(m[1]); }
		}
		return out;
	}

	const PAUSE_PREFIX = 'Pause internet';
	/* person pause rules are named "Pause person: <name>" (see people.js) */
	const PERSON_PREFIX = 'Pause person';

	/* a bedtime rule, plus one that also stops connections already running when it
	 * starts. The firewall accepts those before it looks at the REJECT rule, and
	 * nothing flushes them at that moment. NOTRACK makes the device's packets
	 * unknown to it, so they reach the REJECT rule too. It needs a real source
	 * zone ('*' won't do), so there is one per zone, except the internet side. */
	async function addBedtime(fw, rule) {
		const { uci } = App;
		await uci.add('firewall', 'rule', rule);
		for (const z of uci.sections(fw, 'zone')) {
			if (!z.name || z.name === 'wan' || z.masq === '1') continue;
			const cut = Object.assign({}, rule, { src: z.name, target: 'NOTRACK' });
			delete cut.dest;
			await uci.add('firewall', 'rule', cut);
		}
	}

	/* every device the router knows about on the home network */
	async function clients(opts) {
		const [radios, leases, hints, dhcp, fw, neigh, ifaces, homeui] = await Promise.all([
			(opts && opts.radios) ? opts.radios : wireless(),
			call('luci-rpc', 'getDHCPLeases', { family: 0 }),
			call('luci-rpc', 'getHostHints'),
			uci.load('dhcp'),
			uci.load('firewall'),
			call('home-ui', 'neigh'),
			(opts && opts.ifaces) ? opts.ifaces : interfaces(),
			uci.load('home-ui').catch(() => ({}))
		]);
		/* which person each device belongs to, if any */
		const personOf = {};
		for (const p of uci.sections(homeui, 'person')) {
			for (const m of [].concat(p.mac || [])) personOf[String(m).toLowerCase()] = p.name || 'Unnamed person';
		}
		const lanDevs = ifaces.filter(i => i.interface === 'lan' || (i.interface || '').startsWith('lan')).map(i => i.l3_device || i.device).filter(Boolean);
		const devs = {};
		const get = mac => {
			mac = (mac || '').toLowerCase();
			if (!mac) return null;
			return devs[mac] || (devs[mac] = { mac, name: '', ips: [], ip6s: [], wifi: null, online: false, lease: null, host: null, pause: [] });
		};

		for (const l of (leases && leases.dhcp_leases) || []) {
			const d = get(l.macaddr); if (!d) continue;
			d.lease = l; if (l.hostname && !d.name && !madeUp(l.hostname)) d.name = l.hostname;
			if (l.ipaddr && !d.ips.includes(l.ipaddr)) d.ips.push(l.ipaddr);
		}
		for (const h of uci.sections(dhcp, 'host')) {
			const macs = [].concat(h.mac || []).join(' ').split(/\s+/).filter(Boolean);
			for (const m of macs) {
				const d = get(m); if (!d) continue;
				d.host = h; if (h.name && !madeUp(h.name)) d.name = h.name;
				if (h.ip && !d.ips.includes(h.ip)) d.ips.unshift(h.ip);
			}
		}
		const nb = parseNeigh(neigh && neigh.neigh, lanDevs);
		const wiredMacs = neigh && neigh.fdb_ok ? new Set((neigh.fdb || '').split(/\s+/).filter(Boolean).map(m => m.toLowerCase())) : null;
		for (const mac in nb) {
			const d = devs[mac] || (lanDevs.length ? get(mac) : null);
			if (!d) continue;
			for (const ip of nb[mac].ips) if (!d.ips.includes(ip)) d.ips.push(ip);
			for (const ip of nb[mac].ip6s) if (!d.ip6s.includes(ip)) d.ip6s.push(ip);
			/* with the bridge table, a device without WiFi only counts as
			 * connected when it is seen on a cable port */
			if (nb[mac].state === 'REACHABLE' && !wiredMacs) d.online = true;
		}
		if (wiredMacs) for (const mac of wiredMacs) { const d = devs[mac]; if (d) d.online = true; }
		/* names that belong to an address (dhcp "domain"): for a device with a fixed address of its own, which never
		 * tells the router its name. Router Home's own go first; one made in LuCI helps when there is no name. */
		const byIp = {};
		for (const s of uci.sections(dhcp, 'domain')) if (s.ip && s.name && (s.home_ui === '1' || !byIp[s.ip])) byIp[s.ip] = s;

		/* only show hints for devices we already know are on the LAN */
		for (const mac in hints || {}) {
			const d = devs[mac.toLowerCase()];
			if (d && !d.name && hints[mac].name && !madeUp(hints[mac].name)) d.name = hints[mac].name;
		}

		await Promise.all(radios.flatMap(r => r.ifaces.filter(i => i.ifname && (i.config.mode || 'ap') === 'ap').map(async i => {
			const a = await call('iwinfo', 'assoclist', { device: i.ifname });
			for (const s of (a && a.results) || []) {
				const d = get(s.mac);
				d.online = true;
				d.wifi = { band: r.band, bandName: r.bandName, ssid: i.config.ssid, ifname: i.ifname, signal: s.signal, rx: s.rx, tx: s.tx, connected: s.connected_time, inactive: s.inactive };
			}
		})));

		/* a device can have more than one address here: the one the router gave it, and one typed in on the device
		 * itself. The one that answers comes first; the others are old. */
		const alive = new Set((neigh && neigh.alive || '').split(/\s+/).filter(Boolean));
		for (const mac in devs) {
			const d = devs[mac], n = nb[mac];
			if (!d.online && !d.ips.some(ip => alive.has(ip))) continue;
			if (d.ips.length < 2) continue;
			const rank = ip => alive.has(ip) && n && n.ips.includes(ip) ? 3 : n && n.fresh.includes(ip) ? 2 : n && n.ips.includes(ip) ? 1 : 0;
			d.ips = d.ips.map((ip, i) => [ip, rank(ip), i]).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(x => x[0]);
			const top = rank(d.ips[0]);
			if (top === 3) { d.oldIps = d.ips.filter(ip => rank(ip) < 3); d.ips = d.ips.filter(ip => rank(ip) === 3); }
			else if (top) { d.oldIps = d.ips.filter(ip => !rank(ip)); d.ips = d.ips.filter(ip => rank(ip)); }
		}
		for (const rule of uci.sections(fw, 'rule')) {
			if (!(rule.name || '').startsWith(PAUSE_PREFIX) && !(rule.name || '').startsWith(PERSON_PREFIX)) continue;
			for (const m of [].concat(rule.src_mac || [])) {
				const d = devs[m.toLowerCase()];
				if (d) d.pause.push(rule);
			}
		}

		/* the newest device with each name that came with a lease: a phone that changes its address leaves the others behind */
		const newest = {};
		const age = d => (d.online ? 1e12 : 0) + (d.lease ? +d.lease.expires || 0 : 0);
		const list = Object.values(devs).map(d => {
			const own = d.online && !d.host && byIp[d.ips[0]];
			if (own && (own.home_ui === '1' || !d.name)) { d.name = own.home_ui === '1' ? own.name : own.name.replace(/\..*/, ''); if (own.home_ui === '1') d.nameEntry = own; }
			/* its address was typed in on the device itself: the router didn't give it */
			d.ownIp = !!(d.online && d.ips.length && !d.host && !(d.lease && d.lease.ipaddr === d.ips[0]));
			if (d.name && (!newest[d.name] || age(d) > age(newest[d.name]))) newest[d.name] = d;
			return d;
		}).map(d => {
			d.private = isPrivate(d.mac);
			d.label = d.name || (d.private ? `Private device (${d.mac.slice(-5)})` : 'Unnamed device');
			d.kind = d.wifi ? (kindOfName(d.name) === 'devices' ? 'phone' : kindOfName(d.name)) : kindOfName(d.name);
			if (!d.wifi && d.kind === 'devices') d.kind = 'cable';
			d.paused = d.pause.some(r => r.enabled !== '0');
			d.scheduled = d.pause.some(r => r.enabled !== '0' && (r.start_time || r.weekdays));
			d.person = personOf[d.mac] || null;
			d.personPause = d.pause.filter(r => (r.name || '').startsWith(PERSON_PREFIX));
			/* an address some phone used once and will never use again: nothing is saved for it */
			d.leftover = d.private && !d.online && (!d.name || newest[d.name] !== d) && !d.host && !d.pause.length && !d.person;
			return d;
		}).filter(d => !d.leftover || d.lease);	/* without even a lease, it is only a trace in the router's memory */
		list.sort((a, b) => (b.online - a.online) || a.label.localeCompare(b.label));
		return list;
	}

	/* a name the router made up from a device's IPv6 ID ("dyn-00030001" and its MAC): the device sent no name */
	const madeUp = n => /^dyn-[0-9a-f]{8,}(\.|$)/i.test(n || '');
	/* a private (random) address: phones make one up per network, or, like GrapheneOS, for every connection */
	const isPrivate = mac => /^.[26ae]/i.test(mac || '');

	function connText(d) {
		if (d.wifi) {
			const rate = d.wifi.rx && d.wifi.rx.rate ? ` · ${Math.round(d.wifi.rx.rate / 1000)} Mbps` : '';
			return `${d.wifi.bandName} WiFi${rate}`;
		}
		return d.online ? 'Wired' : (d.lease ? 'Not connected right now' : 'Offline');
	}

	function signalBars(dbm) {
		const n = dbm >= -55 ? 4 : dbm >= -65 ? 3 : dbm >= -75 ? 2 : dbm ? 1 : 0;
		return App.h('span', { class: 'bars', title: dbm ? dbm + ' dBm' : '' }, [1, 2, 3, 4].map(i => App.h('i', { class: i <= n ? 'on' : '' })));
	}

	const PROTO_NAME = {
		dhcp: 'Automatic (DHCP)', dhcpv6: 'Automatic IPv6', static: 'Fixed address', pppoe: 'PPPoE (DSL/fibre login)',
		modemmanager: 'Mobile modem', qmi: 'Mobile modem (QMI)', mbim: 'Mobile modem (MBIM)', wireguard: 'WireGuard VPN',
		none: 'Unmanaged', '6in4': 'IPv6 tunnel', relay: 'Relay bridge', wwan: 'WiFi client'
	};

	/* Live per-device rates from nlbwmon's cumulative counters.
	 * nlbwmon only refreshes about every 30 s, so the rate is measured over
	 * the last ~60 s of samples, not between two ticks: that keeps the number
	 * steady instead of jumping between 0 and a spike. Returns
	 * { hasNlbw, ready, rates: { mac: { down, up } } } in bits per second. */
	let rateHist = [];
	async function liveRates() {
		let u = null;
		try { u = await call('home-ui', 'rates', {}); } catch (e) { }
		if (!u || !u.nlbw) return { hasNlbw: false, rates: {} };
		const cols = (u.devices && u.devices.columns) || [];
		const ci = n => cols.indexOf(n);
		const now = Date.now();
		const totals = {};
		for (const r of (u.devices && u.devices.data) || []) {
			const mac = String(r[ci('mac')] || '').toLowerCase();
			if (!mac || mac === '00:00:00:00:00:00') continue;
			totals[mac] = { down: +r[ci('rx_bytes')] || 0, up: +r[ci('tx_bytes')] || 0 };
		}
		rateHist.push({ t: now, totals });
		rateHist = rateHist.filter(s => now - s.t <= 90000);
		/* oldest sample at least ~50 s back; with a 20 s tick that is 3 samples */
		let old = null;
		for (const s of rateHist) { if (now - s.t >= 50000) { old = s; break; } }
		if (!old) old = rateHist[0];
		const rates = {};
		const latest = rateHist[rateHist.length - 1];
		if (old && old !== latest) {
			const dt = (now - old.t) / 1000;
			if (dt > 0) for (const mac in totals) {
				const o = old.totals[mac];
				if (!o) continue;
				/* a new accounting period resets the counters: ignore the jump */
				const dd = Math.max(0, totals[mac].down - o.down), du = Math.max(0, totals[mac].up - o.up);
				if (dd || du) rates[mac] = { down: dd * 8 / dt, up: du * 8 / dt };
			}
		}
		// ready: two samples far enough apart to measure (the first call has only one)
		return { hasNlbw: true, ready: !!(old && old !== latest), rates };
	}

	/* live speed of every WiFi device, from the WiFi driver's byte counters:
	 * call it every few seconds; each call measures since the previous one.
	 * { ready, rates: { mac: { down, up } } } in bits per second */
	let staPrev = null;
	async function wifiRates() {
		let u = null;
		try { u = await call('home-ui', 'stations', {}); } catch (e) { }
		const st = (u && u.stations) || {};
		const now = Date.now(), rates = {};
		const prev = staPrev;
		staPrev = { t: now, st };
		if (!prev || now - prev.t < 500 || now - prev.t > 30000) return { ready: false, rates };
		const dt = (now - prev.t) / 1000;
		for (const mac in st) {
			const o = prev.st[mac]; if (!o) continue;
			/* the router's tx is what the device downloads */
			rates[mac] = { down: Math.max(0, st[mac][1] - o[1]) * 8 / dt, up: Math.max(0, st[mac][0] - o[0]) * 8 / dt };
		}
		return { ready: true, rates };
	}

	/* WiFi devices live (wifiRates), devices on a cable from nlbwmon (slower):
	 * nlbw = the last liveRates() result */
	function mergeRates(list, wifi, nlbw) {
		for (const d of list) {
			const r = d.wifi && wifi && wifi.ready ? wifi.rates[d.mac] : (nlbw && nlbw.rates[d.mac]);
			d.rateDown = r ? r.down : 0; d.rateUp = r ? r.up : 0;
		}
	}

	/* install a package from the allowed list (rpcd pkg_install) and wait for it */
	async function install(name) {
		const r = await App.rpc('home-ui', 'pkg_install', { name });
		if (r && r.error) throw new Error(r.error === 'busy' ? 'Another install is still running' : r.error);
		App.toast(`Installing ${name}…`, { sticky: true });
		for (let i = 0; i < 150; i++) {
			await App.sleep(2000);
			const s = await App.call('home-ui', 'pkg_status').catch(() => null);
			if (s && s.state === 'done') { App.toast('Installed'); return; }
			if (s && s.state === 'failed') throw new Error(s.message || 'The install did not work.');
		}
		throw new Error('Still installing. Check again in a minute.');
	}

	return { install, wireless, interfaces, uplink, clients, connText, signalBars, isModemProto, BAND_NAME, PROTO_NAME, PAUSE_PREFIX, PERSON_PREFIX, addBedtime, kindOfName, liveRates, wifiRates, mergeRates };
})();
