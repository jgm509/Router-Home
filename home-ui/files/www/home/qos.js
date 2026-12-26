/* Router Home: internet speed — SQM shaping with one-tap presets, and Boost */
'use strict';

/* Shaping (sqm-scripts) keeps one greedy device from filling the line, so a
 * game or a video call stays smooth while someone else downloads. Presets are
 * plain words for sqm queue settings; Boost marks one device's traffic so it
 * jumps the queue (a firewall DSCP rule, set_dscp CS5) — it only matters
 * while shaping is on with the Gaming preset, which is the one that reads
 * those marks. */
const Qos = (() => {
	const PRESETS = [
		['gaming', 'Gaming', 'Lowest lag. Games and video calls jump the queue.'],
		['streaming', 'Streaming', 'Steady video. Smooth playback for everyone.'],
		['surfing', 'Web surfing', 'Light and simple. Browsing and downloads.']
	];
	const SCRIPT_OF = { gaming: 'layer_cake.qos', streaming: 'piece_of_cake.qos', surfing: 'simple.qos' };
	const PRESET_OF_SCRIPT = { 'layer_cake.qos': 'gaming', 'piece_of_cake.qos': 'streaming', 'simple.qos': 'surfing' };
	const DURATIONS = [[60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [0, 'Always']];

	async function render(page) {
		const { h, row, group, sectionTitle, hint, note, field, input, toggle, seg, btn, busy, toast, call, fmt, every } = App;
		page.append(backLink(), h('h1', { class: 'page-title' }, 'Internet speed'));
		const body = h('div', h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }));
		page.append(body);

		let status = null, clients = [], ifaces = [], boosts = [];

		async function load() {
			const [st, cl, ifs] = await Promise.all([
				call('home-ui', 'sqm_status', {}),
				Data.clients(),
				Data.interfaces()
			]);
			status = st; clients = cl; ifaces = ifs;
			boosts = (st && st.boosts) || [];
			draw();
		}

		function boostFor(mac) {
			return boosts.find(b => (b.mac || '').toLowerCase() === mac.toLowerCase());
		}

		function boostText(b) {
			if (!b) return '';
			if (!b.until) return 'Boosted — always';
			const left = b.until - Math.floor(Date.now() / 1000);
			return left > 0 ? `Boosted — ${fmt.duration(left)} left` : 'Boost ended';
		}

		function draw() {
			if (!status || !status.installed) {
				body.replaceChildren(
					note('Shaping is not installed yet. It needs the sqm-scripts package.', 'warn'),
					h('div', { class: 'actions' }, btn('Install shaping', async ev => {
						await busy(ev.currentTarget, async () => {
							if (!await App.clashAsk('new', 'sqm-scripts', 'Install')) return;
							await Data.install('sqm-scripts');
							await load();
						});
					}))
				);
				return;
			}
			const st = status;
			const preset = PRESET_OF_SCRIPT[st.script] || 'gaming';
			const enabled = toggle(st.enabled === true || st.enabled === 1 || st.enabled === '1', null, 'Shape traffic');
			const down = input({ type: 'number', inputmode: 'decimal', min: 1, value: Math.round((+st.download || 0) / 1000) || '' });
			const up = input({ type: 'number', inputmode: 'decimal', min: 1, value: Math.round((+st.upload || 0) / 1000) || '' });
			const presetSeg = seg(PRESETS.map(([v, l]) => [v, l]), preset, v => {
				presetDesc.textContent = (PRESETS.find(([pv]) => pv === v) || PRESETS[0])[2];
			});
			const presetDesc = h('p', { class: 'hint' }, (PRESETS.find(([v]) => v === preset) || PRESETS[0])[2]);
			const save = btn('Save', async () => busy(save, async () => {
				const d = +down.value, u = +up.value;
				if (enabled.checked && (!d || !u)) throw new Error('Enter your download and upload speeds');
				const upIf = Data.uplink(ifaces);
				await call('home-ui', 'sqm_set', {
					enabled: enabled.checked, interface: (upIf && (upIf.l3_device || upIf.device)) || '',
					download: d ? Math.round(d * 1000) : 0, upload: u ? Math.round(u * 1000) : 0,
					preset: presetSeg.value
				});
				toast(enabled.checked ? 'Shaping on' : 'Shaping off');
				await load();
			}));

			const online = clients.filter(d => d.online);
			const boostRows = online.map(d => {
				const b = boostFor(d.mac);
				return row({
					icon: d.kind, label: d.label,
					sub: [Data.connText(d), boostText(b)].filter(Boolean).join(' · '),
					right: b ? h('span', { class: 'badge' }, App.icon('check'), 'Boosted') : null,
					onClick: () => openBoost(d, b, load)
				});
			});

			body.replaceChildren(
				sectionTitle('Shaping'),
				group(
					row({ icon: 'gauge', label: 'Shape traffic', sub: 'Keeps one device from filling the line, so games and calls stay smooth', right: enabled }),
					field('Download speed (Mbps)', down),
					field('Upload speed (Mbps)', up),
					h('div', { class: 'field' }, h('span', 'Use case'), presetSeg, presetDesc),
					h('div', { class: 'btn-row', style: { padding: '4px 12px 12px' } },
						btn('Use my last speed test', async ev => {
							await busy(ev.currentTarget, async () => {
								const s = await call('home-ui', 'speedtest_status', {});
								const last = (s && s.history && s.history[0]) || (s && s.state === 'done' ? s : null);
								if (!last) throw new Error('No speed test yet — run one first');
								down.value = Math.max(1, Math.round(0.95 * (+last.down_bps || 0) / 1e6));
								up.value = Math.max(1, Math.round(0.95 * (+last.up_bps || 0) / 1e6));
								toast('Filled in at 95% of your last test');
							});
						}, 'secondary'),
						save)),
				hint('Set about 95% of your real speed — shaping needs a little headroom to work. The Gaming preset is the one that reads Boost marks.'),
				st.running ? null : hint('Shaping is set up but not running right now. Save again to start it.'),
				sectionTitle('Boost a device'),
				boostRows.length ? group(...boostRows) :
					h('div', { class: 'group' }, h('div', { class: 'empty' }, 'No devices are connected right now.')),
				hint('Boost marks one device\'s traffic so it goes first for a while — handy when someone starts a game or a video call. It only matters while shaping is on with the Gaming preset, and it helps most with what the device sends (game moves, your side of a call).')
			);
		}

		function openBoost(d, b, reload) {
			const { h, row, group, field, input, toggle, seg, btn, busy, sheet, toast, call, fmt } = App;
			const dur = seg(DURATIONS, 60, () => { });
			const untilText = b && b.until ? `Ends ${new Date(b.until * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
			sheet(`Boost ${d.label}`, close => {
				const start = btn(b ? 'Change boost' : 'Start boost', async () => busy(start, async () => {
					await call('home-ui', 'sqm_boost', { mac: d.mac, label: d.label, minutes: +dur.value, on: true });
					toast(`Boosted ${d.label} for ${dur.value === '0' ? 'as long as you leave it' : fmt.duration(+dur.value * 60)}`);
					close(); reload();
				}));
				return h('div',
					h('p', { class: 'hint' }, b ? `Boosted now. ${untilText}` : 'While a boost runs, this device\'s traffic jumps the queue.'),
					h('div', { class: 'group' }, field('How long', dur)),
					hint('Boost only matters while shaping is on with the Gaming preset.'),
					h('div', { class: 'actions' },
						b ? btn('End boost now', async ev => {
							await busy(ev.currentTarget, async () => {
								await call('home-ui', 'sqm_boost', { mac: d.mac, label: d.label, minutes: 0, on: false });
								toast(`Boost ended for ${d.label}`);
								close(); reload();
							});
						}, 'danger') : null,
						btn('Cancel', close, 'secondary'), start)
				);
			});
		}

		load().catch(e => {
			body.replaceChildren(note('Could not load internet speed: ' + (e && e.message ? e.message : e), 'bad'));
		});
	}

	return { render };
})();
