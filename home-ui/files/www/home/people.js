/* Router Home: people — a named group of devices, paused or put to bed together */
'use strict';

/* A person is a few devices that belong together: a child, a guest, a room.
 * Pausing a person writes one firewall rule per device, named "Pause person:
 * <name>" — device rules are "Pause internet: <label>" (see devices.js), so
 * the two never fight. Data.clients() counts both, so the Clients page shows
 * these devices as paused. The person itself lives in the home-ui config. */
const People = (() => {
	const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

	function rulesFor(fw, name) {
		return App.uci.sections(fw, 'rule').filter(r =>
			r.name === `${Data.PERSON_PREFIX}: ${name}` ||
			r.name === `${Data.PERSON_PREFIX} (schedule): ${name}`);
	}

	/* schedule parts from a person's rules, the same shape devices.js uses:
	 * an overnight schedule is two rules, start..23:59 and 00:00..stop */
	function schedParts(rules) {
		const sched = rules.filter(r => r.start_time || r.weekdays);
		const first = sched[0] || {};
		return {
			on: sched.length > 0,
			start: ((sched.find(r => r.start_time !== '00:00:00') || first).start_time || '22:00:00').slice(0, 5),
			stop: ((sched.find(r => r.start_time === '00:00:00') || first).stop_time || '07:00:00').slice(0, 5),
			days: new Set((((sched.find(r => r.start_time !== '00:00:00') || first).weekdays || 'Mon Tue Wed Thu Fri Sat Sun').split(/\s+/).filter(Boolean)))
		};
	}

	async function render(page) {
		const { h, row, group, sectionTitle, hint, note, btn, busy, toast, call, uci, fmt, go } = App;
		page.append(backLink(), h('h1', { class: 'page-title' }, 'People'));
		const body = h('div', h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }));
		page.append(body);

		let people = [], clients = [], usage = {};

		async function load() {
			const [cl, home, u] = await Promise.all([
				Data.clients(),
				uci.load('home-ui'),
				call('home-ui', 'data_usage', {}).catch(() => null)
			]);
			clients = cl;
			people = uci.sections(home, 'person').map(p => ({
				sec: p['.name'], name: p.name || 'Unnamed person',
				macs: [].concat(p.mac || []).map(m => String(m).toLowerCase()).filter(Boolean)
			}));
			/* this month's data per device, from nlbwmon (its accounting period) */
			usage = {};
			if (u && u.devices && u.devices.columns) {
				const cols = u.devices.columns;
				const ci = n => cols.indexOf(n);
				for (const r of u.devices.data || []) {
					const mac = String(r[ci('mac')] || '').toLowerCase();
					if (mac) usage[mac] = (+r[ci('rx_bytes')] || 0) + (+r[ci('tx_bytes')] || 0);
				}
			}
			/* pause state per person, from its firewall rules */
			const fw = await uci.load('firewall');
			for (const p of people) {
				const rules = rulesFor(fw, p.name);
				p.paused = rules.some(r => r.enabled !== '0' && !(r.start_time || r.weekdays));
				p.sched = schedParts(rules);
			}
			draw();
		}

		function memberLabel(mac) {
			const d = clients.find(c => c.mac === mac);
			return d ? d.label : fmt.mac(mac);
		}

		function draw() {
			const cards = people.map(p => {
				const members = p.macs.map(memberLabel);
				const today = p.macs.reduce((s, m) => s + (usage[m] || 0), 0);
				const sub = [
					members.length ? members.join(', ') : 'No devices yet',
					today ? `This month: ${fmt.bytes(today)}` : null,
					p.sched.on ? `Bedtime ${p.sched.start}–${p.sched.stop}` : null
				].filter(Boolean).join(' · ');
				return group(
					row({
						icon: 'user', iconColor: p.paused ? 'var(--offline)' : null,
						label: p.name, sub,
						right: p.paused ? h('span', { class: 'badge paused' }, App.icon('pause'), 'Paused') :
							p.sched.on ? h('span', { class: 'badge' }, App.icon('clock'), 'Bedtime') : null,
						onClick: () => openPerson(p, load)
					}),
					h('div', { class: 'btn-row', style: { padding: '4px 10px 10px' } },
						btn(p.paused ? 'Resume internet' : 'Pause internet', async ev => {
							ev.stopPropagation();
							await busy(ev.currentTarget, () => setPaused(p, !p.paused).then(load));
						}, p.paused ? 'secondary' : 'danger'))
				);
			});
			body.replaceChildren(
				hint('A person is a few devices that belong together — a child, a guest. Pause them all with one tap, or give them one bedtime.'),
				...cards,
				h('div', { class: 'actions' }, btn('Add a person', () => openPerson(null, load))),
				h('div', { class: 'group' }, row({ icon: 'devices', label: 'See all devices', sub: 'Every device on the network, with its own pause and bedtime', href: '#/devices' }))
			);
		}

		/* set or clear the plain (not scheduled) pause rules for every member */
		async function setPaused(p, on) {
			const fw = await uci.load('firewall');
			const rules = rulesFor(fw, p.name).filter(r => !(r.start_time || r.weekdays));
			for (const r of rules) await uci.remove('firewall', r['.name']);
			if (on) {
				for (const mac of p.macs) {
					await uci.add('firewall', 'rule', {
						name: `${Data.PERSON_PREFIX}: ${p.name}`,
						src: '*', dest: '*', src_mac: [mac], proto: 'all', target: 'REJECT', family: 'any'
					});
				}
			}
			if (await uci.apply(null, { net: false })) {
				if (on) for (const mac of p.macs) {
					const d = clients.find(c => c.mac === mac);
					if (d) for (const a of d.ips) await call('home-ui', 'flush_device', { ip: a });
				}
				toast(on ? `Internet paused for ${p.name}` : `Internet back on for ${p.name}`);
			}
		}

		function openPerson(p, reload) {
			const { h, row, group, field, input, toggle, btn, busy, sheet, confirm, toast, sectionTitle, hint, icon } = App;
			const isNew = !p;
			const oldName = p ? p.name : '';
			const name = input({ value: oldName, placeholder: 'For example: Emma', maxlength: 60 });
			const picked = new Set(p ? p.macs : []);
			const devRows = clients.map(d => {
				const t = toggle(picked.has(d.mac), () => {
					t.checked ? picked.add(d.mac) : picked.delete(d.mac);
				});
				return row({ icon: d.kind, label: d.label, sub: [Data.connText(d), d.ips[0]].filter(Boolean).join(' · '), right: t });
			});
			const pauseNow = toggle(p ? p.paused : false, null, 'Pause internet now');
			const sched = p ? p.sched : { on: false, start: '22:00', stop: '07:00', days: new Set(DAYS) };
			const schedOn = toggle(sched.on, () => { schedBox.hidden = !schedOn.checked; }, 'Bedtime schedule');
			const dayChips = h('div', { class: 'chips' }, DAYS.map(dn => h('button', { type: 'button', class: 'chip', 'aria-pressed': sched.days.has(dn) ? 'true' : 'false',
				onclick: e => { sched.days.has(dn) ? sched.days.delete(dn) : sched.days.add(dn); e.currentTarget.setAttribute('aria-pressed', sched.days.has(dn)); } }, dn)));
			const from = input({ type: 'time', value: sched.start });
			const to = input({ type: 'time', value: sched.stop });
			const schedBox = h('div', { hidden: !sched.on },
				h('div', { class: 'field' }, h('span', 'Days'), dayChips),
				field('Pause from', from), field('Until', to));

			sheet(isNew ? 'Add a person' : p.name, close => {
				const save = btn('Save', async () => busy(save, async () => {
					const nm = name.value.trim();
					if (!nm) throw new Error('Give the person a name');
					if (!picked.size) throw new Error('Pick at least one device');
					if (schedOn.checked && !sched.days.size) throw new Error('Pick at least one day for the schedule');
					const macs = [...picked];
					/* replace this person's firewall rules wholesale */
					const fw = await uci.load('firewall');
					for (const r of rulesFor(fw, oldName || nm)) await uci.remove('firewall', r['.name']);
					if (pauseNow.checked) {
						for (const mac of macs) {
							await uci.add('firewall', 'rule', {
								name: `${Data.PERSON_PREFIX}: ${nm}`,
								src: '*', dest: '*', src_mac: [mac], proto: 'all', target: 'REJECT', family: 'any'
							});
						}
					}
					if (schedOn.checked) {
						if (!sched.days.size) throw new Error('Pick at least one day for the schedule');
						const a = from.value || '22:00', b = to.value || '07:00';
						const dl = DAYS.filter(x => sched.days.has(x));
						const sname = `${Data.PERSON_PREFIX} (schedule): ${nm}`;
						for (const mac of macs) {
							const base = { src: '*', dest: '*', src_mac: [mac], proto: 'all', target: 'REJECT', family: 'any' };
							if (a < b) {
								await uci.add('firewall', 'rule', Object.assign({ name: sname, start_time: a + ':00', stop_time: b + ':00', weekdays: dl.join(' ') }, base));
							} else {
								const next = dl.map(x => DAYS[(DAYS.indexOf(x) + 1) % 7]);
								await uci.add('firewall', 'rule', Object.assign({ name: sname, start_time: a + ':00', stop_time: '23:59:59', weekdays: dl.join(' ') }, base));
								await uci.add('firewall', 'rule', Object.assign({ name: sname, start_time: '00:00:00', stop_time: b + ':00', weekdays: next.join(' ') }, base));
							}
						}
					}
					if (p) await uci.set('home-ui', p.sec, { name: nm, mac: macs });
					else await uci.add('home-ui', 'person', { name: nm, mac: macs });
					if (await uci.apply(null, { net: false })) {
						if (pauseNow.checked || schedOn.checked) for (const mac of macs) {
							const d = clients.find(c => c.mac === mac);
							if (d) for (const a of d.ips) await call('home-ui', 'flush_device', { ip: a });
						}
						close(); reload();
					}
				}));

				return h('div',
					h('div', { class: 'group' }, field('Name', name)),
					sectionTitle('Devices'),
					h('div', { class: 'group' }, ...devRows),
					hint('Pick the devices that belong to this person. A device can be in more than one person.'),
					sectionTitle('Internet access'),
					group(
						row({ icon: 'pause', label: 'Pause internet', sub: 'Blocks internet for every device above until you turn it back on', right: pauseNow }),
						row({ icon: 'clock', label: 'Bedtime schedule', sub: 'Pause automatically at set times', right: schedOn }),
						schedBox),
					hint('Devices stay connected to your WiFi and can still reach other devices at home.'),
					h('div', { class: 'actions' }, btn('Cancel', close, 'secondary'), save),
					isNew ? null : h('div', { class: 'btn-row', style: { justifyContent: 'center' } },
						btn('Delete this person', async () => {
							if (!await confirm(`Delete ${p.name}?`, 'The person is removed. The devices themselves keep working.', 'Delete', true)) return;
							await busy(null, async () => {
								const fw = await uci.load('firewall');
								for (const r of rulesFor(fw, p.name)) await uci.remove('firewall', r['.name']);
								await uci.remove('home-ui', p.sec);
								if (await uci.apply(null, { net: false })) { close(); reload(); }
							});
						}, 'danger'))
				);
			});
		}

		load().catch(e => {
			body.replaceChildren(note('Could not load people: ' + (e && e.message ? e.message : e), 'bad'));
		});
	}

	return { render };
})();
