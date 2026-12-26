/* Router Home: dynamic DNS — a name that follows your address */
'use strict';

/* A dynamic DNS service keeps a hostname (like home.example.com) pointing at
 * this router even when the provider changes its address. Settings live in
 * the ddns config; status comes from the service's own run files. */
const Ddns = (() => {
	const PROVIDERS = [
		['duckdns.org', 'DuckDNS'],
		['no-ip.com', 'No-IP', 'noip'],
		['dynv6.com', 'Dynv6'],
		['afraid.org-v2-basic', 'afraid.org'],
		['he.net', 'Hurricane Electric'],
		['cloudflare.com-v4', 'Cloudflare', 'cloudflare'],
		['', 'Other…']
	];

	async function render(page) {
		const { h, row, group, sectionTitle, hint, note, btn, busy, toast, call, uci, fmt, go } = App;
		page.append(backLink(), h('h1', { class: 'page-title' }, 'Dynamic DNS'));
		const body = h('div', h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }));
		page.append(body);

		let status = null, services = [], upIf = null;

		async function load() {
			const [st, cfg, ifs] = await Promise.all([
				call('home-ui', 'ddns_status', {}),
				uci.load('ddns'),
				Data.interfaces().catch(() => [])
			]);
			status = st;
			upIf = Data.uplink(ifs);
			const a = upIf && upIf['ipv4-address'] && upIf['ipv4-address'][0];
			if (a) status.wan_ip = a.address;
			services = uci.sections(cfg, 'service').map(s => {
				const live = (st.services || []).find(x => x.name === s['.name']) || {};
				return Object.assign({ sec: s['.name'] }, live, s);
			});
			draw();
		}

		function statusLine(s) {
			if (s.enabled !== '1') return 'Off';
			if (s.error && s.ip !== status.wan_ip) return `Doesn't work: ${s.error}`;
			if (s.ago !== undefined) return `Updated ${App.fmt.ago(s.ago)}${s.ip ? ` · ${s.ip}` : ''}`;
			if (s.ip) return s.ip === status.wan_ip ? `Up to date · ${s.ip}` : `The name has ${s.ip}`;
			return s.running ? 'Checking…' : 'Not updated yet';
		}

		function draw() {
			if (!status || !status.installed) {
				body.replaceChildren(
					note('Dynamic DNS is not installed yet. It needs the ddns-scripts package.', 'warn'),
					h('div', { class: 'actions' }, btn('Install dynamic DNS', async ev => {
						await busy(ev.currentTarget, async () => {
							await Data.install('ddns-scripts');
							await load();
						});
					}))
				);
				return;
			}
			const rows = services.map(s => row({
				icon: 'globe', label: s.domain || s.service_name || 'Unnamed service',
				sub: [s.service_name, statusLine(s)].filter(Boolean).join(' · '),
				right: s.enabled !== '1' ? h('span', { class: 'badge' }, 'Off') : null,
				onClick: () => openService(s, load)
			}));
			body.replaceChildren(
				hint('A dynamic DNS name follows your home address, so you can reach the router from anywhere even when the address changes. Your current address is ' + (status.wan_ip || 'unknown') + '.'),
				/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(status.wan_ip || '') ?
					App.note('This router is behind another router or your provider\'s network (its address ' + status.wan_ip + ' is a private one). A dynamic DNS name would point at that private address, which the internet can\'t reach. Set it up on the router that has the public address instead.', 'warn') : null,
				rows.length ? group(...rows) :
					h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No dynamic DNS service yet.')),
				h('div', { class: 'actions' }, btn('Add a service', () => openService(null, load)))
			);
		}

		function openService(s, reload) {
			const { h, row, group, field, input, password, select, toggle, btn, busy, sheet, confirm, toast, call, uci, go } = App;
			const isNew = !s;
			const old = s && s.service_name === 'freedns.afraid.org' ? 'afraid.org-v2-basic' : s && s.service_name;	/* the name older versions saved */
			const provider = select(PROVIDERS.map(p => p.slice(0, 2)), s ? (PROVIDERS.some(([v]) => v === old) ? old : '') : 'duckdns.org');
			const other = input({ value: s && s.service_name && !PROVIDERS.some(([v]) => v === s.service_name) ? s.service_name : '', placeholder: 'service name, for example my-ddns.example' });
			const otherField = field('Service name', other);
			otherField.hidden = provider.value !== '';
			provider.addEventListener('change', () => fit());
			const domain = input({ value: (s && s.domain) || '', placeholder: 'home.example.com', autocapitalize: 'off' });
			const lookup = input({ value: (s && s.lookup_host) || '', placeholder: 'Same as the domain' });
			const username = input({ value: (s && s.username) || '', placeholder: 'Your account name' });
			const [pw] = password((s && s.password) || '', { placeholder: 'Your password or token' });
			/* every provider wants something else */
			const at = (s && s.domain || '').split('@');
			const zone = input({ value: at[1] || '', placeholder: 'example.com', autocapitalize: 'off' }), zoneField = field('Your domain at Cloudflare', zone);
			if (s && old === 'cloudflare.com-v4' && at[1]) domain.value = at[0] ? `${at[0]}.${at[1]}` : at[1];
			const userField = field('Username', username), pwField = field('Password or token', pw), howTo = hint('');
			const TOKEN = { 'duckdns.org': 'Copy the token from the top of the DuckDNS page.', 'dynv6.com': 'Copy an HTTP token from “Keys” at dynv6.', 'he.net': 'Use the “DDNS key” of this name at Hurricane Electric.',
				'cloudflare.com-v4': 'Make an API token at Cloudflare with “Edit zone DNS” for this domain. The name must exist there already.' };
			function fit() {
				const v = provider.value;
				otherField.hidden = v !== ''; zoneField.hidden = v !== 'cloudflare.com-v4'; userField.hidden = !!TOKEN[v];
				pwField.querySelector('span').textContent = TOKEN[v] ? 'Token' : 'Password or token';
				howTo.textContent = TOKEN[v] || 'Your sign-in at this provider.';
				if (v === 'cloudflare.com-v4' && !zone.value) zone.value = domain.value.trim().split('.').slice(-2).join('.');
			}
			domain.addEventListener('change', fit); setTimeout(fit, 0);
			const upName = (upIf && upIf.interface) || 'wan';
			const ifOpts = [[upName, `Internet (${upName})`]].concat([['wan', 'wan'], ['wwan', 'wwan']].filter(([v]) => v !== upName));
			const iface = select(ifOpts, (s && s.interface) || upName);
			const interval = input({ type: 'number', inputmode: 'numeric', min: 1, value: (s && s.check_interval) || 10 });
			const enabled = toggle(!s || s.enabled === '1', null, 'Enabled');

			sheet(isNew ? 'Add a service' : (s.domain || s.service_name), close => {
				const save = btn('Save', async () => busy(save, async () => {
					const serviceName = provider.value || other.value.trim();
					if (!serviceName) throw new Error('Pick a provider, or type its service name');
					if (!domain.value.trim()) throw new Error('Enter the domain name');
					const name = domain.value.trim().toLowerCase(), cf = serviceName === 'cloudflare.com-v4', z = zone.value.trim().toLowerCase();
					if (!/^([a-z0-9_-]+\.)*[a-z0-9-]+$/.test(name)) throw new Error('That isn\'t a name like home.example.com');
					if (cf && name !== z && !name.endsWith('.' + z)) throw new Error('The name must end with your domain at Cloudflare');
					if (!pw.value) throw new Error(TOKEN[serviceName] ? 'Enter the token' : 'Enter the password');
					/* some providers need a small extra package */
					const extra = (PROVIDERS.find(p => p[0] === serviceName) || [])[2];
					if (extra && !(status.extra || '').split(' ').includes(extra)) await Data.install('ddns-scripts-' + extra);
					const vals = {
						service_name: serviceName,
						lookup_host: lookup.value.trim() || name,
						domain: cf ? (name === z ? '@' + z : name.slice(0, -z.length - 1) + '@' + z) : name,
						username: cf ? 'Bearer' : TOKEN[serviceName] ? 'token' : username.value.trim(),
						password: pw.value,
						enabled: enabled.checked ? '1' : '0',
						interface: iface.value,
						check_interval: String(+interval.value || 10)
					};
					if (s) await uci.set('ddns', s.sec, vals);
					else await uci.add('ddns', 'service', vals);
					if (await uci.apply()) {
						await call('home-ui', 'restart_service', { name: 'ddns' });
						close(); reload();
					}
				}));
				return h('div',
					h('div', { class: 'group' }, field('Provider', provider), otherField),
					hint('Not listed? Choose Other and type the service name from the ddns-scripts list.'), h('div', { style: { height: '10px' } }),
					h('div', { class: 'group' },
						field('Your name', domain), zoneField,
						userField, pwField,
						field('Check on this connection', iface),
						field('Check every (minutes)', interval)), howTo, h('div', { style: { height: '10px' } }),
					h('details', { class: 'group', style: { padding: '10px 14px' } }, h('summary', 'More'), field('Look up another name', lookup)),
					group(row({ icon: 'power', label: 'Enabled', sub: 'Keep this name updated', right: enabled })),
					s && s.log ? h('div', { class: 'group' }, h('div', { class: 'mono', style: { fontSize: '12px', whiteSpace: 'pre-wrap', padding: '10px' } }, s.log)) : null,
					hint('The password is stored on the router so it can sign in to your provider.'),
					h('div', { class: 'actions' },
						s ? btn('Update now', async ev => {
							await busy(ev.currentTarget, async () => {
								await call('home-ui', 'restart_service', { name: 'ddns' });
								toast('Updating… check back in a minute');
								await App.sleep(3000);
								close(); reload();
							});
						}, 'secondary') : null,
						btn('Cancel', close, 'secondary'), save),
					isNew ? null : h('div', { class: 'btn-row', style: { justifyContent: 'center' } },
						btn('Delete this service', async () => {
							if (!await confirm(`Delete ${s.domain || s.service_name}?`, 'The router will stop updating this name.', 'Delete', true)) return;
							await busy(null, async () => {
								await uci.remove('ddns', s.sec);
								if (await uci.apply()) {
									await call('home-ui', 'restart_service', { name: 'ddns' });
									close(); reload();
								}
							});
						}, 'danger'))
				);
			});
		}

		load().catch(e => {
			body.replaceChildren(note('Could not load dynamic DNS: ' + (e && e.message ? e.message : e), 'bad'));
		});
	}

	return { render };
})();
