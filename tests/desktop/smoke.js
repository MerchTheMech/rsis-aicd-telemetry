// Opens the real desktop app and checks it against a small rosbridge + web server that sends fixed messages.
//   npm install --no-save playwright-core ws && node tests/desktop/smoke.js [path of a packaged .exe]
const { _electron } = require('playwright-core');
const { WebSocketServer } = require('ws');
const http = require('http'), path = require('path'), fs = require('fs'), os = require('os'), assert = require('assert');
const root = path.join(__dirname, '../..'), exe = process.argv[2];
const MSG = {
  '/base/status': { state: 1, state_name: 'DISARMED', motor_power: true, faults: 0, limits: 0, fault_names: [], limit_names: [], vbat_motor: 7.9, vbat_elec: 11.8, cap_forward: 0.25, cap_reverse: 0.2, host_ok: true },
  '/power/state': { level: 0, message: 'ok', remaining_min: 61, limiting: 'motor', reserve_pct: 20, motor_live: true, motor_v: 7.9, motor_w: 20, motor_pct: 76, motor_min: 61, motor_measured: false, logic_live: true, logic_v: 11.8, logic_w: 27, logic_pct: 80, logic_min: 73, logic_measured: false },
  '/link/state': { level: 0, message: '', mode: 'ap', clients: 1, rssi_dbm: -52, limit_dbm: -80, margin_db: 28, remaining_m: 18, remaining_low_m: 11, remaining_high_m: 31, fitted: false, trend_db_min: 0 },
  '/safety/state': { mode: 'MANUAL', base_armed: false, cap_forward: 0.25, cap_reverse: 0.2, reasons: [], person_hold: false },
};
(async () => {
  const wss = new WebSocketServer({ port: 9090 }); const calls = [];
  wss.on('connection', (s) => { const subs = new Set(); const t = setInterval(() => subs.forEach((k) => MSG[k] && s.send(JSON.stringify({ op: 'publish', topic: k, msg: MSG[k] }))), 200); s.on('close', () => clearInterval(t));
    s.on('message', (d) => { const m = JSON.parse(d); if (m.op === 'subscribe') subs.add(m.topic); if (m.op === 'call_service') { calls.push(m.service); s.send(JSON.stringify({ op: 'service_response', id: m.id, result: true, values: { success: true, message: 'ok' } })); } }); });
  const web = http.createServer((q, r) => { r.setHeader('Access-Control-Allow-Origin', '*'); r.end(q.url === '/api/status' ? '{"robot_service":"active","env":{},"disk_free_gb":40}' : '[]'); }).listen(8080);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch(exe ? { executablePath: exe, env } : { args: [root], env });
  const p = await app.firstWindow(), errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.waitForSelector('#cnHost'); await p.fill('#cnHost', 'localhost'); await p.click('#cnForm button');
  await p.waitForFunction(() => /76 %/.test(document.getElementById('stBatV').textContent) && /18 m/.test(document.getElementById('stSigV').textContent), null, { timeout: 20000 });
  for (const t of ['drive', 'map', 'mission', 'results', 'system', 'settings']) { await p.click(`[data-tab=${t}]`); await p.waitForTimeout(400); assert.ok(await p.isVisible(`[data-page=${t}]`), t); }
  await p.click('[data-tab=drive]'); await p.click('#armBtn'); await p.waitForTimeout(500); assert.ok(calls.includes('/base/arm'), 'arm call');
  await p.click('[data-tab=results]'); await p.click('#exportBtn'); await p.waitForTimeout(2500);
  const dir = await app.evaluate(({ app: a }) => a.getPath('documents')), saved = fs.readdirSync(path.join(dir, 'RSIS-AICD Telemetry')).filter((f) => /^rsis_session_.*zip$/.test(f)); assert.ok(saved.length, 'session file saved');
  await p.click('[data-tab=system]'); await p.waitForTimeout(500); await p.screenshot({ path: path.join(root, 'smoke.png') });
  assert.deepStrictEqual(errors, []); console.log(`desktop app works on ${os.platform()} ${os.release()}, version ${await app.evaluate(({ app: a }) => a.getVersion())}`);
  await app.close(); wss.close(); web.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
