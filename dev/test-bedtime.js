const { chromium } = require('playwright');
const PORT = process.env.PORT || 8088;
const B = 'http://localhost:' + PORT;
/* Start the mock router with MOCK_GAME=1: it adds a second home network and a tailscale zone. */
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 390, height: 844 } });
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => m.type() === 'error' && errs.push(m.text()));
  const rules = async name => Object.values((await (await fetch(B + '/debug/uci')).json()).firewall).filter(r => r['.type'] === 'rule' && (r.name || '').startsWith(name));
  const check = (name, ok, got) => { console.log(ok ? 'ok' : 'FAILED', name, ok ? '' : JSON.stringify(got)); if (!ok) process.exitCode = 1; };
  /* every REJECT rule has a NOTRACK twin per home network: same device, days and times, no dest */
  const paired = rs => {
    const rej = rs.filter(r => r.target === 'REJECT'), cut = rs.filter(r => r.target === 'NOTRACK');
    const key = r => [r.name, r.src_mac, r.start_time, r.stop_time, r.weekdays].join();
    return rej.length > 0 && cut.length === rej.length * 2 && cut.every(r => !r.dest) &&
      rej.every(r => cut.filter(c => key(c) === key(r)).map(c => c.src).sort().join() === 'game,lan');
  };
  await p.goto(B + '/home/'); await p.fill('input[name=password]', 'test'); await p.click('button[type=submit]'); await p.waitForSelector('.lamp-wrap');
  const save = async () => { await p.click('.sheet >> text=Save'); await p.waitForTimeout(3000); };

  await p.goto(B + '/home/#/devices'); await p.waitForTimeout(1200);
  await p.click('text=Phone'); await p.waitForTimeout(500);
  await p.click('.sheet [aria-label="Bedtime schedule"]'); await save();
  let r = await rules('Pause internet (schedule)');
  check('device bedtime overnight: 2 rules, 4 twins', r.length === 6 && paired(r), r);
  await p.click('text=Phone'); await p.waitForTimeout(500); await save();
  r = await rules('Pause internet (schedule)');
  check('saving again keeps the same rules', r.length === 6 && paired(r), r);
  await p.click('text=Phone'); await p.waitForTimeout(500);
  check('the sheet reads the times back', (await p.$$eval('.sheet input[type=time]', x => x.map(i => i.value).join())) === '22:00,07:00', 'times');
  await p.click('.sheet [aria-label="Bedtime schedule"]'); await save();
  r = await rules('Pause internet (schedule)');
  check('turning it off removes them all', r.length === 0, r);

  await p.goto(B + '/home/#/network/people'); await p.waitForTimeout(1200);
  await p.click('.row:has-text("Emma")'); await p.waitForTimeout(500);
  await p.click('.sheet [aria-label="Bedtime schedule"]');
  await p.fill('.sheet input[type=time] >> nth=0', '13:00'); await p.fill('.sheet input[type=time] >> nth=1', '15:00'); await save();
  r = await rules('Pause person (schedule)');
  check('person bedtime, 2 devices: 2 rules, 4 twins', r.length === 6 && paired(r), r);
  console.log('errors:', errs.join('\n') || 'none'); if (errs.length) process.exitCode = 1;
  await b.close();
})();
