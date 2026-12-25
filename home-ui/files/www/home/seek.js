/* Router Home: "does this address answer?" for the page: the router's new address after it moved, and websites
 * as this phone sees them. It runs in a hidden frame with its own rule, so the page itself can stay limited to
 * the router. Only "answers" or "doesn't answer" comes back, never what was sent. */
'use strict';
addEventListener('message', async e => {
	if (e.origin !== location.origin || !e.data || typeof e.data.seek !== 'string') return;
	const c = new AbortController(), t = setTimeout(() => c.abort(), e.data.ms || 3000), t0 = performance.now();
	let ok = false;
	try { await fetch(e.data.seek, { mode: 'no-cors', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: c.signal }); ok = true; } catch (x) { }
	clearTimeout(t);
	e.source.postMessage({ sought: e.data.id, ok, ms: Math.round(performance.now() - t0) }, location.origin);
});
parent.postMessage({ seekReady: true }, location.origin);
