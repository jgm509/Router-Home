// Mock OpenWrt router for testing Router Home (ubus JSON-RPC + cgi-io)
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = process.argv[2] || '/home/claude/home-ui/files/www';
const PORT = +(process.argv[3] || 8088);
globalThis.MOCK_BOARD = process.argv[4] || 'askey,cbe1v1k';
const { ubus, SID, uci, NET, WATCH, PV, clients } = require('./mock-core.js');
const MIME = { '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
	/* the tests change the pretend world here: POST {"breaks":"network"}, {"cut":20,"join":12}, … */
	if (req.url === '/debug/set') { let b = ''; req.on('data', c => b += c); req.on('end', () => { const o = JSON.parse(b || '{}'); if (o.uci) for (const c in o.uci) uci[c] = o.uci[c]; delete o.uci; for (const m of o.clientsDel || []) delete clients[m]; Object.assign(clients, o.clientsAdd || {}); Object.assign(NET, o); res.end('ok'); }); return; }
	if (req.url === '/debug/state') { res.end(JSON.stringify({ NET, WATCH, PV })); return; }
	if (req.url !== '/debug/uci' && NET.cutUntil > Date.now()) { req.socket.destroy(); return; }	/* the phone lost the WiFi */
	if (req.url === '/ubus' && req.method === 'POST') {
		let body = '';
		req.on('data', c => body += c);
		req.on('end', () => {
			const j = JSON.parse(body);
			const [sid, obj, meth, args] = j.params;
			let result;
			if (obj !== 'session' && sid !== SID) { res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, error: { code: -32002, message: 'Access denied' } })); return; }
			result = ubus(obj, meth, args || {});
			setTimeout(() => res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result })), 40);
		});
		return;
	}
	if (req.url === '/debug/uci') { res.end(JSON.stringify(uci)); return; }
	if (req.url.startsWith('/cgi-bin/cgi-upload')) { req.resume(); req.on('end', () => res.end(JSON.stringify({ size: 1234, checksum: 'x', sha256sum: 'y' }))); return; }
	if (req.url.startsWith('/cgi-bin/cgi-download')) { req.resume(); req.on('end', () => { res.setHeader('Content-Type', 'application/octet-stream'); res.end('fullbackup'); }); return; }
	if (req.url.startsWith('/cgi-bin/cgi-backup')) { res.setHeader('Content-Type', 'application/x-targz'); res.end('fake'); return; }
	let p = decodeURIComponent(req.url.split('?')[0]);
	if (p === '/' ) p = '/home/index.html';
	if (p.endsWith('/')) p += 'index.html';
	const f = path.join(ROOT, p);
	fs.readFile(f, (e, d) => {
		if (e) { res.statusCode = 404; res.end('not found'); return; }
		res.setHeader('Content-Type', MIME[path.extname(f)] || 'application/octet-stream');
		res.end(d);
	});
}).listen(PORT, () => console.log('mock on', PORT));
