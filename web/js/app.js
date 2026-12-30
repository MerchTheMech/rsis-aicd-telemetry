/* RSIS-AICD Telemetry - application: connects the robot (rosbridge + web server) to the pages. */
(function () {
  const C = RSIS.CONFIG, U = RSIS.U, S = C.sub, $ = (id) => document.getElementById(id), toast = RSIS.toast;
  const now = () => performance.now();
  const store = { last: {}, base: null, driver: null, power: null, radio: null, safety: null, mission: null, joints: { pan: null, tilt: null }, pose: null,
    cracks: new Map(), logs: [], diag: new Map(), dist: 0, lastOdo: null, hist: { power: [], radio: [] }, states: [], live: false, everLive: false, lostAt: 0, map: false };
  /** Last message of a subscription, or null when it is older than its limit: old values never look like present ones. */
  const fresh = (key, val) => (val && store.live && store.last[key] && now() - store.last[key] < S[key].staleS * 1000 ? val : null);

  // ================================================================== settings (kept on this device)
  const mem = { get() { try { return JSON.parse(localStorage.getItem('rsis.app') || '{}'); } catch (e) { return {}; } }, set(o) { try { localStorage.setItem('rsis.app', JSON.stringify(Object.assign(mem.get(), o))); } catch (e) { /* private window */ } } };
  const servedByRobot = location.protocol.startsWith('http') && location.port === '8080';
  function setHost(h) {
    h = (h || '').trim().replace(/^[a-z]+:\/\//i, '').replace(/[/:].*$/, '') || 'rsis.local';
    C.host = h; C.url = `ws://${h}:9090`; C.mediaBase = servedByRobot && h === location.hostname ? location.origin : `http://${h}:8080`;
    $('cnHost').value = $('setHost').value = h;
  }
  setHost(servedByRobot ? location.hostname : mem.get().host);
  function setTheme(t) { document.documentElement.dataset.theme = t; [...$('themeSeg').children].forEach((b) => b.classList.toggle('on', b.dataset.th === t)); if (plan) plan.refreshTheme(); }

  // ================================================================== pages
  const PAGES = ['drive', 'map', 'mission', 'results', 'system', 'settings'], slot = { drive: 'slotDrive', map: 'slotMap', mission: 'slotMission' };
  let page = 'drive';
  function show(p) {
    if (!PAGES.includes(p)) return;
    page = p;
    const conn = !store.everLive && p !== 'settings';
    $('connect').hidden = !conn;
    document.querySelectorAll('.page').forEach((s) => { s.hidden = conn || s.dataset.page !== p; });
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === p));
    if (slot[p]) { $(slot[p]).appendChild($('planview')); requestAnimationFrame(() => { if (p === 'drive') { plan.scale = 45; plan.setFollow(true); } else plan.fit(); }); }
    $('mapTools').querySelector('[data-tool=wall]').hidden = p !== 'mission'; $('mapTools').querySelector('[data-tool=goal]').hidden = p !== 'map';
    if (plan.tool !== 'pan') setTool('pan');
    if (store.live) refresh(p);
  }
  $('tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) show(b.dataset.tab); });
  document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));
  function refresh(p) {
    if (p === 'map') refreshStatus().then(refreshMaps);
    if (p === 'mission') { renderSegs(); refreshPlans(); }
    if (p === 'results') refreshRuns();
    if (p === 'settings') { refreshStatus(); $('pinState').textContent = ops.token ? 'A PIN is stored on this device.' : ''; }
  }

  let status = null;            // last answer of /api/status

  // ================================================================== link
  const link = new RSIS.RosLink(C), ops = new RSIS.OpsClient(C);
  const sub = (key, fn) => link.subscribe(S[key].topic, S[key].type, { throttle: S[key].throttle, queue: S[key].queue }, (m) => { store.last[key] = now(); fn(m); });
  link.on('status', ({ state, rtt }) => {
    const live = state === 'live';
    store.rtt = rtt;
    if (live !== store.live) {
      store.live = live;
      if (live) { const first = !store.everLive; store.everLive = true; if (first) show(page); else { toast('Connected again'); refresh(page); } refreshStatus(); }
      else { store.lostAt = now(); stopDrive(); }
    }
    renderStatus();
  });
  link.on('rosbridge-error', (m) => addLog({ level: 40, name: 'rosbridge', msg: String(m) }));
  function connect(host) {
    if (host !== undefined) { const old = C.host; setHost(host); mem.set({ host: C.host }); if (old !== C.host) { reset(); store.everLive = false; } }
    link.disconnect(); link.backoff = C.reconnectMinMs; link.connect(C.url); show(page);
    $('cnTitle').textContent = 'Connecting to the robot'; $('cnText').textContent = `Looking for ${C.host} …`;
  }
  function reset() {
    Object.assign(store, { last: {}, base: null, driver: null, power: null, radio: null, safety: null, mission: null, pose: null, dist: 0, lastOdo: null, map: false });
    store.cracks.clear(); store.diag.clear(); store.hist = { power: [], radio: [] };
    Object.assign(plan, { trail: [], robot: null, shown: null, scan: null, cracks: [], mapImg: null, map: null, fitted: false, path: null, goal: null }); renderCracks(); $('cam').classList.remove('has');
  }
  $('cnForm').addEventListener('submit', (e) => { e.preventDefault(); connect($('cnHost').value); });
  $('setForm').addEventListener('submit', (e) => { e.preventDefault(); connect($('setHost').value); toast('Connecting to ' + C.host); });

  // ================================================================== status chips, alert bar
  const chip = (id, text, lv) => { const e = $(id); if (e.textContent !== text) e.textContent = text; e.className = lv ? 'l-' + lv : ''; };
  const LV = ['', 'warn', 'crit'];
  function renderStatus() {
    chip('stLinkV', store.live ? 'Connected' : link.state === 'connecting' ? 'Connecting' : 'Offline', store.live ? '' : store.everLive ? 'crit' : 'warn');
    const p = fresh('power', store.power), r = fresh('radio', store.radio);
    if (p) { const pct = p.limiting === 'motor' ? p.motor_pct : p.logic_pct; chip('stBatV', U.num(pct) === null ? '—' : `${Math.round(pct)} % · ${U.fmtMin(p.remaining_min)}`, LV[p.level]); } else chip('stBatV', '—');
    if (r) chip('stSigV', U.num(r.rssi_dbm) === null ? 'No reading' : U.num(r.remaining_m) === null ? `${U.neg(r.rssi_dbm)} dBm` : `${U.neg(r.rssi_dbm)} dBm · ${U.fmtM(r.remaining_m)} left`, LV[r.level]); else chip('stSigV', '—');
    $('stBat').querySelector('small').textContent = p ? (p.limiting === 'motor' ? 'Battery A, motors' : 'Battery B, computers') : 'Battery';
    const a = U.alerts({ live: store.live, everLive: store.everLive, lostS: (now() - store.lostAt) / 1000, base: fresh('baseStatus', store.base), driver: fresh('driver', store.driver), power: p, radio: r, safety: fresh('safety', store.safety), poseUnknown: status && status.env && status.env.SLAM_MODE === 'localization' && !!base() && poseMissing() });
    // the base needs a few seconds after connecting before its absence is worth an alarm
    const list = a.filter((x) => x.key !== 'nobase' || now() - (store.liveSince || (store.liveSince = now())) > 6000); if (!store.live) store.liveSince = 0;
    $('alert').hidden = !list.length;
    if (list.length) { const t = list[0]; $('alert').dataset.l = t.level; $('alertT').textContent = t.title; $('alertD').textContent = t.text; $('alertN').textContent = list.length > 1 ? `and ${list.length - 1} more` : ''; $('alert').title = list.map((x) => x.title + '. ' + x.text).join('\n'); }
    document.title = list.length && list[0].level === 'crit' ? list[0].title + ' · RSIS-AICD' : 'RSIS-AICD Telemetry';
    $('seState').textContent = store.live ? `Connected to ${C.host}` : link.state === 'connecting' ? `Looking for ${C.host}` : 'Offline'; $('seRtt').textContent = U.num(store.rtt) === null ? '—' : Math.round(store.rtt) + ' ms';
  }
  const poseMissing = () => { const k = fresh('poseKnown', store.poseKnown); return !!k && !k.data; };
  let rx0 = 0, b0 = 0, tSlow = 0;
  setInterval(() => {
    document.querySelectorAll('[data-src]').forEach((e) => { const k = e.dataset.src, t = store.last[k]; e.classList.toggle('stale', store.everLive && (!store.live || !t || now() - t > S[k].staleS * 1000)); });
    if (!store.live && !store.everLive && now() > 9000) { $('cnTitle').textContent = 'The robot does not answer'; $('cnText').textContent = `No answer from ${C.host}. The app keeps trying.`; }
    renderStatus(); renderDrive(); renderPower(); renderRadio(); renderMotors(); renderMission();
    if (now() - tSlow > 1000) {
      const dt = (now() - tSlow) / 1000; tSlow = now(); renderDevices();
      $('seRate').textContent = store.live ? `${Math.round((link.rxBytes - b0) / 1024 / dt)} kB/s, ${Math.round((link.rx - rx0) / dt)} messages/s` : '—'; b0 = link.rxBytes; rx0 = link.rx;
    }
  }, 250);

  // ================================================================== drive page
  const STATE = { BOOT: 'Starting', DISARMED: 'Disabled', ARMING: 'Enabling', ARMED: 'Enabled', STOPPING: 'Stopping', MOTOR_OFF: 'Motor power off', FAULT: 'Stopped by a fault' };
  const base = () => fresh('baseStatus', store.base), safety = () => fresh('safety', store.safety);
  const armed = () => { const b = base(); return !!b && b.state_name === 'ARMED'; };
  function driveBlock() {      // why the drive pad does nothing, or ''
    const b = base(), s = safety();
    if (!store.live) return 'Not connected'; if (!b) return 'Base controller not ready';
    if (!b.motor_power) return 'Motor power is off'; if (b.state_name !== 'ARMED') return 'Press Enable drive first';
    if (!s) return 'Safety supervisor not ready'; if (s.mode !== 'MANUAL') return 'Switch to Manual to drive'; return '';
  }
  function renderDrive() {
    const b = base(), s = safety(), st = b ? b.state_name : '';
    chip('drState', b ? STATE[st] || st : '—', st === 'ARMED' ? 'ok' : st === 'FAULT' ? 'crit' : '');
    const on = ['ARMED', 'ARMING', 'STOPPING'].includes(st), btn = $('armBtn');
    btn.textContent = on ? 'Disable drive' : 'Enable drive'; btn.classList.toggle('primary', !on); btn.disabled = !b || !b.motor_power;
    [...$('modeSeg').children].forEach((x) => { x.classList.toggle('on', !!s && x.dataset.mode === s.mode); x.disabled = !s; });
    const why = driveBlock(); $('drivePad').classList.toggle('off', !!why); $('driveHint').textContent = why || (gp.idx !== null ? 'Hold L1 on the gamepad, or drag' : 'Hold and drag, or W A S D');
    const cap = b && armed() ? b.cap_forward : s ? s.cap_forward : null, reason = s && s.reasons && s.reasons[0];
    $('rdCap').textContent = U.fmt(cap, 2, 'm/s'); $('rdCap').parentElement.title = reason || '';
    $('mapFollow').setAttribute('aria-pressed', plan.follow);
  }
  $('armBtn').addEventListener('click', (e) => {
    const st = base() && base().state_name, on = ['ARMED', 'ARMING', 'STOPPING'].includes(st);
    busy(e.currentTarget, on ? call('arm', { data: false }, 'Drive disabled') : st === 'FAULT' ? call('rearm', {}, 'Drive enabled') : call('arm', { data: true }, 'Drive enabled'));
  });
  $('modeSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !b.disabled) busy(b, call('setMode', { mode: b.dataset.mode }, 'Mode: ' + b.textContent)); });
  function range(id, m, floor) {
    const mm = U.num(m.range) === null ? null : m.range * 1000;
    if (floor) chip(id, mm === null || mm > C.ranges.dropMm ? 'Drop' : 'OK', mm === null || mm > C.ranges.dropMm ? 'crit' : '');
    else chip(id, mm === null ? 'More than 4.5 m' : (mm / 1000).toFixed(2) + ' m', mm !== null && mm < C.ranges.usStopMm ? 'crit' : mm !== null && mm < C.ranges.usSlowMm ? 'warn' : '');
  }

  // ---- camera
  let decoding = false;
  const src = (m) => `data:${/png/i.test(m.format || '') ? 'image/png' : 'image/jpeg'};base64,${m.data}`;
  function onRgb(m) {
    if (decoding || !m.data || page !== 'drive') return;            // frames that come while one is decoded are dropped, never queued
    decoding = true; const i = $('camImg'); i.onload = i.onerror = () => { decoding = false; $('cam').classList.add('has'); }; i.src = src(m);
  }
  $('pip').addEventListener('click', () => $('cam').classList.toggle('swap'));
  $('captureBtn').addEventListener('click', (e) => busy(e.currentTarget, call('capture', { exposure_us: 0, iso: 0, autofocus: true, save_dir: '' }, null, 9000).then((r) => {
    if (r && r.success) toast(`Photo stored on the robot${U.num(r.standoff_mm) === null ? '' : `, distance ${(r.standoff_mm / 1000).toFixed(2)} m`}`); })));

  // ================================================================== commands
  function call(key, args, ok, ms) {
    const s = C.srv[key];
    if (!store.live) { toast('Not connected', 'err'); return Promise.resolve(null); }
    return link.callService(s.name, s.type, args || {}, ms || 6000).then((r) => {
      if (r.success === false) { toast(r.message || 'The robot refused', 'err'); return r; }
      if (ok) toast(ok); return r;
    }).catch((e) => { toast(e.message === 'timeout' ? 'The robot did not answer' : e.message, 'err'); return null; });
  }
  function busy(btn, p) { btn.classList.add('busy'); return Promise.resolve(p).finally(() => btn.classList.remove('busy')); }
  /** Second click within 3 s confirms. */
  function confirmed(btn, fn) {
    let t, label;
    btn.addEventListener('click', () => {
      if (btn.classList.contains('confirm')) { clearTimeout(t); btn.classList.remove('confirm'); btn.textContent = label; busy(btn, fn()); return; }
      label = btn.textContent; btn.classList.add('confirm'); btn.textContent = 'Press again'; t = setTimeout(() => { btn.classList.remove('confirm'); btn.textContent = label; }, 3000);
    });
  }
  const RUN = ['NAVIGATE', 'SETTLE', 'POINT_HEAD', 'CAPTURE', 'ANALYZE', 'TAG', 'RETURN'];
  /** STOP: zero command, mode Paused (cap 0, the ESP32 brakes), mission paused, head held. Not an emergency stop. */
  function softStop() {
    stopDrive();
    if (!store.live) { toast('Not connected. Use the red E-stop on the robot.', 'err'); return; }
    call('setMode', { mode: 'PAUSED' }, 'Stopped. Mode: Paused');
    if (store.mission && RUN.includes(store.mission.state)) link.callService(C.srv.missionPause.name, '', {}, 4000).catch(() => {});
    if (store.joints.pan !== null) sendHead(store.joints.pan, store.joints.tilt);
  }
  $('stopBtn').addEventListener('click', softStop);

  // ---- driving: commands go out only while a control is held
  const drive = { x: 0, y: 0, src: null, zeros: 0, keys: new Set(), kx: 0, ky: 0, shift: false };
  const pad = new RSIS.Pad($('drivePad'), $('driveKnob'), { enabled: () => !driveBlock(), onMove: (x, y) => { drive.x = x; drive.y = y; drive.src = 'pad'; }, onRelease: () => stopDrive() });
  function stopDrive() { if (drive.src) drive.zeros = 3; Object.assign(drive, { x: 0, y: 0, src: null, kx: 0, ky: 0 }); drive.keys.clear(); pad.show(0, 0); }
  const twist = (v, w) => { if (!link.congested()) link.publish(C.pub.teleop.topic, { linear: { x: v, y: 0, z: 0 }, angular: { x: 0, y: 0, z: w } }); };
  setInterval(() => {
    const dt = 1 / C.teleop.rateHz, k = drive.keys;
    if (k.size) {
      const r = C.teleop.keyAccel * dt, tx = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0), ty = (k.has('w') ? 1 : 0) - (k.has('s') ? 1 : 0);
      drive.kx += U.clamp(tx - drive.kx, -r, r); drive.ky += U.clamp(ty - drive.ky, -r, r); drive.x = drive.kx; drive.y = drive.ky; drive.src = 'keys'; pad.show(drive.x, drive.y);
    }
    if (drive.src) {
      if (driveBlock()) { stopDrive(); return; }
      const t = U.stickToTwist(drive.x, drive.y, drive.shift ? 1 : +$('driveScale').value, C.teleop); twist(t.v, t.w);
    } else if (drive.zeros > 0) { drive.zeros--; twist(0, 0); }
  }, 1000 / C.teleop.rateHz);
  $('driveScale').addEventListener('input', (e) => { $('driveScaleV').textContent = Math.round(e.target.value * 100) + ' %'; });

  // ---- camera head: pad and arrows move the position target
  const head = { active: false, pr: 0, tr: 0, pan: 0, tilt: U.rad(C.head.tiltParkDeg), keys: new Set() };
  const sendHead = (pan, tilt) => { head.pan = pan; head.tilt = tilt; link.publish(C.pub.head.topic, { mode: 0, pan, tilt, max_pan_speed: 0 }); };
  const grab = () => { if (!head.active) { head.pan = store.joints.pan ?? head.pan; head.tilt = store.joints.tilt ?? head.tilt; head.active = true; } };
  new RSIS.Pad($('headPad'), $('headKnob'), { enabled: () => store.live, onMove: (x, y) => { grab(); head.pr = -x * C.head.panRateMax; head.tr = y * 0.8; }, onRelease: () => { head.active = false; } });
  setInterval(() => {
    const k = head.keys;
    if (k.size) { grab(); head.pr = ((k.has('arrowleft') ? 1 : 0) - (k.has('arrowright') ? 1 : 0)) * 0.6; head.tr = ((k.has('arrowup') ? 1 : 0) - (k.has('arrowdown') ? 1 : 0)) * 0.6; }
    if (!head.active || !store.live) return;
    sendHead(U.clamp(head.pan + head.pr * 0.1, U.rad(C.head.panMinDeg), U.rad(C.head.panMaxDeg)), U.clamp(head.tilt + head.tr * 0.1, U.rad(C.head.tiltMinDeg), U.rad(C.head.tiltMaxDeg)));
  }, 100);
  const headTo = (p, t) => { if (store.live) sendHead(U.rad(p), U.rad(t)); };
  $('headCentre').addEventListener('click', () => headTo(0, C.head.tiltMinDeg)); $('headWallL').addEventListener('click', () => headTo(90, C.head.tiltWallDeg)); $('headWallR').addEventListener('click', () => headTo(-90, C.head.tiltWallDeg));
  $('headPark').addEventListener('click', () => call('headPark', {}));
  function lights(v, send) { $('ledV').textContent = v ? v + ' %' : 'Off'; if (send) link.publish(C.pub.leds.topic, { data: v }); }
  let ledHold = 0;
  $('ledIn').addEventListener('input', (e) => { ledHold = now(); lights(+e.target.value, true); });

  // ---- keyboard
  const typing = (e) => /input|textarea|select/i.test(e.target.tagName) && e.target.type !== 'range';
  window.addEventListener('keydown', (e) => {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase(); drive.shift = e.shiftKey;
    if (k === ' ') { e.preventDefault(); if (!e.repeat) softStop(); }
    else if ('wasd'.includes(k) && k.length === 1) { e.preventDefault(); if (!driveBlock()) drive.keys.add(k); else if (!e.repeat) toast(driveBlock(), 'err'); }
    else if (k.startsWith('arrow')) { head.keys.add(k); e.preventDefault(); }
    else if (e.repeat) return;
    else if (k === 'p') $('headPark').click();
    else if (k === 'l') { const v = +$('ledIn').value ? 0 : 100; $('ledIn').value = v; ledHold = now(); lights(v, true); }
    else if (k === 'c') $('captureBtn').click();
    else if (k >= '1' && k <= '6') show(PAGES[k - 1]);
    else if (k === 'escape') setTool('pan');
  });
  window.addEventListener('keyup', (e) => { const k = e.key.toLowerCase(); drive.shift = e.shiftKey; if (drive.keys.delete(k) && !drive.keys.size) stopDrive(); if (head.keys.delete(k) && !head.keys.size) head.active = false; });
  window.addEventListener('blur', () => { if (drive.keys.size) stopDrive(); head.keys.clear(); head.active = false; });
  // ---- gamepad: hold L1 to drive
  const gp = { idx: null, held: false, stop: false };
  window.addEventListener('gamepadconnected', (e) => { gp.idx = e.gamepad.index; toast('Gamepad connected. Hold L1 to drive.'); });
  window.addEventListener('gamepaddisconnected', (e) => { if (e.gamepad.index === gp.idx) { gp.idx = null; if (gp.held) stopDrive(); gp.held = false; } });
  setInterval(() => {
    if (gp.idx === null) return; const g = navigator.getGamepads()[gp.idx], M = C.gamepad; if (!g) return;
    const btn = (i) => !!(g.buttons[i] && g.buttons[i].pressed); const st = btn(M.stop); if (st && !gp.stop) softStop(); gp.stop = st;
    const held = btn(M.deadman) && document.visibilityState === 'visible' && !driveBlock();
    if (held) { drive.x = g.axes[M.axisX] || 0; drive.y = -(g.axes[M.axisY] || 0); drive.src = 'gp'; drive.shift = btn(M.turbo); pad.show(drive.x, drive.y); } else if (gp.held) stopDrive();
    gp.held = held;
  }, 50);

  // ================================================================== plan view
  const plan = new RSIS.PlanView($('mapCv'), C);
  $('mapFollow').addEventListener('click', () => plan.setFollow(!plan.follow)); $('mapFit').addEventListener('click', () => plan.fit());
  $('mapSignal').addEventListener('click', (e) => { plan.bySignal = !plan.bySignal; e.currentTarget.setAttribute('aria-pressed', plan.bySignal); $('mapLegend').hidden = !plan.bySignal; });
  const HINT = { pose: 'Press where the robot stands and drag the way it faces.', goal: 'Press the target and drag for the heading.', wall: 'Drag along the path the robot drives, beside the wall.' };
  function setTool(t) { plan.setTool(t); document.querySelectorAll('#mapTools [data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t)); $('mapHint').hidden = !HINT[t]; $('mapHint').textContent = HINT[t] || ''; }
  $('mapTools').addEventListener('click', (e) => { const b = e.target.closest('[data-tool]'); if (b) setTool(plan.tool === b.dataset.tool ? 'pan' : b.dataset.tool); });
  const quat = (th) => ({ x: 0, y: 0, z: Math.sin(th / 2), w: Math.cos(th / 2) });
  const header = () => ({ stamp: { sec: 0, nanosec: 0 }, frame_id: 'map' });      // 0 = now: the clock of this device may differ from the robot's
  let goalT = 0;
  plan.onTool = (tool, a) => {
    if (tool === 'wall') { const s = Object.assign(a, { side: 'right' }); s.side = wallSide(s); segs.push(s); renderSegs(); return; }
    if (!store.live) { toast('Not connected', 'err'); return; }
    if (tool === 'pose') {
      const cov = new Array(36).fill(0); cov[0] = cov[7] = 0.25; cov[35] = 0.0685;      // 0.5 m and 15 deg, as RViz sends
      link.publish(C.pub.initialPose.topic, { header: header(), pose: { pose: { position: { x: a.x, y: a.y, z: 0 }, orientation: quat(a.th) }, covariance: cov } });
      plan.trail = []; setTool('pan'); toast('Position sent. The LiDAR points should now lie on the walls.');
    } else if (tool === 'goal') {
      if (!armed()) { toast(driveBlock() || 'Enable the drive first', 'err'); return; }
      if (poseMissing()) { toast('Show the robot where it stands first: Set position', 'err'); return; }
      if (store.mission && RUN.concat('PAUSED').includes(store.mission.state)) { toast('A mission is running. End it first.', 'err'); return; }
      const go = () => { goalT = now(); link.publish(C.pub.goal.topic, { header: header(), pose: { position: { x: a.x, y: a.y, z: 0 }, orientation: quat(a.th) } }); plan.goal = a; $('navCancel').hidden = false; setTool('pan'); toast('Going there'); };
      if (safety() && safety().mode === 'AUTO') go(); else call('setMode', { mode: 'AUTO' }).then((r) => { if (r && r.success !== false) go(); });
    }
  };
  $('navCancel').addEventListener('click', (e) => { plan.goal = plan.path = null; $('navCancel').hidden = true;
    busy(e.currentTarget, call('setMode', { mode: 'MANUAL' }, 'Cancelled. Mode: Manual')); link.callService(C.srv.navCancel.name, '', { goal_info: { goal_id: { uuid: new Array(16).fill(0) }, stamp: { sec: 0, nanosec: 0 } } }, 4000).catch(() => {}); });

  // ================================================================== maps
  const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, fmtT = (s) => new Date(s * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const li = (html, cls) => { const e = document.createElement('li'); e.innerHTML = html; if (cls) e.className = cls; return e; };
  const fill = (ul, items, empty) => ul.replaceChildren(...(items.length ? items : [li(empty, 'empty')]));
  const fail = (e) => { if (e.status === 401 || e.status === 503) { toast(e.status === 401 ? 'Enter the operator PIN first' : e.message, 'err'); if (e.status === 401) { show('settings'); $('pinInp').focus(); } } else toast(e.message, 'err'); return null; };
  function refreshStatus() {
    return ops.get('status').then((s) => {
      status = s; const env = s.env || {}, map = (env.SLAM_MAP || '').split('/').pop();
      $('slamNow').textContent = env.SLAM_MODE === 'localization' ? `The robot finds its position on “${map}”.` : 'The robot is making a new map while it drives.';
      $('svcState').textContent = { active: 'Running', inactive: 'Stopped', failed: 'Failed, see Robot logs', activating: 'Starting' }[s.robot_service] || s.robot_service; $('svcDisk').textContent = s.disk_free_gb + ' GB';
      $('interlock').textContent = s.interlock ? 'Locked now: ' + s.interlock + '.' : 'Only while the drive is disabled and the robot stands still.';
    }).catch(() => { $('svcState').textContent = '—'; });
  }
  function refreshMaps() {
    return ops.get('maps').then((maps) => {
      const env = (status && status.env) || {}, cur = env.SLAM_MODE === 'localization' ? (env.SLAM_MAP || '').split('/').pop() : '';
      fill($('mapList'), maps.map((m) => { const e = li(`<div><b>${U.escape(m.name)}</b><small>${fmtT(m.modified)}</small></div>` + (m.name === cur ? '<span class="tag">In use</span>' : '<button class="btn sm">Use</button>'));
        const b = e.querySelector('button'); if (b) confirmed(b, () => setSlam('localization', m.name)); return e; }), 'None yet. Drive through the area once, then save the map.');
    }).catch(fail);
  }
  const setSlam = (mode, map) => ops.post('slam', { mode, map }).then(() => {
    toast(mode === 'mapping' ? 'Starting a new map (about 20 s)' : `Loading ${map} (about 20 s). Then press Set position.`);
    Object.assign(plan, { mapImg: null, map: null, fitted: false, trail: [] }); setTimeout(() => refreshStatus().then(refreshMaps), 1500); }).catch(fail);
  confirmed($('slamMapping'), () => setSlam('mapping', ''));
  $('mapSave').addEventListener('click', (e) => {
    const n = $('mapName').value.trim(); if (!NAME.test(n)) { toast('Give the map a name: letters, digits, _ and -', 'err'); return; }
    if (!store.live) { toast('Not connected', 'err'); return; }
    const path = C.mapsDir + '/' + n, ck = (r) => { if (r.result) throw new Error('The map could not be saved (code ' + r.result + ')'); };
    busy(e.currentTarget, link.callService(C.srv.saveGraph.name, '', { filename: path }, 30000).then(ck)
      .then(() => link.callService(C.srv.saveImage.name, '', { name: { data: path } }, 30000)).then(ck).then(() => { toast(`Map ${n} saved`); return refreshMaps(); }).catch((x) => toast('Save map: ' + x.message, 'err')));
  });

  // ================================================================== mission
  const MS = { IDLE: 'No mission running', NAVIGATE: 'Driving to the next point', SETTLE: 'Standing still', POINT_HEAD: 'Turning the camera', CAPTURE: 'Taking a photo', ANALYZE: 'Analysing', TAG: 'Marking cracks', RETURN: 'Driving back', DONE: 'Finished', PAUSED: 'Paused', ABORTED: 'Ended early' };
  let segs = [];
  function renderMission() {
    const m = fresh('mission', store.mission);
    if (!m) { $('mState').textContent = '—'; $('mRun').hidden = $('mPause').hidden = $('mResume').hidden = $('mAbort').hidden = true; $('mMsg').textContent = store.live ? 'The mission software is not running yet.' : ''; return; }
    const run = RUN.includes(m.state), act = run || m.state === 'PAUSED';
    $('mName').textContent = m.mission_id || 'Mission'; $('mState').textContent = MS[m.state] || m.state;
    $('mPause').hidden = !run; $('mResume').hidden = m.state !== 'PAUSED'; $('mAbort').hidden = !act; $('mRun').hidden = !m.waypoints_total;
    const why = (m.message || '').replace(/^[\d.]+\s*/, '').replace(/^[A-Z_]+(\s+wp=\d+)?(\s+pose=\d+)?\s*:?\s*/, '');      // the log line without its time stamp and state
    $('mMsg').textContent = act || m.state === 'ABORTED' ? why : m.state === 'DONE' && !m.photos_pending ? (m.analysis_on_robot === false ? 'The photos are saved. Search them for cracks on the ground computer.' : 'The report is on the Results page.') : '';
    if (m.photos_pending && !act) $('mMsg').textContent = `${m.photos_pending} ${m.photos_pending === 1 ? 'photo is' : 'photos are'} still being analysed. The report follows.`;
    const done = m.state === 'DONE' || m.state === 'RETURN' ? m.waypoints_total : m.waypoint;
    $('mBar').style.width = (m.waypoints_total ? (done + (run && m.poses_total ? m.pose_index / m.poses_total : 0)) / m.waypoints_total * 100 : 0) + '%';
    $('mWp').textContent = `Point ${Math.min(done + (run ? 1 : 0), m.waypoints_total)} of ${m.waypoints_total}`; $('mPose').textContent = run ? `Photo ${Math.min(m.pose_index + 1, m.poses_total)} of ${m.poses_total}` : ''; $('mCracks').textContent = m.analysis_on_robot === false ? `${m.photos_taken} photos saved` : `${m.cracks_found} cracks`;
  }
  $('mPause').addEventListener('click', (e) => busy(e.currentTarget, call('missionPause', {}, 'Mission paused')));
  $('mResume').addEventListener('click', (e) => busy(e.currentTarget, call('setMode', { mode: 'AUTO' }).then((r) => r && r.success !== false && call('missionResume', {}, 'Mission goes on'))));
  confirmed($('mAbort'), () => call('missionAbort', {}, 'Mission ended'));

  const F = { pStandoff: 'standoff', pOverlap: 'overlap', pTmin: 'tiltMin', pTmax: 'tiltMax' };
  Object.keys(F).forEach((id) => { $(id).value = C.plan[F[id]]; $(id).addEventListener('input', renderSegs); }); $('pHome').addEventListener('change', renderSegs);
  const num = (id) => { const e = $(id), v = parseFloat(e.value); return Number.isFinite(v) ? U.clamp(v, +e.min, +e.max) : C.plan[F[id]]; };
  function buildPlan() {
    const r = store.pose || { x: 0, y: 0, th: 0 }, a = num('pTmin'), b = num('pTmax');
    return U.wallPlan(segs, { name: $('planName').value.trim() || 'plan', standoff: num('pStandoff'), overlap: num('pOverlap'), tiltMin: Math.min(a, b), tiltMax: Math.max(a, b), returnHome: $('pHome').checked, home: { x: r.x, y: r.y, yaw_deg: U.deg(r.th) } });
  }
  const timeText = (min) => { const p = fresh('power', store.power), left = p && U.num(p.remaining_min); return `about ${U.fmtMin(Math.ceil(min))}` + (left && min + 2 > left ? `, but the battery lasts ${U.fmtMin(left)}` : ''); };
  function renderSegs() {
    segs.forEach((s) => { s.standoff = num('pStandoff'); }); $('planBox').hidden = !segs.length;
    $('segList').replaceChildren(...segs.map((s, k) => {
      const e = li(`<div><b>Line ${k + 1}</b><small>${Math.hypot(s.x1 - s.x0, s.y1 - s.y0).toFixed(1)} m</small></div><select aria-label="Side of the wall"><option value="left">Wall on the left</option><option value="right">Wall on the right</option></select><button class="btn sm">Remove</button>`);
      const q = e.querySelector('select'); q.value = s.side; q.addEventListener('change', () => { s.side = q.value; renderSegs(); }); e.querySelector('button').addEventListener('click', () => { segs.splice(k, 1); renderSegs(); }); return e; }));
    plan.segs = segs; if (!segs.length) { plan.wps = []; return; }
    const p = buildPlan(); plan.wps = p.waypoints; const n = p.defaults.poses.length, min = U.planMinutes(p, C.plan);
    $('planInfo').textContent = `${p.waypoints.length} points, ${p.waypoints.length * n} photos, ${timeText(min)}.`;
  }
  /** The wall is on the side where the map has the nearer occupied cell. */
  function wallSide(s) {
    const m = plan.map; if (!m) return 'right';
    const occ = (x, y) => { const i = Math.floor((x - m.ox) / m.res), j = Math.floor((y - m.oy) / m.res); return i >= 0 && j >= 0 && i < m.w && j < m.h && m.raw.data[j * m.w + i] > 50; };
    const L = Math.hypot(s.x1 - s.x0, s.y1 - s.y0), nx = -(s.y1 - s.y0) / L, ny = (s.x1 - s.x0) / L;
    const hit = (sd) => { let n = 0; for (let f = 0.1; f < 1; f += 0.2) for (let d = 0.05; d < 2; d += m.res) if (occ(s.x0 + (s.x1 - s.x0) * f + nx * d * sd, s.y0 + (s.y1 - s.y0) * f + ny * d * sd)) { n += 2 - d; break; } return n; };
    return hit(1) >= hit(-1) ? 'left' : 'right';
  }
  function savePlan() {
    const n = $('planName').value.trim(); if (!NAME.test(n)) { toast('Give the inspection a name: letters, digits, _ and -', 'err'); $('planName').focus(); return Promise.resolve(null); }
    const p = buildPlan(); delete p._info;
    return ops.post('plans/' + n, { plan: p }).then((r) => { toast(`${n} saved`); refreshPlans(); return r.path; }).catch(fail);
  }
  $('planSave').addEventListener('click', (e) => busy(e.currentTarget, savePlan())); $('planSaveStart').addEventListener('click', (e) => busy(e.currentTarget, savePlan().then((p) => p && startMission(p))));
  function startMission(path) {
    if (!armed()) { toast(!base() || !base().motor_power ? 'Motor power is off' : 'Enable the drive on the Drive page first', 'err'); return Promise.resolve(null); }
    if (!store.pose || store.pose.frame !== 'map') { toast('The robot has no position on the map yet', 'err'); return Promise.resolve(null); }
    if (poseMissing()) { toast('Show the robot where it stands first: Set position', 'err'); return Promise.resolve(null); }
    return call('setMode', { mode: 'AUTO' }).then((r) => r && r.success !== false && call('missionStart', { mission_file: path }, 'Mission started')).then((r) => {
      if (r && r.success) { segs = []; renderSegs(); setTool('pan'); ops.get('plans/' + path.split('/').pop().replace(/\.ya?ml$/, '')).then((q) => { plan.wps = q.plan.waypoints || []; }).catch(() => {}); } else if (r) call('setMode', { mode: 'MANUAL' }); return r; });
  }
  function refreshPlans() {
    return ops.get('plans').then((ps) => fill($('planList'), ps.map((p) => {
      const e = li(`<div><b>${U.escape(p.name)}</b><small>${p.waypoints ?? '?'} points${p.source === 'bundled' ? ', example' : ''}</small></div><button class="btn sm" data-a="s">Show</button><button class="btn sm primary" data-a="go">Start</button>`);
      e.querySelector('[data-a=s]').addEventListener('click', () => ops.get('plans/' + p.name).then((r) => { segs = []; renderSegs(); plan.wps = r.plan.waypoints || []; plan.fit(); toast(`${p.name}: ${plan.wps.length} points, ${timeText(U.planMinutes(r.plan, C.plan))}`); }).catch(fail));
      confirmed(e.querySelector('[data-a=go]'), () => startMission(p.path)); return e; }), 'None yet.')).catch(fail);
  }

  // ================================================================== results
  const SEV = { hairline: 'Hairline', fine: 'Fine', medium: 'Medium', wide: 'Wide' };
  function onCracks(m) {
    const n0 = store.cracks.size;
    (m.cracks || []).forEach((c) => { const k = (c.mission_id || '') + '#' + c.id; c.severity = c.severity || U.severity(c.max_width_mm, C.severity); if (!store.cracks.has(k)) c._t = new Date().toISOString(); store.cracks.set(k, Object.assign(store.cracks.get(k) || {}, c, { _k: k })); });
    renderCracks(); const d = store.cracks.size - n0; if (d > 0) toast(d === 1 ? `Crack found: ${U.fmt([...store.cracks.values()].pop().max_width_mm, 2, 'mm')}` : `${d} cracks found`);
  }
  function renderCracks() {
    const l = [...store.cracks.values()]; plan.cracks = l; $('crackEmpty').hidden = l.length > 0; $('crackTable').hidden = !l.length;
    $('cSum').textContent = l.length ? `${l.length}, widest ${Math.max(...l.map((c) => U.num(c.max_width_mm) || 0)).toFixed(2)} mm` : '';
    $('crackTable').tBodies[0].innerHTML = l.slice().reverse().map((c) => `<tr data-k="${U.escape(c._k)}"><td>${c.id}</td><td>${SEV[c.severity] || c.severity}</td><td>${U.fmt(c.max_width_mm, 2)}</td><td>${U.fmt(c.length_mm, 0)}</td><td>${U.fmt(c.standoff_mm, 0)}</td><td>${c.waypoint + 1}</td></tr>`).join('');
  }
  $('crackTable').addEventListener('click', (e) => {
    const t = e.target.closest('tr[data-k]'), c = t && store.cracks.get(t.dataset.k); if (!c) return;
    const url = link.mediaUrl(c.image_path), row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    $('crackDetail').innerHTML = `<h2>Crack ${c.id}: ${SEV[c.severity] || c.severity}</h2>${url ? `<img src="${U.escape(url)}" alt="Photo with the crack marked">` : ''}<dl>${row('Largest width', U.fmt(c.max_width_mm, 2, 'mm'))}${row('Mean width', U.fmt(c.mean_width_mm, 2, 'mm'))}${row('Length', U.fmt(c.length_mm, 0, 'mm'))}${row('Camera distance', U.fmt(c.standoff_mm, 0, 'mm'))}${row('Angle to the surface', U.fmt(c.surface_angle_deg, 0, '°'))}${row('Warmest spot', U.fmt(c.thermal_max_c, 1, '°C'))}${row('Position on the map', c.position && U.num(c.position.x) !== null ? `${c.position.x.toFixed(2)}, ${c.position.y.toFixed(2)}, ${c.position.z.toFixed(2)} m` : '—')}</dl>`;
    $('crackDlg').showModal();
  });
  function refreshRuns() {
    $('dlAll').href = ops.downloadUrl('all'); $('dlLogs').href = ops.downloadUrl('logs');
    return ops.get('runs').then((rs) => fill($('runList'), rs.map((r) => li(`<div><b>${U.escape(r.name)}</b><small>${fmtT(r.modified)}${U.num(r.cracks_found) === null ? (r.photos ? `, ${r.photos} photos, not analysed yet` : '') : `, ${r.cracks_found} cracks`}</small></div>${r.report ? `<a class="btn sm" target="_blank" rel="noopener" href="${U.escape(ops.mediaUrl(r.report))}">Report</a>` : ''}<a class="btn sm" download href="${U.escape(ops.downloadUrl('run', r.name))}">Download</a>`)), 'No missions yet.')).catch(fail);
  }
  $('runsRefresh').addEventListener('click', (e) => busy(e.currentTarget, refreshRuns()));
  const LN = { 10: 'DEBUG', 20: 'INFO', 30: 'WARN', 40: 'ERROR', 50: 'FATAL' };
  $('exportBtn').addEventListener('click', () => {
    const n = (v, d) => (U.num(v) === null ? '' : v.toFixed(d));
    const cr = [['id', 'mission', 'point', 'x_m', 'y_m', 'z_m', 'max_width_mm', 'mean_width_mm', 'length_mm', 'class', 'confidence', 'camera_distance_mm', 'surface_angle_deg', 'thermal_max_c', 'photo', 'received_utc']];
    store.cracks.forEach((c) => { const p = c.position || {}; cr.push([c.id, c.mission_id, c.waypoint + 1, n(p.x, 3), n(p.y, 3), n(p.z, 3), n(c.max_width_mm, 3), n(c.mean_width_mm, 3), n(c.length_mm, 1), c.severity, n(c.confidence, 3), n(c.standoff_mm, 0), n(c.surface_angle_deg, 1), n(c.thermal_max_c, 1), c.image_path, c._t]); });
    const files = [{ name: 'cracks.csv', data: U.csv(cr) }, { name: 'power.csv', data: U.csv([['utc', 'motor_v', 'motor_w', 'motor_pct', 'motor_min', 'logic_v', 'logic_w', 'logic_pct', 'logic_min']].concat(store.hist.power)) },
      { name: 'signal.csv', data: U.csv([['utc', 'rssi_dbm', 'remaining_m', 'x_m', 'y_m']].concat(store.hist.radio)) }, { name: 'mission.csv', data: U.csv([['utc', 'state', 'point', 'message']].concat(store.states)) },
      { name: 'log.txt', data: store.logs.map((l) => `${l.t.toISOString()} ${LN[l.level] || l.level} [${l.name}] ${l.msg}`).join('\n') + '\n' }];
    U.downloadBlob(`rsis_session_${new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '_')}.zip`, U.zip(files));
  });

  // ================================================================== system page
  function renderPack(id, live, pct, min, v, w, measured, p) {
    const el = $(id), q = (s) => el.querySelector(s), k = U.num(pct), lv = k === null ? '' : k <= p.reserve_pct ? 'crit' : (U.num(min) !== null && min < 15) ? 'warn' : '';
    q('.pct').textContent = k === null ? '—' : Math.round(k) + ' %'; q('.pct').className = 'pct' + (lv ? ' l-' + lv : '');
    q('.min').textContent = k === null ? (id === 'packM' ? 'known after ARM is pressed' : 'no pack voltage') : U.num(min) === null ? '' : `${U.fmtMin(min)} left` + (live ? '' : ', motor power off');
    q('.bar i').style.width = (k || 0) + '%'; q('.bar').dataset.l = lv; q('.bar em').style.left = p.reserve_pct + '%'; q('.bar').title = `Reserve ${Math.round(p.reserve_pct)} %`;
    q('.v').textContent = U.fmt(v, 2, 'V'); q('.w').textContent = U.fmt(w, 0, 'W'); q('.src').textContent = k === null ? '—' : measured ? 'measured power' : 'design power';
  }
  function renderPower() { const p = store.power; if (!p || page !== 'system') return; renderPack('packM', p.motor_live, p.motor_pct, p.motor_min, p.motor_v, p.motor_w, p.motor_measured, p); renderPack('packL', p.logic_live, p.logic_pct, p.logic_min, p.logic_v, p.logic_w, p.logic_measured, p); }
  function renderRadio() {
    const r = store.radio; if (!r || page !== 'system') return;
    const has = U.num(r.remaining_m) !== null;
    chip('raLeft', has ? U.fmtM(r.remaining_m) : '—', LV[r.level]); $('raLeftT').textContent = has ? `left (${U.fmtM(r.remaining_low_m)} to ${U.fmtM(r.remaining_high_m)})` : r.message;
    $('raDbm').textContent = U.neg(r.rssi_dbm) + ' dBm'; $('raLim').textContent = U.neg(r.limit_dbm) + ' dBm'; const t = U.num(r.trend_db_min);
    $('raTrend').textContent = t === null ? '—' : Math.abs(t) < 3 ? 'steady' : `${t > 0 ? '+' : ''}${U.neg(t)} dB per minute`; $('raSrc').textContent = r.fitted ? 'readings of this drive' : 'typical indoor values';
    RSIS.chart($('raChart'), radioPts, { span: 300, min: -90, max: -30, limit: r.limit_dbm });
  }
  function renderMotors() {
    const d = store.driver; if (!d || page !== 'system') return; const on = d.motor_power;
    $('miL').textContent = on ? U.fmt(Math.abs(d.current_left), 0, 'A') : '—'; $('miR').textContent = on ? U.fmt(Math.abs(d.current_right), 0, 'A') : '—';
    const T = (id, v) => chip(id, on ? v + ' °C' : '—', on && v >= 85 ? 'crit' : on && v >= 70 ? 'warn' : ''); T('mtL', d.temp_left); T('mtR', d.temp_right);
    $('mB').textContent = on ? U.fmt(d.current_battery, 1, 'A') : '—'; $('mU').textContent = U.fmt(d.used_mah, 0, 'mAh'); $('mP').textContent = on ? 'On' : 'Off';
  }
  function onDiag(m) { (m.status || []).forEach((s) => { let l = s.level; if (typeof l === 'string') { if (/^\d$/.test(l)) l = +l; else { try { l = atob(l).charCodeAt(0); } catch (e) { l = l.charCodeAt(0); } } } else if (Array.isArray(l)) l = l[0] | 0;
    store.diag.set(s.name, { name: s.name, level: l, message: s.message, values: s.values || [], t: now() }); }); }
  const val = (l, name, key) => { const s = l.find((x) => x.name.includes(name)), v = s && s.values.find((x) => x.key === key); return v ? parseFloat(v.value) : NaN; };
  function device(d) {
    const l = [...store.diag.values()].filter((s) => d.diag.some((p) => (p[0] === '/' ? s.name === p : s.name.includes(p)))).map((s) => (now() - s.t > C.diagStaleS * 1000 ? Object.assign({}, s, { level: 2, message: 'no report' }) : s));
    const b = base(); let lv = l.length ? Math.min(2, Math.max(...l.map((s) => s.level))) : -1, bad = l.filter((s) => s.level > 0).map((s) => s.message || s.name), text = '';
    if (d.id === 'pi') { const t = val(l, 'Power and thermal', 'soc_temp_c'), c = val(l, 'CPU', 'CPU Load Average'); text = [isFinite(t) ? t.toFixed(0) + ' °C' : '', isFinite(c) ? c.toFixed(0) + ' % load' : ''].filter(Boolean).join(', '); }
    else if (d.id === 'esp32' && store.driver && store.driver.firmware) { text = 'firmware ' + store.driver.firmware; if (!store.driver.firmware_ok) { lv = 2; bad = ['firmware does not match']; } }
    else if (d.id === 'drive' && b) { text = b.motor_power ? 'motor power on' : 'motor power off'; const f = (b.fault_names || []).find((n) => /STALL|BATT_MOTOR|HOT|POWER_LOST/.test(n)); if (f) { lv = 2; bad = [U.faultHelp(f)[0]]; } }
    else { const hz = l.map((s) => s.values.find((v) => v.key === 'rate_hz')).filter(Boolean).map((v) => parseFloat(v.value)); if (hz.length) text = Math.min(...hz).toFixed(0) + ' Hz'; }
    return { l, lv, text: !store.live ? '—' : lv < 0 ? 'no report' : bad.length ? bad[0] : text || 'OK' };
  }
  const devRow = {};
  C.devices.forEach((d) => { const r = $('devTable').tBodies[0].insertRow(); r.innerHTML = `<td><i class="dot"></i>${U.escape(d.label)}</td><td>${U.escape(d.part)}</td><td></td>`; r.addEventListener('click', () => showDevice(d)); devRow[d.id] = r; });
  function renderDevices() {
    if (page === 'system') C.devices.forEach((d) => { const x = device(d), r = devRow[d.id]; r.querySelector('.dot').dataset.l = store.live ? x.lv : -1; const c = r.cells[2]; if (c.textContent !== x.text) c.textContent = x.text; });
    if (store.driver) $('svcFw').textContent = store.driver.firmware || '—';
  }
  function showDevice(d) {
    const x = device(d); $('devDetail').innerHTML = `<h2>${U.escape(d.label)}</h2>` + (x.l.length ? x.l.map((s) => `<section><b>${U.escape(s.name)}</b> <span class="l-${['ok', 'warn', 'crit'][s.level] || 'crit'}">${U.escape(s.message || 'OK')}</span><dl>${s.values.map((v) => `<div><dt>${U.escape(v.key)}</dt><dd>${U.escape(v.value)}</dd></div>`).join('')}</dl></section>`).join('') : '<p class="empty">No report from this device. Check its cable and the messages.</p>'); $('devDlg').showModal();
  }
  // ---- messages
  let logMin = 20;
  function addLog(m) {
    if (m.level < 20 || (m.level === 20 && /^ros(bridge|api)/.test(m.name)) || /Message Filter dropping/.test(m.msg)) return;
    const e = { t: m.stamp && m.stamp.sec ? new Date(m.stamp.sec * 1000 + m.stamp.nanosec / 1e6) : new Date(), level: m.level, name: m.name, msg: m.msg }; store.logs.push(e); if (store.logs.length > 3000) store.logs.shift();
    if (e.level >= logMin) putLog(e);
  }
  function putLog(e) {
    const o = $('log'), stick = o.scrollTop + o.clientHeight >= o.scrollHeight - 12, r = o.lastElementChild;
    if (r && r._m === e.name + e.msg) { r._n = (r._n || 1) + 1; r.lastElementChild.textContent = `${e.name}: ${e.msg} (${r._n} times)`; return; }
    const i = document.createElement('li'); i._m = e.name + e.msg; i.className = 'l' + e.level; i.innerHTML = `<time>${e.t.toTimeString().slice(0, 8)}</time><span></span>`; i.lastElementChild.textContent = `${e.name}: ${e.msg}`;
    o.appendChild(i); while (o.children.length > 300) o.firstChild.remove(); if (stick) o.scrollTop = o.scrollHeight;
  }
  $('logLevel').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; logMin = +b.dataset.l; [...$('logLevel').children].forEach((x) => x.classList.toggle('on', x === b)); $('log').replaceChildren(); store.logs.filter((l) => l.level >= logMin).slice(-300).forEach(putLog); });

  // ================================================================== settings page
  $('pinSave').addEventListener('click', (e) => {
    const v = $('pinInp').value.trim(), old = ops.token; ops.token = v; if (!v) { $('pinState').textContent = 'PIN removed from this device.'; return; }
    busy(e.currentTarget, ops.post('auth', {}).then(() => { $('pinState').textContent = 'PIN accepted and stored on this device.'; $('pinInp').value = ''; }).catch((x) => { ops.token = old; $('pinState').textContent = x.status === 401 ? 'Wrong PIN.' : x.message; }));
  });
  $('pinInp').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('pinSave').click(); });
  const CMD = { robot_start: 'Starting the robot software', robot_stop: 'Robot software stopped', robot_restart: 'Restarting the robot software (about 20 s)', reboot: 'The computer restarts. The app connects again by itself.', poweroff: 'Shutting down. Wait 20 s, then open the main switch.' };
  document.querySelectorAll('[data-cmd]').forEach((b) => confirmed(b, () => ops.post('command/' + b.dataset.cmd, {}).then(() => { toast(CMD[b.dataset.cmd]); setTimeout(refreshStatus, 1500); setTimeout(refreshStatus, 9000); }).catch(fail)));
  $('themeSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { setTheme(b.dataset.th); mem.set({ theme: b.dataset.th }); } });
  setInterval(() => { if (page === 'settings' && store.live) refreshStatus(); }, 5000);
  $('about').textContent = `RSIS-AICD Telemetry ${RSIS.VERSION}. Works with robot software 2.0.`;
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-close]'); if (b) b.closest('dialog').close(); });

  // ================================================================== subscriptions
  const radioPts = [];
  sub('baseStatus', (m) => { store.base = m; }); sub('driver', (m) => { store.driver = m; }); sub('safety', (m) => { store.safety = m; });
  const keep = (a, row, n) => { a.push(row); if (a.length > n) a.shift(); }, utc = () => new Date().toISOString(), rnd = (v, d) => (U.num(v) === null ? '' : +v.toFixed(d));
  sub('power', (m) => { store.power = m; keep(store.hist.power, [utc(), rnd(m.motor_v, 2), rnd(m.motor_w, 1), rnd(m.motor_pct, 1), rnd(m.motor_min, 1), rnd(m.logic_v, 2), rnd(m.logic_w, 1), rnd(m.logic_pct, 1), rnd(m.logic_min, 1)], 14400); });
  sub('radio', (m) => { store.radio = m; plan.signal = U.num(m.margin_db) === null ? null : m.level; keep(radioPts, [now() / 1000, U.num(m.rssi_dbm)], 700); const p = store.pose || {}; keep(store.hist.radio, [utc(), rnd(m.rssi_dbm, 1), rnd(m.remaining_m, 1), rnd(p.x, 2), rnd(p.y, 2)], 28800); });
  sub('mission', (m) => { if (store.mission && store.mission.photos_pending && !m.photos_pending && ['DONE', 'ABORTED'].includes(m.state)) { toast('Analysis finished'); setTimeout(() => { if (page === 'results') refreshRuns(); }, 2500); } if (!store.mission || store.mission.state !== m.state) { keep(store.states, [utc(), m.state, m.waypoint + 1, m.message], 4000); if (store.mission && m.state === 'DONE') toast('Mission finished'); if (['DONE', 'ABORTED'].includes(m.state)) plan.path = plan.goal = null; } store.mission = m; });
  sub('cracks', onCracks); sub('scan', (m) => { plan.scan = m; }); sub('map', (m) => { plan.setMap(m); });
  sub('odom', (m) => { const p = m.pose.pose.position; $('rdV').textContent = U.fmt(Math.abs(m.twist.twist.linear.x) < 0.005 ? 0 : m.twist.twist.linear.x, 2, 'm/s'); if (store.lastOdo) { const d = Math.hypot(p.x - store.lastOdo[0], p.y - store.lastOdo[1]); if (d < 1) store.dist += d; } store.lastOdo = [p.x, p.y]; $('rdDist').textContent = store.dist.toFixed(1) + ' m'; });
  sub('pose', (m) => { const p = m.pose.position, th = U.yawFromQuat(m.pose.orientation), f = m.header.frame_id; if (store.pose && store.pose.frame !== f) plan.trail = []; store.pose = { x: p.x, y: p.y, th, frame: f }; plan.setRobot(p.x, p.y, th); });
  sub('poseKnown', (m) => { store.poseKnown = m; });
  sub('tofFront', (m) => range('rdTf', m, true)); sub('tofRear', (m) => range('rdTr', m, true)); sub('ultrasonic', (m) => range('rdUs', m));
  sub('joints', (m) => { const g = (n) => { const i = m.name.indexOf(n); return i < 0 ? null : m.position[i]; }; store.joints = { pan: g(C.head.jointPan), tilt: g(C.head.jointTilt) }; plan.pan = store.joints.pan || 0; const d = (v) => (v === null ? '—' : U.neg(U.deg(v)) + '°'); $('camHead').textContent = `Pan ${d(store.joints.pan)} · Tilt ${d(store.joints.tilt)}`; });
  sub('lights', (m) => { if (now() - ledHold > 1500) { $('ledIn').value = m.data; lights(m.data, false); } });
  sub('rgb', onRgb); sub('thermal', (m) => { if (m.data && page === 'drive') $('thermImg').src = src(m); }); sub('hotspot', (m) => { $('thermMax').textContent = U.fmt(m.data && m.data[0], 1, '°C'); });
  sub('diagnostics', onDiag); sub('headDiag', onDiag); sub('rosout', addLog);
  sub('navPath', (m) => { plan.path = (m.poses || []).map((p) => [p.pose.position.x, p.pose.position.y]); });
  sub('navStatus', (m) => {      // only for a "Go to" from this app: missions report by themselves
    const l = (m.status_list || []).slice(-1)[0]; if (!plan.goal || !l || now() - goalT < 400) return;
    const done = { 4: ['Arrived', ''], 5: ['Go to cancelled', ''], 6: ['The robot found no way there', 'err'] }[l.status]; if (!done) return;
    plan.goal = plan.path = null; $('navCancel').hidden = true; toast(...done); call('setMode', { mode: 'MANUAL' });
  });
  Object.values(C.pub).forEach((p) => link.advertise(p.topic, p.type));

  // ================================================================== start
  window.RSIS_APP = { store, link, plan };      // used by the desktop shell (update check) and the tests
  setTheme(mem.get().theme || 'dark'); renderCracks(); renderSegs(); connect(); renderStatus();
})();
