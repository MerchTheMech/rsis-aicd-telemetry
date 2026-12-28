// Static checks on web/index.html, the config and the robot's allow-list.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '../web/index.html'), 'utf8');
const ctx = { window: {} }; ctx.window.RSIS = {}; ctx.RSIS = ctx.window.RSIS;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/js/config.js'), 'utf8'), ctx);
const C = ctx.RSIS.CONFIG;

const dialogs = [...html.matchAll(/<dialog[^>]*id="([^"]+)"[\s\S]*?<\/dialog>/g)].map((m) => ({ id: m[1], body: m[0] }));

test('every dialog has a close button that does not submit a form', () => {
  assert.ok(dialogs.length >= 2);
  for (const d of dialogs) {
    const closers = [...d.body.matchAll(/<button[^>]*data-close[^>]*>/g)].map((m) => m[0]);
    assert.ok(closers.length >= 1, `${d.id} has no [data-close] button`);
    for (const b of closers) assert.match(b, /type="button"/, `${d.id}: close button must be type="button": ${b}`);
  }
});

test('every dialog form is novalidate (field validation can never block closing)', () => {
  const forms = [...html.matchAll(/<form method="dialog"[^>]*>/g)].map((m) => m[0]);
  assert.ok(forms.length >= 2);
  for (const f of forms) assert.match(f, /novalidate/, f);
});

test('plan defaults are inside the head limits and the field limits', () => {
  const field = (id) => { const m = html.match(new RegExp(`id="${id}"[^>]*min="([^"]+)" max="([^"]+)"`)); return m && { min: +m[1], max: +m[2] }; };
  for (const [id, v] of [['pTmin', C.plan.tiltMin], ['pTmax', C.plan.tiltMax]]) {
    const f = field(id); assert.ok(f, id);
    assert.ok(v >= f.min && v <= f.max, `${id} default ${v} outside [${f.min}, ${f.max}]`);
    assert.ok(v >= C.head.tiltMinDeg && v <= C.head.tiltMaxDeg, `${id} default ${v} outside head limits`);
  }
  const so = field('pStandoff'); assert.ok(C.plan.standoff >= so.min && C.plan.standoff <= so.max);
  const ov = field('pOverlap'); assert.ok(C.plan.overlap >= ov.min && C.plan.overlap <= ov.max);
});

test('pan limits stay at +-90 deg (final report, decision 8 Dec 2026)', () => {
  assert.strictEqual(C.head.panMinDeg, -90);
  assert.strictEqual(C.head.panMaxDeg, 90);
});

test('ids used by app.js exist in index.html', () => {
  const js = fs.readFileSync(path.join(__dirname, '../web/js/app.js'), 'utf8');
  const ids = new Set([...js.matchAll(/\$\('([A-Za-z0-9_]+)'\)/g)].map((m) => m[1]));
  const missing = [...ids].filter((id) => !html.includes(`id="${id}"`));
  assert.deepStrictEqual(missing, []);
});

test('no simulated robot in the app', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '../web/js'))) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../web/js', f), 'utf8') + html, /\bmock\b|simulat/i, f);
});

test('version is the same everywhere', () => {
  assert.strictEqual(ctx.RSIS.VERSION, require('../package.json').version);
});

test('every page has a button and every button a page', () => {
  const tabs = [...html.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]), pages = [...html.matchAll(/data-page="(\w+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(tabs, pages);
});

test('data-src names a subscription with a time limit', () => {
  for (const m of html.matchAll(/data-src="(\w+)"/g)) assert.ok(C.sub[m[1]] && C.sub[m[1]].staleS > 0, m[1]);
});
