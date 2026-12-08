/* RSIS-AICD Telemetry - small pure helpers (also loaded by the Node tests). */
(function (root) {
  const U = {};

  /** rosbridge (Python json.dumps) writes NaN / Infinity / -Infinity, which JSON.parse rejects.
   *  Try the fast path first; on failure, turn those bare tokens (outside strings) into null. */
  U.parseRosJson = function (text) {
    try { return JSON.parse(text); } catch (e) { /* fall through */ }
    let out = '', inStr = false, i = 0;
    while (i < text.length) {
      const c = text[i];
      if (inStr) {
        out += c;
        if (c === '\\') { out += text[i + 1] || ''; i += 2; continue; }
        if (c === '"') inStr = false;
        i++; continue;
      }
      if (c === '"') { inStr = true; out += c; i++; continue; }
      if (text.startsWith('NaN', i)) { out += 'null'; i += 3; continue; }
      if (text.startsWith('-Infinity', i)) { out += 'null'; i += 9; continue; }
      if (text.startsWith('Infinity', i)) { out += 'null'; i += 8; continue; }
      out += c; i++;
    }
    return JSON.parse(out);
  };

  U.clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  U.deg = (r) => r * 180 / Math.PI;
  U.rad = (d) => d * Math.PI / 180;
  U.num = (v) => (typeof v === 'number' && isFinite(v)) ? v : null;   // null for NaN / inf / missing
  U.fmt = function (v, digits, unit) {
    v = U.num(v);
    if (v === null) return '—';
    return v.toFixed(digits) + (unit ? ' ' + unit : '');
  };
  U.yawFromQuat = (q) => Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
  U.stampSec = (h) => (h && h.stamp) ? h.stamp.sec + h.stamp.nanosec * 1e-9 : null;

  /** Severity class as in inspection.yaml: upper limits, above "medium" = wide. */
  U.severity = function (widthMm, lim) {
    if (U.num(widthMm) === null) return 'unknown';
    if (widthMm <= lim.hairline) return 'hairline';
    if (widthMm <= lim.fine) return 'fine';
    if (widthMm <= lim.medium) return 'medium';
    return 'wide';
  };

  /** Linear state-of-charge estimate (same as esp32_bridge). 0..100 %. Rough for NiMH: flat curve, load sag. */
  U.socPct = function (v, b) {
    if (U.num(v) === null) return null;
    if (b.curve) {   // per-cell table (LiPo)
      const c = v / (b.cells || 1), k = b.curve;
      if (c <= k[0][0]) return 0;
      for (let i = 1; i < k.length; i++) if (c <= k[i][0]) return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * (c - k[i - 1][0]) / (k[i][0] - k[i - 1][0]);
      return 100;
    }
    return 100 * U.clamp((v - b.emptyV) / (b.fullV - b.emptyV), 0, 1);
  };
  /** 'ok' | 'warn' | 'crit' for a pack voltage. */
  U.batteryLevel = function (v, b) {
    if (U.num(v) === null) return 'none';
    const pct = U.socPct(v, b);
    if (v <= b.cutoffV) return 'crit';
    if (v <= b.warnV || pct <= b.missionEndPct) return 'warn';
    return 'ok';
  };

  /** Map stick deflection (x right, y up, both -1..1) to a Twist for skid steer. Reverse speed has its own cap. */
  U.stickToTwist = function (x, y, scale, t) {
    const dead = 0.08;
    const shape = (a) => (Math.abs(a) < dead ? 0 : Math.sign(a) * (Math.abs(a) - dead) / (1 - dead));
    const fy = shape(U.clamp(y, -1, 1)), fx = shape(U.clamp(x, -1, 1));
    const v = fy >= 0 ? fy * t.vMax * scale : fy * t.vRevMax * scale;
    const w = -fx * t.wMax * scale;          // stick right = turn right = negative yaw rate (+Z up)
    return { v: +v.toFixed(3), w: +w.toFixed(3) };
  };

  /** Fixed-size ring buffer of [t, value]. */
  U.Ring = class {
    constructor(n) { this.n = n; this.a = []; }
    push(t, v) { this.a.push([t, v]); if (this.a.length > this.n) this.a.shift(); }
    values() { return this.a; }
    last() { return this.a.length ? this.a[this.a.length - 1] : null; }
  };

  /** Smoothly animated number shown in an element (ease-out, ~350 ms). */
  U.Tween = class {
    constructor(el, digits, unit) { this.el = el; this.d = digits; this.u = unit || ''; this.cur = null; this.to = null; this.t0 = 0; this.from = 0; }
    set(v) {
      v = U.num(v);
      if (v === null) { this.cur = this.to = null; this.el.textContent = '—'; return; }
      if (this.cur === null) { this.cur = this.to = v; this.render(); return; }
      this.from = this.cur; this.to = v; this.t0 = performance.now();
      if (!this.raf) this.raf = requestAnimationFrame(() => this.step());
    }
    step() {
      const k = Math.min(1, (performance.now() - this.t0) / 350), e = 1 - Math.pow(1 - k, 3);
      this.cur = this.from + (this.to - this.from) * e; this.render();
      this.raf = k < 1 ? requestAnimationFrame(() => this.step()) : null;
    }
    render() { this.el.textContent = this.cur.toFixed(this.d) + this.u; }
  };

  U.escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  U.csv = function (rows) {
    const q = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return rows.map((r) => r.map(q).join(',')).join('\n');
  };
  /** Minimal ZIP (method 0 = stored) for exports made in the browser. files: [{name, data: string|Uint8Array}] -> Blob. */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  U.crc32 = (b) => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  U.zip = function (files) {
    const enc = new TextEncoder(), parts = [], central = []; let off = 0;
    const d = new Date(), dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF, dd = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
    files.forEach((f) => {
      const name = enc.encode(f.name), data = typeof f.data === 'string' ? enc.encode(f.data) : f.data, crc = U.crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, dt, 2], [12, dd, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2], [28, 0, 2]]
        .forEach(([o, v, n]) => (n === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true)));
      const c = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, dt, 2], [14, dd, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, off, 4]]
        .forEach(([o, v, n]) => (n === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true)));
      parts.push(h, name, data); central.push(c, name); off += 30 + name.length + data.length;
    });
    const size = central.reduce((s, x) => s + (x.byteLength ?? x.length), 0), e = new DataView(new ArrayBuffer(22));
    [[0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, off, 4]].forEach(([o, v, n]) => (n === 4 ? e.setUint32(o, v, true) : e.setUint16(o, v, true)));
    return new Blob([...parts, ...central, e], { type: 'application/zip' });
  };
  U.downloadBlob = function (name, blob) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
  U.download = function (name, text, mime) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: mime || 'text/plain' }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  };

  /** Inspection plan along straight robot paths, same maths as tools/make_wall_mission.py (OAK-D Lite HFOV 69, VFOV 54 deg).
   *  segs: [{x0, y0, x1, y1, side: 'left'|'right'}] in map metres (the line the ROBOT drives, parallel to the wall).
   *  Returns the mission document that rsis_inspection loads (frame map, defaults.poses, waypoints). */
  U.wallPlan = function (segs, o) {
    const HFOV = 69, VFOV = 54, r = (v, d) => +v.toFixed(d);
    const standoff = o.standoff ?? 0.45, overlap = o.overlap ?? 0.25, tmin = o.tiltMin ?? 15, tmax = o.tiltMax ?? 55;
    const width = 2 * standoff * Math.tan(U.rad(HFOV / 2)), step = width * (1 - overlap), tstep = VFOV * (1 - overlap);
    const tilts = [tmin];
    while (tilts[tilts.length - 1] + tstep < tmax - 1e-6) tilts.push(tilts[tilts.length - 1] + tstep);
    if (tmax - tilts[tilts.length - 1] > 1.0) tilts.push(tmax);
    const posesFor = (side) => tilts.map((t) => [side === 'left' ? 90.0 : -90.0, r(t, 1)]);
    const first = segs.length ? segs[0].side : 'left', wps = [];
    segs.forEach((sg, k) => {
      const L = Math.hypot(sg.x1 - sg.x0, sg.y1 - sg.y0); if (L < 1e-3) return;
      const yaw = U.deg(Math.atan2(sg.y1 - sg.y0, sg.x1 - sg.x0)), n = Math.max(1, Math.ceil(L / step - 1e-9) + 1);
      for (let i = 0; i < n; i++) {
        const s = Math.min(L, i * step), w = { name: (segs.length > 1 ? 'S' + (k + 1) : '') + 'W' + (i + 1),
          x: r(sg.x0 + s * (sg.x1 - sg.x0) / L, 3), y: r(sg.y0 + s * (sg.y1 - sg.y0) / L, 3), yaw_deg: r(yaw, 1) };
        if (sg.side !== first) w.poses = posesFor(sg.side);
        wps.push(w);
      }
    });
    const home = o.home || { x: 0, y: 0, yaw_deg: 0 };
    return { mission_id: o.name || 'wall', frame: 'map', return_home: o.returnHome !== false,
      home: { x: r(home.x, 3), y: r(home.y, 3), yaw_deg: r(home.yaw_deg, 1) }, settle_s: 1.0, head_timeout_s: 4.0,
      leds_bits: 3, patrol_head: [0.0, 90.0], defaults: { poses: posesFor(first) }, waypoints: wps,
      _info: { image_width_on_wall_m: r(width, 3), waypoint_spacing_m: r(step, 3) } };
  };

  root.RSIS = root.RSIS || {};
  root.RSIS.U = U;
  if (typeof module !== 'undefined') module.exports = U;
})(typeof window !== 'undefined' ? window : globalThis);
