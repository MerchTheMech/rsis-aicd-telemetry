// node --test tests/   (Node 18+; no packages needed)
const test = require('node:test');
const assert = require('node:assert');
const U = require('../web/js/util.js');

const T = { vMax: 0.30, vRevMax: 0.20, wMax: 1.0 };
const SEV = { hairline: 0.3, fine: 1.0, medium: 3.0 };

test('rosbridge NaN / Infinity tokens parse to null, strings untouched', () => {
  const m = U.parseRosJson('{"op":"publish","msg":{"a":NaN,"b":Infinity,"c":-Infinity,"d":[1,NaN],"s":"NaN, Infinity","e":2.5}}');
  assert.deepStrictEqual(m.msg, { a: null, b: null, c: null, d: [1, null], s: 'NaN, Infinity', e: 2.5 });
  assert.deepStrictEqual(U.parseRosJson('{"x":"a\\"NaN"}'), { x: 'a"NaN' });
});

test('stick to twist: dead band, caps, reverse cap, turn sign', () => {
  assert.deepStrictEqual(U.stickToTwist(0.05, 0.05, 1, T), { v: 0, w: 0 });
  assert.strictEqual(U.stickToTwist(0, 1, 1, T).v, 0.30);
  assert.strictEqual(U.stickToTwist(0, -1, 1, T).v, -0.20);
  assert.strictEqual(U.stickToTwist(0, 5, 1, T).v, 0.30);                 // clamped input
  assert.strictEqual(U.stickToTwist(0, 1, 0.5, T).v, 0.15);
  assert.ok(U.stickToTwist(1, 0, 1, T).w < 0, 'stick right = clockwise = negative yaw rate (+Z up)');
});

const OK = () => ({ live: true, everLive: true, lostS: 0, base: { state_name: 'ARMED', motor_power: true, fault_names: [], limit_names: [] }, driver: { firmware: '2.0.0', firmware_ok: true },
  power: { level: 0, limiting: 'logic', remaining_min: 70, reserve_pct: 20 }, radio: { level: 0, rssi_dbm: -50, remaining_m: 18, message: '' }, safety: { person_hold: false } });
const keys = (s) => U.alerts(s).map((a) => a.key);

test('nothing is shown while all is well', () => assert.deepStrictEqual(keys(OK()), []));
test('alerts: most important first, one instruction each', () => {
  let s = OK(); s.live = false; s.lostS = 4; s.power.level = 2; assert.deepStrictEqual(keys(s), ['lost']); assert.match(U.alerts(s)[0].title, /4 s/);
  s = OK(); s.live = false; s.everLive = false; assert.deepStrictEqual(keys(s), []);                 // the connect screen says it
  s = OK(); s.base = null; assert.deepStrictEqual(keys(s), ['nobase']);
  s = OK(); s.base = { state_name: 'MOTOR_OFF', motor_power: false, fault_names: ['MOTOR_POWER_LOST'], limit_names: [] }; assert.deepStrictEqual(keys(s), ['MOTOR_POWER_LOST', 'mpower']);
  s = OK(); s.base.limit_names = ['PI_CAP', 'OBSTACLE_SLOW', 'CLIFF_FRONT']; assert.deepStrictEqual(keys(s), ['CLIFF_FRONT']);
  s = OK(); s.driver.firmware_ok = false; s.power.level = 1; s.radio.level = 1; assert.deepStrictEqual(keys(s), ['fw', 'low', 'weak']); assert.match(U.alerts(s)[2].text, /18 m/);
  s = OK(); s.radio = { level: 2, rssi_dbm: null, message: 'no device' }; assert.strictEqual(U.alerts(s)[0].title, 'No signal reading');
  s = OK(); s.poseUnknown = true; s.power = s.radio = s.driver = s.safety = null; assert.deepStrictEqual(keys(s), ['pose']);
});
test('every fault and stopping limit of the firmware has a text', () => {
  for (const f of ['MOTOR_POWER_LOST', 'HOST_TIMEOUT', 'BATT_MOTOR', 'STALL_LEFT', 'STALL_RIGHT', 'BATT_LOGIC', 'TOF_FAIL', 'ULTRASONIC_FAIL', 'DRIVER_HOT', 'CLIFF_FRONT', 'CLIFF_REAR', 'OBSTACLE_STOP', 'LOW_OBJECT', 'DRIVER_WARM']) assert.ok(U.faultHelp(f)[1], f);
});
test('minutes, metres and signal as text', () => {
  assert.strictEqual(U.fmtMin(59.9), '59 min'); assert.strictEqual(U.fmtMin(88), '1 h 28 min'); assert.strictEqual(U.fmtMin(NaN), '—'); assert.strictEqual(U.fmtMin(-3), '0 min');
  assert.strictEqual(U.fmtM(9.66), '9.7 m'); assert.strictEqual(U.fmtM(14.4), '14 m'); assert.strictEqual(U.neg(-51.6), '−52');
});
test('duration of a plan: driving, stops and photos', () => {
  const p = { home: { x: 0, y: 0 }, return_home: true, defaults: { poses: [[90, 15], [90, 55]] }, waypoints: [{ x: 2, y: 0 }, { x: 4, y: 0, poses: [[90, 15]] }] };
  assert.strictEqual(U.planMinutes(p, { driveSpeed: 0.2, stopS: 5, photoS: 6 }), (8 / 0.2 + 10 + 18) / 60);
});

test('severity classes match inspection.yaml upper limits', () => {
  assert.strictEqual(U.severity(0.3, SEV), 'hairline');
  assert.strictEqual(U.severity(0.31, SEV), 'fine');
  assert.strictEqual(U.severity(3.0, SEV), 'medium');
  assert.strictEqual(U.severity(3.01, SEV), 'wide');
  assert.strictEqual(U.severity(null, SEV), 'unknown');
});

test('quaternion yaw and CSV quoting', () => {
  const th = 1.2;
  assert.ok(Math.abs(U.yawFromQuat({ x: 0, y: 0, z: Math.sin(th / 2), w: Math.cos(th / 2) }) - th) < 1e-12);
  assert.strictEqual(U.csv([['a', 'b,c', 'd"e', null]]), 'a,"b,c","d""e",');
});

test('wallPlan matches tools/make_wall_mission.py (fixture from the Python tool)', () => {
  const cases = require('./wallplan_fixture.json');
  for (const c of cases) {
    const [[x0, y0], [x1, y1], side, standoff, overlap, tiltMin, tiltMax] = c.args;
    const js = U.wallPlan([{ x0, y0, x1, y1, side }], { standoff, overlap, tiltMin, tiltMax, name: 'wall' });
    assert.deepStrictEqual(js.waypoints, c.out.waypoints);
    assert.deepStrictEqual(js.defaults.poses, c.out.defaults.poses);
    assert.deepStrictEqual(js._info, c.out._info);
    assert.deepStrictEqual(js.patrol_head, c.out.patrol_head);
  }
});

test('zip writer', async () => {
  assert.strictEqual(U.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);   // CRC-32/ISO-HDLC check value
  if (typeof Blob === 'undefined') return;
  const z = U.zip([{ name: 'a.txt', data: 'hello' }, { name: 'dir/b.csv', data: 'x,y\n1,2\n' }]);
  const buf = Buffer.from(await z.arrayBuffer());
  require('fs').writeFileSync(require('os').tmpdir() + '/rsis_ziptest.zip', buf);
  const out = require('child_process').execFileSync('python3', ['-I', '-c',
    'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(z.read("a.txt").decode(),z.read("dir/b.csv").decode().count(chr(10)))',
    require('os').tmpdir() + '/rsis_ziptest.zip']).toString().trim();
  assert.strictEqual(out, 'hello 2');
});
