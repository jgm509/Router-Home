/* Router Home 3.4: alerts, WiFi schedule, screen time, live connections, bandwidth history,
 * home-network speed test, other routers and mesh nodes, two internet connections (mwan3),
 * country blocking (banIP), USB sharing (ksmbd) and mesh WiFi (802.11s).
 * The router side is /usr/libexec/home-ui/plus (rpcd: home-ui plus). */
'use strict';

const Plus = (() => {
	const px = (action, args) => App.rpc('home-ui', 'plus', Object.assign({ action }, args || {}), { raw: true });
	async function must(action, args) {
		const r = await px(action, args);
		if (!r || r.error) throw new Error((r && r.error) || 'The router did not answer');
		return r;
	}
	const head = (page, title, sub) => {
		const { h, icon } = App, [to, name] = App.backTo('#/more', 'More');
		page.append(h('a', { class: 'hint back-link', href: to }, icon('back'), name), h('h1', { class: 'page-title' }, title));
		if (sub) page.append(h('p', { class: 'hint', style: { margin: '-6px 4px 12px' } }, sub));
	};
	const hmOk = v => /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(v);
	const timeInput = v => App.input({ type: 'time', value: v, step: 60 });
	async function hu() { return (await App.uci.load('home-ui')) || {}; }
	async function save(section, type, values, drop) {
		const { uci } = App;
		const all = await hu();
		if (!all[section]) await uci.add('home-ui', type, {}, section);
		if (Object.keys(values).length) await uci.set('home-ui', section, values);
		if (drop && drop.length) await uci.unset('home-ui', section, drop).catch(() => {});
		await App.rpc('uci', 'commit', { config: 'home-ui' });
		await must('apply');
	}
	async function installPkg(name, label) {
		const { rpc, sleep, toast } = App;
		toast(`Installing ${label}… (a minute or two)`, { sticky: true });
		const r = await rpc('home-ui', 'pkg_install', { name }, { raw: true });
		if (r.error) throw new Error(r.error);
		for (;;) {
			await sleep(2500);
			const st = await rpc('home-ui', 'pkg_status', {}, { raw: true });
			if (st.state === 'running') continue;
			if (st.state !== 'done') throw new Error(st.message || 'The install failed');
			toast(`${label} installed`);
			return;
		}
	}
	async function devices() {
		const list = await Data.clients();
		return list.filter(d => d.mac).map(d => ({ mac: d.mac.toLowerCase(), name: d.label || d.name || d.mac }))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	/* ======================= alerts ======================= */
	async function alerts(page) {
		const { h, row, group, toggle, input, field, btn, busy, hint, note, sectionTitle } = App;
		head(page, 'Alerts', 'Messages on your phone when something happens at home.');
		const a = (await hu()).alerts || {};
		const on = toggle(a.enabled === '1', null, 'Alerts');
		/* phones with the Router Home app: they have a channel of their own, encrypted */
		const phoneBox = h('div'), inApp = window.RouterHomeApp && RouterHomeApp.alertsSetup;
		async function drawPhones() {
			const l = ((await must('phones').catch(() => null)) || {}).phones || [];
			phoneBox.replaceChildren(
				l.length ? group(...l.map(p => row({ icon: 'phone', label: p.name, sub: 'Gets alerts, also away from home', right: h('span', { style: { display: 'flex', gap: '8px' } },
					(() => { const b = btn('Test', () => busy(b, async () => { await must('phone-test', { a: p.id }); App.toast('Sent. Look at your phone.'); }), 'small secondary'); return b; })(),
					(() => { const b = btn('Remove', () => busy(b, async () => { if (!await App.confirm(`Stop alerts to ${p.name}?`, 'That phone gets no more messages from this router.', 'Stop', true)) return; await must('phone-remove', { a: p.id }); drawPhones(); }), 'small secondary'); return b; })()) }))) : null,
				inApp ? h('div', { class: 'btn-row' }, btn(l.length ? 'Set up this phone again' : 'Turn on for this phone', () => RouterHomeApp.alertsSetup(), l.length ? 'secondary' : '')) : null,
				hint(inApp ? 'This phone makes its own secret channel and key, and hands them to the router through SSH. Messages are encrypted, so nobody else can read them.'
					: l.length ? 'Messages are encrypted: only these phones can read them.' : 'With the Router Home app for Android you get alerts without any setup: open this router in the app, and it asks.'));
		}
		drawPhones(); window.phonesChanged = drawPhones;
		const topic = input({ value: a.ntfy_topic || '', placeholder: 'e.g. home-' + Math.random().toString(36).slice(2, 10) });
		const server = input({ value: a.ntfy_server || '', placeholder: 'https://ntfy.sh' });
		const tok = input({ value: a.tg_token || '', placeholder: '123456:ABC…', type: 'password' });
		const chat = input({ value: a.tg_chat || '', placeholder: '123456789' });
		const t = k => toggle(a[k] !== '0', null, k);
		const nd = t('new_device'), np = t('new_private'), inet = t('internet'), vpn = t('vpn'), fw = t('firmware');
		const go = btn('Save', () => busy(go, async () => {
			await save('alerts', 'alerts', { enabled: on.checked ? '1' : '0', ntfy_topic: topic.value.trim(), ntfy_server: server.value.trim(),
				tg_token: tok.value.trim(), tg_chat: chat.value.trim(), new_device: nd.checked ? '1' : '0', new_private: np.checked ? '1' : '0', internet: inet.checked ? '1' : '0',
				vpn: vpn.checked ? '1' : '0', firmware: fw.checked ? '1' : '0' });
			App.toast('Saved');
		}));
		const test = btn('Send a test', () => busy(test, async () => { await must('alert-test'); App.toast('Sent. Check your phone.'); }), 'secondary');
		page.append(
			sectionTitle('Router Home app'), phoneBox,
			sectionTitle('What to tell you'),
			group(row({ icon: 'devices', label: 'A new device joins', sub: 'The first time a device is seen', right: nd }),
				row({ icon: 'phone', label: 'Also devices with a private address', sub: 'Turn off if a phone uses a new address on every connection', right: np }),
				row({ icon: 'globe', label: 'The internet comes back after an outage', sub: 'With how long it was down', right: inet }),
				row({ icon: 'vpn', label: 'A VPN tunnel drops', right: vpn }),
				row({ icon: 'refresh', label: 'A new OpenWrt version is out', sub: 'Checked once a day', right: fw })),
			sectionTitle('Other ways'),
			group(row({ icon: 'phone', label: 'Also send to ntfy or Telegram', right: on })),
			h('h3', { class: 'section-title' }, 'ntfy'),
			h('div', { class: 'group' }, field('Topic', topic), field('Server (optional)', server)),
			hint('Install the free ntfy app, subscribe to the same topic, done. Pick a topic nobody can guess: anyone who knows it can read the messages.'),
			h('h3', { class: 'section-title' }, 'Telegram'),
			h('div', { class: 'group' }, field('Bot token', tok), field('Chat id', chat)),
			hint('Make a bot with @BotFather, send it a message, then find your chat id with @userinfobot.'),
			h('div', { class: 'actions' }, test, go));
	}

	/* ======================= WiFi schedule ======================= */
	async function wifisched(page) {
		const { h, row, group, toggle, field, btn, busy, hint, sectionTitle, uci } = App;
		head(page, 'WiFi schedule', 'Turn WiFi off at night and back on in the morning.');
		const s = (await hu()).wifisched || {};
		const wl = await uci.load('wireless');
		const aps = uci.sections(wl, 'wifi-iface').filter(x => x.mode === 'ap');
		const chosen = new Set([].concat(s.iface || []));
		const on = toggle(s.enabled === '1', null, 'WiFi schedule');
		const off = timeInput(s.off || '23:00'), back = timeInput(s.on || '07:00');
		const DAYS = [['1', 'Mon'], ['2', 'Tue'], ['3', 'Wed'], ['4', 'Thu'], ['5', 'Fri'], ['6', 'Sat'], ['0', 'Sun']];
		const daySet = new Set((s.days && s.days !== '*' ? s.days.split(',') : DAYS.map(d => d[0])));
		const dayBoxes = DAYS.map(([v, l]) => { const c = h('input', { type: 'checkbox', checked: daySet.has(v) }); return [v, h('label', { class: 'chip' }, c, ' ', l), c]; });
		const nets = aps.map(x => { const c = toggle(!chosen.size || chosen.has(x['.name']), null, x.ssid); return [x['.name'], row({ icon: 'wifi', label: x.ssid || x['.name'], sub: x.device, right: c }), c]; });
		const go = btn('Save', () => busy(go, async () => {
			if (!hmOk(off.value) || !hmOk(back.value)) throw new Error('Enter both times');
			const days = dayBoxes.filter(d => d[2].checked).map(d => d[0]);
			if (!days.length) throw new Error('Choose at least one day');
			const ifs = nets.filter(n => n[2].checked).map(n => n[0]);
			if (!ifs.length) throw new Error('Choose at least one WiFi network');
			if (on.checked && s.enabled !== '1' && !await App.clashAsk('turn', 'rhsched', 'Use it anyway')) return;
			const all = ifs.length === nets.length;
			const v = { enabled: on.checked ? '1' : '0', off: off.value, on: back.value, days: days.length === 7 ? '*' : days.join(',') };
			if (!all) v.iface = ifs;
			await save('wifisched', 'wifisched', v, all ? ['iface'] : []);
			App.toast('Saved');
		}));
		page.append(group(row({ icon: 'clock', label: 'Use the schedule', right: on })),
			h('div', { class: 'group' }, field('WiFi off at', off), field('Back on at', back)),
			sectionTitle('Off on these nights'), h('div', { class: 'chips', style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } }, dayBoxes.map(d => d[1])),
			sectionTitle('Networks'), nets.length ? group(...nets.map(n => n[1])) : App.note('This router has no WiFi network.', 'warn'),
			hint('Devices on a cable keep their internet. If you are on WiFi when it turns off, this page goes too. WiFi comes back on at the morning time every day, also after a restart.'),
			h('div', { class: 'actions' }, go));
	}

	/* ======================= screen time ======================= */
	async function screentime(page) {
		const { h, row, group, select, input, btn, busy, hint, note, sectionTitle, every } = App;
		head(page, 'Screen time', 'A daily internet allowance per device. When it is used up, the device is paused until midnight.');
		const s = (await hu()).screentime || {};
		const limits = new Map([].concat(s.limit || []).map(l => { const [m, n] = String(l).split(','); return [m.toLowerCase(), +n]; }));
		const list = h('div');
		const store = async () => {
			const v = limits.size ? { limit: [...limits].map(([m, n]) => `${m},${n}`) } : {};
			await save('screentime', 'screentime', v, limits.size ? [] : ['limit']);
		};
		async function draw() {
			const st = await px('screentime');
			const used = new Map(((st && st.devices) || []).map(d => [d.mac, d]));
			list.replaceChildren(limits.size ? group(...[...limits].map(([m, n]) => {
				const u = used.get(m) || { used: 0, name: m };
				const left = Math.max(0, n - u.used);
				const rm = btn('Remove', () => busy(rm, async () => { limits.delete(m); await store(); draw(); }), 'secondary small');
				return row({ icon: 'clock', label: u.name, sub: left ? `${u.used} of ${n} min used today · ${left} left` : `Used up (${n} min) · paused until midnight`, right: rm });
			})) : h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No device has a limit yet.')));
		}
		const devs = await devices();
		const dev = select([['', 'Choose a device…'], ...devs.map(d => [d.mac, `${d.name} (${d.mac})`])], '', { 'aria-label': 'Device' });
		const mins = select([['30', '30 minutes'], ['60', '1 hour'], ['90', '1½ hours'], ['120', '2 hours'], ['180', '3 hours'], ['240', '4 hours']], '120', { 'aria-label': 'Allowance' });
		const add = btn('Add limit', () => busy(add, async () => {
			if (!dev.value) throw new Error('Choose a device');
			limits.set(dev.value, +mins.value); await store(); draw(); App.toast('Limit set');
		}));
		page.append(list, sectionTitle('Add a limit'), h('div', { class: 'group' }, row({ icon: 'devices', label: 'Device', right: dev }), row({ icon: 'clock', label: 'Per day', right: mins })),
			h('div', { class: 'actions' }, add),
			hint('A minute counts when the device actually uses the internet (more than 30 kB in that minute), so a phone asleep in a pocket does not use its time. The count starts again at midnight and after the router restarts. With alerts on, you get a message 5 minutes before the end.'));
		await draw();
		every(30000, draw);
	}

	/* ======================= live connections ======================= */
	async function conns(page) {
		const { h, every, fmt, btn, note, hint } = App;
		head(page, 'Live connections', 'Who is talking to what, right now.');
		const search = h('input', { class: 'search', type: 'search', placeholder: 'Search device, address or port' });
		let paused = false, sortBy = 'b', data = [];
		const pause = btn('Pause', () => { paused = !paused; pause.textContent = paused ? 'Resume' : 'Pause'; }, 'secondary small');
		const sortSel = App.select([['b', 'Most data first'], ['n', 'By device'], ['dp', 'By port']], 'b', { 'aria-label': 'Sort' });
		sortSel.onchange = () => { sortBy = sortSel.value; draw(); };
		const info = h('p', { class: 'hint' });
		const table = h('div', { class: 'group' });
		const PORT = { 443: 'web (https)', 80: 'web', 53: 'DNS', 853: 'DNS (TLS)', 123: 'time', 22: 'SSH', 993: 'mail', 587: 'mail', 5223: 'Apple push', 3478: 'video call', 51820: 'WireGuard', 1900: 'UPnP', 5353: 'mDNS' };
		function draw() {
			const q = search.value.trim().toLowerCase();
			const rows = data.filter(c => !q || [c.n, c.s, c.d, c.dp, c.p].some(x => String(x || '').toLowerCase().includes(q)));
			rows.sort((a, b) => sortBy === 'b' ? b.b - a.b : sortBy === 'n' ? String(a.n || a.s).localeCompare(String(b.n || b.s)) : (+a.dp || 0) - (+b.dp || 0));
			info.textContent = `${rows.length} of ${data.length} connections`;
			table.replaceChildren(...rows.slice(0, 200).map(c => h('div', { class: 'row' }, h('span', { class: 'main' },
				h('div', { class: 'label' }, `${c.n || c.s} → ${c.d}`),
				h('div', { class: 'sub' }, `${c.p.toUpperCase()} port ${c.dp}${PORT[c.dp] ? ' · ' + PORT[c.dp] : ''}${c.st ? ' · ' + c.st.toLowerCase() : ''}`)),
				h('span', { class: 'value' }, c.b ? fmt.bytes(c.b) : ''))));
		}
		search.oninput = draw;
		page.append(h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, search, sortSel, pause), info, table,
			hint('Refreshes every 5 seconds. Data counts start when the connection opened.'));
		every(5000, async () => {
			if (paused) return;
			const r = await px('conns');
			if (!r || r.error) { table.replaceChildren(note((r && r.error) || 'Not available', 'warn')); return; }
			data = r.conns || []; draw();
		});
	}

	/* ======================= bandwidth history ======================= */
	async function bwhist(page) {
		const { h, fmt, group, row, hint, note, btn, busy } = App;
		head(page, 'Usage history', 'How much each device used, hour by hour.');
		const r = await px('bwhist');
		const devs = ((r && r.devices) || []).map(d => {
			const pts = d.points || [], hours = [];
			for (let i = 1; i < pts.length; i++) {
				const dr = pts[i][1] - pts[i - 1][1], dt = pts[i][2] - pts[i - 1][2];
				hours.push([pts[i][0], dr >= 0 && dt >= 0 ? dr + dt : 0]);	/* a counter reset gives 0 for that hour */
			}
			return { ...d, hours, total: hours.reduce((s, x) => s + x[1], 0) };
		}).filter(d => d.hours.length).sort((a, b) => b.total - a.total);
		if (r && !r.nlbw) page.append(note(h('div', 'Only WiFi devices are counted. Install nlbwmon to count devices on a cable too. ',
			(() => { const b = btn('Install nlbwmon', () => busy(b, async () => { await installPkg('nlbwmon', 'nlbwmon'); location.reload(); }), 'small'); return b; })()), 'info'));
		if (!devs.length) { page.append(note('No history yet: it is taken every hour, on the hour, so come back in an hour or two. It is kept in memory for 7 days and starts again when the router restarts.', 'info')); return; }
		const range = App.seg([['24', 'Last 24 h'], ['168', 'Last 7 days']], '24', () => draw());
		const box = h('div');
		function bars(hours, n) {
			const pts = hours.slice(-n), max = Math.max(1, ...pts.map(p => p[1]));
			return h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '1px', height: '48px', marginTop: '6px' } },
				pts.map(p => h('i', { title: `${new Date(p[0] * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit' })}: ${fmt.bytes(p[1])}`,
					style: { flex: 1, background: 'var(--accent)', opacity: 0.85, height: Math.max(2, Math.round(p[1] / max * 48)) + 'px', borderRadius: '2px' } })));
		}
		function draw() {
			const n = +range.value || 24;
			box.replaceChildren(group(...devs.map(d => {
				const sum = d.hours.slice(-n).reduce((s, x) => s + x[1], 0);
				return h('div', { class: 'row', style: { display: 'block' } }, h('div', { style: { display: 'flex', justifyContent: 'space-between' } },
					h('b', d.name), h('span', { class: 'hint' }, fmt.bytes(sum))), bars(d.hours, n));
			})));
		}
		page.append(range, box, hint('Download and upload together. Kept in the router\'s memory for 7 days; a restart starts it again.'));
		draw();
	}

	/* ======================= home-network speed test ======================= */
	async function lanspeed(page) {
		const { h, btn, busy, hint, note, group, row } = App;
		head(page, 'Speed to the router', 'How fast this phone or computer reaches the router, without the internet in the way.');
		const down = h('span', '—'), up = h('span', '—');
		const go = btn('Start', () => busy(go, async () => {
			down.textContent = 'testing…'; up.textContent = '…';
			const p = await must('speed-prep');
			try {
				/* 3.4.1: through the router's file download (the web server does not serve a link
				   that points outside its folder, so /home/speed.bin always failed) */
				const fd = new URLSearchParams({ sessionid: App.sid, path: '/tmp/home-ui-speed-dl.bin', filename: 'speed.bin' });
				let t0 = performance.now();
				const r = await fetch('/cgi-bin/cgi-download', { method: 'POST', body: fd, cache: 'no-store' });
				if (!r.ok) throw new Error(r.status === 403 ? 'The router refused the test file. Sign out and in again (the new permissions apply after signing in).' : `The router did not send the test file (HTTP ${r.status})`);
				const buf = await r.arrayBuffer();
				if (buf.byteLength < 1 << 20) throw new Error('The router sent too little data to measure');
				let s = (performance.now() - t0) / 1000;
				down.textContent = `${(buf.byteLength * 8 / s / 1e6).toFixed(0)} Mbit/s`;
				const blob = new Blob([new Uint8Array(Math.min(buf.byteLength, 16 << 20))]);
				t0 = performance.now();
				await upload(blob, '/tmp/home-ui-speed.bin', () => {});
				s = (performance.now() - t0) / 1000;
				up.textContent = `${(blob.size * 8 / s / 1e6).toFixed(0)} Mbit/s`;
			} finally { await px('speed-clean'); }
			void p;
		}));
		page.append(group(row({ icon: 'down', label: 'Router → this device', value: down }), row({ icon: 'up', label: 'This device → router', value: up })),
			h('div', { class: 'actions' }, go),
			hint('Nothing to choose: the test always measures the phone or computer you are using right now. On WiFi, this shows the WiFi speed where you stand: walk around and test again to find weak spots. On a cable it shows the cable and the router\'s own limit. The router\'s CPU can be the limit on small routers.'));
	}

	/* ======================= other routers and mesh nodes ======================= */
	async function routers(page) {
		const { h, row, group, note, hint } = App;
		head(page, 'Other routers', 'Other OpenWrt routers and access points at home, and this router\'s mesh neighbours.');
		const box = h('div', h('div', { class: 'skeleton' }));
		page.append(box, hint('Found by asking every device on the home network whether it answers like an OpenWrt router (LuCI or Router Home).'));
		const r = await px('aps');
		if (!r || r.error) { box.replaceChildren(note((r && r.error) || 'Not available', 'warn')); return; }
		const kids = [];
		kids.push((r.routers || []).length ? group(...r.routers.map(x => row({ icon: 'antenna', label: x.name || x.ip, sub: `${x.ip}${x.home ? ' · Router Home' : ''}${x.luci ? ' · LuCI' : ''}`,
			href: `http://${x.ip}/${x.home ? 'home/' : 'cgi-bin/luci/'}`, target: '_blank' }))) : h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No other OpenWrt router found.')));
		/* 3.4.7: the neighbour's name and address when it got one from this router; tap to open it */
		const linkTxt = { ESTAB: 'linked', LISTEN: 'looking', OPN_SNT: 'connecting', OPN_RCVD: 'connecting', CNF_RCVD: 'connecting', HOLDING: 'closing', BLOCKED: 'blocked' };
		if ((r.mesh || []).length) kids.push(App.sectionTitle('Mesh neighbours'), group(...r.mesh.map(m => row({
			icon: 'link', label: m.name || m.mac,
			sub: [m.ip, m.link ? (linkTxt[m.link] || m.link) : null, `via ${m.via}`].filter(Boolean).join(' · '),
			value: m.signal ? `${m.signal} dBm` : '',
			href: m.ip ? `http://${m.ip}/home/` : undefined }))));
		box.replaceChildren(...kids);
	}

	/* ======================= two internet connections ======================= */
	async function wan2(page) {
		const { h, row, group, select, seg, btn, busy, hint, note, sectionTitle, uci } = App;
		head(page, 'Two internet lines', 'Use a second connection (a phone, a modem, another line) as a backup, or both at once.');
		const st = await px('mwan-status') || {};
		const net = await uci.load('network');
		/* the internet connections: the networks of the wan zone (IPv4 ones; wan6 rides with wan) */
		const fw = await uci.load('firewall');
		const wanZone = uci.sections(fw, 'zone').find(z => z.name === 'wan') || {};
		const ups = [].concat(wanZone.network || []).filter(n => net[n] && net[n].proto !== 'dhcpv6' && !/6$/.test(n));
		if (ups.length < 2) page.append(note('This router has only one internet connection. Add a second one first (Interfaces → Add a connection: a port, a modem, or WiFi from a phone).', 'warn'));
		const p = select(ups.map(x => [x, x]), st.primary || ups[0], { 'aria-label': 'Main' });
		const b = select(ups.map(x => [x, x]), st.backup || ups[1] || ups[0], { 'aria-label': 'Second' });
		let mode = st.mode || 'failover';
		const modeSeg = seg([['failover', 'Backup only'], ['balance', 'Both at once']], mode, v => { mode = v; mh.textContent = MH[v]; });
		const MH = { failover: 'All traffic uses the main connection; the second one takes over within seconds when the main one fails, and hands back when it returns.',
			balance: 'New connections are spread over both, by the weights below. One download still uses one connection; many at once use both.' };
		const mh = hint(MH[mode]);
		const w1 = select([['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']], '1'), w2 = select([['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']], '1');
		const go = btn(st.enabled ? 'Save' : 'Turn on', () => busy(go, async () => {
			if (!st.enabled && !await App.clashAsk('new', 'mwan3', 'Turn on anyway')) return;
			await must('mwan-apply', { a: p.value, b: b.value, c: mode, d: w1.value, e: w2.value });
			App.toast('Two connections are on. It takes a minute to test them.'); setTimeout(() => location.reload(), 4000);
		}));
		const off = st.enabled ? btn('Turn off', () => busy(off, async () => { await must('mwan-off'); App.toast('Off'); location.reload(); }), 'secondary') : null;
		page.append(
			st.enabled ? group(...(st.ifaces || []).map(i => row({ icon: 'globe', label: i.name, value: i.state || '…' }))) : null,
			group(row({ icon: 'globe', label: 'Main connection', right: p }), row({ icon: 'globe', label: 'Second connection', right: b })),
			sectionTitle('How'), modeSeg, mh,
			group(row({ icon: 'gauge', label: 'Share for the main (both at once)', right: w1 }), row({ icon: 'gauge', label: 'Share for the second', right: w2 })),
			hint(st.installed ? 'Uses mwan3. Each connection is checked by pinging 1.1.1.1, 8.8.8.8 and 9.9.9.9.' : 'Installs mwan3 the first time (needs internet, about 1 MB).'),
			h('div', { class: 'actions' }, off, go));
	}

	/* ======================= country blocking ======================= */
	async function geo(page) {
		const { h, row, group, toggle, btn, busy, hint, note, sectionTitle } = App;
		head(page, 'Block countries', 'Refuse connections from whole countries (for example to an open port or a game server).');
		const st = await px('geo-status') || {};
		let list = [...new Set((st.countries || '').toUpperCase().split(/[\s,]+/).filter(c => /^[A-Z]{2}$/.test(c)))];
		const both = toggle(!!st.both, null, 'Both ways');
		const box = h('div');
		const draw = () => box.replaceChildren(group(...list.map(c => row({ label: App.flagOf(c) + App.countryName(c), right: h('button', { class: 'icon-btn danger', type: 'button', 'aria-label': 'Remove ' + App.countryName(c), onclick: () => { list = list.filter(x => x !== c); draw(); } }, App.icon('close')) })),
			row({ icon: 'plus', label: 'Add a country', onClick: async () => { const c = await App.pickCountry('Which country do you want to block?'); if (c && !list.includes(c)) { list.push(c); draw(); } } })));
		draw();
		const go = btn(st.enabled ? 'Save' : 'Turn on', () => busy(go, async () => {
			if (!list.length) throw new Error('Choose at least one country');
			await must('geo-apply', { a: list.join(' '), b: both.checked ? '1' : '0' });
			App.toast('Blocking starts once the address lists are downloaded (a minute).');
		}));
		const off = st.enabled ? btn('Turn off', () => busy(off, async () => { await must('geo-off'); App.toast('Off'); location.reload(); }), 'secondary') : null;
		page.append(st.enabled ? note('Country blocking is on.' + (st.status ? ' ' + st.status : ''), 'ok') : null,
			sectionTitle('Blocked countries'), box,
			group(row({ icon: 'shield', label: 'Also stop home devices reaching them', sub: 'Off: only connections from those countries are refused', right: both })),
			hint('Uses banIP with the country address lists from ipdeny.com, refreshed every day. Blocking a country also blocks its VPN servers, game servers and websites if "both ways" is on.' + (st.installed ? '' : ' Installs banIP the first time (needs internet).')),
			h('div', { class: 'actions' }, off, go));
	}

	/* ======================= USB sharing ======================= */
	async function usb(page) {
		const { h, row, group, toggle, input, field, btn, busy, hint, note, sectionTitle, fmt } = App;
		head(page, 'USB drive sharing', 'Share a USB drive with the computers and phones at home (Windows file sharing).');
		const st = await px('usb-status') || {};
		if (!st.installed || !st.automount) {
			const b = btn('Install USB sharing', () => busy(b, async () => { await installPkg('usb', 'USB sharing'); location.reload(); }));
			page.append(note('USB drives and file sharing need a few apps (drive support for ext4, exFAT and NTFS, automatic mounting and the ksmbd file server, about 1 MB).', 'info'), h('div', { class: 'btn-row' }, b));
			return;
		}
		const disks = st.disks || [];
		page.append(disks.length ? group(...disks.map(d => {
			const name = input({ value: d.name || d.path.split('/').pop().replace(/[^A-Za-z0-9_-]/g, '') || 'usb', style: { maxWidth: '130px' } });
			const share = toggle(!!d.shared, null, 'Share');
			const guest = toggle(d.shared ? !!d.guest : !st.user, null, 'Without password');
			const s = btn('Save', function () { const b = this; busy(b, async () => { await must('usb-share', { a: d.path, b: name.value.trim(), c: share.checked ? '1' : '0', d: guest.checked ? '1' : '0' }); App.toast('Saved'); }); }, 'small');
			return h('div', { class: 'row', style: { display: 'block' } },
				h('div', h('b', d.path), h('span', { class: 'hint' }, ` · ${d.fs} · ${fmt.bytes(d.free)} free of ${fmt.bytes(d.total)}`)),
				h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginTop: '6px' } }, 'Share as', name, share, 'No password', guest, s));
		})) : note('No USB drive is plugged in (or it could not be read). Plug one in and reload this page.', 'info'));
		const u = input({ value: st.user || '', placeholder: 'family' }), pw = App.password('', { autocomplete: 'new-password' });
		const su = btn('Save user', () => busy(su, async () => { await must('usb-user', { a: u.value.trim(), b: pw[0].value }); pw[0].value = ''; App.toast('User saved. Turn off “No password” on a drive to use it.'); }), 'secondary');
		page.append(sectionTitle('Password for shared drives'), h('div', { class: 'group' }, field('User name', u), field('Password', pw)), h('div', { class: 'actions' }, su),
			hint(`On Windows open \\\\${App.info.hostname || 'router'}\\ in the address bar; on a Mac: Finder → Go → Connect to Server → smb://${App.info.hostname || 'router'}.lan; on phones, any "SMB" file app.`));
	}

	/* ======================= mesh WiFi ======================= */
	async function mesh(page) {
		const { h, row, group, select, input, field, btn, busy, hint, note, sectionTitle, sleep, rpc } = App;
		head(page, 'Mesh WiFi', 'Link routers by WiFi so the network reaches further, without cables between them.');
		const st = await px('mesh-status') || {};
		if (!st.wpad_mesh) {
			const b = btn('Install mesh support', () => busy(b, async () => {
				if (!await App.confirm('Install the full WiFi app?', 'Mesh needs the full WiFi app instead of the basic one. It is downloaded first, then swapped: WiFi (and an internet connection over WiFi) goes off for about a minute. If anything fails, the basic app is put back from a saved copy. Do this from a device on a cable if you can.', 'Install')) return;
				await px('mesh-wpad');
				for (;;) { await sleep(3000); const j = await rpc('home-ui', 'plus', { action: 'job', a: 'pluswpad' }, { raw: true }).catch(() => null); if (j && j.state !== 'running') { if (j.error) throw new Error(j.error); break; } }
				App.toast('Mesh support installed'); location.reload();
			}));
			page.append(note('This router has the basic WiFi app, which cannot do mesh.', 'warn'), h('div', { class: 'btn-row' }, b));
			return;
		}
		const radios = (st.radios || []).filter(r => r.mesh_ok);
		if (!radios.length) { page.append(note('This router\'s WiFi chips cannot do mesh (802.11s).', 'warn')); return; }
		/* 3.4.2: the radio that brings the internet in over WiFi can't carry a mesh too; it is marked and not picked first */
		const free = radios.filter(r => !r.uplink);
		const band = r => r.band === '5g' ? '5 GHz' : r.band === '6g' ? '6 GHz' : '2.4 GHz';
		const bandName = r => `${band(r)}${radios.filter(x => x.band === r.band).length > 1 ? ' ' + r.name : ''}${r.uplink ? ': brings the internet in' : r.channel && r.channel !== 'auto' ? ` · ch ${r.channel}` : ''}`;
		const radioSel = () => select(radios.map(r => [r.name, bandName(r), !!r.uplink && free.length > 0]),
			(free.find(r => r.band === '5g') || free[0] || radios.find(r => r.band === '5g') || radios[0]).name);
		if (radios.some(r => r.uplink)) page.append(hint('This router gets its internet over WiFi. That radio can\'t carry a mesh too (it would lose the internet connection), so use the other radio. The routers in a mesh must all use the same band.'));
		for (const m of st.meshes || []) {
			const copy = btn('Copy join code', () => { navigator.clipboard && navigator.clipboard.writeText(m.code); App.toast('Copied. Paste it on the other router.'); }, 'secondary small');
			const leave = btn(st.role === 'node' ? 'Leave the mesh' : 'Turn the mesh off', () => busy(leave, async () => {
				if (!await App.confirm('Leave the mesh?', st.role === 'node' ? 'This router goes back to its own settings (its address and DHCP as before) and restarts its network.' : 'Routers that joined it lose their link to this one.', 'Leave', true)) return;
				await must('mesh-leave'); App.toast('Done'); setTimeout(() => location.reload(), 3000);
			}), 'secondary');
			page.append(group(row({ icon: 'link', label: `Mesh “${m.id}”`, sub: `${st.role === 'node' ? 'Joined' : 'Main router'} · ${m.radio}`, right: copy })),
				h('div', { class: 'group' }, h('div', { class: 'row', style: { wordBreak: 'break-all', fontFamily: 'monospace', fontSize: '12px' } }, m.code)),
				h('div', { class: 'btn-row' }, leave));
		}
		/* 3.4.8: every router in the mesh, the main one first, and how many there are */
		const mem = st.members || [];
		if ((st.meshes || []).length && mem.length) {
			const linkTxt = { ESTAB: 'linked', LISTEN: 'looking', OPN_SNT: 'connecting', OPN_RCVD: 'connecting', CNF_RCVD: 'connecting', HOLDING: 'closing', BLOCKED: 'blocked' };
			const sorted = [...mem].sort((a, b) => (b.role === 'main') - (a.role === 'main') || (b.me ? 1 : 0) - (a.me ? 1 : 0));
			page.append(sectionTitle(`Routers in the mesh: ${mem.length}`), group(...sorted.map(m => row({
				icon: m.role === 'main' ? 'home' : 'antenna',
				label: (m.name || m.mac) + (m.me ? ' (this router)' : ''),
				sub: [m.role === 'main' ? 'Main router' : 'Joined', m.ip, m.me ? null : (m.direct ? (linkTxt[m.link] || m.link || 'direct') : 'through another router')].filter(Boolean).join(' · '),
				value: m.signal ? `${m.signal} dBm` : '',
				href: !m.me && m.ip ? `http://${m.ip}/home/` : undefined }))));
			if (mem.length === 1) page.append(hint('No other router has joined yet. A router that joins shows up here within a minute.'));
			else if (st.role === 'node' && !mem.some(m => m.role === 'main')) page.append(hint('The main router is the one that hands out addresses; it shows as main once this router has its address from it.'));
		}
		if ((st.meshes || []).length) return;
		/* create */
		const r1 = radioSel(), id = input({ value: 'home-mesh', maxlength: 32 }), key = App.password('', { autocomplete: 'new-password' });
		const mk = btn('Create the mesh', () => busy(mk, async () => {
			const r = await must('mesh-create', { a: r1.value, b: id.value.trim(), c: key[0].value });
			await App.confirm('Mesh created', `Copy this join code and paste it on the other router (Router Home → More → WiFi & networks → Mesh WiFi → Join):\n\n${r.code}${r.note ? '\n\n' + r.note : ''}${r.warning ? '\n\n' + r.warning + '\n\nIf the internet does not come back within a minute and a half, the mesh is removed again by itself.' : ''}`, 'OK');
			location.reload();
		}));
		/* join */
		const r2 = radioSel(), code = input({ placeholder: 'Paste the join code from the main router' });
		const apMode = App.toggle(true, null, 'Access point');
		const sameWifi = App.toggle(true, null, 'Same WiFi name');
		const jn = btn('Join', () => busy(jn, async () => {
			if (apMode.checked && !await App.confirm('Turn this router into an access point?', 'It will get its address from the main router and stop handing out addresses itself. This page will stop answering at its current address: open Router Home on the main router and find this one under More → Routers on this network.\n\nIf it can\'t reach the main router within 3 minutes, it goes back to its own settings by itself.', 'Join', true)) return;
			await must('mesh-join', { a: code.value.trim(), b: r2.value, c: apMode.checked ? '1' : '0', d: sameWifi.checked ? '1' : '0' });
			App.toast('Joining… the network restarts.');
		}));
		page.append(sectionTitle('Main router: create a mesh'), h('div', { class: 'group' }, row({ icon: 'wifi', label: 'Radio', right: r1 }), field('Mesh name', id), field('Mesh password (8+ characters)', key)),
			h('div', { class: 'actions' }, mk),
			sectionTitle('Other router: join a mesh'), h('div', { class: 'group' }, field('Join code', code), row({ icon: 'wifi', label: 'Radio', sub: 'Same band as the main router', right: r2 }),
				row({ icon: 'antenna', label: 'Make this router an access point', sub: 'Recommended: one network, addresses from the main router', right: apMode }),
				row({ icon: 'wifi', label: 'Use the main router\'s WiFi name and password', sub: 'Phones move between the routers by themselves. Leaving the mesh puts this router\'s own back.', right: sameWifi })),
			h('div', { class: 'actions' }, jn),
			hint('Both routers need the same band and channel (the join code carries them). Put the second router where the main router\'s WiFi is still good: halfway is better than at the edge. The join code also carries the main router\'s WiFi name and password, so keep it private.'));
	}

	/* ======================= line quality ======================= */
	async function line(page) {
		const { h, group, row, toggle, hint, note, sectionTitle, every, uci } = App;
		head(page, 'Line quality', 'Every minute the router measures three places on the way to the internet. The first one with trouble is where it starts.');
		const box = h('div', h('div', { class: 'skeleton' })), top = h('div');
		page.append(top, box);
		const SPOTS = [['Modem or upstream router', 'Trouble here is in your home: the cable, the WiFi to it, or that box.'], ['Your provider', 'Trouble that starts here is your provider\'s.'], ['The internet', 'Trouble only here is further away.']];
		let hours = 3;
		const seg = App.seg([[1, '1 hour'], [3, '3 hours'], [24, '24 hours']], hours, v => { hours = v; load(); });
		async function load() {
			const st = await px('line') || {};
			const on = toggle(!!st.enabled, async () => {
				const all = await hu(); if (!all.main) await uci.add('home-ui', 'home-ui', {}, 'main');
				await uci.set('home-ui', 'main', { linequality: on.checked ? '1' : '0' }); await App.rpc('uci', 'commit', { config: 'home-ui' }); await must('apply');
				App.toast(on.checked ? 'The first results come in a minute' : 'Off'); load();
			}, 'Measure the line');
			top.replaceChildren(group(row({ icon: 'chart', label: 'Measure the line', sub: 'About 2 MB a day. Kept for 24 hours, in memory only.', right: on })));
			const all = (st.data || '').split('\n').map(l => l.split(' ')).filter(l => l.length === 7).map(l => ({ t: +l[0], v: [1, 3, 5].map(i => [l[i] === '-' ? null : +l[i], l[i + 1] === '-' ? null : +l[i + 1]]) }));
			if (!all.length) { box.replaceChildren(st.enabled ? note('Measuring. Come back in a few minutes.') : ''); return; }
			const end = all[all.length - 1].t, from = end - hours * 3600, pts = all.filter(p => p.t >= from);
			const sum = SPOTS.map((s, i) => { const v = pts.map(p => p.v[i]).filter(x => x[1] !== null), ms = v.map(x => x[0]).filter(x => x !== null).sort((a, b) => a - b);
				return v.length ? { loss: v.reduce((a, x) => a + x[1], 0) / v.length, mid: ms[ms.length >> 1], high: ms[Math.floor(ms.length * 0.95)] } : null; });
			/* a place may ignore pings while everything behind it answers: that isn't trouble */
			const trouble = i => sum[i] && sum[i].loss >= 1 && sum.slice(i + 1).every(x => !x || x.loss >= 1);
			const first = [0, 1, 2].find(trouble);
			box.replaceChildren(h('div', { style: { height: '14px' } }), seg, h('div', { style: { height: '14px' } }),
				note(first === undefined ? 'No lost packets that matter in this time.' : `Packets get lost, and it starts at: ${SPOTS[first][0].toLowerCase()}. ${SPOTS[first][1]}`, first === undefined ? 'ok' : 'warn'),
				...SPOTS.map((s, i) => [sectionTitle(s[0]), sum[i] ? h('div', { class: 'card' }, chart(pts, i, from, end),
					h('div', { class: 'hint', style: { margin: '8px 0 0' } }, sum[i].mid === undefined ? 'It doesn\'t answer pings.' : `Usually ${sum[i].mid} ms, ${sum[i].high} ms at busy moments · ${sum[i].loss < 0.05 ? 'nothing lost' : sum[i].loss.toFixed(1) + '% lost'}`))
					: hint(i === 1 ? 'Your provider\'s first machine doesn\'t answer, so it can\'t be measured.' : 'Nothing measured.')]));
		}
		/* delay as a line, lost packets as bars from the top */
		function chart(pts, i, from, end) {
			const NS = 'http://www.w3.org/2000/svg', W = 330, H = 84, mk = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
			const ms = pts.map(p => p.v[i][0]).filter(x => x !== null).sort((a, b) => a - b), max = Math.max(10, (ms[Math.floor(ms.length * 0.98)] || 10) * 1.25);
			const x = t => 26 + (t - from) / Math.max(60, end - from) * (W - 28), y = v => H - 16 - Math.min(v, max) / max * (H - 24);
			const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Delay and loss over time', style: 'width:100%;height:auto;display:block' });
			for (const v of [0, max / 2, max]) { svg.append(mk('line', { x1: 26, x2: W, y1: y(v), y2: y(v), stroke: 'var(--line, #8883)', 'stroke-width': 0.5 })); const t = mk('text', { x: 22, y: y(v) + 3, 'text-anchor': 'end', 'font-size': 8, fill: 'var(--muted, #888)' }); t.textContent = Math.round(v); svg.append(t); }
			for (const t of [from, (from + end) / 2, end]) { const e = mk('text', { x: Math.min(W - 2, x(t)), y: H - 3, 'text-anchor': t === from ? 'start' : t === end ? 'end' : 'middle', 'font-size': 8, fill: 'var(--muted, #888)' }); e.textContent = new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); svg.append(e); }
			let d = '', pen = false, last = 0;
			for (const p of pts) {
				const [m, loss] = p.v[i];
				if (loss) svg.append(mk('rect', { x: x(p.t) - 0.8, y: 8, width: Math.max(1.6, (W - 28) / Math.max(60, pts.length)), height: Math.max(2, loss / 100 * (H - 24)), fill: 'var(--offline, #e5484d)', opacity: 0.75 }));
				if (m === null || p.t - last > 200) pen = false;
				if (m !== null) { d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(m).toFixed(1)}`; pen = true; last = p.t; }
			}
			svg.append(mk('path', { d, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 1.4, 'stroke-linejoin': 'round' }));
			return svg;
		}
		every(60000, load);
	}

	/* ======================= my setup, in one picture ======================= */
	async function setup(page) {
		const { h, icon, call, info, uci, fmt, toggle, row, group, hint } = App;
		head(page, 'My setup', 'How your devices get to the internet, from top to bottom. Tap a box to open it.');
		const box = h('div', { class: 'setup' }, h('div', { class: 'skeleton' }));
		const cfg = await hu();
		const mon = toggle((cfg.alerts || {}).monthly === '1', async () => { try { await save('alerts', 'alerts', { monthly: mon.checked ? '1' : '0' }); App.toast(mon.checked ? 'On the first of every month you get one message' : 'Off'); } catch (e) { mon.checked = !mon.checked; App.toast(e.message, { bad: true }); } }, 'Monthly check');
		page.append(box, group(row({ icon: 'check', label: 'Health check every month', sub: 'One message on your phone: all is well, or what to look at (needs Alerts)', right: mon })));
		const priv = a => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(a || '');
		const [ifs, net, on, cl, board, clients] = await Promise.all([Data.interfaces().catch(() => []), uci.load('network'), call('home-ui', 'online').catch(() => null), call('home-ui', 'clash', { action: 'list' }).catch(() => null), call('system', 'board'), Data.clients().catch(() => [])]);
		const up = Data.uplink(ifs), addr = up && (up['ipv4-address'] || [])[0], gw = up && ((up.route || []).find(r => r.target === '0.0.0.0') || {}).nexthop;
		const live = !!(on && (on.online || on.state === 'online'));
		const card = (ic, t, s, state, to) => h(to ? 'a' : 'div', Object.assign({ class: 'setup-box ' + state }, to ? { href: '#/' + to } : {}), h('span', { class: 'bub' }, icon(ic)), h('span', { class: 'main' }, h('b', t), s ? h('span', { class: 'sub' }, s) : null), h('span', { class: 'dot ' + (state === 'on' ? 'on' : state === 'bad' ? 'off' : state === 'warn' ? 'warn' : '') }));
		const wire = (state, text) => h('div', { class: 'setup-wire ' + state }, text ? h('span', text) : null);
		const n4 = i => { const a = (i['ipv4-address'] || [])[0]; return a ? `${a.address}/${a.mask}` : ''; };
		const jobs = (cl && cl.jobs) || [], dns = jobs.find(j => j.id === 'dns'), tun = jobs.find(j => j.id === 'tunnel');
		const dnsText = info.adguard && dns && dns.win === 'adguardhome' ? 'AdGuard Home, then dnsmasq' : dns ? dns.apps.map(a => a.name).join(' and ') : 'dnsmasq';
		const vpns = ifs.filter(i => i.up && ['wireguard', 'amneziawg', 'openvpn', 'openconnect'].includes(i.proto));
		const locals = ifs.filter(i => i.interface === 'lan' || (net[i.interface] || {}).home_ui_net === '1');
		const count = i => { const a = (i['ipv4-address'] || [])[0]; if (!a) return 0; return clients.filter(c => c.online && (c.ips || []).some(ip => Net.validIp(ip) && Net.overlap(`${a.address}/${a.mask}`, ip + '/32'))).length; };
		const behind = addr && priv(addr.address) && !Data.isModemProto(up.proto);
		const st = live ? 'on' : up ? 'bad' : 'bad';
		box.replaceChildren(
			card('globe', 'Internet', live ? 'Works' : 'Doesn\'t answer', st, 'network/check'),
			wire(st, up && Data.isModemProto(up.proto) ? 'mobile network' : up && up.proto === 'pppoe' ? 'provider sign-in (PPPoE)' : null),
			behind ? [card('box', 'Modem or upstream router', gw || '', up ? 'on' : 'bad', null), wire(up ? 'on' : 'bad', /^(wl|phy)/.test(up.l3_device || up.device || '') ? 'WiFi' : 'cable')] : null,
			tun && tun.apps.length ? [card('vpn', tun.apps.map(a => a.name).join(' and '), tun.state === 'clash' ? 'Two of them want all your traffic' : 'All your traffic goes through it', tun.state === 'clash' ? 'warn' : 'on', tun.state === 'clash' ? 'network/clashes' : 'network/vpn'), wire('on')] : null,
			h('div', { class: 'setup-router' },
				card('box', (board && board.model) || 'This router', up ? `${Net.friendly(up, net[up.interface])}${addr ? ' · ' + addr.address : ''}` : 'No internet connection', up ? 'on' : 'bad', 'network'),
				h('div', { class: 'setup-side' },
					card('dns', 'Website names', dnsText, dns && dns.state === 'clash' ? 'warn' : 'on', dns && dns.state === 'clash' ? 'network/clashes' : 'network/dns'),
					card('lock', 'Firewall', (jobs.find(j => j.id === 'filter') || { apps: [] }).apps.map(a => a.name).join(', ') || 'OpenWrt\'s own', 'on', 'network/firewall'),
					vpns.length && !(tun && tun.apps.length) ? card('vpn', 'VPN', vpns.map(v => v.interface).join(', '), 'on', 'network/vpn') : null)),
			wire('on'),
			h('div', { class: 'setup-nets' }, ...locals.map(i => { const c = count(i); return card(i.interface === 'lan' ? 'home' : 'wifi', Net.friendly(i, net[i.interface]), `${c} device${c === 1 ? '' : 's'} · ${n4(i)}`, i.up ? 'on' : 'bad', i.interface === 'lan' ? 'devices' : 'network/lans'); })));
	}

	App.register('plus', {
		render(page, args) {
			const f = { alerts, wifisched, screentime, conns, bwhist, lanspeed, routers, wan2, geo, usb, mesh, line, setup }[args[0]];
			if (f) return f(page);
			location.hash = '#/more';
		}
	});

	/* the rows on the More page */
	return {};
})();
