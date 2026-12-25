/* Router Home: VPN services through burrow (github.com/Aladex/burrow).
 * burrow is one WireGuard client for Proton VPN, NordVPN, Mullvad and any
 * WireGuard .conf; everything here goes through its rpcd object 'burrow'.
 * An "account" is one sign-in with a service; a "tunnel" (burrow calls it an
 * instance) is one VPN connection that uses an account. Proton's password is
 * turned into a proof in this page with the SRP code burrow-proton installs,
 * so it never reaches the router. */
'use strict';

const Burrow = (() => {
	const SRP_BASE = '/luci-static/resources/burrow/provider/proton/';
	const LUCI_PAGE = '/cgi-bin/luci/admin/vpn/burrow';
	const bq = (m, p) => App.call('burrow', m, p || {});
	const braw = (m, p) => App.rpc('burrow', m, p || {}, { raw: true });

	/* burrow answers errors as a string, or (create_account) as { code, message } */
	const errText = r => !r ? 'The router did not answer' : typeof r.error === 'string' ? r.error
		: (r.error && r.error.message) || (r.ok === false ? 'It did not work' : '');
	async function must(m, p) {
		const r = await braw(m, p);
		if (!r || r.error || r.ok === false) throw new Error(errText(r));
		return r;
	}

	const PROVIDER = {
		proton: { name: 'Proton VPN', login: 'Proton username and password' },
		nord: { name: 'NordVPN', login: 'an access token from your Nord Account (Services → NordVPN → Set up NordVPN manually)' },
		mullvad: { name: 'Mullvad VPN', login: 'your 16-digit account number' },
		wireguard: { name: 'WireGuard file', login: 'a .conf file from any VPN service or your own server' }
	};
	const HOP = {
		standard: ['Standard', 'Normal servers, fastest.'],
		single: ['Standard', 'Normal servers, fastest.'],
		secure_core: ['Secure Core', 'Traffic goes through a hardened server in Switzerland, Iceland or Sweden first. Slower. Needs a paid plan.'],
		tor: ['Tor', 'Traffic exits through the Tor network. Much slower. Needs a paid plan.'],
		multihop: ['Multihop', 'Traffic enters at one server and leaves at another, in another country. Slower.'],
		onion: ['Onion over VPN', 'Traffic exits through the Tor network. Much slower.']
	};
	const DNS = {
		standard: 'The service\'s DNS', threat: 'NordVPN DNS with Threat Protection', config: 'DNS from the file',
		block_ads: 'Mullvad DNS, blocks ads', block_trackers: 'blocks trackers', block_malware: 'blocks malware',
		block_ads_trackers: 'blocks ads and trackers', block_ads_trackers_malware: 'blocks ads, trackers and malware',
		block_adult: 'blocks adult sites', block_gambling: 'blocks gambling', block_social: 'blocks social media', block_all: 'blocks all of these'
	};
	const STATE = {
		connected: ['Connected', 'on'],
		connecting: ['Connecting…', 'warn'],
		degraded: ['Connection problem', 'warn'],
		disconnected: ['Not connected', 'off'],
		disabled: ['Off', ''],
		not_configured: ['Not set up yet', '']
	};
	const ACTION = {
		set_account: 'Choose which account this tunnel uses',
		account_unavailable: 'The app for this VPN service isn\'t installed any more',
		account_change: 'Moving to another account didn\'t finish',
		login: 'Sign in again',
		second_factor: 'Enter your two-factor code',
		account_expired: 'The account\'s paid time ran out',
		renew_key: 'The tunnel\'s key needs renewing'
	};
	const stateOf = s => (s && s.configured && s.enabled === false) ? 'disabled' : ((s && s.state) || 'not_configured');
	const provName = id => (PROVIDER[id] && PROVIDER[id].name) || id;

	let providers = [];      /* burrow.providers: what is installed, with capabilities */
	const capsOf = pid => ((providers.find(p => p.id === pid) || {}).capabilities) || {};
	const locCache = {};     /* account → locations tree */

	function flag(cc) {
		if (!cc || cc.length !== 2) return '';
		cc = cc.toUpperCase() === 'UK' ? 'GB' : cc.toUpperCase();
		return String.fromCodePoint(...[...cc].map(c => 0x1f1e6 + c.charCodeAt(0) - 65)) + ' ';
	}
	function countryName(code, tree) {
		const c = (tree && tree.countries || []).find(x => x.code === String(code || '').toLowerCase());
		if (c) return c.display_name || c.name;
		try { return new Intl.DisplayNames(undefined, { type: 'region' }).of(String(code).toUpperCase()); } catch (e) { return String(code || '').toUpperCase(); }
	}
	function cityName(code, tree) {
		for (const c of (tree && tree.countries) || [])
			for (const ci of c.cities || []) if (ci.code === code) return ci.name;
		return String(code || '').split('-').slice(1).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || code;
	}
	function locLabel(code, tree) {
		if (!code) return '';
		return code.includes('-') ? `${flag(code.split('-')[0])}${cityName(code, tree)}, ${countryName(code.split('-')[0], tree)}` : flag(code) + countryName(code, tree);
	}
	function whereText(s, cfg) {
		const loc = s && s.location || {}, tree = s && locCache[s.account];
		if (s && s.gateway && (loc.country || loc.city))
			return `${flag(loc.country)}${loc.city ? cityName(loc.city, tree) + ', ' : ''}${countryName(loc.country, tree)} · ${s.gateway}`;
		const set = [].concat((cfg && cfg.locations) || []);
		if (cfg && cfg.exit_mode === 'server' && cfg.fixed_server) return 'Pinned server ' + cfg.fixed_server;
		if (set.length) return set.map(c => locLabel(c, tree)).join(', ');
		return 'Fastest server';
	}

	/* ---------- connect: the detached apply, then its result ---------- */
	async function waitApply(inst) {
		const until = Date.now() + 300000;
		await App.sleep(1500);
		while (Date.now() < until) {
			const st = await bq('apply_status');
			if (st && st.instance === inst && (st.state === 'done' || st.state === 'failed' || st.state === 'success' || st.state === 'failure'))
				return st.result || { state: 'failure', error: st.error || 'The connection attempt did not report a result' };
			if (st && st.instance === inst && st.state !== 'running') return st.result || { state: 'failure', error: st.error || 'The connection attempt stopped' };
			await App.sleep(2000);
		}
		return { state: 'failure', error: 'Still connecting after 5 minutes. Check the log.' };
	}
	async function connect(inst) {
		App.toast('Connecting… burrow checks a real connection to the server; this can take up to a minute.', { sticky: true });
		const r = await braw('apply_start', { instance: inst });
		if (r && r.error) throw new Error(errText(r));
		const res = await waitApply(inst);
		if (res.state === 'success') App.toast(`Connected through ${res.gateway || 'the VPN'}`);
		else if (res.state === 'partial_failure') App.toast(`The server ${res.gateway || ''} isn't answering. Try “Change server” or another location.`, { bad: true });
		else App.toast(res.error || 'The VPN did not come up', { bad: true });
		return res;
	}

	/* ---------- sign-in, one sheet per kind of service ---------- */
	function loadScript(src) {
		return new Promise((ok, bad) => {
			const s = document.createElement('script');
			s.src = src; s.onload = ok; s.onerror = () => bad(new Error('Could not load ' + src));
			document.head.appendChild(s);
		});
	}
	async function srp() {
		if (window.ProtonSRP) return window.ProtonSRP;
		await loadScript(SRP_BASE + 'vendor/bcrypt.js');
		await loadScript(SRP_BASE + 'srp.js');
		if (!window.ProtonSRP) throw new Error('The Proton sign-in code did not load. Is burrow-proton installed?');
		return window.ProtonSRP;
	}
	const login = (account, payload) => braw('login', { account, payload });

	function openSignIn(acc, step, onDone) {
		const { h, field, input, password, btn, busy, sheet, hint } = App;
		const pid = acc.provider;
		if (pid === 'wireguard') return openImport(acc, onDone);
		sheet(`Sign in to ${provName(pid)}`, close => {
			const body = h('div');
			const finish = msg => { App.toast(msg || `Signed in to ${provName(pid)}`); close(); onDone && onDone(true); };
			const drawCode = () => {
				const code = input({ type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 8, placeholder: '123456' });
				const go = btn('Continue', () => busy(go, async () => {
					if (!/^[0-9]{6,8}$/.test(code.value.trim())) throw new Error('Enter the 6-digit code from your authenticator app');
					const r = await login(acc.id, { step: 'totp', code: code.value.trim() });
					if (r.ok !== true) throw new Error(errText(r));
					finish();
				}));
				code.onkeydown = e => { if (e.key === 'Enter') go.click(); };
				body.replaceChildren(h('div', { class: 'group' }, field('Two-factor code', code)), hint('Open your authenticator app and enter the code.'),
					h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), go));
				setTimeout(() => code.focus(), 50);
			};
			if (step === 'second_factor') { drawCode(); return body; }
			if (pid === 'proton') {
				const u = input({ type: 'email', autocomplete: 'username', placeholder: 'you@proton.me' });
				const [p, peek] = password('', { autocomplete: 'current-password' });
				const go = btn('Sign in', () => busy(go, async () => {
					const user = u.value.trim();
					if (!user || !p.value) throw new Error('Enter your Proton username and password');
					const S = await srp();
					const info = await login(acc.id, { step: 'info', username: user });
					if (!info.next || info.next.step !== 'proof' || !info.next.data) throw new Error(errText(info));
					const d = info.next.data;
					const proofs = await S.prepareLogin({ version: d.version, username: user, password: p.value,
						saltBase64: d.salt, modulusBase64: d.modulus, serverEphemeralBase64: d.server_ephemeral });
					p.value = '';
					const res = await login(acc.id, { step: 'proof', username: user, srp_session: d.srp_session,
						client_ephemeral: proofs.clientEphemeral, client_proof: proofs.clientProof });
					const code = res.next && res.next.step === 'totp';
					if (res.ok !== true && !code) throw new Error(errText(res));
					/* the server must prove it knows the password too; a missing proof is no proof */
					const data = (code ? res.next.data : res.data) || {};
					if (!data.server_proof || !S.verifyServerProof(proofs.expectedServerProof, data.server_proof)) {
						await login(acc.id, { step: 'abort' }).catch(() => {});
						throw new Error('Proton\'s answer could not be verified, so sign-in was stopped');
					}
					if (code) return drawCode();
					finish();
				}));
				p.onkeydown = e => { if (e.key === 'Enter') go.click(); };
				body.replaceChildren(
					h('div', { class: 'group' }, field('Proton username or email', u), field('Password', [p, peek])),
					hint('Your password is checked here in the browser and never reaches the router. The router keeps only a sign-in token.'),
					h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), go));
				setTimeout(() => u.focus(), 50);
				return body;
			}
			/* NordVPN: an access token; Mullvad: the account number */
			const isNord = pid === 'nord';
			const v = input(isNord ? { type: 'password', autocomplete: 'off', placeholder: '64 letters and digits' }
				: { type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: '1234 5678 9012 3456' });
			const go = btn('Sign in', () => busy(go, async () => {
				const val = v.value.replace(/\s+/g, '');
				if (!val) throw new Error(isNord ? 'Paste your NordVPN access token' : 'Enter your account number');
				const r = await login(acc.id, isNord ? { token: val } : { account_number: val });
				v.value = '';
				if (r.ok !== true) throw new Error(errText(r));
				finish();
			}));
			v.onkeydown = e => { if (e.key === 'Enter') go.click(); };
			body.replaceChildren(h('div', { class: 'group' }, field(isNord ? 'Access token' : 'Mullvad account number', v)),
				hint(isNord ? 'Create it in your Nord Account: Services → NordVPN → Set up NordVPN manually → Generate new token. It is kept only on the router.'
					: 'The account number is the sign-in at Mullvad. It is kept only on the router.'),
				h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), go));
			setTimeout(() => v.focus(), 50);
			return body;
		});
	}

	/* a WireGuard .conf: imported into the account's own server list */
	function openImport(acc, onDone) {
		const { h, field, input, btn, busy, sheet, hint, note } = App;
		sheet('Add a WireGuard file', close => {
			const name = input({ placeholder: 'home', maxlength: 24 });
			const country = input({ placeholder: 'de', maxlength: 2, style: { textTransform: 'lowercase' } });
			const city = input({ placeholder: 'Berlin (optional)', maxlength: 64 });
			const text = h('textarea', { rows: 6, placeholder: '[Interface]\nPrivateKey = …', spellcheck: 'false', style: { fontFamily: 'monospace', fontSize: '12px' } });
			const file = App.filePick({ accept: '.conf,text/plain', onchange: async () => {
				const f = file.files[0]; if (!f) return;
				text.value = await f.text();
				if (!name.value) name.value = f.name.replace(/\.conf$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+/, '').slice(0, 24);
			} });
			const go = btn('Add', () => busy(go, async () => {
				const r = await braw('provider_rpc_write', { account: acc.id, method: 'import',
					args: { name: name.value.trim().toLowerCase(), country: country.value.trim(), city: city.value.trim(), text: text.value } });
				if (!r || r.ok !== true) {
					const msg = errText(r);
					if (/replace the identity/.test(msg) && await App.confirm('Use the new file\'s key?', msg + '\n\nTunnels using the old key get the new one within a day, or now if you reconnect them.', 'Replace', true)) {
						const r2 = await braw('provider_rpc_write', { account: acc.id, method: 'import',
							args: { name: name.value.trim().toLowerCase(), country: country.value.trim(), city: city.value.trim(), text: text.value, replace_identity: true } });
						if (!r2 || r2.ok !== true) throw new Error(errText(r2));
					} else throw new Error(msg);
				}
				text.value = '';
				await braw('refresh_locations', { account: acc.id }).catch(() => {});
				delete locCache[acc.id];
				App.toast('Added. Choose it as the location of a tunnel.'); close(); onDone && onDone(true);
			}));
			return h('div',
				h('div', { class: 'group' }, field('Name', name), field('Country of the server (2 letters)', country), field('City', city)),
				h('div', { class: 'group' }, field('Configuration', text), field('Or pick the file', file)),
				note('The file holds a private key. It is stored only on the router, readable by root.', 'info'),
				hint('Every file added to one WireGuard account must use the same key and addresses (one [Interface]); add a second WireGuard account for another one.'),
				h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), go));
		});
	}

	/* ---------- location picker ---------- */
	async function ensureLocations(account, force) {
		if (locCache[account] && locCache[account].available && !force) return locCache[account];
		let l = await bq('locations', { account });
		if (!l || !l.available || force) {
			await braw('refresh_locations', { account }).catch(() => {});
			const until = Date.now() + 120000;
			while (Date.now() < until) {
				await App.sleep(2500);
				const st = await bq('refresh_status', { account });
				if (!st || st.state !== 'running') break;
			}
			l = await bq('locations', { account });
		}
		locCache[account] = l;
		return l;
	}

	function openLocation(s, cfg, onDone) {
		const { h, row, group, sheet, hint, note, btn, busy, uci } = App;
		const inst = s.instance, account = s.account;
		const hop = cfg.hop_mode || (capsOf(s.provider).hop_modes || [{ id: 'standard' }])[0].id;
		sheet('Choose location', close => {
			const body = h('div', h('div', { class: 'skeleton' }));
			const search = h('input', { class: 'search', type: 'search', placeholder: 'Search country or city', 'aria-label': 'Search locations', style: { marginTop: '14px' } });
			const list = h('div');
			const choose = code => busy(null, async () => {
				close();
				await uci.set('burrow', inst, { locations: code ? [code] : [], exit_mode: 'locations' });
				if (!code) await uci.unset('burrow', inst, ['locations']).catch(() => {});
				await uci.unset('burrow', inst, ['country_code', 'city_code']).catch(() => {});
				await App.rpc('uci', 'commit', { config: 'burrow' });
				await connect(inst);
				onDone && onDone();
			});
			let open = null, tree = null;
			const countOf = x => (x.modes && x.modes[hop] && x.modes[hop].count) || 0;
			const loadOf = x => x.modes && x.modes[hop] ? x.modes[hop].load : null;
			const cnt = x => `${countOf(x)} server${countOf(x) === 1 ? '' : 's'}${loadOf(x) != null ? ` · ${Math.round(loadOf(x))}% busy` : ''}`;
			const flagIcon = cc => h('span', { style: { fontSize: '22px', lineHeight: 1 } }, flag(cc).trim() || '🌐');
			const top = group(row({ icon: 'globe', label: 'Fastest server', sub: 'Any location', onClick: () => choose('') }));
			const draw = () => {
				const all = (tree.countries || []).filter(c => countOf(c) > 0);
				const citiesOf = c => (c.cities || []).filter(ci => countOf(ci) > 0).sort((a, b) => a.name.localeCompare(b.name));
				const nameOf = c => c.display_name || c.name;
				if (open) {
					const c = all.find(x => x.code === open);
					search.hidden = true; top.hidden = true;
					list.replaceChildren(
						h('a', { class: 'link', href: '#', style: { display: 'inline-block', margin: '4px 0 10px' }, onclick: e => { e.preventDefault(); open = null; draw(); } }, '‹ All countries'),
						group(row({ icon: flagIcon(c.code), label: `Anywhere in ${nameOf(c)}`, sub: 'The least busy server there', onClick: () => choose(c.code) }),
							...citiesOf(c).map(ci => row({ icon: 'globe', label: ci.name, sub: cnt(ci), onClick: () => choose(ci.code) }))));
					return;
				}
				search.hidden = false; top.hidden = false;
				const q = search.value.trim().toLowerCase();
				const rows = [];
				for (const c of all.sort((a, b) => nameOf(a).localeCompare(nameOf(b)))) {
					const cities = citiesOf(c);
					const cMatch = !q || nameOf(c).toLowerCase().includes(q) || c.code === q;
					const hits = q ? cities.filter(ci => ci.name.toLowerCase().includes(q)) : [];
					if (!cMatch && !hits.length) continue;
					if (cMatch) rows.push(row({ icon: flagIcon(c.code), label: nameOf(c), sub: cnt(c) + (cities.length > 1 ? ` · ${cities.length} cities` : ''),
						onClick: () => { if (cities.length > 1) { open = c.code; draw(); } else choose(c.code); } }));
					for (const ci of hits) rows.push(row({ icon: flagIcon(c.code), label: ci.name, sub: `${nameOf(c)} · ${cnt(ci)}`, onClick: () => choose(ci.code) }));
				}
				list.replaceChildren(rows.length ? group(...rows) : h('div', { class: 'empty' }, 'No location matches.'));
			};
			search.oninput = draw;
			ensureLocations(account).then(l => {
				if (!l || !l.available) {
					body.replaceChildren(note(s.provider === 'wireguard' ? 'No WireGuard file is added to this account yet.' : 'The server list could not be downloaded. Check that the router is online and the account is signed in, then try again.', 'warn'),
						h('div', { class: 'actions' }, btn('Close', close, 'secondary')));
					return;
				}
				tree = l;
				draw();
				body.replaceChildren(top, search, list, hint(hop === 'standard' || hop === 'single' ? 'Busy % is how loaded the servers are. Lower is usually faster.' : `Showing ${(HOP[hop] || [hop])[0]} servers only (change this in the tunnel's settings).`));
			});
			return body;
		});
	}

	/* ---------- one tunnel's settings ---------- */
	function openSettings(s, cfg, onDone) {
		const { h, row, group, seg, toggle, select, btn, busy, sheet, hint, sectionTitle, uci } = App;
		const inst = s.instance, caps = capsOf(s.provider);
		const modes = (caps.hop_modes || []).map(m => m.id);
		const dnsIds = (caps.dns || []).map(d => d.id);
		let hop = cfg.hop_mode || modes[0] || 'standard';
		const all = toggle(cfg.auto_routing === '1', null, 'Every home device');
		const ks = toggle(cfg.killswitch === '1', null, 'Kill switch');
		const dns = select([['off', 'The router\'s usual DNS'], ...dnsIds.map(id => [id, DNS[id] || id])], dnsIds.includes(cfg.vpn_dns) ? cfg.vpn_dns : 'off', { 'aria-label': 'DNS' });
		const hopHint = hint((HOP[hop] || ['', ''])[1]);
		const hopSeg = modes.length > 1 ? seg(modes.map(id => [id, (HOP[id] || [id])[0]]), hop, v => { hop = v; hopHint.textContent = (HOP[v] || ['', ''])[1]; }) : null;
		const rot = toggle(cfg.rotation_enabled === '1', () => { rotWhen.disabled = !rot.checked; }, 'Change server automatically');
		const rotWhen = select([['60', 'Every hour'], ['180', 'Every 3 hours'], ['360', 'Every 6 hours'], ['720', 'Every 12 hours'], ['1440', 'Once a day']],
			['60', '180', '360', '720', '1440'].includes(cfg.rotation_interval) ? cfg.rotation_interval : '360', { 'aria-label': 'How often' });
		rotWhen.disabled = !rot.checked;
		const wd = toggle(cfg.watchdog === '1', null, 'Reconnect by itself');
		const steered = [].concat(cfg.source_network || []).length > 0;
		sheet(`Tunnel settings · ${inst}`, close => {
			const save = btn('Save', () => busy(save, async () => {
				const v = { auto_routing: all.checked ? '1' : '0', killswitch: ks.checked ? '1' : '0', vpn_dns: dns.value, hop_mode: hop,
					rotation_enabled: rot.checked ? '1' : '0', rotation_mode: 'interval', rotation_interval: rotWhen.value, watchdog: wd.checked ? '1' : '0' };
				await uci.set('burrow', inst, v);
				await App.rpc('uci', 'commit', { config: 'burrow' });
				close();
				if (s.enabled) await connect(inst); else App.toast('Saved');
				onDone && onDone();
			}));
			return h('div',
				sectionTitle(['What goes through it', App.explain('Traffic',
					'Every home device: all devices on the home network use this VPN while it is connected.',
					'Off: the tunnel connects but nothing is sent through it, unless you chose networks in LuCI (burrow’s “steered networks”).',
					'Kill switch: if the VPN drops, those devices lose internet instead of going online without it.',
					{ rec: 'Every home device on, kill switch on if hiding your address matters.' })]),
				group(
					row({ icon: 'devices', label: 'Every home device', sub: steered && !all.checked ? 'Now: only the networks chosen in LuCI' : 'Send the whole home network through this VPN', right: all }),
					row({ icon: 'lock', label: 'Kill switch', sub: 'No internet for those devices while the VPN is down', right: ks }),
					row({ icon: 'dns', label: 'Name lookups (DNS)', right: dns })),
				hopSeg ? [sectionTitle('Server type'), hopSeg, hopHint] : null,
				sectionTitle('Server changes'),
				group(
					row({ icon: 'refresh', label: 'Change server automatically', sub: cfg.exit_mode === 'server' ? 'Off while a server is pinned (in LuCI)' : 'A new server in the same location', right: rot }),
					row({ icon: 'clock', label: 'How often', right: rotWhen }),
					row({ icon: 'vpn', label: 'Reconnect by itself', sub: 'Tries another server when this one stops answering', right: wd })),
				hint('Saving reconnects the tunnel if it is on.'),
				h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), save));
		});
	}

	/* ---------- one tunnel ---------- */
	function openInstance(s, cfg, reload) {
		const { h, row, group, btn, busy, sheet, hint, note, sectionTitle, fmt } = App;
		const inst = s.instance, st = stateOf(s);
		const [label, dot] = STATE[st] || [st, ''];
		sheet(`${provName(s.provider)} · ${inst}`, close => {
			const ipVal = h('span', '—');
			const done = () => { close(); reload(); };
			const kids = [group(
				row({ icon: 'vpn', iconColor: st === 'connected' ? 'var(--online)' : null, label, sub: whereText(s, cfg), right: h('span', { class: 'dot ' + dot }) }),
				row({ icon: 'key', label: 'Account', value: s.account_label || s.account || '—' }),
				s.latest_handshake_seconds != null && st !== 'disabled' ? row({ icon: 'clock', label: 'Server contact', value: s.latest_handshake_seconds < 5 ? 'just now' : fmt.duration(s.latest_handshake_seconds) + ' ago' }) : null,
				st === 'connected' ? row({ icon: 'globe', label: 'VPN address', value: ipVal,
					right: btn('Check', function () { const b = this; busy(b, async () => { ipVal.textContent = 'checking…'; const r = await must('external_ip', { instance: inst }); ipVal.textContent = r.ip || '?'; }); }, 'secondary small') }) : null,
				s.rotation && s.rotation.enabled && s.rotation.next_run && !s.fixed ? row({ icon: 'refresh', label: 'Next server change', value: new Date(s.rotation.next_run * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) }) : null)];
			if (s.action_required) {
				const why = ACTION[s.action_required] || s.action_required;
				kids.push(note(why + '.', 'warn'));
				if (s.action_required === 'renew_key') {
					const rn = btn('Renew key', () => busy(rn, async () => { await must('key_renew', { instance: inst }); App.toast('Key renewed'); await connect(inst); done(); }), 'small');
					kids.push(h('div', { class: 'btn-row' }, rn));
				}
			}
			if (s.uplink_wait) kids.push(note('Waiting for the internet connection before connecting.', 'info'));
			kids.push(sectionTitle('Location'), group(
				row({ icon: 'globe', label: 'Location', sub: whereText({ ...s, gateway: null }, cfg), onClick: () => { close(); openLocation(s, cfg, reload); } }),
				row({ icon: 'edit', label: 'Tunnel settings', sub: [cfg.auto_routing === '1' ? 'every home device' : 'not used by home devices', cfg.killswitch === '1' ? 'kill switch on' : null,
					cfg.hop_mode && !['standard', 'single'].includes(cfg.hop_mode) ? (HOP[cfg.hop_mode] || [cfg.hop_mode])[0] : null,
					cfg.rotation_enabled === '1' ? 'changes server automatically' : null].filter(Boolean).join(' · '),
					onClick: () => { close(); openSettings(s, cfg, reload); } })));
			const actions = [];
			if (st === 'disabled' || st === 'disconnected' || st === 'not_configured') {
				const on = btn('Connect', () => busy(on, async () => { await connect(inst); done(); }));
				actions.push(on);
			} else {
				if (!s.fixed) {
					const rot = btn('Change server', () => busy(rot, async () => {
						App.toast('Finding another server…', { sticky: true });
						const r = await braw('rotate_now', { instance: inst });
						if (r && r.error) App.toast(errText(r), { bad: true });
						else if (r && r.skipped) App.toast(r.reason || 'No other server to switch to');
						else App.toast(r && r.server ? `Now using ${r.server}` : 'Server changed');
						done();
					}), 'secondary');
					actions.push(rot);
				}
				const off = btn('Disconnect', () => busy(off, async () => {
					await must('disconnect', { instance: inst });
					App.toast('VPN off. Devices that used it are on the normal internet again.');
					done();
				}), 'secondary');
				actions.push(off);
			}
			kids.push(h('div', { class: 'actions' }, actions));
			kids.push(h('p', { class: 'hint' }, h('a', { class: 'link', href: '#', onclick: async e => {
				e.preventDefault();
				if (!await App.confirm(`Delete the tunnel “${inst}”?`, 'It is disconnected and its settings and key are removed. The account stays signed in.', 'Delete', true)) return;
				await busy(null, async () => { await must('delete_instance', { instance: inst }); App.toast('Tunnel deleted'); done(); });
			} }, 'Delete this tunnel')));
			return h('div', kids);
		});
	}

	/* ---------- new account / new tunnel ---------- */
	function openAddAccount(reload) {
		const { h, row, group, sheet, hint, field, input, btn, busy } = App;
		const avail = providers.filter(p => !p.unavailable);
		sheet('Add a VPN service', close => {
			if (!avail.length) return h('div', App.note('No VPN service app is installed. Install burrow-proton, burrow-nord, burrow-mullvad or burrow-wireguard (More → Advanced → Apps).', 'warn'));
			const body = h('div');
			const pick = p => {
				const label = input({ value: provName(p.id).replace(/ VPN$| file$/, ''), maxlength: 32 });
				const go = btn('Add', () => busy(go, async () => {
					const r = await must('create_account', { provider: p.id, label: label.value.trim() });
					close();
					const acc = { id: r.account.id, provider: p.id, label: r.account.label };
					openSignIn(acc, '', () => afterSignIn(acc, reload));
					reload();
				}));
				body.replaceChildren(h('div', { class: 'group' }, field('Name on this page', label)),
					hint(`You sign in with ${(PROVIDER[p.id] || {}).login || 'the service\'s sign-in'}. Add a second account of the same service with another name.`),
					h('div', { class: 'actions' }, btn('Back', () => draw(), 'secondary'), go));
			};
			const draw = () => body.replaceChildren(group(...avail.map(p => row({ icon: 'vpn', label: provName(p.id), sub: 'Sign in with ' + ((PROVIDER[p.id] || {}).login || p.name), onClick: () => pick(p) }))),
				hint('More services: install their burrow app (burrow-proton, burrow-nord, burrow-mullvad, burrow-wireguard).'));
			draw();
			return body;
		});
	}

	function openAddTunnel(accounts, reload) {
		const { h, field, input, select, toggle, row, group, sheet, hint, btn, busy, uci } = App;
		sheet('Add a tunnel', close => {
			const used = new Set();
			const name = input({ placeholder: 'home', maxlength: 12 });
			const acct = select(accounts.map(a => [a.id, `${a.label} (${provName(a.provider)})`]), accounts[0] && accounts[0].id, { 'aria-label': 'Account' });
			const all = toggle(true, null, 'Every home device');
			const go = btn('Add and connect', () => busy(go, async () => {
				const n = name.value.trim();
				if (!/^[A-Za-z0-9_]{1,12}$/.test(n)) throw new Error('Use 1 to 12 letters, digits or _ for the name');
				if (used.has(n)) throw new Error('A tunnel has that name already');
				await must('create_instance', { instance: n, account: acct.value });
				await uci.set('burrow', n, { auto_routing: all.checked ? '1' : '0' });
				await App.rpc('uci', 'commit', { config: 'burrow' });
				close(); reload();
				await connect(n);
				reload();
			}));
			return h('div',
				h('div', { class: 'group' }, field('Name', name), field('VPN account', acct)),
				group(row({ icon: 'devices', label: 'Every home device', sub: 'Send the home network through it (you can change this later)', right: all })),
				hint('It connects to the fastest server; choose a location afterwards. Each tunnel is a separate VPN connection with its own key.'),
				h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), go));
		});
	}

	async function afterSignIn(acc, reload) {
		reload();
		if (acc.provider === 'wireguard') return;
		App.toast('Getting the server list…', { sticky: true });
		const l = await ensureLocations(acc.id, true);
		App.toast(l && l.available ? 'Ready. Add a tunnel or choose a location.' : 'Signed in, but the server list could not be downloaded yet.', l && l.available ? null : { bad: true });
		reload();
	}

	/* ---------- the section on the VPN page ---------- */
	async function render(box, reload) {
		const { h, row, group, btn, busy, note, hint, info, uci, sectionTitle } = App;
		if (!info.burrow) { box.replaceChildren(); box.hidden = true; return; }
		box.hidden = false;
		const [pv, ac, all, conf] = await Promise.all([bq('providers'), bq('accounts'), bq('instances'), uci.load('burrow')]);
		if (!pv || !ac || !all) {
			box.replaceChildren(note('burrow is installed but not answering. Restart rpcd (More → This router → Restart or reset) and try again.', 'warn'));
			return;
		}
		providers = pv.providers || [];
		const accounts = (ac.accounts || []).filter(a => a.available !== false);
		const insts = all.instances || [];
		const sessions = await Promise.all(accounts.map(a => a.login === 'none' ? Promise.resolve({ logged_in: true }) : bq('session_state', { account: a.id })));
		const kids = [];

		/* tunnels */
		const rows = insts.map(s => {
			const cfg = conf[s.instance] || {};
			const st = stateOf(s);
			const [label, dot] = STATE[st] || [st, ''];
			return row({ icon: 'vpn', iconColor: st === 'connected' ? 'var(--online)' : null,
				label: `${label} · ${s.instance}`, sub: [provName(s.provider), whereText(s, cfg)].filter(Boolean).join(' · '),
				right: h('span', { class: 'dot ' + dot }), onClick: () => openInstance(s, cfg, reload) });
		});
		if (rows.length) kids.push(group(...rows));
		for (const s of insts) {
			const r = s.routing || {};
			if (stateOf(s) !== 'connected' || r.mode !== 'none') continue;
			const fix = btn('Send all home devices through it', () => busy(fix, async () => {
				await uci.set('burrow', s.instance, { auto_routing: '1' });
				await App.rpc('uci', 'commit', { config: 'burrow' });
				await connect(s.instance); reload();
			}), 'small');
			kids.push(note(h('div', h('p', { style: { margin: '0 0 8px' } }, `“${s.instance}” is connected, but no home device uses it yet.`), fix), 'warn'));
		}
		const ready = accounts.filter((a, i) => sessions[i] && sessions[i].logged_in);
		if (ready.length) kids.push(h('div', { class: 'btn-row' }, btn('Add a tunnel', () => openAddTunnel(ready, reload), rows.length ? 'secondary small' : 'small')));

		/* accounts */
		kids.push(sectionTitle('VPN accounts'));
		const arows = accounts.map((a, i) => {
			const ss = sessions[i] || {};
			const ok = ss.logged_in;
			const need = !ok ? (ss.action === 'second_factor' ? 'Two-factor code needed' : ss.action === 'account_expired' ? 'Paid time ran out' : 'Not signed in') : null;
			const uses = (a.instances || []).length;
			return row({ icon: 'key', label: `${a.label} · ${provName(a.provider)}`,
				sub: need || (a.provider === 'wireguard' ? 'Tap to add a .conf file' : `Signed in${uses ? ` · ${uses} tunnel${uses === 1 ? '' : 's'}` : ''}`),
				right: need ? h('span', { class: 'dot warn' }) : null,
				onClick: () => openAccount(a, ss, reload) });
		});
		kids.push(arows.length ? group(...arows) : group(h('div', { class: 'empty' }, 'No VPN account yet.')));
		kids.push(h('div', { class: 'btn-row' }, btn('Add a VPN service', () => openAddAccount(reload), 'secondary small')));
		kids.push(h('p', { class: 'hint' }, 'Proton VPN, NordVPN, Mullvad and WireGuard files, through burrow.', info.luci ? [' · ', h('a', { class: 'link', href: LUCI_PAGE }, 'Advanced settings')] : null));
		box.replaceChildren(...kids);
	}

	function openAccount(a, ss, reload) {
		const { h, row, group, btn, busy, sheet, hint, note } = App;
		sheet(`${a.label} · ${provName(a.provider)}`, close => {
			const kids = [];
			const acctBox = h('div');
			if (!ss.logged_in && a.provider !== 'wireguard') {
				kids.push(note(ss.action === 'account_expired' ? 'The account\'s paid time ran out. Renew it at the service, then sign in again.' : 'This account is not signed in, so its tunnels can\'t connect.', 'warn'));
				const si = btn(ss.action === 'second_factor' ? 'Enter code' : 'Sign in', () => { close(); openSignIn(a, ss.action === 'second_factor' ? 'second_factor' : '', () => afterSignIn(a, reload)); }, 'small');
				kids.push(h('div', { class: 'btn-row' }, si));
			}
			if (a.provider === 'wireguard') {
				const listBox = h('div', h('div', { class: 'skeleton' }));
				kids.push(listBox, h('div', { class: 'btn-row' }, btn('Add a .conf file', () => { close(); openImport(a, reload); }, 'small')));
				bq('provider_rpc', { account: a.id, method: 'list' }).then(r => {
					const cs = (r && r.configs) || [];
					listBox.replaceChildren(cs.length ? group(...cs.map(c => row({ icon: 'globe', label: `${flag(c.country)}${c.name}`, sub: `${c.city || c.country.toUpperCase()} · ${c.peers} server${c.peers === 1 ? '' : 's'}`,
						right: btn('Remove', function () { const b = this; busy(b, async () => {
							await must('provider_rpc_write', { account: a.id, method: 'remove', args: { name: c.name } });
							await braw('refresh_locations', { account: a.id }).catch(() => {});
							delete locCache[a.id]; App.toast('Removed'); close(); reload();
						}); }, 'secondary small') }))) : h('div', { class: 'empty' }, 'No file added yet.'));
				});
			} else if (ss.logged_in) {
				kids.push(acctBox);
				bq('account', { account: a.id }).then(info => {
					if (!info || info.error) return;
					const bits = [info.plan, info.devices_max ? `${info.devices_used != null ? info.devices_used + ' of ' : 'up to '}${info.devices_max} devices` : null,
						info.expires_at ? 'paid until ' + new Date(info.expires_at * 1000).toLocaleDateString() : null].filter(Boolean);
					if (bits.length) acctBox.replaceChildren(group(row({ icon: 'key', label: 'Plan', value: bits.join(' · ') })));
				});
			}
			const out = btn(a.provider === 'wireguard' ? 'Remove all files' : 'Sign out', () => busy(out, async () => {
				if (!await App.confirm(`Sign out of ${a.label}?`, 'Its tunnels turn off and the devices that used them go back to the normal internet.', 'Sign out', true)) return;
				await must('logout', { account: a.id });
				delete locCache[a.id];
				App.toast('Signed out'); close(); reload();
			}), 'secondary');
			const del = btn('Delete account', () => busy(del, async () => {
				if ((a.instances || []).length) throw new Error('Delete or move its tunnels first: ' + a.instances.join(', '));
				if (!await App.confirm(`Delete ${a.label}?`, 'It is signed out and removed from this router.', 'Delete', true)) return;
				await must('delete_account', { account: a.id });
				App.toast('Account deleted'); close(); reload();
			}), 'secondary');
			kids.push(h('div', { class: 'actions' }, out, del));
			kids.push(hint('Sign-ins stay on the router: a full backup (More → This router → Back up & restore) keeps them.'));
			return h('div', kids);
		});
	}

	/* interfaces burrow manages (shown in this section, not as plain WireGuard) */
	const managedInterfaces = conf => App.uci.sections(conf, 'instance').map(s => s.interface || 'pv_' + s['.name']);

	return { render, connect, managedInterfaces };
})();
