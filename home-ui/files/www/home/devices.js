/* Router Home: devices page */
'use strict';

App.register('devices', {
	async render(page) {
		const { h, row, group, sectionTitle, icon, fmt, every, hint, seg } = App;
		let showOld = false, filter = 'all', query = '', list = [], view = 'list', hasNlbw = false, nlbw = null, wifi = null, guestIfs = new Set();

		const search = h('input', { class: 'search', type: 'search', placeholder: 'Search by name, address or MAC', 'aria-label': 'Search devices',
			oninput: e => { query = e.target.value.toLowerCase(); draw(); } });
		const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter' });
		const viewSeg = seg([['list', 'List'], ['map', 'Map']], view, v => { view = v; draw(); });
		const body = h('div', h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }));
		page.append(h('h1', { class: 'page-title' }, 'Clients'), search, viewSeg, chips, body);

		/* which WiFi interfaces are guest networks, for the map grouping */
		Data.wireless().then(rs => {
			for (const r of rs) for (const i of r.ifaces) {
				if ([].concat(i.config.network || []).join(' ').includes('guest')) guestIfs.add(i.ifname);
			}
			draw();
		}).catch(() => { });

		function drawChips() {
			const counts = { all: list.filter(d => !d.leftover).length, online: list.filter(d => d.online).length, paused: list.filter(d => d.paused).length };
			chips.replaceChildren(...[['all', 'All'], ['online', 'Connected'], ['paused', 'Paused']].map(([k, l]) =>
				h('button', { type: 'button', class: 'chip', 'aria-pressed': filter === k ? 'true' : 'false', onclick: () => { filter = k; drawChips(); draw(); } }, `${l} ${counts[k]}`)));
		}

		function rateText(d) {
			if (!d.online || (!d.rateDown && !d.rateUp)) return '';
			return `↓ ${fmt.rateText(d.rateDown)} · ↑ ${fmt.rateText(d.rateUp)}`;
		}

		function draw() {
			const shown = list.filter(d => (filter === 'all' || (filter === 'online' && d.online) || (filter === 'paused' && d.paused)) &&
				(!query || [d.label, d.mac, ...d.ips].join(' ').toLowerCase().includes(query)));
			if (view === 'map') { drawMap(shown); return; }
			if (!shown.length) {
				body.replaceChildren(h('div', { class: 'group' }, h('div', { class: 'empty' },
					list.length ? 'No devices match.' : 'No devices yet. They show up here once they connect to your WiFi or a LAN port.')));
				return;
			}
			const on = shown.filter(d => d.online), off = shown.filter(d => !d.online && !d.leftover), old = shown.filter(d => d.leftover);
			const mk = d => {
				/* the button only toggles this device's own pause rule; a pause
				 * set by a person (see people.js) is left alone */
				const devPaused = d.pause.some(r => (r.name || '').startsWith(Data.PAUSE_PREFIX) && !(r.start_time || r.weekdays) && r.enabled !== '0');
				const pauseBtn = d.online ? h('span', {
					class: 'icon-btn', role: 'button', tabindex: '0', 'aria-label': devPaused ? 'Resume internet' : 'Pause internet',
					onclick: ev => { ev.stopPropagation(); toggleRowPause(d, devPaused, load); },
					onkeydown: ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); toggleRowPause(d, devPaused, load); } }
				}, icon(devPaused ? 'play' : 'pause')) : null;
				const rightNow = d.paused ? h('span', { class: 'badge paused' }, icon('pause'), 'Paused') :
					d.scheduled ? h('span', { class: 'badge' }, icon('clock'), 'Schedule') :
					d.wifi ? Data.signalBars(d.wifi.signal) : null;
				return row({
					icon: d.kind, iconColor: d.paused ? 'var(--offline)' : (d.online ? 'var(--online)' : null),
					label: d.label,
					sub: [[Data.connText(d), d.ips[0]].filter(Boolean).join(' · '), h('span', { 'data-rate': d.mac, 'data-sep': '1' }, rateText(d) ? ' · ' + rateText(d) : '')],
					right: pauseBtn ? h('span', { style: { display: 'flex', alignItems: 'center', gap: '2px' } }, pauseBtn, rightNow) : rightNow,
					onClick: () => openDevice(d, load)
				});
			};
			body.replaceChildren(
				on.length ? sectionTitle(`Connected now`) : null, on.length ? group(...on.map(mk)) : null,
				off.length ? sectionTitle('Seen before', forgetAll(off)) : null, off.length ? group(...off.map(mk)) : null,
				old.length ? sectionTitle('Old private addresses', forgetAll(old)) : null,
				old.length ? group(row({ icon: 'phone', label: `${old.length} old address${old.length > 1 ? 'es' : ''}`, sub: 'From phones that change their address. They go away by themselves when their time is up', right: showOld ? 'Hide' : 'Show', onClick: () => { showOld = !showOld; draw(); } }), ...(showOld ? old.map(mk) : [])) : null,
				hint('Tap a device to rename it, give it a fixed address or pause its internet.'),
				hasNlbw || !on.some(d => !d.wifi) ? null : hint('Live speeds of devices on a cable need nlbwmon: install it under More → Advanced → Apps, or run apk add nlbwmon. Monthly totals per device are on Interfaces → Data usage.')
			);
		}

		/* the network as a picture: the router at the top, devices grouped by
		 * how they connect (WiFi band and network, cable, seen before) */
		function drawMap(shown) {
			const on = shown.filter(d => d.online), off = shown.filter(d => !d.online && !d.leftover);
			const node = d => h('button', { type: 'button', class: 'map-node', onclick: () => openDevice(d, load) },
				h('span', { class: 'ic' }, icon(d.kind)),
				h('span', { class: 't' }, d.label),
				h('span', { class: 's', 'data-rate': d.mac, 'data-idle': d.online ? (d.wifi ? `WiFi · ${d.wifi.signal} dBm` : 'Cable') : 'Not connected' }, rateText(d) || (d.online ? (d.wifi ? `WiFi · ${d.wifi.signal} dBm` : 'Cable') : 'Not connected')));
			const kids = [h('div', { class: 'map-router' },
				h('span', { class: 'ic' }, icon('interfaces')),
				h('div', h('div', { class: 't' }, App.info.hostname || 'Router'),
					h('div', { class: 's' }, `${on.length} device${on.length === 1 ? '' : 's'} connected`)))];
			const wifiGroups = {};
			for (const d of on) if (d.wifi) {
				const key = (guestIfs.has(d.wifi.ifname) ? 'Guest · ' : '') + d.wifi.bandName + ' WiFi' + (d.wifi.ssid ? ' · ' + d.wifi.ssid : '');
				(wifiGroups[key] || (wifiGroups[key] = [])).push(d);
			}
			for (const key of Object.keys(wifiGroups).sort()) {
				kids.push(sectionTitle(`${key} (${wifiGroups[key].length})`));
				kids.push(h('div', { class: 'map-nodes' }, ...wifiGroups[key].map(node)));
			}
			const cable = on.filter(d => !d.wifi);
			if (cable.length) {
				kids.push(sectionTitle(`Cable (${cable.length})`));
				kids.push(h('div', { class: 'map-nodes' }, ...cable.map(node)));
			}
			if (off.length) {
				kids.push(sectionTitle('Seen before', forgetAll(off)));
				kids.push(h('div', { class: 'map-nodes' }, ...off.map(node)));
			}
			if (!shown.length) kids.push(h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No devices match.')));
			if (!hasNlbw && on.some(d => !d.wifi)) kids.push(hint('Live speeds of devices on a cable need nlbwmon: install it under More → Advanced → Apps, or run apk add nlbwmon.'));
			body.replaceChildren(...kids);
		}

		/* 3.2.6: clear "Seen before": the router forgets these devices (lease, name, fixed address, their rules) */
		function forgetAll(off) {
			return h('a', { class: 'link', href: '#', onclick: async e => {
				e.preventDefault();
				if (!await App.confirm(`Forget ${off.length} device${off.length > 1 ? 's' : ''}?`, off[0].leftover ? 'These old addresses are removed from the list. Nothing was saved for them.' : 'Every device under "Seen before" is removed from the list, with its name, fixed address, pause rules and screen-time limit. A device that connects again shows up as new.', 'Forget all', true)) return;
				await App.busy(null, async () => {
					const r = await App.rpc('home-ui', 'plus', { action: 'forget', a: off.map(d => d.mac).join(' ') }, { raw: true });
					if (r && r.error) throw new Error(r.error);
					await load();
					/* say what really happened */
					const left = off.filter(d => list.some(x => x.mac === d.mac && !x.online)).length;
					App.toast(left ? `${left} of ${off.length} are still there` : 'Forgotten', { bad: !!left });
				});
			} }, 'Forget all');
		}

		async function load() {
			const [clients, lr] = await Promise.all([Data.clients(), Data.liveRates()]);
			list = clients;
			nlbw = lr; hasNlbw = lr.hasNlbw;
			Data.mergeRates(list, wifi, nlbw);
			drawChips(); draw();
		}
		every(20000, load);

		/* live speeds every 2 s: only the speed texts change, so a tap on a
		 * row isn't lost to a redraw */
		every(2000, async () => {
			wifi = await Data.wifiRates();
			if (!list.length) return;
			Data.mergeRates(list, wifi, nlbw);
			const by = {}; for (const d of list) by[d.mac] = d;
			for (const el of body.querySelectorAll('[data-rate]')) {
				const d = by[el.dataset.rate]; if (!d) continue;
				const t = rateText(d);
				el.textContent = el.dataset.sep ? (t ? ' · ' + t : '') : (t || el.dataset.idle || '');
			}
		});
	}
});

function hostName(v) {
	return (v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’]/g, '')
		.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function openDevice(d, reload) {
	const { h, row, group, field, input, toggle, btn, busy, uci, rpc, call, sheet, fmt, confirm, toast, sectionTitle, hint, icon } = App;

	/* only this device's own rules — a pause set by a person (see people.js)
	 * is named "Pause person: <name>" and is left alone here */
	const devPause = d.pause.filter(r => (r.name || '').startsWith(Data.PAUSE_PREFIX));
	const sched = devPause.filter(r => r.start_time || r.weekdays);
	const now = devPause.filter(r => !(r.start_time || r.weekdays));
	const firstSched = sched[0] || {};
	/* an overnight schedule is stored as two rules: start..23:59 and 00:00..stop */
	const schedStop = (sched.find(r => r.start_time === '00:00:00') || firstSched).stop_time;
	const schedStart = (sched.find(r => r.start_time !== '00:00:00') || firstSched).start_time;
	const schedDays = (sched.find(r => r.start_time !== '00:00:00') || firstSched).weekdays;

	const name = input({ value: d.name, placeholder: 'For example: living-room-tv', maxlength: 60 });
	const pauseNow = toggle(now.some(r => r.enabled !== '0'), null, 'Pause internet now');
	const reserve = toggle(!!(d.host && d.host.ip), () => { ipField.hidden = !reserve.checked; }, 'Always use the same address');
	const ip = input({ value: (d.host && d.host.ip) || d.ips.find(x => !x.includes(':')) || '', inputmode: 'decimal' });
	const ipField = field('Address', ip); ipField.hidden = !reserve.checked;

	const schedOn = toggle(sched.length > 0, () => { schedBox.hidden = !schedOn.checked; }, 'Bedtime schedule');
	const days = new Set((schedDays || 'Mon Tue Wed Thu Fri Sat Sun').split(/\s+/).filter(Boolean));
	const dayChips = h('div', { class: 'chips' }, DAYS.map(dn => h('button', { type: 'button', class: 'chip', 'aria-pressed': days.has(dn) ? 'true' : 'false',
		onclick: e => { days.has(dn) ? days.delete(dn) : days.add(dn); e.currentTarget.setAttribute('aria-pressed', days.has(dn)); } }, dn)));
	const from = input({ type: 'time', value: (schedStart || '22:00:00').slice(0, 5) });
	const to = input({ type: 'time', value: (schedStop || '07:00:00').slice(0, 5) });
	const schedBox = h('div', { hidden: !sched.length },
		h('div', { class: 'field' }, h('span', 'Days'), dayChips),
		field('Pause from', from), field('Until', to));

	const byAddr = d.private && d.ownIp && !(d.ips[0] || '').includes(':');
	const w = d.wifi;
	const facts = h('dl', { class: 'kv' },
		h('dt', 'Status'), h('dd', d.paused ? 'Internet paused' : (d.online ? 'Connected' : 'Not connected')),
		w ? [h('dt', 'Connection'), h('dd', `${w.bandName} WiFi (${w.ssid || ''})`),
			h('dt', 'Signal'), h('dd', `${w.signal} dBm`),
			w.rx && w.rx.rate ? [h('dt', 'Link speed'), h('dd', `↓ ${Math.round(w.rx.rate / 1000)} / ↑ ${Math.round((w.tx && w.tx.rate || 0) / 1000)} Mbps${w.rx.mhz ? ` · ${w.rx.mhz} MHz` : ''}`)] : null,
			w.connected ? [h('dt', 'Connected for'), h('dd', fmt.duration(w.connected))] : null] :
			(d.online ? [h('dt', 'Connection'), h('dd', 'Cable (LAN port)')] : null),
		d.ips.length ? [h('dt', 'Address'), h('dd', d.ips.join(', ') + (d.ownIp && d.private ? ' (set on the device)' : ''))] : null,
		(d.oldIps || []).length ? [h('dt', 'Before'), h('dd', d.oldIps.join(', '))] : null,
		h('dt', 'MAC'), h('dd', { class: 'mono' }, fmt.mac(d.mac)));

	sheet(d.label, close => {
		const save = btn('Save', async () => busy(save, async () => {
			const label = hostName(name.value) || d.label;
			const hostVals = {};
			/* name + reserved address live in a DHCP "host" entry */
			/* a private address that can change, with an address typed in on the device: only the address stays the same,
			 * so the name goes with that */
			if (byAddr && !reserve.checked) {
				const nm = hostName(name.value);
				if (nm && d.nameEntry) await uci.set('dhcp', d.nameEntry['.name'], { name: nm });
				else if (nm) await uci.add('dhcp', 'domain', { name: nm, ip: d.ips[0], home_ui: '1' });
				else if (d.nameEntry) await uci.remove('dhcp', d.nameEntry['.name']);
			} else if (name.value.trim() || reserve.checked) {
				if (reserve.checked && !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip.value.trim())) throw new Error('Enter an address like 192.168.1.50');
				hostVals.mac = d.mac; hostVals.name = hostName(name.value) || undefined;
				hostVals.dns = '1';
				if (d.host) {
					await uci.set('dhcp', d.host['.name'], hostVals);
					if (reserve.checked) await uci.set('dhcp', d.host['.name'], { ip: ip.value.trim() });
					else if (d.host.ip) await uci.unset('dhcp', d.host['.name'], ['ip']);
				} else {
					if (reserve.checked) hostVals.ip = ip.value.trim();
					await uci.add('dhcp', 'host', hostVals);
				}
			} else if (d.host) {
				await uci.remove('dhcp', d.host['.name']);
			}

			/* pause rules */
			for (const r of devPause) await uci.remove('firewall', r['.name']);
			/* 3.2.6: src '*' (any network), not 'lan': a device on a guest or game network was never paused */
			const base = { src: '*', dest: '*', src_mac: [d.mac], proto: 'all', target: 'REJECT', family: 'any' };
			if (pauseNow.checked) await uci.add('firewall', 'rule', Object.assign({ name: `${Data.PAUSE_PREFIX}: ${label}` }, base));
			if (schedOn.checked) {
				if (!days.size) throw new Error('Pick at least one day for the schedule');
				const a = from.value || '22:00', b = to.value || '07:00';
				const dl = DAYS.filter(x => days.has(x));
				const sname = `${Data.PAUSE_PREFIX} (schedule): ${label}`;
				const fw = await uci.load('firewall');
				if (a < b) {
					await Data.addBedtime(fw, Object.assign({ name: sname, start_time: a + ':00', stop_time: b + ':00', weekdays: dl.join(' ') }, base));
				} else {
					const next = dl.map(x => DAYS[(DAYS.indexOf(x) + 1) % 7]);
					await Data.addBedtime(fw, Object.assign({ name: sname, start_time: a + ':00', stop_time: '23:59:59', weekdays: dl.join(' ') }, base));
					await Data.addBedtime(fw, Object.assign({ name: sname, start_time: '00:00:00', stop_time: b + ':00', weekdays: next.join(' ') }, base));
				}
			}
			if (await uci.apply()) {
				if (pauseNow.checked || schedOn.checked) for (const a of d.ips) await call('home-ui', 'flush_device', { ip: a });
				close(); reload();
			}
		}));

		return h('div',
			h('div', { class: 'group' }, facts),
			sectionTitle('Name'),
			h('div', { class: 'group' }, field('Device name', name)),
			hint('Letters, numbers and dashes. Spaces become dashes. Other devices can reach it as name.lan.'),
			byAddr ? App.note(`Its address ${d.ips[0]} was typed in on the device, so it never tells the router its name. Give it a name here: the name stays with ${d.ips[0]}, also when its MAC address changes. A pause doesn't stay: that goes by MAC address.`) :
			d.private && !d.host ? App.note('This device uses a private address. If it changes for every connection (the default on GrapheneOS), the router sees a new device each time, and a name, fixed address or pause doesn\'t stick. To change that for your own WiFi: on the phone, open this WiFi network → Privacy → per-network address.') : null,
			sectionTitle('Internet access'),
			d.person ? group(row({ icon: 'user', label: `Part of ${d.person}`,
				sub: d.personPause.length ? 'Paused by this person — change it on the People page' : 'Pause and bedtime are set for the whole person',
				href: '#/network/people' })) : null,
			group(
				row({ icon: 'pause', label: 'Pause internet', sub: 'Blocks internet for this device until you turn it back on', right: pauseNow }),
				row({ icon: 'clock', label: 'Bedtime schedule', sub: 'Pause automatically at set times', right: schedOn }),
				schedBox),
			hint('The device stays connected to your WiFi and can still reach other devices at home.'),
			!d.online ? group(row({ icon: 'power', label: 'Wake up', sub: 'Send a wake-on-LAN packet to start this device', onClick: () => wakeDevice(d) })) : null,
			sectionTitle(['Address', App.explain('Fixed address',
				'The router normally hands out addresses as devices join, and a device can get a different one later.',
				'A fixed address keeps it the same, which printers, cameras, servers and port forwarding need.',
				{ rec: 'Use a fixed address for anything other devices or forwards point to; leave phones and laptops automatic.' })]),
			group(row({ icon: 'link', label: 'Always use the same address', sub: 'Useful for printers, cameras and port forwarding', right: reserve }), ipField),
			App.info.adguard ? group(row({ icon: 'shield', label: 'AdGuard Home rules', sub: 'Blocked services, schedule, safe search for this device', onClick: () => { close(); Agh.openClient(null, null, d); } })) : null,
			d.ips.some(x => !x.includes(':')) ? group(row({ icon: 'globe', label: 'Forward a port to this device', sub: 'For a game server, camera or home server', onClick: () => { close(); Firewall.openForward(null, null, null, { ip: (d.host && d.host.ip) || d.ips.find(x => !x.includes(':')), name: d.name }); } })) : null,
			h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), save),
			/* 3.2.6: on the router (plus forget): also its DHCP lease, so it leaves "Seen before", and its screen-time limit */
			(!d.online || d.host || d.nameEntry || d.pause.length) ? h('div', { class: 'btn-row', style: { justifyContent: 'center' } },
				btn('Forget this device', async ev => {
					if (!await confirm('Forget this device?', d.online ? 'Its name, fixed address, pause rules and screen-time limit will be removed. It can still connect.' : 'It is removed from "Seen before", with its name, fixed address, pause rules and screen-time limit. If it connects again, it shows up as a new device.', 'Forget', true)) return;
					await busy(null, async () => {
						const r = await rpc('home-ui', 'plus', { action: 'forget', a: d.mac }, { raw: true });
						if (r && r.error) throw new Error(r.error);
						toast('Forgotten'); close(); reload();
					});
				}, 'secondary small')) : null
		);
	});
}

/* one-tap pause/resume from the Clients list: only this device's own rule.
 * A pause set by a person is left alone (change it on the People page). */
async function toggleRowPause(d, wasPaused, reload) {
	const { uci, call, toast } = App;
	const fw = await uci.load('firewall');
	for (const r of uci.sections(fw, 'rule')) {
		if (!(r.name || '').startsWith(Data.PAUSE_PREFIX)) continue;
		if (r.start_time || r.weekdays) continue;
		if (![].concat(r.src_mac || []).map(m => String(m).toLowerCase()).includes(d.mac)) continue;
		await uci.remove('firewall', r['.name']);
	}
	if (!wasPaused) {
		await uci.add('firewall', 'rule', {
			name: `${Data.PAUSE_PREFIX}: ${d.name || d.label}`,
			src: '*', dest: '*', src_mac: [d.mac], proto: 'all', target: 'REJECT', family: 'any'
		});
	}
	if (await uci.apply(null, { net: false })) {
		if (!wasPaused) for (const a of d.ips) await call('home-ui', 'flush_device', { ip: a });
		toast(wasPaused ? `Internet back on for ${d.label}` : `Internet paused for ${d.label}`);
		reload();
	}
}

/* Wake-on-LAN: send the magic packet from the router. The router needs the
 * etherwake app for it; if it is missing, offer to install it first. */
async function wakeDevice(d) {
	const { call, toast, confirm, sleep } = App;
	const r = await call('home-ui', 'wol', { mac: d.mac }).catch(() => null);
	if (r && r.ok) { toast('Wake-up packet sent. The device should start in a few seconds.'); return; }
	if (r && r.error === 'missing') {
		if (!await confirm('Wake-on-LAN needs the etherwake app', 'It is a small package from the OpenWrt feeds. Install it now?', 'Install')) return;
		const s = await call('home-ui', 'sysx', { action: 'pkg', trigger: 'install', names: 'etherwake' }).catch(() => null);
		if (s && s.error) { toast(s.error === 'busy' ? 'Another package job is running' : s.error, { bad: true }); return; }
		for (let i = 0; i < 120; i++) {
			await sleep(1500);
			const st = await call('home-ui', 'sysx', { action: 'pkg-status' }).catch(() => null);
			if (!st) continue;
			if (st.state === 'done' || st.state === 'failed') {
				if (st.state === 'done') {
					const r2 = await call('home-ui', 'wol', { mac: d.mac }).catch(() => null);
					if (r2 && r2.ok) toast('Wake-up packet sent. The device should start in a few seconds.');
					else toast('Installed, but the wake-up packet did not send. Try again.', { bad: true });
				} else toast(st.message || 'The install did not work.', { bad: true });
				return;
			}
		}
		return;
	}
	toast((r && r.error) || 'The wake-up packet did not send.', { bad: true });
}
