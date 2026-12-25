/* Router Home: connection check (what stops the internet, with one-tap
 * fixes) and "last working settings" (saved automatically, put back by
 * itself when a change breaks the internet). */
'use strict';

const Diag = (() => {
	const LV = { bad: ['Problem', 'bad', 'close', 'var(--offline)'], warn: ['Check this', 'warn', 'shield', 'var(--warn)'],
		info: ['Good to know', '', 'shield', null], ok: ['OK', 'ok', 'shield', 'var(--good)'] };
	const when = s => { const d = new Date(+s * 1000); return d.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };

	async function run(onStep) {
		const { rpc, call, sleep } = App;
		const r = await rpc('home-ui', 'diagnose', { action: 'start' });
		if (r && r.error && r.error !== 'busy') throw new Error(r.error);
		let idle = 0;
		for (let i = 0; i < 70; i++) {
			await sleep(1000);
			const s = await call('home-ui', 'diagnose', { action: 'status' });
			if (s && s.checks && s.state !== 'running') return s;
			if (s && s.state === 'idle' && ++idle > 3) throw new Error('The check stopped without an answer. Try again.');
			onStep && onStep(s || {});
		}
		throw new Error('The check is taking too long. Try again.');
	}

	/* a fix runs on the router by itself: it may restart the network under this page */
	async function runFix(id) {
		const r = await App.rpc('home-ui', 'diag_fix', { id });
		if (r && r.error) throw new Error(r.error === 'busy' ? 'Another fix is still running.' : r.error);
		for (const end = Date.now() + 120000; Date.now() < end;) {
			await App.sleep(1500);
			const s = await App.call('home-ui', 'diag_fix', { id: 'status' }).catch(() => null);
			if (s && s.message !== undefined) return s;
			if (s && s.state === 'idle') break;
		}
		throw new Error('The router didn\'t say how it went. Check again.');
	}

	/* what the phone itself sees: websites by address and by name */
	async function phoneTest() {
		const n = Date.now();
		const [a, b, c] = await Promise.all([App.seek('https://1.1.1.1/cdn-cgi/trace?' + n, 5000), App.seek('https://9.9.9.9/?' + n, 5000), App.seek('https://www.wikipedia.org/static/favicon/wikipedia.ico?' + n, 6000)]);
		return { line: a.ok || b.ok || c.ok, names: c.ok };	/* some networks block those two addresses on purpose */
	}

	/* a text for a provider or a forum: no public addresses, MACs, names of networks, or keys */
	function report(r, out, info) {
		const hide = t => String(t || '')
			.replace(/([0-9a-f]{2}:){5}[0-9a-f]{2}/gi, 'xx:xx:xx:xx:xx:xx')
			.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (m, a, b, c, d) => /^(10|127)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^(1\.1\.1\.1|8\.8\.8\.8|9\.9\.9\.9)$/.test(m) ? m : `${a}.${b}.x.x`)
			.replace(/\b[23][0-9a-f]{3}(:[0-9a-f]{0,4}){2,7}/gi, m => m.startsWith('2606:4700') ? m : '(IPv6 address)')
			.replace(/(WiFi (?:connection to|password for|signal from)|Not connected to|The connection to) “[^”]*”/g, '$1 “(name)”').replace(/^“[^”]*” is not found/, '“(name)” is not found');
		const lines = [`Router Home ${App.VERSION || ''} connection check, ${r.time || ''}`.replace('  ', ' ')];
		if (info) lines.push(`Router: ${info.model || '?'}, ${((info.release || {}).description) || ''}`);
		lines.push(`Internet: ${{ online: 'works', nodns: 'answers, but website names are not found', portal: 'a sign-in page is in the way', offline: 'nothing answers' }[r.net] || '?'}`, '');
		for (const c of r.checks || []) lines.push(`[${(LV[c.level] || LV.info)[0]}] ${hide(c.title)}${c.text ? ': ' + hide(c.text) : ''}`);
		lines.push('', 'Tested: ' + (r.tested || []).join(', '));
		if ((r.skipped || []).length) lines.push('Not tested: ' + r.skipped.join('; '));
		const l = (out && out.list || []).slice(0, 10);
		if (l.length) { lines.push('', 'Outages:'); for (const o of l) lines.push(`${when(o.start)}, ${App.fmt.duration(o.end - o.start)}: ${hide(o.cause) || 'cause not known'}`); }
		return lines.join('\n');
	}
	async function copy(text) {
		try { await navigator.clipboard.writeText(text); App.toast('Copied'); return; } catch (e) { }
		/* plain http pages may not use the clipboard: an old way that still works */
		const { h, sheet, btn } = App;
		sheet('Report', close => {
			const t = h('textarea', { rows: 14, readonly: true, style: { width: '100%', fontSize: '12px' } }); t.value = text;
			return h('div', t, h('div', { class: 'actions' }, btn('Copy', () => { t.focus(); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch (x) { } App.toast(ok ? 'Copied' : 'Hold the text to copy it'); }), btn('Done', close, 'secondary')));
		});
	}

	async function render(page) {
		const { h, group, btn, busy, explain, hint, note, toast, icon, rpc } = App;
		const results = h('div');
		const history = h('div');
		const guardBox = h('div');
		const tried = new Map();	/* fixes that didn't help: the next likely cause comes first */
		let last = null, outs = null;
		const again = btn('Check again', () => { tried.clear(); check(); }, 'small secondary');
		const rep = btn('Copy report', async () => { copy(report(last || {}, outs, await App.call('system', 'board'))); }, 'small secondary');
		rep.hidden = true;
		page.append(backLink(), h('h1', { class: 'page-title' }, 'Connection check'),
			hint('Finds out why the internet doesn\'t work, for the router and for your devices: the line, website names, VPNs, firewalls, and apps that get in the way.'),
			results, h('div', { class: 'btn-row' }, again, rep), history, guardBox);

		async function check() {
			const line = h('span', 'Looking at your connections…');
			const bar = h('div', { class: 'note' }, h('span', { class: 'spinner', style: { marginRight: '10px', verticalAlign: 'middle' } }), line), soFar = h('div');
			results.replaceChildren(bar, soFar);
			again.disabled = true; rep.hidden = true;
			const phone = phoneTest().catch(() => null);
			let seen = 0;
			try {
				const r = await run(s => {
					line.textContent = (s.step || 'Testing…') + (s.of ? ` ${s.done} of ${s.of}` : '');
					const found = (s.checks || []).filter(c => c.level === 'bad');
					if (found.length !== seen) { seen = found.length; soFar.replaceChildren(group(...found.map(c => row(c)))); }
				});
				last = r;
				r.phone = await phone;
				show(r);
				rep.hidden = false;
			} catch (e) { results.replaceChildren(note(e.message, 'bad')); }
			finally { again.disabled = false; }
		}

		function row(c, first) {
			const [tag, cls, ic, color] = LV[c.level] || LV.info;
			const t = c.fix && tried.get(c.fix);
			const acts = [];
			if (c.fix && !t) acts.push((() => { const b = btn(c.fix_label || 'Fix it', () => busy(b, () => fix(c)), 'small'); return b; })());
			if (c.url && /^https?:\/\//.test(c.url)) acts.push(h('a', { class: 'btn small', href: c.url, target: '_blank', rel: 'noopener noreferrer' }, c.id === 'portal' ? 'Open the sign-in page' : 'Open'));
			if (c.link) acts.push(h('a', { class: 'btn small secondary', href: '#/' + c.link }, 'Open settings'));
			return h('div', { class: 'row check ' + c.level },
				h('span', { class: 'ic', style: { color } }, icon(ic)),
				h('span', { class: 'main' },
					h('div', { class: 'label' }, c.title, ' ', h('span', { class: 'tag ' + (t ? '' : cls) }, t ? 'Tried, didn\'t help' : first && c.level === 'bad' ? (tried.size ? 'Next likely cause' : 'Most likely cause') : tag)),
					c.text ? h('div', { class: 'sub' }, c.text) : null,
					t && t.message ? h('div', { class: 'sub', style: { marginTop: '6px', color: 'var(--ink)' } }, t.message) : null,
					acts.length ? h('div', { style: { marginTop: '8px', display: 'flex', gap: '8px', flexWrap: 'wrap' } }, ...acts) : null));
		}

		const ASK = {
			goback: ['Go back to the last working settings?', 'Settings changed since the internet last worked are put back as they were then. You can undo this afterwards.', 'Go back'],
			vpn_off: ['Turn off the VPN?', 'Your devices then use the internet line directly, without the VPN\'s protection.', 'Turn off'],
			ipv6_off: ['Turn IPv6 off?', 'Everything keeps working over IPv4. You can turn it on again when your provider has fixed it.', 'Turn off']
		};
		async function fix(c) {
			if (c.fix === 'lan_move') { location.hash = '#/network'; toast('Open “Home network” and change the address. A free one is suggested.', { sticky: true }); return; }
			const ask = ASK[c.fix] || (c.fix.startsWith('app_off:') ? [`${c.fix_label}?`, 'It stays installed. You can start it again under More → Advanced → Services & schedules.', 'Turn off'] : null);
			if (ask && !await App.confirm(...ask)) return;
			const res = c.fix === 'set_clock'
				? (await rpc('luci', 'setLocaltime', { localtime: Math.floor(Date.now() / 1000) }), { ok: true, message: 'Clock set' })
				: await runFix(c.fix);
			if (res && (res.helped === false || res.ok === false)) tried.set(c.fix, { message: res.message });
			toast(res && res.message || 'Done', res && (res.ok === false || res.helped === false) ? { bad: true } : undefined);
			await App.sleep(2500);
			check(); loadGuard(); loadHistory();
		}

		function show(r) {
			const order = { bad: 0, warn: 1, info: 2, ok: 3 };
			/* the router's clock against this phone's, when the router couldn't find the time itself */
			const rt = r.epoch ? r.epoch * 1000 : NaN, all = (r.checks || []).slice();
			const skew = isNaN(rt) ? 0 : Math.round((Date.now() - rt) / 60000);
			if (Math.abs(skew) > 10 && !all.some(c => c.id === 'clock')) all.push({ level: 'warn', id: 'clock_skew', title: `The router's clock is ${Math.abs(skew) >= 1440 ? Math.round(Math.abs(skew) / 1440) + ' day(s)' : Math.abs(skew) >= 60 ? Math.round(Math.abs(skew) / 60) + ' hour(s)' : Math.abs(skew) + ' minutes'} ${skew > 0 ? 'behind' : 'ahead'}`,
				text: 'A wrong clock breaks secure websites, encrypted DNS, VPNs, schedules and logs.', fix: 'set_clock', fix_label: 'Use this phone\'s time' });
			const tested = (r.tested || []).slice(), P = r.phone;
			/* the router is fine: is this phone? */
			if (P) {
				tested.push('This phone');
				if (r.ok && !P.line) all.unshift({ level: 'warn', id: 'phone', title: 'The router is online, but this phone isn\'t', text: 'It reaches the router, not the internet. Is it paused under Clients, or on a guest network? Turn the phone\'s WiFi, and its own VPN app, off and on.', link: 'devices' });
				else if (r.ok && !P.names) all.unshift({ level: 'warn', id: 'phone_dns', title: 'This phone can\'t find websites', text: 'The router can. The phone may use its own DNS: on Android, look at Settings → Network → Private DNS and set it to Automatic.' });
			}
			/* the router lists them most likely first: keep that order. What was tried goes behind the rest. */
			const idx = new Map(all.map((c, i) => [c, i]));
			const checks = all.sort((a, b) => order[a.level] - order[b.level] || (tried.has(a.fix) - tried.has(b.fix)) || idx.get(a) - idx.get(b));
			const bad = checks.filter(c => c.level === 'bad').length, warn = checks.filter(c => c.level === 'warn').length;
			const head = bad ? (r.net === 'online' ? `The internet works, but ${bad} thing${bad > 1 ? 's need' : ' needs'} fixing.` : bad === 1 ? 'Found the problem.' : `Found ${bad} problems. Start with the first one.`)
				: r.net !== 'online' ? 'The internet doesn\'t work, and the check found no reason on this router. Restart the modem, then check again.'
				: warn ? `The internet works. ${warn} thing${warn > 1 ? 's' : ''} to look at.` : 'Everything works.';
			const good = checks.filter(c => c.level === 'ok'), rest = checks.filter(c => c.level !== 'ok');
			results.replaceChildren(...[
				h('div', { class: 'note' + (bad || r.net !== 'online' ? ' bad' : warn ? ' warn' : '') }, head),
				rest.length ? group(...rest.map((c, i) => row(c, i === 0))) : null,
				good.length ? h('details', { class: 'group', open: !rest.length, style: { padding: '10px 14px' } }, h('summary', `What works (${good.length})`), ...good.map(c => row(c))) : null,
				h('details', { class: 'group', style: { padding: '10px 14px' } }, h('summary', 'What was tested'),
					h('div', { class: 'sub' }, tested.join(' · ') || '—'),
					(r.skipped || []).length ? h('div', { class: 'sub', style: { marginTop: '8px' } }, h('strong', 'Not tested: '), r.skipped.join(' · ')) : null),
				hint(`Checked ${r.time || 'just now'}${r.took ? `, in ${r.took} seconds` : ''}.`)].filter(Boolean));
		}

		/* ---------- outage history ---------- */
		async function loadHistory() {
			outs = await App.call('home-ui', 'outages');
			const l = outs && outs.list || [], now = Date.now() / 1000;
			if (!outs || (!l.length && !outs.open)) { history.replaceChildren(); return; }
			const month = l.filter(o => o.end > now - 30 * 86400), sum = month.reduce((a, o) => a + (o.end - Math.max(o.start, now - 30 * 86400)), 0);
			const WHO = { provider: 'the provider or its box', line: 'the line to the internet', router: 'this router', unknown: '' };
			const n = month.filter(o => o.who === 'provider').length;
			const item = (o, open) => App.row({ icon: 'globe', label: o.cause || (o.state === 'nodns' ? 'Website names didn\'t work' : 'No internet'),
				sub: [when(o.start), open ? 'still going on' : App.fmt.duration(o.end - o.start), WHO[o.who], (o.changed || '').trim() ? 'just changed: ' + o.changed.trim() : ''].filter(Boolean).join(' · ') });
			let more = false;
			const draw = () => history.replaceChildren(
				h('h2', { class: 'section-title' }, h('span', 'Outages')),
				group(...(outs.open ? [item(outs.open, true)] : []), ...l.slice(0, more ? 60 : 3).map(o => item(o))),
				hint(`Last 30 days: ${month.length} outage${month.length === 1 ? '' : 's'}${sum ? ', ' + App.fmt.duration(sum) + ' together' : ''}${n ? `. ${n} of them came from your provider` : ''}.`),
				h('div', { class: 'btn-row' }, !more && l.length > 3 ? btn('Show all', () => { more = true; draw(); }, 'small secondary') : null,
					(() => { const b = btn('Clear', () => busy(b, async () => { if (!await App.confirm('Clear the outage history?', 'The list starts empty again.', 'Clear')) return; await rpc('home-ui', 'guard_action', { action: 'clear_outages' }); loadHistory(); }), 'small secondary'); return b; })()));
			draw();
		}

		/* ---------- last working settings ---------- */
		async function loadGuard() {
			const g = await App.call('home-ui', 'guard_info');
			if (!g) { guardBox.replaceChildren(); return; }
			const tEn = App.toggle(g.enabled, async e => { await rpc('home-ui', 'guard_set', { enabled: e.target.checked }); loadGuard(); }, 'Remember working settings');
			const tAuto = App.toggle(g.auto_recover, async e => { await rpc('home-ui', 'guard_set', { auto_recover: e.target.checked }); }, 'Go back by itself');
			const wait = App.select([[5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour']], g.wait || 10,
				{ onchange: async e => { await rpc('home-ui', 'guard_set', { wait: +e.target.value }); toast('Saved'); } });
			const points = (g.points || []).map((p, i) => App.row({ icon: 'clock', label: when(p.id), sub: (i === 0 ? 'Latest' : 'Older') + (p.uplink ? ` · internet through ${p.uplink}` : ''),
				right: (() => { const b = btn('Go back', () => busy(b, async () => {
					if (!await App.confirm(`Go back to ${when(p.id)}?`, 'Settings that changed since then are put back. The router reloads its network for a few seconds; you may have to reconnect. You can undo this afterwards.', 'Go back')) return;
					await rpc('home-ui', 'guard_action', { action: 'restore', id: p.id });
					toast('Going back… reconnect if the page stops answering', { sticky: true });
					await App.sleep(12000); location.reload();
				}), 'small secondary'); return b; })() }));
			const changed = (g.changed || '').trim();
			guardBox.replaceChildren(
				h('h2', { class: 'section-title' }, h('span', 'Last working settings', explain('Last working settings',
					'Every couple of minutes, Router Home checks that the internet works. When it does and your settings changed (from here, LuCI or a command), it saves a copy. The last 3 are kept.',
					'If a change breaks the internet, you can go back to a working copy here with one tap, even if you don\'t know which change did it.',
					'“Go back by itself” does that for you: when the internet stays down for the time you pick after a settings change, the last working settings are put back. It only happens once, and never when nothing changed (for example when your provider has an outage).',
					{ rec: 'Leave both on. Before trying risky commands, check that the latest copy is from a time when everything worked.' }))),
				g.recovered_at ? note(h('div', h('strong', 'Working settings were put back'), h('div', `On ${when(g.recovered_at)}, the internet had stopped after a settings change, so the last working settings were restored.`),
					h('div', { style: { display: 'flex', gap: '18px', marginTop: '8px' } },
						g.undo ? h('a', { class: 'link', href: '#', onclick: async e => { e.preventDefault(); if (!await App.confirm('Undo?', 'The settings from before the restore come back, including the change that broke the internet.', 'Undo', true)) return; await rpc('home-ui', 'guard_action', { action: 'undo' }); toast('Undoing…'); setTimeout(() => location.reload(), 10000); } }, 'Undo') : null,
						h('a', { class: 'link', href: '#', onclick: async e => { e.preventDefault(); await rpc('home-ui', 'guard_action', { action: 'dismiss' }); loadGuard(); } }, 'OK'))), 'warn') : null,
				group(
					App.row({ icon: 'shield', label: 'Remember working settings', sub: 'Saves a copy when the internet works', right: tEn }),
					g.enabled ? App.row({ icon: 'refresh', label: 'Go back by itself', sub: 'When a change breaks the internet', right: tAuto }) : null,
					g.enabled && g.auto_recover ? App.field('After the internet is down for', wait) : null),
				points.length ? group(...points) : (g.enabled ? hint('No copy yet. One is saved within a few minutes while the internet works.') : null),
				changed && points.length ? [
					hint(`Changed since the latest copy: ${changed}.`),
					h('details', { class: 'group', style: { padding: '10px 14px' } }, h('summary', 'Show the changes'), h('pre', { class: 'log' }, g.diff || '(none)'))] : null,
				g.undo && !g.recovered_at ? group(App.row({ icon: 'refresh', label: 'Undo the last “Go back” or reset', sub: g.undo_when || '', right: (() => { const b = btn('Undo', () => busy(b, async () => {
					await rpc('home-ui', 'guard_action', { action: 'undo' }); toast('Undoing…', { sticky: true }); await App.sleep(10000); location.reload(); }), 'small secondary'); return b; })() })) : null,
				g.enabled ? h('div', { class: 'btn-row' }, (() => { const b = btn('Save current settings now', () => busy(b, async () => {
					let r = await rpc('home-ui', 'guard_action', { action: 'save' });
					if (r && r.error && r.error.includes('internet')) {
						if (!await App.confirm('Save anyway?', 'The router\'s own internet check fails right now (often its own name lookups, see the check above). Save these settings as working only if your devices are online and everything works for you.', 'Save anyway')) return;
						r = await rpc('home-ui', 'guard_action', { action: 'save_force' });
					}
					if (r && r.error) throw new Error(r.error);
					toast('Saved'); loadGuard(); }), 'small secondary'); return b; })()) : null);
		}

		loadGuard(); loadHistory();
		check();
	}

	/* banner for the Home page: shown when settings were put back by themselves */
	async function recoveredBanner() {
		const g = await App.call('home-ui', 'guard_info').catch(() => null);
		if (!g || !g.recovered_at) return null;
		return App.note(App.h('div', App.h('strong', 'Working settings were put back'),
			App.h('div', 'The internet stopped after a settings change, so Router Home restored the last settings that worked. '),
			App.h('a', { class: 'link', href: '#/network/check' }, 'Details')), 'warn');
	}

	return { render, run, recoveredBanner };
})();
