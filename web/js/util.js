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

  /** Minutes for people: 0..59 -> "42 min", above -> "1 h 28 min". */
  U.fmtMin = function (m) {
    m = U.num(m); if (m === null) return '—';
    m = Math.max(0, Math.floor(m)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
  };
  U.neg = (v) => (U.num(v) === null ? '—' : String(Math.round(v)).replace('-', '−'));      // whole number with a real minus sign
  U.fmtM = (m) => (U.num(m) === null ? '—' : m >= 10 ? Math.round(m) + ' m' : m.toFixed(1) + ' m');

  /** What each firmware fault or limit means and what the operator does about it. */
  const HELP = {
    MOTOR_POWER_LOST: ['Motor power was lost while driving', 'E-stop, fuse F1 or a relay. Release the E-stop, press ARM on the robot, then enable the drive.'],
    HOST_TIMEOUT: ['The base lost contact with the computer', 'It stopped by itself. Enable the drive again; if it repeats, look at System.'],
    BATT_MOTOR: ['Motor battery empty', 'Below 6.6 V under load. Charge battery A.'],
    BATT_LOGIC: ['Computer battery empty', 'Below 9.9 V. Finish now and charge battery B.'],
    STALL_LEFT: ['Left wheels blocked', 'Free the wheels, then enable the drive.'], STALL_RIGHT: ['Right wheels blocked', 'Free the wheels, then enable the drive.'],
    TOF_FAIL: ['A drop sensor stopped', 'Check the front and rear VL53L1X, then enable the drive.'], ULTRASONIC_FAIL: ['The ultrasonic sensor stopped', 'Forward speed is limited to 0.20 m/s.'],
    DRIVER_HOT: ['Motor driver too hot', 'Let it cool below 85 °C, then enable the drive.'],
    CLIFF_FRONT: ['Drop in front', 'Forward is blocked. Drive backwards.'], CLIFF_REAR: ['Drop behind', 'Reverse is blocked. Drive forwards.'],
    OBSTACLE_STOP: ['Obstacle closer than 0.25 m', 'Forward is blocked. Turn or drive backwards.'], LOW_OBJECT: ['Low object in front', 'Forward speed is limited to 0.10 m/s.'],
    DRIVER_WARM: ['Motor driver is warm', 'Speed is limited to 0.15 m/s until it cools.'],
  };
  U.faultHelp = (n) => HELP[n] || [n.replace(/_/g, ' ').toLowerCase(), ''];

  /** Everything the operator has to know now, most important first: [{level: 'crit'|'warn'|'info', title, text, key}].
   *  s = {live, everLive, lostS, base, driver, power, radio, safety, mission} with null for data that is missing or old. */
  U.alerts = function (s) {
    const out = [], add = (level, key, title, text) => out.push({ level, key, title, text: text || '' });
    if (!s.live) {
      if (s.everLive) add('crit', 'lost', `Connection lost ${Math.round(s.lostS || 0)} s ago`, 'The robot stops by itself. Trying to reconnect; move closer to it.');
      return out;
    }
    const b = s.base, p = s.power, r = s.radio;
    if (!b) add('crit', 'nobase', 'No data from the base controller', 'The robot software is starting, or the ESP32 is not connected. See System.');
    if (s.driver && s.driver.firmware && !s.driver.firmware_ok) add('crit', 'fw', `ESP32 firmware ${s.driver.firmware} does not match`, 'Driving is refused. Flash the firmware that belongs to this software.');
    if (b) (b.fault_names || []).forEach((f) => { const h = U.faultHelp(f); add(f === 'ULTRASONIC_FAIL' ? 'warn' : 'crit', f, h[0], h[1]); });
    if (p && p.level === 2) add('crit', 'empty', 'Battery at the reserve', (p.limiting === 'motor' ? 'Battery A (motors)' : 'Battery B (computers)') + ' reached ' + Math.round(p.reserve_pct) + ' %. Bring the robot back and charge.');
    if (r && r.level === 2) add('crit', 'nosig', U.num(r.rssi_dbm) === null ? 'No signal reading' : 'Signal almost lost', r.message);
    if (b && !b.motor_power) add('info', 'mpower', 'Motor power is off', 'Release the red E-stop, then press the ARM button on the robot.');
    if (b) (b.limit_names || []).forEach((f) => { if (/CLIFF|OBSTACLE_STOP|LOW_OBJECT|DRIVER_WARM/.test(f)) { const h = U.faultHelp(f); add('warn', f, h[0], h[1]); } });
    if (s.safety && s.safety.person_hold) add('warn', 'person', 'Person close to the robot', 'It waits until nobody is within 1.5 m for 3 s.');
    if (s.poseUnknown) add('info', 'pose', 'The robot does not know where it stands', 'Open Map, press Set position, then press on the map where the robot is and drag the way it faces.');
    if (p && p.level === 1) add('warn', 'low', 'Battery is getting low', (U.num(p.remaining_min) === null ? '' : U.fmtMin(p.remaining_min) + ' of driving left. ') + 'Plan the way back.');
    if (r && r.level === 1) add('warn', 'weak', 'Weak signal', U.num(r.remaining_m) === null ? 'Do not drive further away.' : `About ${U.fmtM(r.remaining_m)} left before the connection is lost.`);
    return out;
  };

  /** Rough duration of a plan in minutes: driving + stop at each waypoint + photos. k = CONFIG.plan */
  U.planMinutes = function (plan, k) {
    let d = 0; const w = plan.waypoints || [], h = plan.home, n0 = ((plan.defaults || {}).poses || []).length;
    for (let i = 1; i < w.length; i++) d += Math.hypot(w[i].x - w[i - 1].x, w[i].y - w[i - 1].y);
    if (w.length && h) d += Math.hypot(w[0].x - h.x, w[0].y - h.y) + (plan.return_home !== false ? Math.hypot(w[w.length - 1].x - h.x, w[w.length - 1].y - h.y) : 0);
    const photos = w.reduce((a, q) => a + (q.poses ? q.poses.length : n0), 0);
    return (d / k.driveSpeed + w.length * k.stopS + photos * k.photoS) / 60;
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
      led_pct: 100, patrol_head: [0.0, 90.0], defaults: { poses: posesFor(first) }, waypoints: wps,
      _info: { image_width_on_wall_m: r(width, 3), waypoint_spacing_m: r(step, 3) } };
  };

  root.RSIS = root.RSIS || {};
  root.RSIS.U = U;
  if (typeof module !== 'undefined') module.exports = U;
})(typeof window !== 'undefined' ? window : globalThis);
