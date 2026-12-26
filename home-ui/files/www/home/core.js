/* Router Home: core (rpc, uci, ui kit, navigation) */
'use strict';

const App = (() => {
	const NULL_SID = '00000000000000000000000000000000';
	let sid = null;
	try { sid = sessionStorage.getItem('home-sid'); } catch (e) {}

	/* ---------------- rpc ---------------- */

	class RpcError extends Error {
		constructor(code, msg) { super(msg); this.code = code; }
	}

	const UBUS_ERR = {
		1: 'Invalid command', 2: 'Invalid argument', 3: 'Method not found', 4: 'Not found',
		5: 'No data', 6: 'Permission denied', 7: 'Timed out', 8: 'Not supported', 9: 'Unknown error', 10: 'Connection failed'
	};

	let rpcId = 1;
	/* while the router's backend restarts (after a Router Home update) every
	 * request would fail or look like a lost sign-in: hold them all back */
	let holding = false;
	async function restartWait(maxMs) {
		holding = true;
		const until = Date.now() + (maxMs || 45000);
		await new Promise(r => setTimeout(r, 2500));		// the restart starts ~2 s after the update
		while (Date.now() < until) {
			try {
				const res = await fetch('/ubus', { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
					body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'call', params: [NULL_SID, 'session', 'access', {}] }) });
				const j = await res.json();
				if (j && Array.isArray(j.result)) return true;	// rpcd answers again ("Object not found" while it restarts)
			} catch (e) { }
			await new Promise(r => setTimeout(r, 1000));
		}
		return false;
	}
	async function rpc(object, method, params, opts) {
		if (holding) return new Promise(() => { });	// answered after the reload instead
		const body = { jsonrpc: '2.0', id: rpcId++, method: 'call', params: [ (opts && opts.sid) || sid || NULL_SID, object, method, params || {} ] };
		/* every request has a time limit (o.limit, in seconds), so a lost connection never leaves a page waiting */
		const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ((opts && opts.limit) || 65) * 1000);
		if (opts && opts.signal) opts.signal.addEventListener('abort', () => ctl.abort());
		let res, j;
		try {
			res = await fetch('/ubus', {
				method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body), signal: ctl.signal,
				cache: 'no-store'
			});
			try { j = await res.json(); } catch (e) { if (ctl.signal.aborted) throw e; throw new RpcError(-2, 'The router sent an unreadable answer (HTTP ' + res.status + ').'); }
		} catch (e) {
			if (e instanceof RpcError) throw e;
			throw new RpcError(-1, 'The router did not answer. Check that you are still connected to it.');
		} finally { clearTimeout(timer); }
		if (j.error) {
			if (j.error.code === -32002 && !(opts && opts.noLogin)) {
				/* -32002 means "access denied": either the session expired, or this
				 * session isn't allowed to do this one thing. Only sign out for the first. */
				const alive = await rpc('session', 'access', { scope: 'ubus', object: 'uci', function: 'get' }, { noLogin: true, allowFail: true }).catch(() => null);
				if (!alive || !alive.access) { logout(true); throw new RpcError(-32002, 'Your session ended. Sign in again.'); }
				throw new RpcError(-32002, `The router didn't allow this (${object}.${method}). Restart rpcd after updating Router Home.`);
			}
			throw new RpcError(j.error.code, j.error.message);
		}
		const r = j.result;
		if (!Array.isArray(r)) throw new RpcError(-3, 'Unexpected answer');
		if (r[0] !== 0) {
			if (opts && opts.allowFail) return null;
			throw new RpcError(r[0], `${object}.${method}: ${UBUS_ERR[r[0]] || 'error ' + r[0]}`);
		}
		const data = r[1] || {};
		if (data.error && !(opts && opts.raw)) throw new RpcError(-4, data.error);
		return data;
	}

	const call = (o, m, p) => rpc(o, m, p, { allowFail: true }).catch(() => null);

	async function login(username, password) {
		const r = await rpc('session', 'login', { username, password, timeout: 3600 }, { sid: NULL_SID, noLogin: true, allowFail: true });
		if (!r || !r.ubus_rpc_session) return false;
		sid = r.ubus_rpc_session;
		try { sessionStorage.setItem('home-sid', sid); } catch (e) {}
		return true;
	}

	function logout(expired) {
		if (sid && !expired) rpc('session', 'destroy', {}, { allowFail: true }).catch(() => {});
		sid = null;
		try { sessionStorage.removeItem('home-sid'); } catch (e) {}
		showLogin(expired ? 'Your session ended. Sign in again.' : null);
	}

	/* ---------------- uci ---------------- */

	/* "uci.set: Not found" → which setting it was (network → dev_net) */
	function named(e, config, section) {
		if (e && e.code === 4) e.message = `A setting is missing on the router (${config} → ${section}). Reload the page; if it stays, the advanced settings (LuCI) can show what is wrong.`;
		return e;
	}

	/* settings that can cut the internet */
	const NET_CONFIGS = ['network', 'firewall', 'dhcp', 'mwan3', 'pbr', 'https-dns-proxy', 'unbound', 'smartdns', 'dnsproxy'];
	const uci = {
		dirty: false,	/* changes are prepared but not applied */
		leftover: false,	/* old ones are still there: drop them before preparing new ones */
		async load(config) {
			const r = await rpc('uci', 'get', { config }, { allowFail: true });
			return (r && r.values) || {};
		},
		sections(values, type) {
			return Object.values(values)
				.filter(s => !type || s['.type'] === type)
				.sort((a, b) => a['.index'] - b['.index']);
		},
		/* 3.2.6: an update with nothing in it is skipped. rpcd answers it with "Not found" even though the
		 * section is there (it only looks the section up while setting a value), which broke Save on a
		 * network with no wired ports (its bridge got { ports: undefined }). A failure now names the setting. */
		async set(config, section, values) {
			const v = Object.fromEntries(Object.entries(values || {}).filter(([, x]) => x !== undefined));
			if (!Object.keys(v).length) return;
			if (uci.leftover) await uci.revertAll();
			uci.dirty = true;
			return rpc('uci', 'set', { config, section, values: v }).catch(e => { throw named(e, config, section); });
		},
		unset(config, section, options) { uci.dirty = true; return rpc('uci', 'delete', { config, section, options }).catch(e => {
			/* "Not found": none of these options is set, so there is nothing to take away */
			if (e && e.code === 4) return;
			throw named(e, config, section);
		}); },
		async add(config, type, values, name) {
			if (uci.leftover) await uci.revertAll();
			uci.dirty = true;
			const p = { config, type, values };
			if (name) p.name = name;
			const r = await rpc('uci', 'add', p);
			return r.section;
		},
		remove(config, section) { uci.dirty = true; return rpc('uci', 'delete', { config, section }); },
		/* WiFi networks get a name (wifinet0, wifinet1, …) like LuCI gives them;
		 * unnamed ones make LuCI ask to "migrate" the wireless settings */
		async addWifi(values) {
			const w = await this.load('wireless');
			let i = 0;
			while (w['wifinet' + i]) i++;
			return this.add('wireless', 'wifi-iface', values, 'wifinet' + i);
		},
		/* configs with changes that are staged but not applied yet */
		async staged() { const r = await rpc('uci', 'changes', {}, { allowFail: true }); return Object.keys((r && r.changes) || {}); },
		/* after the router put the old settings back, the changes are staged again: drop them, or the next Save
		 * (of something else) would bring them along */
		async revertAll() { uci.dirty = uci.leftover = false; try { for (const c of await uci.staged()) await uci.revert(c); } catch (e) { uci.leftover = true; } },
		/* Commit staged changes and reload services. Unless this page confirms in time, the router puts the old
		 * settings back by itself, so a change can't lock you out. When the internet worked before, a change that
		 * can cut it is only kept if websites still open afterwards.
		 * o.wait     seconds to come back; long for changes that throw your own phone off
		 * o.wifi     {ssid, key, encryption, hidden}: shown with a QR code, to join the new network
		 * o.address  the router's new address: this page moves there
		 * o.watch    'wifi' | 'radio' | 'address' (with o.arg): the router itself keeps the change once a device
		 *            has joined the new WiFi, the radio is on the air, or a device uses the new address
		 * o.net      false: don't test the internet (used by "Keep it anyway") */
		async apply(message, o) {
			o = o || {};
			toast(message || 'Saving…', { sticky: true });
			const cfgs = await uci.staged().catch(() => []);
			const before = info.plugin && o.net !== false ? await call('home-ui', 'net_test', { age: 90 }) : null;
			const test = !!(before && before.online) && cfgs.some(c => NET_CONFIGS.includes(c) || (c === 'wireless' && before.wifi));
			/* a connection that restarts needs time (a modem up to 3 minutes), the firewall and DNS only seconds */
			const slow = cfgs.includes('network') || cfgs.includes('wireless') || cfgs.includes('mwan3');
			const wait = o.wait || (!test ? 30 : !slow ? 45 : before.modem ? 180 : 90);
			if (o.address) await seekFrame();
			if (o.watch) await rpc('home-ui', 'apply_watch', { kind: o.watch, sid, wait, arg: o.arg || '' });
			const t0 = Date.now();
			try {
				await rpc('uci', 'apply', { rollback: true, timeout: wait }, { limit: 20 });
			} catch (e) {
				if (e.code === 6) throw new RpcError(6, 'Another change is still being applied. Wait a minute and try again.');
				if (e.code !== -1) throw e;	/* no answer: the network may already be restarting */
			}
			const p = { until: t0 + wait * 1000, giveUp: t0 + (slow ? wait - 9 : 20) * 1000, test, watch: o.watch || '', address: o.address || '', wifi: o.wifi || null };
			try { sessionStorage.setItem('home-apply', JSON.stringify(p)); } catch (e) { }
			uci.dirty = false;
			const ok = await uci.finish(p);
			if (ok !== 'cut') return ok;
			/* the change works, the internet doesn't: ask */
			return new Promise(resolve => {
				let done = false;
				const end = v => { if (!done) { done = true; resolve(v); } };
				hideToast();
				sheet('That change cut the internet', close => h('div',
					h('p', { class: 'explain-text' }, 'The internet worked before and stopped after this change, so the router put the old settings back.'),
					hint('Keep it anyway if you expected that, for example because you turned a connection off on purpose.'),
					h('div', { class: 'actions' },
						btn('Keep it anyway', async () => { done = true; close(); uci.apply(message, Object.assign({}, o, { net: false })).then(resolve, e => { toast(e.message, { bad: true }); resolve(false); }); }, 'secondary'),
						btn('OK', () => close()))), { onClose: async () => { if (!done) { await uci.revertAll(); end(false); } } });
			});
		},
		/* wait until the change is kept (true), undone (false) or cut the internet ('cut'). Also continues after
		 * the page was reloaded in the middle. */
		async finish(p) {
			let box = null, passed = !p.test, seen = false;
			const left = () => p.until - Date.now();
			const end = v => { try { sessionStorage.removeItem('home-apply'); } catch (e) { } box && box.close(); return v; };
			const kept = () => { toast('Saved'); return end(true); };
			const undone = async () => {
				await uci.revertAll();
				toast(p.wifi ? 'Nobody joined the new WiFi in time, so the old settings are back.' : p.address ? 'No device reached the new address in time, so the old one is back.'
					: p.watch === 'radio' ? 'The radio didn\'t start with these settings, so the old ones are back.'
					: 'The router could not confirm the change, so it put the old settings back.', { bad: true });
				return end(false);
			};
			const long = left() > 100000;
			if (p.wifi || p.address || (p.watch === 'radio' && long)) box = waitSheet(p, left);
			/* give WiFi or the address time to really change: a confirmation from before that proves nothing */
			await sleep(p.watch ? 6000 : 1500);
			while (left() > 1200) {
				if (p.address && p.address !== location.hostname && await reachable(p.address)) { moveTo(p.address); return new Promise(() => { }); }
				if (p.watch === 'radio') {
					/* only the router can tell when the radio is on the air */
					const s = await rpc('home-ui', 'apply_state', {}, { noLogin: true, limit: 5 }).catch(() => null);
					if (s && s.state === 'kept') return kept();
					if (s && s.state === 'undone') return undone();
					if (!s || s.state === 'pending') { await sleep(2500); continue; }
				}
				if (!passed) {
					const n = await rpc('home-ui', 'net_test', { age: 0 }, { noLogin: true, limit: 15 }).catch(() => null);
					if (!n) { await sleep(1500); continue; }
					if (!n.online) {
						if (!seen) { seen = true; toast('Checking that the internet still works…', { sticky: true }); }
						if (Date.now() < p.giveUp && left() > 9000) { await sleep(2500); continue; }
						await rpc('uci', 'rollback', {}, { noLogin: true, limit: 15, allowFail: true }).catch(() => { });
						return end('cut');
					}
					passed = true;
				}
				try {
					await rpc('uci', 'confirm', {}, { noLogin: true, limit: 5 });
					return kept();
				} catch (e) {
					/* nothing is pending any more: the router kept it by itself, or already undid it */
					if (e.code === 5 || e.code === 4) break;
					await sleep(1500);
				}
			}
			/* kept by the router itself, or undone? After an undo, the changes are staged again */
			for (let i = 0; i < 40; i++) {
				const s = await rpc('uci', 'changes', {}, { noLogin: true, limit: 5 }).catch(e => e.code === -1 ? null : { changes: {} });
				if (s) return Object.keys(s.changes || {}).length ? undone() : kept();
				await sleep(2000);
			}
			uci.leftover = true;
			toast('The router can\'t be reached. By now it has put the old settings back: reconnect to it and reload this page.', { bad: true, sticky: true });
			return end(false);
		},
		resume() {
			let p = null;
			try { p = JSON.parse(sessionStorage.getItem('home-apply') || 'null'); } catch (e) { }
			if (!p) return;
			if (Date.now() > p.until + 60000) { try { sessionStorage.removeItem('home-apply'); } catch (e) { } return; }
			p.wifi = null; p.address = '';
			toast('Finishing the last change…', { sticky: true });
			uci.finish(p).then(async v => { if (v === 'cut') { await uci.revertAll(); toast('That change cut the internet, so the old settings are back.', { bad: true }); } });
		},
		revert(config) { return rpc('uci', 'revert', { config }, { allowFail: true }); }
	};

	/* ---------------- dom helpers ---------------- */

	/* append()/replaceChildren() that accept nested arrays and skip null/false */
	function smart(el) {
		if (el.__smart) return el;
		el.__smart = true;
		el.append = (...k) => { append(el, k); };
		el.replaceChildren = (...k) => { while (el.firstChild) el.removeChild(el.firstChild); append(el, k); };
		return el;
	}

	function h(tag, attrs, ...kids) {
		const el = smart(tag instanceof Node ? tag : document.createElement(tag));
		if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
		for (const k in attrs || {}) {
			const v = attrs[k];
			if (v == null || v === false) continue;
			if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
			else if (k === 'class') el.className = v;
			else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
			else if (k === 'html') el.innerHTML = v;
			else if (k in el && typeof v !== 'string') el[k] = v;
			else el.setAttribute(k, v === true ? '' : v);
		}
		append(el, kids);
		return el;
	}
	function append(el, kids) {
		for (const c of kids) {
			if (c == null || c === false) continue;
			if (Array.isArray(c)) append(el, c);
			else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
		}
	}
	const $ = (sel, root) => (root || document).querySelector(sel);
	const sleep = ms => new Promise(r => setTimeout(r, ms));

	/* ---------------- icons ---------------- */

	const ICONS = {
		home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
		devices: 'M4 5h12v9H4zM2 18h16M19 8h3v11h-3z',
		wifi: 'M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01',
		network: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z',
		system: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7.6 7.6 0 0 1-1.7 1l-.3 2h-4l-.3-2a7.6 7.6 0 0 1-1.7-1l-1.9.7-2-3.4 1.6-1.2a7.7 7.7 0 0 1 0-3l-1.6-1.2 2-3.4 1.9.7a7.6 7.6 0 0 1 1.7-1l.3-2h4l.3 2a7.6 7.6 0 0 1 1.7 1l1.9-.7 2 3.4-1.6 1.2a7.7 7.7 0 0 1 0 3z',
		chev: 'M9 6l6 6-6 6',
		back: 'M15 6l-6 6 6 6',
		close: 'M6 6l12 12M18 6L6 18',
		phone: 'M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18.5h2',
		laptop: 'M5 5h14v10H5zM2 19h20',
		tv: 'M3 5h18v12H3zM8 21h8',
		cable: 'M7 3v5M17 3v5M5 8h14v4a7 7 0 0 1-14 0zM12 19v3',
		sim: 'M6 2h9l4 4v15a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM9 12h6v6H9z',
		lock: 'M6 10h12v11H6zM8.5 10V7a3.5 3.5 0 0 1 7 0v3',
		shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
		power: 'M12 3v9M6.3 6.3a8 8 0 1 0 11.4 0',
		upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
		download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
		refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
		plus: 'M12 5v14M5 12h14',
		trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14',
		qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2v2h-2zM18 14h2v2h-2z',
		clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
		light: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z',
		key: 'M14 3a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM10.5 11.5L3 19v2h3v-2h2v-2h2l1.5-1.5',
		dns: 'M4 5h16v5H4zM4 14h16v5H4zM7.5 7.5h.01M7.5 16.5h.01',
		vpn: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
		link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
		pause: 'M8 5v14M16 5v14',
		play: 'M7 4l13 8-13 8z',
		globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z',
		log: 'M5 3h10l4 4v14H5zM8 9h8M8 13h8M8 17h5',
		box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10',
		user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21a8 8 0 0 1 16 0',
		edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
		fan: 'M12 12m-1.6 0a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0 -3.2 0M12 10.4C12 6 13 3 15.5 3.5 18 4 16 8.5 13.4 11.2M13.6 12c4.4 0 7.4 1 6.9 3.5-.5 2.5-5 .5-7.7-2.1M12 13.6c0 4.4-1 7.4-3.5 6.9-2.5-.5-.5-5 2.1-7.7M10.4 12C6 12 3 11 3.5 8.5 4 6 8.5 8 11.2 10.6',
		antenna: 'M12 10v11M8 21h8M8.5 6.5a5 5 0 0 1 7 0M5.6 3.6a9 9 0 0 1 12.8 0M12 10h.01',
		dashboard: 'M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z',
		interfaces: 'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-2h12v2',
		more: 'M5 12h.01M12 12h.01M19 12h.01',
		cpu: 'M7 7h10v10H7zM10 10h4v4h-4zM9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4',
		memory: 'M3 7h18v10H3zM7 10v4M11 10v4M15 10v4M6 17v3M18 17v3',
		chart: 'M3 20h18M5 16l4-5 4 3 6-8',
		storage: 'M6 3h9l4 4v14H6zM9 8h1M12 8h1M15 8h1',
		tools: 'M3 12h4l2-6 4 12 2-6h6',
		services: 'M4 6h10M4 12h10M4 18h7M17 15l2 2 3-4M17 5.5l2 2 3-4',
		package: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10M7.5 5l9 4',
		palette: 'M12 3a9 9 0 1 0 0 18c1.1 0 1.5-.8 1.5-1.5 0-1.2-1-1.4-1-2.5 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5c0-4-4-7.5-9-7.5zM7.5 11h.01M10 7h.01M15 7h.01',
		thermo: 'M10 14V5a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0zM12 11v6',
		search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
		gauge: 'M12 13l4-4M4 18a9 9 0 1 1 16 0',
		up: 'M12 19V5M6 11l6-6 6 6',
		check: 'M5 12.5l4.5 4.5L19 7.5',
		down: 'M12 5v14M6 13l6 6 6-6',
		map: 'M12 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM4.5 17a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM19.5 17a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM10.8 8.5L7 15M13.2 8.5L17 15M7 19.5h10',
	};
	function icon(name, cls) {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('fill', 'none');
		svg.setAttribute('stroke', 'currentColor');
		svg.setAttribute('stroke-width', '1.8');
		svg.setAttribute('stroke-linecap', 'round');
		svg.setAttribute('stroke-linejoin', 'round');
		svg.setAttribute('aria-hidden', 'true');
		/* a size of its own, so an icon can never fill the page; app.css may choose another one */
		svg.setAttribute('width', '20'); svg.setAttribute('height', '20');
		if (cls) svg.setAttribute('class', cls);
		const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		p.setAttribute('d', ICONS[name] || ICONS.box);
		svg.appendChild(p);
		return svg;
	}

	/* ---------------- ui kit ---------------- */

	function row(o) {
		const clickable = !!(o.onClick || o.href);
		const el = h(o.href ? 'a' : (clickable ? 'button' : 'div'), {
			class: 'row' + (o.danger ? ' danger' : '') + (o.disabled ? ' disabled' : ''),
			type: clickable && !o.href ? 'button' : null,
			href: o.href, target: o.target,
			onclick: o.onClick
		},
			o.icon ? h('span', { class: 'ic', style: o.iconColor ? { color: o.iconColor } : null }, typeof o.icon === 'string' ? icon(o.icon) : o.icon) : null,
			h('span', { class: 'main' },
				h('div', { class: 'label' }, o.label),
				o.sub ? h('div', { class: 'sub' }, o.sub) : null),
			o.value != null ? h('span', { class: 'value' }, o.value) : null,
			o.right || null,
			clickable && o.chevron !== false ? icon('chev', 'chev') : null
		);
		return el;
	}
	const group = (...rows) => h('div', { class: 'group' }, rows);
	const sectionTitle = (text, extra, ic) => h('h2', { class: 'section-title' + (ic ? ' with-icon' : '') }, h('span', ic ? icon(ic, 'st-ic') : null, text), extra || null);
	/* a small "?" that explains a complicated setting in plain words.
	 * parts: strings (paragraphs), or nodes; {rec: '...'} adds a "Recommended" line */
	function explain(title, ...parts) {
		return h('button', { type: 'button', class: 'explain', 'aria-label': `About ${title}`, onclick: e => {
			e.preventDefault(); e.stopPropagation();
			sheet(title, close => h('div', parts.map(p => typeof p === 'string' ? h('p', { class: 'explain-text' }, p)
				: p && p.rec ? h('div', { class: 'note' }, h('strong', 'Recommended: '), p.rec) : p),
				h('div', { class: 'actions' }, btn('Got it', close))));
		} }, '?');
	}
	const hint = text => h('p', { class: 'hint' }, text);
	const note = (text, kind) => h('div', { class: 'note' + (kind ? ' ' + kind : '') }, text);

	function field(label, input, err) {
		const f = h('label', { class: 'field' }, h('span', label), input);
		if (err) f.appendChild(h('div', { class: 'err' }, err));
		return f;
	}
	function input(attrs) { return h('input', Object.assign({ autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' }, attrs)); }
	function password(value, attrs) {
		const inp = input(Object.assign({ type: 'password', value: value || '' }, attrs));
		const peek = h('button', { type: 'button', class: 'peek', onclick: e => {
			e.preventDefault();
			inp.type = inp.type === 'password' ? 'text' : 'password';
			peek.textContent = inp.type === 'password' ? 'Show' : 'Hide';
		} }, 'Show');
		return [ inp, peek ];
	}
	function select(options, value, attrs) {
		const s = h('select', attrs);
		for (const o of options) {
			const [v, l, off] = Array.isArray(o) ? o : [o, o];
			s.appendChild(h('option', { value: v, disabled: off === true, selected: String(v) === String(value) }, l));
		}
		return s;
	}
	function toggle(checked, onchange, label) {
		return h('input', { type: 'checkbox', class: 'switch', checked: !!checked, 'aria-label': label || null, onchange });
	}
	function seg(options, value, onchange) {
		const wrap = h('div', { class: 'seg', role: 'group' });
		wrap.value = value;
		for (const o of options) {
			const [v, l, disabled] = Array.isArray(o) ? o : [o, o];
			const b = h('button', { type: 'button', 'aria-pressed': String(v) === String(value) ? 'true' : 'false', disabled: !!disabled, onclick: () => {
				wrap.value = v;
				for (const x of wrap.children) x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
				onchange && onchange(v);
			} }, l);
			wrap.appendChild(b);
		}
		return wrap;
	}
	function btn(label, onClick, cls, attrs) {
		return h('button', Object.assign({ type: 'button', class: 'btn' + (cls ? ' ' + cls : ''), onclick: onClick }, attrs || {}), label);
	}
	/* run an async action from a button, showing a spinner and any error */
	async function busy(button, fn) {
		const old = button ? Array.from(button.childNodes) : null;
		if (button) { button.disabled = true; button.replaceChildren(h('span', { class: 'spinner' })); }
		try { return await fn(); }
		catch (e) {
			toast(e.message || String(e), { bad: true }); console.error(e);
			/* stopped halfway: what was prepared must not come along with the next Save */
			if (uci.dirty) uci.revertAll();
		}
		finally { if (button && button.isConnected) { button.disabled = false; button.replaceChildren(...old); } }
	}

	let toastTimer;
	const hideToast = () => { $('#toast').className = ''; };
	function toast(msg, o) {
		const t = $('#toast');
		t.textContent = msg;
		t.className = 'show' + (o && o.bad ? ' bad' : '');
		clearTimeout(toastTimer);
		if (!(o && o.sticky)) toastTimer = setTimeout(() => { t.className = ''; }, o && o.bad ? 6000 : 2600);
	}

	/* The phone's Back button (and the browser's) closes the open sheet
	 * instead of leaving the page: each sheet adds a history entry with the
	 * same address, {rhSheet: id}. Back lands on an older entry and every
	 * sheet newer than it closes. Closing a sheet any other way takes its
	 * entry back off, unless something else (a page change, another sheet)
	 * was put on top meanwhile; an entry left behind is stepped over. */
	const sheetStack = [];
	let sheetSeq = 0, skipPops = 0;
	window.addEventListener('popstate', e => {
		if (skipPops > 0) { skipPops--; return; }
		const cur = (e.state && e.state.rhSheet) || 0;
		let closedAny = false;
		for (const r of sheetStack.slice().reverse()) if (r.id > cur) { r.fromBack = true; r.close(); closedAny = true; }
		if (!closedAny && cur && !sheetStack.some(r => r.id === cur)) history.back();
	});

	/* bottom sheet / dialog. content: Node or (close) => Node */
	function sheet(title, content, o) {
		const root = $('#sheet-root');
		const prevFocus = document.activeElement;
		let closed = false;
		const rec = { id: ++sheetSeq, close: () => close(), fromBack: false };
		const close = () => {
			if (closed) return; closed = true;
			const i = sheetStack.indexOf(rec);
			if (i >= 0) sheetStack.splice(i, 1);
			if (!rec.fromBack) setTimeout(() => { if (history.state && history.state.rhSheet === rec.id) { skipPops++; history.back(); } }, 0);
			bd.remove();
			if (!root.children.length) document.body.classList.remove('sheet-open');
			document.removeEventListener('keydown', onKey);
			o && o.onClose && o.onClose();
			prevFocus && prevFocus.focus && prevFocus.focus();
		};
		const onKey = e => { if (e.key === 'Escape' && sheetStack[sheetStack.length - 1] === rec) close(); };	/* only the top one */
		const body = h('div', { class: 'sheet-body' });
		const box = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
			h('div', { class: 'grabber' }),
			h('div', { class: 'sheet-head' },
				h('h2', title),
				h('button', { type: 'button', class: 'btn secondary small', onclick: close, 'aria-label': 'Close' }, icon('close'))),
			body);
		const bd = h('div', { class: 'sheet-backdrop', onclick: e => { if (e.target === bd && !(o && o.modal)) close(); } }, box);
		append(body, [ typeof content === 'function' ? content(close, body) : content ]);
		root.appendChild(bd);
		sheetStack.push(rec);
		try { history.pushState({ rhSheet: rec.id }, ''); } catch (e) { }
		/* the page behind doesn't scroll while a sheet is open */
		document.body.classList.add('sheet-open');
		document.addEventListener('keydown', onKey);
		/* with a mouse and keyboard, start in the first field; on a phone that
		 * would pop up the keyboard as if editing, so focus the sheet's close
		 * button instead (screen readers still land in the sheet).
		 * o.autofocus: always start in the first field (a sheet that only asks
		 * for one thing to type) */
		const typing = (o && o.autofocus) || matchMedia('(hover: hover) and (pointer: fine)').matches;
		setTimeout(() => { const f = typing && box.querySelector('input:not([type=checkbox]),select,textarea'); (f || box.querySelector('.sheet-head button')).focus({ preventScroll: true }); }, 50);
		return { close, body, box };
	}

	function confirmBox(title, text, okLabel, danger) {
		return new Promise(resolve => {
			let done = false;
			const s = sheet(title, close => h('div',
				h('p', { style: { margin: '4px 2px 0', color: 'var(--muted)' } }, text),
				h('div', { class: 'actions' },
					btn('Cancel', () => close(), 'secondary'),
					btn(okLabel || 'Continue', () => { done = true; resolve(true); close(); }, danger ? 'danger' : ''))
			), { onClose: () => { if (!done) resolve(false); } });
			return s;
		});
	}

	/* one line of text to type, instead of the browser's own box. Resolves to the text, or null. */
	/* a few big choices, one under the other: options are [value, label, button class]; resolves to a value or null */
	function choose(title, content, options) {
		return new Promise(resolve => {
			let out = null;
			sheet(title, close => h('div', content, h('div', { class: 'choices' }, ...options.map(o => btn(o[1], () => { out = o[0]; close(); }, o[2] || '')))), { onClose: () => resolve(out) });
		});
	}
	function ask(title, label, okLabel, o) {
		return new Promise(resolve => {
			let out = null;
			sheet(title, close => {
				const i = input(Object.assign({ onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); out = i.value.trim(); close(); } } }, o || {}));
				return h('div', h('div', { class: 'group' }, field(label, i)),
					h('div', { class: 'actions' }, btn('Cancel', () => close(), 'secondary'), btn(okLabel || 'OK', () => { out = i.value.trim(); close(); })));
			}, { autofocus: true, onClose: () => resolve(out) });
		});
	}

	/* ---------- choices and times open in the app's own sheet ----------
	 * A <select> or time field stays what it is (its value and "change" work as always), but a tap on it opens a
	 * sheet instead of the phone's own popup. app.css lets taps through them (pointer-events), so no browser can
	 * open its popup first; the tap is matched by its place on the screen. */
	const OWN = 'select:not([multiple]), input[type=time]';
	function nameOf(el) {
		const f = el.closest('.field'), r = el.closest('.row');
		const t = f && f.querySelector(':scope > span') || r && r.querySelector('.label');
		return el.getAttribute('aria-label') || (t && t.textContent.trim()) || 'Choose';
	}
	function setValue(el, v) {
		if (el.value === v) return;
		el.value = v;
		for (const n of ['input', 'change']) el.dispatchEvent(new Event(n, { bubbles: true }));
	}
	function pickOption(sel) {
		/* "Choose a device…" is a hint, not a choice */
		const all = [...sel.options].filter(o => !o.hidden && !(o.value === '' && /(…|\.\.\.)$/.test(o.text)));
		sheet(nameOf(sel), close => {
			const list = h('div', { class: 'group picks', role: 'listbox' });
			const draw = text => {
				const w = (text || '').toLowerCase().split(/\s+/).filter(Boolean);
				const hits = all.filter(o => w.every(x => o.text.toLowerCase().includes(x)));
				let grp = null; const rows = [];
				for (const o of hits) {
					const g = o.parentElement.tagName === 'OPTGROUP' ? o.parentElement.label : null;
					if (g !== grp) { grp = g; if (g) rows.push(h('div', { class: 'pick-group' }, g)); }
					rows.push(h('button', { type: 'button', role: 'option', class: 'pick', disabled: o.disabled, 'aria-selected': o.selected ? 'true' : 'false',
						onclick: () => { close(); setValue(sel, o.value); } }, h('span', o.text), h('span', { class: 'mark' }, o.selected ? icon('check') : null)));
				}
				list.replaceChildren(...(rows.length ? rows : [h('div', { class: 'empty' }, all.length ? 'Nothing found' : 'Nothing to choose from yet')]));
			};
			draw();
			const find = all.length > 12 ? input({ type: 'search', class: 'find', placeholder: 'Search', 'aria-label': 'Search', oninput: e => draw(e.target.value) }) : null;
			setTimeout(() => { const c = list.querySelector('[aria-selected=true]'); if (c && find) c.scrollIntoView({ block: 'center' }); }, 60);
			return h('div', find, list);
		});
	}
	function pickTime(el) {
		const h12 = new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hour12;
		let [hh, mm] = (/^\d\d:\d\d/.test(el.value) ? el.value : '00:00').split(':').map(Number);
		const two = n => String(n).padStart(2, '0');
		sheet(nameOf(el), close => {
			const box = h('div');
			const cell = (label, on, set) => h('button', { type: 'button', class: 'tcell', 'aria-pressed': on ? 'true' : 'false', onclick: () => { set(); draw(); } }, label);
			const draw = () => {
				const mins = [...new Set([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, mm])].sort((a, b) => a - b);
				box.replaceChildren(
					h('div', { class: 'tnow' }, h12 ? `${hh % 12 || 12}:${two(mm)} ${hh < 12 ? 'AM' : 'PM'}` : `${two(hh)}:${two(mm)}`),
					h12 ? seg([['0', 'AM'], ['12', 'PM']], hh < 12 ? '0' : '12', v => { hh = hh % 12 + +v; draw(); }) : null,
					h('div', { class: 'tlabel' }, 'Hour'),
					h('div', { class: 'tgrid' }, Array.from({ length: h12 ? 12 : 24 }, (_, i) => h12 ? cell(String(i || 12), hh % 12 === i, () => { hh = i + (hh < 12 ? 0 : 12); }) : cell(two(i), hh === i, () => { hh = i; }))),
					h('div', { class: 'tlabel' }, 'Minutes'),
					h('div', { class: 'tgrid' }, mins.map(m => cell(two(m), mm === m, () => { mm = m; }))));
			};
			draw();
			return h('div', box, h('div', { class: 'actions' }, btn('Cancel', () => close(), 'secondary'), btn('Set', () => { close(); setValue(el, `${two(hh)}:${two(mm)}`); })));
		});
	}
	/* A file field in the app's own look. The real input lies invisible on top, so a tap, the keyboard and dropping a
	 * file work as always. Use it like an input: .files, and onchange. */
	function filePick(attrs) {
		const { onchange, accept = '', about } = attrs || {}, ends = [...new Set(accept.split(',').filter(x => x[0] === '.'))].filter(x => x !== '.tgz');
		const name = h('span', { class: 'fp-name' }), sub = h('span', { class: 'fp-sub' }), act = h('span', { class: 'fp-act' }), ic = h('span', { class: 'fp-ic' });
		const inp = h('input', { type: 'file', accept, 'aria-label': 'Choose a file' });
		const box = h('span', { class: 'filepick' }, ic, h('span', { class: 'fp-main' }, name, sub), act, inp);
		const draw = () => {
			const f = inp.files[0];
			box.classList.toggle('has', !!f);
			ic.replaceChildren(icon(f ? 'check' : 'upload'));
			name.textContent = f ? f.name : 'No file yet';
			sub.textContent = f ? fmt.bytes(f.size) : about ? about : ends.length ? 'Ends in ' + ends.join(' or ') : 'From this device';
			act.textContent = f ? 'Change' : 'Choose';
		};
		inp.addEventListener('change', e => { draw(); if (onchange) onchange(e); });
		Object.defineProperty(box, 'files', { get: () => inp.files });
		draw();
		return box;
	}
	const openOwn = el => { if (!el.disabled) el.tagName === 'SELECT' ? pickOption(el) : pickTime(el); };
	document.addEventListener('click', e => {
		const at = e.target;
		if (!at || !at.closest) return;
		let el = at.matches(OWN) ? at : null;
		if (!el) for (let b = at, n = 0; b && n < 4 && !el && b !== document.body; b = b.parentElement, n++)
			el = [...b.querySelectorAll(OWN)].find(x => { const r = x.getBoundingClientRect(); return r.width && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; });
		/* anywhere in its field, or in a row that has nothing else to tap */
		if (!el && !at.closest('button, a, input, textarea')) {
			const f = at.closest('.field, div.row');
			if (f) { const own = f.querySelectorAll(OWN); if (own.length === 1 && f.querySelectorAll('input, textarea, button:not(.explain), a').length === (own[0].tagName === 'SELECT' ? 0 : 1)) el = own[0]; }
		}
		if (!el) return;
		e.preventDefault(); e.stopPropagation();
		openOwn(el);
	}, true);
	document.addEventListener('keydown', e => {
		if ((e.key === 'Enter' || e.key === ' ' || (e.key === 'ArrowDown' && e.altKey)) && e.target.matches && e.target.matches('select:not([multiple])')) { e.preventDefault(); openOwn(e.target); }
	}, true);

	function qrSvg(text) {
		const q = qrcode(0, 'M');
		q.addData(text);
		q.make();
		const n = q.getModuleCount(), m = 2;
		let d = '';
		for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
		const wrap = h('div', { class: 'qr' });
		wrap.innerHTML = `<svg viewBox="0 0 ${n + 2 * m} ${n + 2 * m}" shape-rendering="crispEdges" role="img" aria-label="QR code"><path d="${d}" fill="#000"/></svg>`;
		return wrap;
	}

	/* ---------------- changes that throw your own phone off ---------------- */

	/* does this address answer? The page itself may only talk to the router, so a hidden frame asks (seek.js).
	 * Load the frame before the network changes: afterwards it can't be fetched any more. */
	let seeker = null, seekId = 0;
	function seekFrame() {
		return seeker || (seeker = new Promise(r => {
			const f = h('iframe', { src: 'seek.html', hidden: true, title: '', 'aria-hidden': 'true' });
			const t = setTimeout(() => { seeker = null; r(null); }, 6000);
			window.addEventListener('message', function on(e) { if (e.source !== f.contentWindow || !e.data || !e.data.seekReady) return; clearTimeout(t); window.removeEventListener('message', on); r(f); });
			document.body.append(f);
		}));
	}
	async function seek(url, ms) {
		const f = await seekFrame();
		if (!f) return { ok: false };
		const id = ++seekId;
		return new Promise(r => {
			const t = setTimeout(() => { window.removeEventListener('message', on); r({ ok: false }); }, (ms || 3000) + 1500);
			function on(e) { if (e.source !== f.contentWindow || !e.data || e.data.sought !== id) return; clearTimeout(t); window.removeEventListener('message', on); r(e.data); }
			window.addEventListener('message', on);
			f.contentWindow.postMessage({ seek: url, id, ms: ms || 3000 }, location.origin);
		});
	}
	/* is a router page at this address? */
	async function reachable(addr) {
		if (addr === location.host) return rpc('session', 'access', {}, { noLogin: true, limit: 4 }).then(() => true, e => e.code !== -1);
		return (await seek(`${location.protocol}//${addr}/home/icons/icon-192.png?${Date.now()}`, 2500)).ok;
	}
	function moveTo(addr) {
		try { sessionStorage.removeItem('home-apply'); } catch (e) { }
		if (window.RouterHomeApp && RouterHomeApp.moved) { RouterHomeApp.moved(addr); return; }
		location.replace(`${location.protocol}//${addr}/home/`);
	}
	/* after "ms", open the router's page wherever it answers: the new address, or this one if it didn't change */
	async function follow(addr, ms) {
		await seekFrame();
		await sleep(ms);
		for (let i = 0; i < 60; i++) {
			if (await reachable(addr)) return moveTo(addr);
			if (i > 4 && await reachable(location.host)) return location.reload();
			await sleep(2000);
		}
		moveTo(addr);
	}
	/* what to do on this phone while the router waits */
	function waitSheet(p, left) {
		const time = h('strong'), w = p.wifi;
		hideToast();
		const url = p.address ? `${location.protocol}//${p.address}/home/` : '';
		const s = sheet(w ? 'Join the new WiFi' : p.address ? `The router moves to ${p.address}` : 'Listening for radar', h('div',
			p.watch === 'radio' ? [h('p', { class: 'explain-text' }, 'This channel is shared with weather radar. The router must listen for 1 to 10 minutes before it may use it; until then this band is off.'),
				hint(h('span', 'You can close this. The router finishes by itself, and puts the old settings back if the radio isn\'t on the air within ', time, '.'))]
			: w ? [h('p', { class: 'explain-text' }, 'If this phone uses this WiFi, it drops off now. Join it again in the WiFi settings with these details, then come back here.'),
				h('dl', { class: 'kv' }, h('dt', 'Network'), h('dd', w.ssid), h('dt', 'Password'), h('dd', { class: 'mono' }, w.encryption === 'none' || w.encryption === 'owe' ? 'No password' : w.key)),
				typeof WifiShare !== 'undefined' ? qrSvg(WifiShare.code(w)) : null,
				hint(h('span', 'The change is kept as soon as any device joins with the new details. If none does within ', time, ', the old ones come back.'))]
			: [h('p', { class: 'explain-text' }, 'Your devices need a new address. WiFi devices reconnect by themselves; if this page doesn\'t move on, turn WiFi off and on. Unplug and replug devices on a cable.'),
				h('p', null, h('a', { href: url }, `Open ${url}`)),
				hint(h('span', 'This page opens the new address by itself. If no device reaches it within ', time, ', the old address comes back.'))]), { modal: p.watch !== 'radio' });
		const t = setInterval(() => { const l = Math.max(0, Math.round(left() / 1000)); time.textContent = `${Math.floor(l / 60)}:${String(l % 60).padStart(2, '0')}`; if (!s.box.isConnected) clearInterval(t); }, 500);
		return s;
	}

	/* ---------------- formatting ---------------- */

	const fmt = {
		bytes(n) {
			n = +n || 0;
			const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
			while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
			return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i];
		},
		/* bits per second -> [number, unit] */
		rate(bps) {
			bps = +bps || 0;
			if (bps >= 1e9) return [(bps / 1e9).toFixed(2), 'Gbps'];
			if (bps >= 1e6) return [(bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1), 'Mbps'];
			if (bps >= 1e3) return [(bps / 1e3).toFixed(0), 'kbps'];
			return ['0', 'Mbps'];
		},
		rateText(bps) { const [n, u] = fmt.rate(bps); return n + ' ' + u; },
		duration(s) {
			s = Math.max(0, Math.floor(+s || 0));
			const d = Math.floor(s / 86400), hh = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
			if (d) return `${d} d ${hh} h`;
			if (hh) return `${hh} h ${m} min`;
			if (m) return `${m} min`;
			return `${s} s`;
		},
		ago(s) { return s == null ? '' : fmt.duration(s) + ' ago'; },
		mac(m) { return (m || '').toUpperCase(); }
	};

	/* ---------------- navigation ---------------- */

	const views = [];
	const TABS = [
		['network', 'Interfaces', 'interfaces'],
		['devices', 'Clients', 'devices'],
		['home', 'Dashboard', 'dashboard'],
		['wifi', 'Wireless', 'wifi'],
		['more', 'More', 'more']
	];
	/* pages that aren't a tab of their own (System, More's pages) light up More */
	const tabFor = name => TABS.some(t => t[0] === name) ? name : 'more';
	let prevHash = '', lastHash = '';
	let current = null, timers = [], aborts = [];

	function register(name, def) { views[name] = def; }

	/* interval that stops when the user leaves the page */
	function every(ms, fn) {
		let stopped = false, t;
		const tick = async () => {
			if (stopped) return;
			if (!document.hidden) { try { await fn(); } catch (e) { console.warn(e); } }
			if (!stopped) t = setTimeout(tick, ms);
		};
		tick();
		const stop = () => { stopped = true; clearTimeout(t); };
		timers.push(stop);
		return stop;
	}

	function go(path) { location.hash = '#/' + path; }

	/* 3.4.1: where each page was scrolled to, so going back lands where you left it.
	   trail is the pages walked through; arriving at the one before the last is "back". */
	const scrollAt = {}, trail = [];
	let restoreY = null;
	function noteNav() {
		const hsh = location.hash || '#/home';
		if (lastHash) scrollAt[lastHash || '#/home'] = window.scrollY;
		if (!trail.length) trail.push(hsh);
		if (hsh === (lastHash || '#/home')) { restoreY = window.scrollY; return; }	/* reload of the same page */
		if (trail.length > 1 && trail[trail.length - 2] === hsh) { trail.pop(); restoreY = scrollAt[hsh] || 0; }
		else { trail.push(hsh); if (trail.length > 50) trail.shift(); restoreY = 0; }
	}
	/* pages fill in after their data arrives: keep trying until the page is tall enough (max 2 s) */
	function restoreScroll(y) {
		if (!y) { window.scrollTo(0, 0); return; }
		const t0 = Date.now();
		const tryIt = () => {
			window.scrollTo(0, y);
			if (Math.abs(window.scrollY - y) > 2 && Date.now() - t0 < 2000) requestAnimationFrame(tryIt);
		};
		tryIt();
	}

	async function route() {
		if (!sid) return showLogin();
		const parts = location.hash.replace(/^#\/?/, '').split('/');
		const name = views[parts[0]] ? parts[0] : 'home';
		noteNav();
		if (location.hash !== lastHash) { prevHash = lastHash; lastHash = location.hash; }
		recent.add(parts.filter(Boolean).join('/'));
		timers.forEach(s => s()); timers = [];
		$('#sheet-root').replaceChildren(); sheetStack.length = 0; document.body.classList.remove('sheet-open');
		document.body.classList.remove('login-mode');
		$('#app').classList.remove('booting', 'login-mode');
		const tab = tabFor(name, parts[1]);
		for (const a of $('#tabs').querySelectorAll('a[data-tab]')) {
			if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
			else a.removeAttribute('aria-current');
		}
		const view = $('#view');
		const page = h('div', { class: 'page' });
		view.replaceChildren(page);
		current = name;
		const y = restoreY; restoreY = null;
		if (!y) window.scrollTo(0, 0);
		try {
			const r = views[name].render(page, parts.slice(1));
			if (y) restoreScroll(y);
			await r;
		} catch (e) {
			console.error(e);
			if (current === name && sid) page.replaceChildren(h('h1', { class: 'page-title' }, 'Something went wrong'), note(e.message || String(e), 'bad'),
				h('div', { class: 'btn-row' }, btn('Try again', () => route())));
		}
	}

	/* 3.4.1: pull down at the top of any page to load it again (the page is drawn anew
	   with fresh data from the router; nothing else is reloaded) */
	function pullToReload() {
		const ind = h('div', { class: 'ptr' }, icon('refresh'));
		document.body.append(ind);
		let y0 = null, x0 = 0, dy = 0, busyR = false;
		const reset = () => { y0 = null; dy = 0; ind.style.transform = ''; ind.style.opacity = '0'; ind.classList.remove('ready'); };
		const blocked = el => {
			if (document.body.classList.contains('sheet-open') || document.body.classList.contains('login-mode')) return true;
			for (let e = el; e && e !== document.body; e = e.parentElement) {
				if (e.matches && e.matches('input, textarea, select, canvas, .map, .no-ptr')) return true;
				if (e.scrollTop > 0) return true;	/* inside a box that is scrolled: let it scroll */
			}
			return false;
		};
		document.addEventListener('touchstart', e => {
			if (busyR || e.touches.length !== 1 || window.scrollY > 0 || blocked(e.target)) { y0 = null; return; }
			y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; dy = 0;
		}, { passive: true });
		document.addEventListener('touchmove', e => {
			if (y0 == null) return;
			dy = e.touches[0].clientY - y0;
			if (dy <= 0 || Math.abs(e.touches[0].clientX - x0) > dy || window.scrollY > 0) { if (dy < 0) reset(); return; }
			const d = Math.min(dy * 0.5, 90);
			ind.style.opacity = String(Math.min(1, d / 60));
			ind.style.transform = `translate(-50%, ${d}px) rotate(${d * 4}deg)`;
			ind.classList.toggle('ready', d >= 60);
		}, { passive: true });
		document.addEventListener('touchend', async () => {
			if (y0 == null) return;
			const go = dy * 0.5 >= 60; y0 = null;
			if (!go) { reset(); return; }
			busyR = true; ind.classList.add('spin');
			try { await route(); } finally { busyR = false; ind.classList.remove('spin'); reset(); }
		}, { passive: true });
		document.addEventListener('touchcancel', reset, { passive: true });
	}

	function buildTabs() {
		const nav = $('#tabs');
		smart(nav).replaceChildren(
			// on wide screens the dashboard's title bar is hidden: its menu opens from here
			h('button', { type: 'button', class: 'brand', onclick: openQuick, 'aria-label': 'Router menu' },
				h('span', { class: 'lamp online', style: { width: '22px', height: '22px', boxShadow: 'none' } }), h('span', info.hostname || 'Router'), icon('chev', 'chev-d')),
			TABS.map(([id, label, ic]) => h('a', { href: '#/' + id, 'data-tab': id, class: id === 'home' ? 'center' : null },
				h('span', { class: 'tab-ic' }, icon(ic), h('i', { class: 'tab-badge', hidden: true })), h('span', { class: 'tab-label' }, label)))
		);
	}
	/* the router menu: from the dashboard's title bar, or the sidebar name on wide screens */
	function openQuick() {
		sheet(info.hostname || 'Router', close => h('div',
			group(
				row({ icon: 'search', label: 'Search', onClick: () => { close(); openSearch(); } }),
				row({ icon: 'system', label: 'This router', sub: 'Password, updates, backup', onClick: () => { close(); go('system'); } }),
				row({ icon: 'palette', label: 'Colors', value: Theme.name(), onClick: () => { close(); go('more/appearance'); } }),
				row({ icon: 'power', label: 'Restart router', onClick: async () => {
					if (!await confirmBox('Restart the router?', 'The internet will be down for about a minute.', 'Restart')) return;
					await call('system', 'reboot'); toast('Restarting…'); close();
				} }),
				row({ icon: 'user', label: 'Sign out', onClick: () => logout() }))));
	}
	/* The one map of every page: More, its groups, the search and the back links are all made from it.
	 * Groups go by what someone wants to do, not by how the router is built. A group holds at most 7 or 8 pages and
	 * fits on one screen, and "sub" is a few words, never a sentence.
	 * A page: [name, few words, path, icon, groups, more words to find it by, shown when (optional)] */
	const GROUPS = [
		['fix', 'Fix a problem', 'No internet, slow, restart', 'refresh'],
		['family', 'Family', 'Pause, screen time, alerts', 'user'],
		['internet', 'Internet', 'Speed, backup line, mobile', 'globe'],
		['privacy', 'Privacy & safety', 'VPN, DNS, ad blocking', 'shield'],
		['nets', 'WiFi & networks', 'Guest WiFi, mesh', 'wifi'],
		['usage', 'Usage', 'Data, history, live charts', 'chart'],
		['router', 'This router', 'Password, updates, backup', 'system'],
		['expert', 'Advanced', 'Apps, storage, services', 'package']
	];
	const PAGES = [
		['Connection check', 'Why the internet is down', 'network/check', 'refresh', 'fix', 'diagnose offline fix broken outage go back working settings undo'],
		['Clashing apps', 'Two apps, one job', 'network/clashes', 'services', 'fix expert', 'conflict clash port 53 dns adblock vpn leftovers duplicate'],
		['Speed to the router', 'Find weak WiFi spots', 'plus/lanspeed', 'gauge', 'fix nets', 'speed test lan slow wifi'],
		['Line quality', 'Where the trouble starts', 'plus/line', 'chart', 'fix internet', 'latency loss ping graph packet lag gaming provider modem'],
		['My setup', 'One picture of it all', 'plus/setup', 'interfaces', 'fix', 'map diagram drawing overview topology health monthly'],
		['Network tools', 'Ping, speed test, lookups', 'more/tools', 'tools', 'fix', 'traceroute dns arp routes speedtest'],
		['System log', 'Messages from the router', 'system/log', 'log', 'fix expert', 'logs errors messages'],
		['People', 'Pause a whole person', 'network/people', 'user', 'family', 'kids family parental bedtime pause'],
		['Screen time', 'Minutes a day, per device', 'plus/screentime', 'clock', 'family', 'limit kids allowance parental'],
		['WiFi schedule', 'WiFi off at night', 'plus/wifisched', 'wifi', 'family nets', 'night off timer'],
		['Alerts', 'Messages on your phone', 'plus/alerts', 'phone', 'family', 'notifications ntfy telegram new device'],
		['Connections', 'Internet line, home address', 'network', 'interfaces', 'internet', 'interfaces wan lan pppoe dhcp address modem ip vlan'],
		['Internet speed', 'Gaming, boost a device', 'network/qos', 'gauge', 'internet', 'qos sqm gaming boost latency bufferbloat shaping'],
		['Two internet lines', 'Backup, or both at once', 'plus/wan2', 'link', 'internet', 'dual wan failover load balancing mwan3 backup two internet connections'],
		['Mobile & eSIM', 'Signal, SIM, APN', 'network/mobile', 'sim', 'internet', 'modem 5g lte carrier profiles', () => info.modem],
		['Dynamic DNS', 'A name for your address', 'network/ddns', 'globe', 'internet', 'ddns domain hostname'],
		['VPN', 'Hide or join a network', 'network/vpn', 'vpn', 'privacy', 'wireguard tailscale proton nord nordvpn mullvad burrow tunnel'],
		['DNS', 'Who looks up websites', 'network/dns', 'dns', 'privacy', 'nameserver encrypted doh'],
		['AdGuard Home', 'Block ads and sites', 'network/adguard', 'shield', 'privacy', 'adblock filter ads parental', () => info.adguard],
		['Firewall', 'Open ports, rules', 'network/firewall', 'lock', 'privacy', 'port forward forwarding upnp zones'],
		['Security check', 'Find risky settings', 'network/security', 'check', 'privacy', 'risk safe'],
		['Block countries', 'Refuse whole countries', 'plus/geo', 'globe', 'privacy', 'geoip banip country'],
		['WiFi', 'Name, password, channel', 'wifi', 'wifi', 'nets', 'wireless ssid password channel qr'],
		['Guest & other networks', 'Guests, smart home', 'network/lans', 'home', 'nets', 'networks guest iot vlan lan'],
		['Mesh WiFi', 'Join routers together', 'plus/mesh', 'link', 'nets', '802.11s extender access point repeater'],
		['Other routers', 'Access points, mesh nodes', 'plus/routers', 'antenna', 'nets', 'routers on this network access points'],
		['Data usage', 'Per month, per device', 'network/usage', 'download', 'usage', 'traffic top sites monthly'],
		['Usage history', 'Hour by hour', 'plus/bwhist', 'chart', 'usage', 'bandwidth graph'],
		['Live connections', 'What devices talk to', 'plus/conns', 'interfaces', 'usage', 'conntrack'],
		['Live charts', 'Traffic, processor, memory', 'more/charts', 'chart', 'usage', 'realtime graphs cpu'],
		['Router health', 'Heat, memory, load', 'more/monitor', 'thermo', 'usage', 'system monitoring cpu memory temperature load'],
		['Name, time & password', '', 'system/name', 'edit', 'router', 'hostname time zone admin password change'],
		['Updates', 'OpenWrt, Router Home, add-ons', 'system/updates', 'refresh', 'router', 'firmware update upgrade attended sysupgrade asu new version addons'],
		['Back up & restore', 'One file with everything', 'system/backup', 'download', 'router', 'backup restore save settings file'],
		['Colors', 'Dark, light, accent', 'more/appearance', 'palette', 'router', 'appearance theme look dark light'],
		['Lights & fan', 'Night mode, cooling', 'system/hardware', 'light', 'router', 'led fan cooling temperature status light front'],
		['About this router', 'Model, version', 'system/about', 'box', 'router', 'model kernel firmware uptime'],
		['Restart or reset', 'Restart, defaults, factory', 'system/restart', 'power', 'fix router', 'reboot reset factory default restart power'],
		['Apps', 'Install and remove', 'more/packages', 'package', 'expert', 'packages install opkg apk software'],
		['Services & schedules', 'Start, stop, timed tasks', 'more/services', 'services', 'expert', 'cron scheduled tasks boot'],
		['Storage', 'Free space, drives', 'more/storage', 'storage', 'expert', 'disk space mount'],
		['USB drive sharing', 'Share a drive at home', 'plus/usb', 'storage', 'expert', 'samba smb nas', () => info.usb !== false],
		['Smart-home radio', 'Thread, Bluetooth, Zigbee', 'more/iot', 'antenna', 'expert', 'iot matter thread bluetooth zigbee', () => info.iot],
		['Clients', 'Every device', 'devices', 'devices', '', 'devices pause rename wake phone'],
		['Dashboard', 'Everything at a glance', 'home', 'dashboard', '', 'home overview status']
	];
	/* on an access point another router does these */
	const NOT_ON_AP = ['network/firewall', 'network/qos', 'network/ddns', 'plus/wan2', 'plus/geo', 'plus/screentime', 'network/people', 'network/lans', 'plus/line'];
	const pages = () => PAGES.filter(p => (!p[6] || p[6]()) && !(info.ap && NOT_ON_AP.includes(p[2])));
	const pagesIn = g => pages().filter(p => p[4].split(' ').includes(g));
	const pageRow = (p, then) => row({ icon: p[3], label: p[0], sub: p[1] || null, onClick: () => { then && then(); go(p[2]); } });
	/* every word has to be somewhere; pages with the word in their name come first */
	function findPages(text) {
		const w = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
		if (!w.length) return [];
		return pages().map(p => { const name = p[0].toLowerCase(), all = `${name} ${p[1]} ${p[5]}`.toLowerCase();
			return [p, w.every(x => all.includes(x)) ? (name.startsWith(w[0]) ? 3 : w.some(x => name.includes(x)) ? 2 : 1) : 0]; })
			.filter(x => x[1]).sort((a, b) => b[1] - a[1]).map(x => x[0]).slice(0, 8);
	}
	/* ---------- countries: every one OpenWrt knows, by name, with a search field ---------- */
	const CC = 'ADAEAFAGAIALAMANAOAQARASATAUAWAXAZBABBBDBEBFBGBHBIBJBLBMBNBOBRBSBTBVBWBYBZCACCCDCFCGCHCICKCLCMCNCOCRCUCVCXCYCZDEDJDKDMDODZECEEEGEHERESETFIFJFKFMFOFRGAGBGDGEGFGGGHGIGLGMGNGPGQGRGSGTGUGWGYHKHMHNHRHTHUIDIEILIMINIOIQIRISITJEJMJOJPKEKGKHKIKMKNKPKRKWKYKZLALBLCLILKLRLSLTLULVLYMAMCMDMEMFMGMHMKMLMMMNMOMPMQMRMSMTMUMVMWMXMYMZNANCNENFNGNINLNONPNRNUNZOMPAPEPFPGPHPKPLPMPNPRPSPTPWPYQARERORSRURWSASBSCSDSESGSHSISJSKSLSMSNSOSRSTSVSYSZTCTDTFTGTHTJTKTLTMTNTOTRTTTVTWTZUAUGUMUSUYUZVAVCVEVGVIVNVUWFWSYEYTZAZMZW'.match(/../g);
	const regionNames = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch (e) { return null; } })();
	const countryName = c => { try { return (regionNames && regionNames.of(c)) || c; } catch (e) { return c; } };
	const flagOf = c => /^[A-Z]{2}$/.test(c) ? String.fromCodePoint(...[...c].map(x => 0x1F1A5 + x.charCodeAt(0))) + ' ' : '';
	/* resolves to the two letters, or null when closed */
	function pickCountry(title, current, o) {
		return new Promise(resolve => {
			let got = null;
			const all = CC.map(c => [c, countryName(c)]).sort((a, b) => a[1].localeCompare(b[1]));
			const plain = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
			sheet(title, close => {
				const one = c => row({ label: flagOf(c) + countryName(c), right: c === current ? h('span', { class: 'picked' }, icon('check')) : h('span', { class: 'value' }, c), onClick: () => { got = c; close(); } });
				const q = h('input', { class: 'search', type: 'search', placeholder: 'Search country', 'aria-label': 'Search country' });
				const list = h('div');
				const draw = () => {
					const t = plain(q.value.trim()), hits = t ? all.filter(x => plain(x[1]).includes(t) || x[0].toLowerCase() === t) : all;
					list.replaceChildren(...[current && !t ? [sectionTitle('Chosen now'), group(one(current)), sectionTitle('All countries')] : null, hits.length ? group(...hits.map(x => one(x[0]))) : noHit()].flat().filter(Boolean));
				};
				q.oninput = draw; draw();
				return h('div', o && o.hint ? hint(o.hint) : null, q, list);
			}, { onClose: () => resolve(got) });
		});
	}
	/* before an app is installed ('new') or turned on ('turn'): does another one do that job already? true = go on */
	async function clashAsk(action, name, verb) {
		const r = await call('home-ui', 'clash', { action, text: name }).catch(() => null), l = (r && r.ask) || [];
		if (!l.length) return true;
		return new Promise(resolve => {
			let ok = false;
			const own = l.some(x => x.job === 'dns' && x.others === 'dnsmasq');
			sheet(`${r.name || name} gets in the way`, close => h('div',
				h('div', { class: 'group' }, ...l.map(x => h('div', { class: 'row' }, h('span', { class: 'main' }, h('div', { class: 'label' }, `${x.others}: ${x.what.charAt(0).toLowerCase() + x.what.slice(1)}`), h('div', { class: 'sub' }, x.why))))),
				hint(own ? 'They can work together, one behind the other. “Clashing apps” sets that up with one tap afterwards.' : 'You can choose which one to keep under “Clashing apps”.'),
				h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), btn(verb || 'Go on', () => { ok = true; close(); }))), { onClose: () => resolve(ok) });
		});
	}
	/* a form field that holds a country: .value is the two letters */
	function countryBtn(title, value, o) {
		const b = h('button', { type: 'button', class: 'btn small outline', onclick: async () => { const c = await pickCountry(title, b.value, o); if (c) { b.value = c; draw(); } } });
		const draw = () => { b.textContent = b.value ? flagOf(b.value) + countryName(b.value) : 'Choose'; };
		b.value = (value || '').toUpperCase(); draw();
		return b;
	}
	const noHit = () => h('div', { class: 'group' }, h('div', { class: 'empty' }, 'Nothing found. Try one word, like “password” or “guest”.'));
	/* the pages someone really uses, newest first (kept in this browser only) */
	const recent = {
		list() { try { return JSON.parse(localStorage.getItem('home-recent') || '[]').map(x => pages().find(p => p[2] === x)).filter(Boolean); } catch (e) { return []; } },
		add(path) {
			if (!PAGES.some(p => p[2] === path && p[4])) return;
			try { localStorage.setItem('home-recent', JSON.stringify([path, ...JSON.parse(localStorage.getItem('home-recent') || '[]').filter(x => x !== path)].slice(0, 4))); } catch (e) { }
		}
	};
	function openSearch() {
		const q = input({ type: 'search', placeholder: 'What are you looking for?', 'aria-label': 'Search settings' });
		const results = h('div');
		let close;
		function draw() {
			const hits = q.value.trim() ? findPages(q.value) : recent.list();
			results.replaceChildren(hits.length ? group(...hits.map(p => pageRow(p, () => close()))) : q.value.trim() ? noHit() : h('span'));
		}
		q.oninput = draw;
		sheet('Search', c => { close = c; draw(); return h('div', h('div', { class: 'group' }, field('Find a page', q)), results); });
		/* the keyboard only pops up on its own where a keyboard is attached;
		 * on a phone the field is right there to tap */
		if (window.matchMedia && window.matchMedia('(pointer: fine)').matches) setTimeout(() => q.focus(), 60);
	}
	function setBadge(tab, n) {
		const b = $('#tabs').querySelector(`a[data-tab="${tab}"] .tab-badge`);
		if (!b) return;
		b.hidden = !n; b.textContent = n > 99 ? '99+' : String(n || '');
	}
	/* where a "back" link should go: the page the user came from, when it was "More" */
	function backTo(def, defLabel) {
		if (/^#\/more\/?$/.test(prevHash)) return ['#/more', 'More'];
		const g = GROUPS.find(x => prevHash === '#/more/' + x[0]);
		if (g) return [prevHash, g[1]];
		if (/^#\/system\/?$/.test(prevHash) && def !== '#/network') return ['#/system', 'This router'];
		/* opened some other way: back to the group it belongs to */
		if (def === '#/more') {
			const p = PAGES.find(x => '#/' + x[2] === location.hash), first = p && GROUPS.find(x => x[0] === p[4].split(' ')[0]);
			if (first) return first[0] === 'router' ? ['#/system', first[1]] : ['#/more/' + first[0], first[1]];
		}
		return [def, defLabel];
	}

	/* ---------------- login ---------------- */

	function showLogin(msg) {
		timers.forEach(s => s()); timers = [];
		$('#sheet-root').replaceChildren(); document.body.classList.remove('sheet-open');
		$('#app').classList.add('login-mode');
		$('#app').classList.remove('booting');
		const user = input({ name: 'username', value: 'root', autocomplete: 'username' });
		const [pw, peek] = password('', { name: 'password', autocomplete: 'current-password' });
		const err = h('div', { class: 'note bad', hidden: !msg }, msg || '');
		const submit = h('button', { class: 'btn', type: 'submit' }, 'Sign in');
		const form = h('form', { onsubmit: async e => {
			e.preventDefault();
			await busy(submit, async () => {
				if (await login(user.value.trim(), pw.value)) {
					await boot();
				} else {
					err.hidden = false;
					err.textContent = 'That password didn\'t work. It is the same one you use for the advanced settings (LuCI). If you never set one, leave it empty.';
					pw.select();
				}
			});
		} },
			h('div', { class: 'lamp checking' }),
			h('h1', 'Sign in to your router'),
			h('p', 'Use the router\'s admin password.'),
			err,
			h('div', { class: 'group' }, field('User', user), field('Password', [pw, peek])),
			submit,
			h('p', { class: 'hint', style: { textAlign: 'center', marginTop: '18px' } }, h('a', { href: '/cgi-bin/luci/' }, 'Open the advanced settings (LuCI)'))
		);
		$('#view').replaceChildren(h('div', { class: 'login' }, form));
		setTimeout(() => pw.focus(), 50);
	}

	/* ---------------- boot ---------------- */

	const info = {};
	async function boot() {
		const [i, board, sys] = await Promise.all([
			rpc('home-ui', 'info', {}, { allowFail: true, raw: true }).catch(() => null),
			call('system', 'board'),
			call('system', 'info')
		]);
		Object.assign(info, i || {}, { boardinfo: board || {}, sysinfo: sys || {}, plugin: !!i });
		if (!info.hostname && board) info.hostname = board.hostname;
		buildTabs();
		if (!location.hash) location.hash = '#/home';
		route();
		uci.resume();
		/* the Android app asks once whether this phone should get alerts */
		if (info.plugin && window.RouterHomeApp && RouterHomeApp.offerAlerts) RouterHomeApp.offerAlerts();
	}

	/* ---------------- install as an app ---------------- */

	const pwa = { prompt: null };
	window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); pwa.prompt = e; });
	window.addEventListener('appinstalled', () => { pwa.prompt = null; toast('Router Home installed'); });
	pwa.standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true || /RouterHomeApp/.test(navigator.userAgent);
	pwa.secure = () => window.isSecureContext;

	function syncSheetOpen() {
		const r = $('#sheet-root');
		document.body.classList.toggle('sheet-open', !!(r && r.children.length));
	}
	function start() {
		new MutationObserver(syncSheetOpen).observe($('#sheet-root'), { childList: true });
		document.addEventListener('visibilitychange', syncSheetOpen);
		window.addEventListener('pageshow', syncSheetOpen);
		window.addEventListener('focus', syncSheetOpen);
		if ('serviceWorker' in navigator && window.isSecureContext)
			navigator.serviceWorker.register('sw.js', { scope: './' }).catch(e => console.warn('service worker', e));
		window.addEventListener('hashchange', route);
		pullToReload();
		if (sid) {
			rpc('session', 'access', { scope: 'ubus', object: 'uci', function: 'get' }, { noLogin: true, allowFail: true })
				.then(r => (r && r.access) ? boot() : logout(true))
				.catch(() => showLogin('The router did not answer. Reload the page to try again.'));
		} else showLogin();
	}

	return {
		start, rpc, call, uci, h, $, icon, row, group, sectionTitle, explain, hint, note, field, filePick, input, password, select, toggle, seg, btn, busy,
		toast, sheet, confirm: confirmBox, ask, choose, qrSvg, fmt, register, every, go, route, info, sleep, logout, RpcError, pwa, setBadge, backTo, GROUPS, pagesIn, pageRow, findPages, noHit, countryName, flagOf, pickCountry, countryBtn, clashAsk, recent, openQuick, openSearch, restartWait, reachable, follow, seek,
		get sid() { return sid; }
	};
})();
