// Router Home online demo: the pages run as on a router, but every question they would ask the
// router is answered by the pretend router in mock-core.js, inside this browser tab. Nothing
// leaves the page and nothing is saved: reloading starts again from the sample home.
(function () {
	'use strict';
	const M = window.MockRouter;
	const realFetch = window.fetch.bind(window);
	const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json' } });
	const wait = ms => new Promise(r => setTimeout(r, ms));
	// the pretend router reports the same Router Home version as these pages (otherwise the app
	// thinks it was updated meanwhile), and a release for the OpenWrt line
	const pageVersion = () => { const s = document.querySelector('script[src*="core.js?v="]'); return s ? s.src.split('?v=')[1].split('-')[0] : ''; };
	const KEY = 'router-home-demo';
	try { const t = sessionStorage.getItem(KEY); if (t) M.load(t); } catch (e) { }
	const ub = M.ubus;
	M.ubus = function (obj, meth, args) {
		const r = ub(obj, meth, args);
		const k = obj + '.' + meth, v = pageVersion();
		if (k === 'home-ui.info' && r[1]) Object.assign(r[1], { version: v, burrow: true, usb: true });
		if (k === 'home-ui.update_check') return [0, { newer: false, current: v, latest: v }];
		if (!/^(session|iwinfo|network\.device)\./.test(k) && !/\.(status|info|board)$/.test(k)) { try { sessionStorage.setItem(KEY, M.dump()); } catch (e) { } }
		if (k === 'system.board' && r[1]) r[1].release = Object.assign({ distribution: 'OpenWrt', version: '25.12.2', revision: 'r32802-demo' }, r[1].release, { description: 'OpenWrt 25.12.2' });
		return r;
	};

	window.fetch = async function (input, init) {
		const url = new URL(typeof input === 'string' ? input : input.url, location.href);
		const p = url.pathname;
		if (p.endsWith('/ubus')) {
			const req = JSON.parse((init && init.body) || '{}');
			const [sid, obj, meth, args] = req.params || [];
			await wait(60);
			if (obj === 'session' && meth === 'login') return json({ jsonrpc: '2.0', id: req.id, result: [0, { ubus_rpc_session: M.SID, timeout: 3600 }] });	// any password
			if (obj !== 'session' && sid !== M.SID) return json({ jsonrpc: '2.0', id: req.id, error: { code: -32002, message: 'Access denied' } });
			let result;
			try { result = M.ubus(obj, meth, args || {}); } catch (e) { result = [3]; }
			return json({ jsonrpc: '2.0', id: req.id, result });
		}
		if (p.includes('/cgi-bin/cgi-download')) { await wait(300); return new Response(new Uint8Array(8 << 20), { headers: { 'Content-Type': 'application/octet-stream' } }); }
		if (p.includes('/cgi-bin/cgi-backup')) return new Response(new Blob(['demo backup: this is not a real router']), { headers: { 'Content-Type': 'application/x-targz' } });
		if (p.includes('/cgi-bin/luci')) return new Response('The advanced settings (LuCI) are not part of the demo.', { status: 404 });
		if (p === '/home/index.html') return realFetch('index.html', init);
		return realFetch(input, init);
	};

	// uploads (firmware, backups, add-ons) go through XMLHttpRequest: pretend they arrived
	const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
	XMLHttpRequest.prototype.open = function (m, u) { this._demoUp = String(u).includes('/cgi-bin/cgi-upload'); return XO.apply(this, arguments); };
	XMLHttpRequest.prototype.send = function (body) {
		if (!this._demoUp) return XS.apply(this, arguments);
		const x = this;
		let n = 0;
		const t = setInterval(() => {
			n += 20;
			if (x.upload && x.upload.onprogress) x.upload.onprogress({ lengthComputable: true, loaded: n, total: 100 });
			if (n < 100) return;
			clearInterval(t);
			Object.defineProperty(x, 'readyState', { value: 4 }); Object.defineProperty(x, 'status', { value: 200 });
			Object.defineProperty(x, 'responseText', { value: JSON.stringify({ size: 1234, checksum: 'demo', sha256sum: 'demo' }) });
			Object.defineProperty(x, 'response', { value: x.responseText });
			if (x.onreadystatechange) x.onreadystatechange();
			if (x.onload) x.onload();
			x.dispatchEvent(new Event('load'));
		}, 150);
	};

	// no offline copy for the demo (it would keep serving an old demo after an update)
	if (navigator.serviceWorker) {
		navigator.serviceWorker.register = () => Promise.resolve({ update() {}, unregister() {} });
		navigator.serviceWorker.getRegistrations && navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister()));
	}

	// a band that says what this is, and fills in the sign-in
	addEventListener('DOMContentLoaded', () => {
		const b = document.createElement('div');
		b.id = 'demo-band';
		b.innerHTML = '<b>Demo</b> · a pretend router in your browser: nothing here is real, and closing the tab forgets your changes. Any password signs in. <a href="https://github.com/REPO_SLUG">Get Router Home</a>';
		document.body.prepend(b);
		const fill = () => { const pw = document.querySelector('.login input[type=password]'); if (pw && !pw.value) pw.value = 'demo'; };
		new MutationObserver(fill).observe(document.body, { childList: true, subtree: true }); fill();
	});
})();
