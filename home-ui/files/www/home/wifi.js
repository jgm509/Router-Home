/* Router Home: WiFi page */
'use strict';

const WifiShare = (() => {
	const esc = s => String(s || '').replace(/([\\;,:"])/g, '\\$1');
	function code(cfg) {
		const enc = cfg.encryption || 'none';
		if (enc === 'none' || enc === 'owe') return `WIFI:T:nopass;S:${esc(cfg.ssid)};${cfg.hidden === '1' ? 'H:true;' : ''};`;
		const t = enc.startsWith('sae') && !enc.includes('mixed') ? 'SAE' : 'WPA';
		return `WIFI:T:${t};S:${esc(cfg.ssid)};P:${esc(cfg.key)};${cfg.hidden === '1' ? 'H:true;' : ''};`;
	}
	function show(cfg) {
		const { h, sheet, qrSvg, hint } = App;
		sheet('Share “' + cfg.ssid + '”', h('div',
			qrSvg(code(cfg)),
			h('dl', { class: 'kv' }, h('dt', 'Network'), h('dd', cfg.ssid), h('dt', 'Password'), h('dd', { class: 'mono' }, cfg.key || 'No password')),
			hint('Point a phone camera at the code to join without typing the password.')));
	}
	/* nets: wifi interfaces; prefer one that isn't 6 GHz-only WPA3 so older phones can join */
	function pick(nets) {
		const by = {};
		for (const i of nets) (by[i.config.ssid] = by[i.config.ssid] || []).push(i);
		const names = Object.keys(by);
		const best = n => (by[n].find(i => i.band !== '6g') || by[n][0]).config;
		if (names.length === 1) return show(best(names[0]));
		const { h, sheet, row, group } = App;
		const s = sheet('Share which network?', close => group(...names.map(n => row({ icon: 'wifi', label: n, onClick: () => { close(); show(best(n)); } }))));
	}
	return { show, pick, code };
})();

const WIDTHS = { '2g': [20, 40], '5g': [20, 40, 80, 160], '6g': [20, 40, 80, 160, 320] };
/* WiFi generations. "be" etc. are the letters on the box; the router writes them as EHT80, HE80, VHT80, HT40. */
const WIFI_GEN = [['EHT', 'WiFi 7', 'be'], ['HE', 'WiFi 6', 'ax'], ['VHT', 'WiFi 5', 'ac'], ['HT', 'WiFi 4', 'n']];
const GEN_ON = { '2g': ['EHT', 'HE', 'HT'], '5g': ['EHT', 'HE', 'VHT', 'HT'], '6g': ['EHT', 'HE'] };
const genOf = m => (String(m || '').match(/^(EHT|HE|VHT|HT)\d/) || [])[1] || '';
const genName = (g, band) => { const x = WIFI_GEN.find(w => w[0] === g); return x ? `${g === 'HE' && band === '6g' ? 'WiFi 6E' : x[1]} (${x[2]})` : ''; };
const DFS_5G = c => c >= 52 && c <= 144;
const RECOMMENDED = {
	'2g': { channel: 'auto', width: 20, why: 'Auto channel at 20 MHz. Wider channels on 2.4 GHz collide with neighbours and usually end up slower.' },
	'5g': { channel: '36', width: 80, why: 'Channel 36 at 80 MHz: fast, no radar wait, works with every device. Pick 160 MHz if you have no close neighbours.' },
	'6g': { channel: '37', width: 160, why: 'Channel 37 at 160 MHz. Most phones and laptops top out at 160 MHz on 6 GHz, so 320 MHz rarely adds speed.' }
};
const SECURITY = [
	['sae-mixed', 'WPA2/WPA3 (works with everything)'],
	['sae', 'WPA3 only (newest devices)'],
	['psk2+ccmp', 'WPA2 only (older devices)'],
	['none', 'No password']
];

App.register('wifi', {
	async render(page) {
		const { h, row, group, sectionTitle, hint, icon, every, btn, uci } = App;
		const nets = h('div', h('div', { class: 'skeleton' }));
		const radiosBox = h('div', h('div', { class: 'skeleton' }));
		const countryBox = h('div');
		page.append(
			h('h1', { class: 'page-title' }, 'Wireless'),
			sectionTitle('Networks', h('a', { class: 'link', href: '#', onclick: e => { e.preventDefault(); openAddNetwork(state, load); } }, 'Add network')),
			nets,
			sectionTitle('Radios'),
			radiosBox,
			hint('Each radio broadcasts on one band. Tap a radio to change its channel, width, WiFi version (be, ax, ac, n) or power.'),
			countryBox
		);

		const state = {};
		async function load() {
			const [radios, cfg] = await Promise.all([Data.wireless(), uci.load('wireless')]);
			Object.assign(state, { radios, cfg });
			const bandOfRadio = {}; for (const r of radios) bandOfRadio[r.name] = r;
			const counts = {};
			await Promise.all(radios.flatMap(r => r.ifaces.filter(i => i.ifname).map(async i => {
				const a = await App.call('iwinfo', 'assoclist', { device: i.ifname });
				counts[i.section] = ((a && a.results) || []).length;
			})));

			/* networks grouped by name */
			const groups = {};
			for (const s of uci.sections(cfg, 'wifi-iface')) {
				if ((s.mode || 'ap') !== 'ap') continue;
				const key = s.ssid || s['.name'];
				(groups[key] = groups[key] || []).push(s);
			}
			const netRows = Object.keys(groups).map(ssid => {
				const secs = groups[ssid];
				const on = secs.filter(s => s.disabled !== '1' && cfg[s.device] && cfg[s.device].disabled !== '1');
				const bands = on.map(s => (bandOfRadio[s.device] || {}).bandName).filter(Boolean);
				const users = secs.reduce((n, s) => n + (counts[s['.name']] || 0), 0);
				return row({
					icon: 'wifi', iconColor: on.length ? 'var(--online)' : null,
					label: ssid, sub: on.length ? `${bands.join(' · ')} · ${users} connected` : 'Off',
					right: secs.some(s => s.network && [].concat(s.network).join(' ').includes('guest')) ? h('span', { class: 'badge' }, 'Guest') : null,
					onClick: () => openNetwork(ssid, secs, state, load)
				});
			});
			nets.replaceChildren(netRows.length ? group(...netRows) : h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No WiFi networks yet. Use “Add network”.')));

			radiosBox.replaceChildren(group(...radios.map(r => {
				const c = cfg[r.name] || {};
				const iw = r.iwinfo || {};
				const width = iw.width || (c.htmode || '').replace(/\D/g, '');
				const cc = c.country;
				const sub = c.disabled === '1' ? 'Turned off' :
					!r.up ? (r.band === '6g' ? `Not on the air. Not every country allows 6 GHz${cc ? '' : ', and yours isn\'t chosen yet'}.` : 'Starting… (or failed to start)') :
					`Channel ${iw.channel || c.channel}${c.channel === 'auto' ? ' (auto)' : ''} · ${width || '?'} MHz${genOf(c.htmode) ? ' · ' + genName(genOf(c.htmode), r.band) : ''}${iw.txpower ? ` · ${iw.txpower} dBm` : ''}`;
				return row({ icon: 'antenna', iconColor: r.up ? 'var(--online)' : null, label: `${r.bandName} radio`, sub,
					right: h('span', { class: 'dot ' + (c.disabled === '1' ? '' : r.up ? 'on' : 'warn') }), onClick: () => openRadio(r, state, load) });
			})));
			const used = [...new Set(radios.map(r => (cfg[r.name] || {}).country || ''))];
			countryBox.replaceChildren(...!radios.length ? [] : [
				sectionTitle(['Country', App.explain('WiFi country',
					'Every country has its own rules for WiFi channels and power. The router needs to know where it stands: without a country it uses only what is allowed everywhere, so fewer channels, less power and usually no 6 GHz.',
					{ rec: 'The country the router is really in.' })]),
				used.includes('') ? App.note('No country is chosen yet. WiFi then uses fewer channels and less power.') : null,
				group(row({ icon: 'globe', label: 'WiFi country', sub: 'For every radio', right: used.length > 1 ? 'Different' : used[0] ? App.countryName(used[0]) : 'Choose', onClick: () => chooseCountry(state, load) }))
			].filter(Boolean));
		}
		every(30000, load);
	}
});

/* the new WiFi details, to keep before the change (a phone on this WiFi drops off right after) */
function newDetails(d) {
	const { h, sheet, qrSvg, hint, btn } = App;
	return new Promise(resolve => {
		let ok = false;
		sheet('Your new WiFi details', close => h('div',
			h('dl', { class: 'kv' }, h('dt', 'Network'), h('dd', d.ssid), h('dt', 'Password'), h('dd', { class: 'mono' }, d.encryption === 'none' ? 'No password' : d.key)),
			qrSvg(WifiShare.code(d)),
			hint('Every device on this WiFi must join again with these details, this phone too if it uses it. A screenshot helps: then you can also scan the code from another phone.'),
			hint('If no device joins within 5 minutes, the old details come back.'),
			h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), btn('Save', () => { ok = true; close(); }))), { onClose: () => resolve(ok) });
	});
}

/* how long a 5 GHz radio must listen for radar on this channel and width, in seconds */
function radarWait(ch, width) {
	if (!(+ch >= 36 && +ch <= 144)) return 0;
	const span = width / 5, start = (+ch < 100 ? 36 : 100) + Math.floor((+ch - (+ch < 100 ? 36 : 100)) / span) * span;
	const used = []; for (let c = start; c < start + span; c += 4) used.push(c);
	/* weather radar (5600-5650 MHz): 10 minutes in many countries */
	return used.some(c => c >= 120 && c <= 128) ? 600 : used.some(DFS_5G) ? 60 : 0;
}

function openNetwork(ssid, secs, state, reload) {
	const { h, row, group, field, input, password, select, toggle, btn, busy, uci, sheet, confirm, sectionTitle, hint, note } = App;
	const first = secs.find(s => (state.cfg[s.device] || {}).band !== '6g') || secs[0];
	const name = input({ value: ssid, maxlength: 32 });
	const [key, peek] = password(first.key || '', { minlength: 8, maxlength: 63 });
	const secVal = (first.encryption || 'none').startsWith('psk2') ? 'psk2+ccmp' : (first.encryption || 'none').replace('owe', 'none');
	const sec = select(SECURITY, SECURITY.some(s => s[0] === secVal) ? secVal : 'sae-mixed', { onchange: () => { keyField.hidden = sec.value === 'none'; } });
	const keyField = field('Password', [key, peek]); keyField.hidden = sec.value === 'none';
	const hidden = toggle(first.hidden === '1', null, 'Hide network name');
	const radios = state.radios;
	const bandToggles = radios.map(r => {
		const s = secs.find(x => x.device === r.name);
		return { r, s, t: toggle(!!s && s.disabled !== '1', null, r.bandName) };
	});

	sheet(ssid, close => {
		const save = btn('Save', () => busy(save, async () => {
			const n = name.value.trim();
			if (!n) throw new Error('Enter a network name');
			if (sec.value !== 'none' && (key.value.length < 8 || key.value.length > 63)) throw new Error('The password needs 8 to 63 characters');
			if (!bandToggles.some(b => b.t.checked)) throw new Error('Turn on at least one band, or delete the network');
			/* a new name, password or security throws every device off this WiFi: show the new details first */
			const details = { ssid: n, key: key.value, encryption: sec.value, hidden: hidden.checked ? '1' : '0' };
			const changed = n !== ssid || sec.value !== secVal || (sec.value !== 'none' && key.value !== (first.key || ''));
			if (changed && !await newDetails(details)) return;
			const tmpl = Object.assign({}, first);
			for (const b of bandToggles) {
				const is6 = b.r.band === '6g';
				/* 6 GHz requires WPA3 (or open with OWE) */
				const enc = sec.value === 'none' ? (is6 ? 'owe' : 'none') : (is6 ? 'sae' : sec.value);
				const vals = { ssid: n, encryption: enc, hidden: hidden.checked ? '1' : '0', disabled: b.t.checked ? '0' : '1' };
				if (sec.value !== 'none') vals.key = key.value;
				if (is6 && sec.value !== 'none') vals.ieee80211w = '2';
				if (b.s) {
					await uci.set('wireless', b.s['.name'], vals);
					if (sec.value === 'none' && b.s.key) await uci.unset('wireless', b.s['.name'], ['key']);
				} else if (b.t.checked) {
					await uci.addWifi(Object.assign({ device: b.r.name, mode: 'ap', network: tmpl.network || 'lan' }, vals));
				}
			}
			const mine = bandToggles.filter(b => b.s && b.t.checked).map(b => b.s['.name']).join(',');
			if (await uci.apply('Saving… WiFi restarts for a few seconds', changed && mine ? { wait: 300, wifi: details, watch: 'wifi', arg: mine } : { wait: 90 })) { close(); reload(); }
		}));
		const del = btn('Delete network', async () => {
			if (!await confirm(`Delete “${ssid}”?`, 'Devices using it will be disconnected.', 'Delete', true)) return;
			await busy(del, async () => {
				for (const s of secs) await uci.remove('wireless', s['.name']);
				if (await uci.apply()) { close(); reload(); }
			});
		}, 'secondary small');
		return h('div',
			h('div', { class: 'group' }, field('Network name', name), field('Security', sec), keyField),
			radios.some(r => r.band === '6g') && sec.value !== 'none' ? hint('6 GHz always uses WPA3, which every 6 GHz device supports.') : null,
			sectionTitle(['Bands', App.explain('Bands',
				'2.4 GHz reaches farthest and through walls, but is slower and crowded. 5 GHz is fast with good range. 6 GHz is the fastest and least crowded, but has the shortest range and only newer devices (WiFi 6E/7) see it.',
				'With the same name on several bands, devices pick the best band by themselves.',
				{ rec: 'Turn on all bands with the same name and password. Make a separate 2.4 GHz-only network only if an old smart-home gadget can\'t join.' })]),
			group(...bandToggles.map(b => row({ icon: 'antenna', label: b.r.bandName, sub: b.r.band === '2g' ? 'Longest range, slowest' : b.r.band === '5g' ? 'Good range and speed' : b.r.band === '6g' ? 'Fastest, shortest range, newest devices' : '', right: b.t }))),
			sectionTitle(['Options', App.explain('Hidden network',
				'A hidden network doesn\'t show up in the WiFi list; devices have to type its name to join.',
				'It doesn\'t make the network safer: the name is still sent when devices connect, and phones keep searching for it everywhere they go.',
				{ rec: 'Leave the name visible and use a strong password with WPA2/WPA3.' })]),
			group(row({ icon: 'lock', label: 'Hide network name', sub: 'Devices must type the name to join', right: hidden })),
			h('div', { class: 'actions' }, btn('Share', () => WifiShare.show({ ssid: name.value, key: key.value, encryption: sec.value, hidden: hidden.checked ? '1' : '0' }), 'secondary'), save),
			h('div', { class: 'btn-row', style: { justifyContent: 'center' } }, del));
	});
}

function openAddNetwork(state, reload) {
	const { h, row, group, field, input, password, select, toggle, btn, busy, uci, sheet, sectionTitle, hint } = App;
	const name = input({ placeholder: 'For example: Home-Guest', maxlength: 32 });
	const [key, peek] = password('', { minlength: 8, maxlength: 63 });
	const sec = select(SECURITY, 'sae-mixed', { onchange: () => { keyField.hidden = sec.value === 'none'; openHint.hidden = sec.value !== 'none'; } });
	const keyField = field('Password', [key, peek]);
	const openHint = hint(h('span', 'Without a password, anyone nearby can join your home network and see your devices. For visitors, add a ', h('a', { href: '#/network/lans' }, 'guest network'), ' instead.'));
	openHint.hidden = true;
	const t = state.radios.map(r => ({ r, t: toggle(r.band !== '6g', null, r.bandName) }));
	sheet('Add a network', close => {
		const save = btn('Create network', () => busy(save, async () => {
			const n = name.value.trim(), open = sec.value === 'none';
			if (!n) throw new Error('Enter a network name');
			if (!open && (key.value.length < 8 || key.value.length > 63)) throw new Error('The password needs 8 to 63 characters');
			if (!t.some(x => x.t.checked)) throw new Error('Pick at least one band');
			for (const x of t) if (x.t.checked) {
				const is6 = x.r.band === '6g';
				/* 6 GHz requires WPA3 (or open with OWE) */
				await uci.addWifi({ device: x.r.name, mode: 'ap', network: 'lan', ssid: n, key: open ? undefined : key.value,
					encryption: open ? (is6 ? 'owe' : 'none') : is6 ? 'sae' : sec.value, ieee80211w: is6 ? '2' : undefined });
			}
			if (await uci.apply('Creating network…')) { close(); reload(); }
		}));
		return h('div',
			h('div', { class: 'group' }, field('Network name', name), field('Security', sec), keyField),
			openHint,
			sectionTitle('Bands'),
			group(...t.map(x => row({ icon: 'antenna', label: x.r.bandName, right: x.t }))),
			hint('The new network joins your home network, so its devices can see each other and your other devices.'),
			h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), save));
	});
}

/* one country for all radios. Channels that aren't allowed everywhere go back to automatic, or the radio may not start. */
async function chooseCountry(state, reload) {
	const { uci, confirm } = App;
	const now = state.radios.map(r => (state.cfg[r.name] || {}).country).find(Boolean) || '';
	const cc = await App.pickCountry('Which country is the router in?', now);
	if (!cc) return;
	const reset = [], on = [];
	for (const r of state.radios) {
		const c = state.cfg[r.name] || {}, ch = +c.channel;
		if (c.country === cc) continue;
		if (ch && !(r.band === '2g' && ch <= 11) && !(r.band === '5g' && ch >= 36 && ch <= 48)) reset.push(r);
	}
	for (const r of state.radios) if ((state.cfg[r.name] || {}).disabled !== '1' && r.band !== '6g') on.push(r.name);
	if (state.radios.every(r => (state.cfg[r.name] || {}).country === cc)) return App.toast('Already set');
	if (!await confirm(`Set WiFi to ${App.countryName(cc)}?`, `WiFi restarts and every device reconnects.${reset.length ? ` The ${reset.map(r => r.bandName).join(' and ')} channel becomes automatic, because the old one may not be allowed there.` : ''} If WiFi doesn't start, the old country comes back.`, 'Set country')) return;
	for (const r of state.radios) await uci.set('wireless', r.name, Object.assign({ country: cc }, reset.includes(r) ? { channel: 'auto' } : {}));
	if (await uci.apply('Saving… WiFi restarts, which takes up to 2 minutes. Your phone joins again by itself.', on.length ? { wait: 100, watch: 'radio', arg: on.join(',') } : { wait: 90 })) reload();
}

async function openRadio(r, state, reload) {
	const { h, row, group, field, select, toggle, seg, btn, busy, uci, sheet, call, sectionTitle, hint, note } = App;
	const c = state.cfg[r.name] || {};
	const dev = (r.ifaces.find(i => i.ifname) || {}).ifname || r.name;
	const [fl, tp, inf] = await Promise.all([call('iwinfo', 'freqlist', { device: dev }), call('iwinfo', 'txpowerlist', { device: dev }), call('iwinfo', 'info', { device: dev })]);
	const bandNum = { '2g': 2, '5g': 5, '6g': 6 }[r.band];
	const chans = ((fl && fl.results) || []).filter(f => !f.band || f.band === bandNum)
		.filter(f => r.band !== '6g' || (f.channel - 1) % 4 === 0);
	const htmodes = (inf && inf.htmodes) || (r.iwinfo && r.iwinfo.htmodes) || [];
	const allowed = GEN_ON[r.band] || GEN_ON['5g'], cfgGen = genOf(c.htmode);
	/* what the chip can do; when it doesn't say, the version in use and the older ones */
	const gens = htmodes.length ? allowed.filter(g => g === cfgGen || htmodes.some(m => genOf(m) === g)) : allowed.slice(Math.max(0, allowed.indexOf(cfgGen)));
	let gen = cfgGen || gens[0];
	const widthsOf = g => { const all = WIDTHS[r.band].filter(w => g === 'HT' ? w <= 40 : g === 'EHT' || w <= 160);
		const can = all.filter(w => htmodes.includes(g + w)); return can.length ? can : all; };
	let supported = widthsOf(gen);
	const width0 = parseInt((c.htmode || '').replace(/\D/g, ''), 10) || 0;
	let width = width0 || supported[supported.length - 1], want = width;	/* want: comes back after trying an older version */

	const enabled = toggle(c.disabled !== '1', null, 'Radio on');
	const chanSel = select([['auto', 'Automatic']].concat(chans.map(f => [String(f.channel),
		`${f.channel} (${f.mhz} MHz)${r.band === '5g' && DFS_5G(f.channel) ? ' · radar check, 1 min to start' : f.restricted ? ' · limited' : ''}`])), c.channel || 'auto');
	const widthBox = h('div');
	const drawWidth = () => { supported = widthsOf(gen); width = supported.includes(want) ? want : supported[supported.length - 1];
		widthBox.replaceChildren(seg(WIDTHS[r.band].map(w => [w, String(w), !supported.includes(w)]), width, v => { width = want = v; })); };
	drawWidth();
	const genSel = select(gens.map((g, i) => [g, genName(g, r.band) + (i === 0 && gens.length > 1 ? ' · newest' : '')]), gen, { onchange: () => { gen = genSel.value; drawWidth(); genHint(); } });
	const genNote = h('div');
	const genHint = () => genNote.replaceChildren(gen === gens[0] ? '' : hint(gen === 'HT' ? 'Much slower. Only for very old devices that can\'t join otherwise.' : `Newer devices also use ${genName(gen, r.band)} then, so they get a bit slower. Helps when a device can't join or drops off.`));
	genHint();
	const powers = ((tp && tp.results) || []).map(p => p.dbm).filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => b - a);
	const pow = select([['', 'Maximum allowed']].concat(powers.filter(p => p > 0).map(p => [String(p), p + ' dBm'])), c.txpower || '');

	const rec = RECOMMENDED[r.band];
	sheet(`${r.bandName} radio`, close => {
		const save = btn('Save', () => busy(save, async () => {
			const vals = { disabled: enabled.checked ? '0' : '1', channel: chanSel.value, htmode: gen === cfgGen && width === width0 ? c.htmode : gen + width };
			if (pow.value) vals.txpower = pow.value;
			await uci.set('wireless', r.name, vals);
			if (!pow.value && c.txpower) await uci.unset('wireless', r.name, ['txpower']);
			const radar = r.band === '5g' && enabled.checked ? radarWait(chanSel.value, width) : 0;
			const auto = r.band === '5g' && enabled.checked && chanSel.value === 'auto';
			if (await uci.apply('Saving… this radio restarts for a few seconds', { wait: radar ? radar + 120 : auto ? 95 : 60, watch: 'radio', arg: r.name })) { close(); reload(); }
		}));
		return h('div',
			group(row({ icon: 'power', label: 'Radio on', sub: 'Turning it off removes this band from every network', right: enabled })),
			sectionTitle(['Channel', App.explain('Channel and width',
				'The channel is the slice of radio space the router talks on. Neighbors on the same channel slow each other down. Automatic picks a quiet one when the radio starts.',
				'Channel width: wider is faster, but picks up more interference and reaches a bit less far. On 2.4 GHz, 20 MHz is best almost everywhere.',
				'5 GHz channels marked “radar check” (DFS) are often the emptiest, but the router must listen for weather radar for a minute before using them, and moves away if it hears one.',
				{ rec: '2.4 GHz: 20 MHz, channel 1, 6 or 11 (or Automatic). 5 GHz: 80 MHz, Automatic or 36/149. 6 GHz: 160 MHz or more, Automatic.' })]),
			h('div', { class: 'group' }, field('Channel', chanSel), h('div', { class: 'field' }, h('span', 'Channel width (MHz)'), widthBox)),
			hint('Wider channels are faster but more sensitive to interference.' + (r.band === '6g' ? ' Your phone or laptop decides the width it uses; 320 MHz only helps devices that support it.' : '')),
			note(h('span', h('strong', 'Recommended: '), rec.why, ' ', h('a', { href: '#', onclick: e => {
				e.preventDefault();
				chanSel.value = chans.some(f => String(f.channel) === rec.channel) ? rec.channel : 'auto';
				want = supported.includes(rec.width) ? rec.width : supported[supported.length - 1];
				drawWidth();
			} }, 'Use this'))),
			sectionTitle(['WiFi version', App.explain('WiFi version',
				'The generation this band speaks: WiFi 7 (be), WiFi 6 (ax), WiFi 5 (ac) or WiFi 4 (n). Every version also lets older devices join.',
				'A few older devices, mostly cheap smart-home gadgets, don\'t understand the newest one and can\'t join. Going one or two steps back on that band helps them.',
				{ rec: 'The newest, unless a device can\'t join.' })]),
			h('div', { class: 'group' }, field('Version', genSel)), genNote,
			sectionTitle(['Power', App.explain('Transmit power',
				'How loud the router talks. Lower power can help when you have several access points close together, so devices move to the nearest one. Otherwise, more is better.',
				{ rec: 'Maximum allowed power.' })]),
			h('div', { class: 'group' }, field('Transmit power', pow)),
			hint(h('span', 'Allowed channels and power depend on the ', h('a', { href: '#', onclick: e => { e.preventDefault(); close(); chooseCountry(state, reload); } }, 'WiFi country'), c.country ? `: ${App.countryName(c.country)}.` : '. None is chosen yet.')),
			h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), save));
	});
}
