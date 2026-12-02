/* Router Home: dynamic DNS — a name that follows your address */
'use strict';

/* A dynamic DNS service keeps a hostname (like home.example.com) pointing at
 * this router even when the provider changes its address. Settings live in
 * the ddns config; status comes from the service's own run files. */
const Ddns = (() => {
	const PROVIDERS = [
		['duckdns.org', 'DuckDNS'],
		['no-ip.com', 'No-IP'],
		['dynv6.com', 'Dynv6'],
		['freedns.afraid.org', 'afraid.org'],
		['he.net', 'Hurricane Electric'],
		['cloudflare.com-v4', 'Cloudflare'],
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
			if (s.last_update) return `Updated ${s.last_update}${s.ip ? ` · ${s.ip}` : ''}`;
			return 'Not updated yet';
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
			const provider = select(PROVIDERS, s ? s.service_name : 'duckdns.org');
			const other = input({ value: s && s.service_name && !PROVIDERS.some(([v]) => v === s.service_name) ? s.service_name : '', placeholder: 'service name, for example my-ddns.example' });
			const otherField = field('Service name', other);
			otherField.hidden = provider.value !== '';
			provider.addEventListener('change', () => { otherField.hidden = provider.value !== ''; });
			const domain = input({ value: (s && s.domain) || '', placeholder: 'home.example.com', autocapitalize: 'off' });
			const lookup = input({ value: (s && s.lookup_host) || '', placeholder: 'Same as the domain' });
			const username = input({ value: (s && s.username) || '', placeholder: 'Your account name' });
			const [pw] = password((s && s.password) || '', { placeholder: 'Your password or token' });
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
					const vals = {
						service_name: serviceName,
						lookup_host: lookup.value.trim() || domain.value.trim(),
						domain: domain.value.trim(),
						username: username.value.trim(),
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
					hint('Pick your provider. If it is not listed, choose Other and type the service name from the ddns-scripts list. Some providers (Cloudflare, for example) need their own ddns-scripts package.'),
					h('div', { class: 'group' },
						field('Domain name', domain),
						field('Look up this name', lookup),
						field('Username', username),
						field('Password or token', pw),
						field('Check on this connection', iface),
						field('Check every (minutes)', interval)),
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
