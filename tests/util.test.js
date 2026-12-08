// node --test tests/   (Node 18+; no packages needed)
const test = require('node:test');
const assert = require('node:assert');
const U = require('../web/js/util.js');

const T = { vMax: 0.30, vRevMax: 0.20, wMax: 1.0 };
const B = { emptyV: 6.0, fullV: 8.2, cutoffV: 6.2, warnV: 6.6, missionEndPct: 20 };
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

test('battery levels follow cut-off and 20 % end-of-mission rule', () => {
  assert.strictEqual(U.batteryLevel(8.0, B), 'ok');
  assert.strictEqual(U.batteryLevel(6.4, B), 'warn');     // 18 % < 20 %
  assert.strictEqual(U.batteryLevel(6.2, B), 'crit');
  assert.strictEqual(U.batteryLevel(null, B), 'none');
  assert.strictEqual(Math.round(U.socPct(7.1, B)), 50);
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

test('LiPo 2S SOC curve and zip writer', async () => {
  const b = { cells: 2, curve: [[3.27, 0], [3.73, 20], [3.84, 50], [4.20, 100]] };
  assert.strictEqual(U.socPct(8.4, b), 100); assert.strictEqual(U.socPct(6.0, b), 0);
  assert.ok(Math.abs(U.socPct(7.46, b) - 20) < 1e-9); assert.ok(Math.abs(U.socPct(7.68, b) - 50) < 1e-9);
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
