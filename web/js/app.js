/* RSIS-AICD Telemetry - application: wires the link (live rosbridge or mock) to the dashboard. */
(function () {
  const C = RSIS.CONFIG, U = RSIS.U, $ = (id) => document.getElementById(id);
  const SEV_ORDER = ['hairline', 'fine', 'medium', 'wide'];
  const store = {
    last: {}, rx: 0, rxT: performance.now(),
    hist: { vm: new U.Ring(1200), ve: new U.Ring(1200) },
    base: null, safety: null, mission: null, joints: { pan: null, tilt: null },
    cracks: new Map(), logs: [], diag: new Map(), odoDist: 0, lastOdo: null, missionLog: [],
  };
  let link = null, linkKind = 'off';

  // ================================================================== settings
  const saved = JSON.parse(localStorage.getItem('rsis.tlm') || '{}');
  const servedByRobot = location.protocol.startsWith('http') && location.port === '8080';
  C.url = saved.url || (servedByRobot ? `ws://${location.hostname}:9090` : C.url);
  C.mediaBase = saved.mediaBase || (servedByRobot ? location.origin : C.mediaBase);
  document.documentElement.dataset.theme = saved.theme || 'dark';
  const save = () => localStorage.setItem('rsis.tlm', JSON.stringify({ url: C.url, mediaBase: C.mediaBase, theme: document.documentElement.dataset.theme, kind: linkKind }));

  // ================================================================== link management
  function useLink(kind) {
    if (link) { stopDrive(); link.disconnect(); }
    linkKind = kind; save();
    resetData();
    if (kind === 'off') { link = null; setLinkUi('offline', null); return; }
    link = kind === 'mock' ? new RSIS.MockLink(C) : new RSIS.RosLink(C); store.rxBytes0 = 0;
    if (kind === 'mock') { link.ops = new RSIS.MockOps(link, C); ops.useMock(link.ops); } else ops.useMock(null);
    link.on('status', (s) => setLinkUi(s.state, s.rtt));
    link.on('rosbridge-error', (m) => addLog({ level: 40, name: 'rosbridge', msg: String(m) }));
    subscribeAll();
    Object.values(C.pub).forEach((p) => link.advertise(p.topic, p.type));
    link.connect(C.url);
  }
  function resetData() {
    store.last = {}; store.cracks.clear(); store.diag.clear(); store.base = store.safety = store.mission = null; store.odoDist = 0; store.lastOdo = null;
    store.hist.vm = new U.Ring(1200); store.hist.ve = new U.Ring(1200);
    plan.trail = []; plan.robot = plan.shown = null; plan.scan = null; plan.cracks = []; plan.mapImg = null; plan.map = null; plan.fitted = false;
    renderCracks(); $('cam').classList.remove('has-img');
  }
  function setLinkUi(state, rtt) {
    const pill = $('linkPill'), shown = state === 'live' && linkKind === 'mock' ? 'mock' : state;
    pill.dataset.s = shown;
    $('linkState').textContent = { live: 'LIVE', mock: 'MOCK · SIMULATED', connecting: 'CONNECTING', offline: 'OFFLINE' }[shown];
    $('linkRtt').textContent = rtt === null || rtt === undefined ? '— ms' : Math.round(rtt) + ' ms';
    $('mockPanel').style.display = linkKind === 'mock' ? '' : 'none';
  }
  const S = C.sub;
  function sub(key, fn) {
    const s = S[key];
    link.subscribe(s.topic, s.type, { throttle: s.throttle, queue: s.queue }, (m) => { store.last[key] = performance.now(); store.rx++; fn(m); });
  }

  // ================================================================== subscriptions -> UI
  function subscribeAll() {
    sub('baseStatus', onBase); sub('safety', onSafety); sub('mission', onMission); sub('cracks', onCracks);
    sub('batMotor', (m) => onBattery('M', m)); sub('batElec', (m) => onBattery('E', m));
    sub('odom', onOdom); sub('pose', onPose); sub('scan', (m) => { plan.scan = m; }); sub('map', (m) => plan.setMap(m));
    sub('cmdSafe', (m) => { $('vCmd').textContent = U.fmt(m.linear.x, 2, 'm/s'); });
    sub('tofFront', (m) => onRange('rTofF', m, 400, C.ranges.tofStopMm));
    sub('tofRear', (m) => onRange('rTofR', m, 400, C.ranges.tofStopMm));
    sub('ultrasonic', (m) => onRange('rUs', m, 2000, C.ranges.usStopMm, C.ranges.usSlowMm));
    sub('imu', onImu); sub('joints', onJoints);
    sub('headAt', (m) => { $('hudAt').textContent = m.data ? '● ON TARGET' : ''; });
    sub('rgb', onRgb); sub('thermal', onThermal);
    sub('hotspot', (m) => { const t = m.data && m.data[0]; $('thermMax').textContent = U.fmt(t, 1, '°C'); });
    sub('rosout', addLog);
    sub('diagnostics', onDiag); sub('headDiag', onDiag);
    sub('navPath', (m) => { plan.path = (m.poses || []).map((p) => [p.pose.position.x, p.pose.position.y]); if (!plan.path.length) { plan.path = null; plan.goal = null; } });
  }

  // ---------------------------------------------------------------- devices (diagnostics + local checks)
  const LVL_TXT = { '-1': 'NO DATA', 0: 'OK', 1: 'WARN', 2: 'ERROR', 3: 'STALE' };
  /** DiagnosticStatus.level is a ROS 'byte': rosbridge may send a number, a one-char string or a base64 string. */
  function diagLevel(l) {
    if (typeof l === 'number') return l;
    if (Array.isArray(l)) return l[0] | 0;
    if (typeof l === 'string' && l.length) {
      if (/^\d$/.test(l)) return +l;
      try { const b = atob(l); if (b.length === 1) return b.charCodeAt(0); } catch (e) { /* not base64 */ }
      return l.charCodeAt(0);
    }
    return 3;
  }
  function onDiag(m) {
    const now = performance.now();
    (m.status || []).forEach((st) => store.diag.set(st.name, { name: st.name, level: diagLevel(st.level), message: st.message, hw: st.hardware_id, values: st.values || [], t: now }));
  }
  function localChecks(kind) {
    const b = store.base, out = [];
    const add = (name, level, message, values) => out.push({ name, level, message, values: values || [], hw: 'Rev F topics', t: performance.now() });
    if (!b) return out;
    const has = (f) => (b.fault_names || []).includes(f) || (b.limit_names || []).includes(f);
    if (kind === 'esp32') add('ESP32 link (/base/status)', b.host_ok ? 0 : 2, b.host_ok ? `${b.state_name}` : 'Pi not heard by the ESP32',
      [{ key: 'state', value: b.state_name }, { key: 'esp_rx_errors', value: String(b.esp_rx_errors) }, { key: 'pi_rx_errors', value: String(b.pi_rx_errors) }]);
    if (kind === 'drive') add('Motor driver and motors', has('STALL_LEFT') || has('STALL_RIGHT') ? 2 : has('BATT_MOTOR') ? 2 : 0,
      has('STALL_LEFT') ? 'left side stall' : has('STALL_RIGHT') ? 'right side stall' : has('BATT_MOTOR') ? 'motor pack cut-off' : (b.contactor ? 'relay K1 closed' : 'relay K1 open'),
      [{ key: 'contactor', value: b.contactor ? 'closed' : 'open' }, { key: 'cap_forward_mps', value: U.fmt(b.cap_forward, 2) }]);
    if (kind === 'tof') add('Cliff sensors (ESP32)', has('TOF_FAIL') ? 2 : has('CLIFF_FRONT') || has('CLIFF_REAR') ? 1 : 0,
      has('TOF_FAIL') ? 'a ToF sensor stopped reporting' : has('CLIFF_FRONT') ? 'cliff in front' : has('CLIFF_REAR') ? 'cliff behind' : 'floor seen');
    if (kind === 'us') add('Ultrasonic (ESP32)', has('ULTRASONIC_FAIL') ? 2 : has('OBSTACLE_STOP') ? 1 : 0,
      has('ULTRASONIC_FAIL') ? 'sensor stopped reporting' : has('OBSTACLE_STOP') ? 'obstacle < 250 mm' : 'ok');
    if (kind === 'packs') {
      const lm = U.batteryLevel(b.vbat_motor, C.battery), le = U.batteryLevel(b.vbat_elec, C.battery), L = { ok: 0, warn: 1, crit: 2, none: 3 };
      add('Battery packs', Math.max(L[lm], L[le]), `P01 ${U.fmt(b.vbat_motor, 2, 'V')} · P02 ${U.fmt(b.vbat_elec, 2, 'V')}`);
    }
    return out;
  }
  function deviceStatuses(d) {
    const now = performance.now(), list = [];
    for (const st of store.diag.values()) {
      if (!d.diag.some((p) => st.name === p || st.name.includes(p))) continue;
      list.push(now - st.t > C.diagStaleS * 1000 ? Object.assign({}, st, { level: 3, message: 'no update for > ' + C.diagStaleS + ' s (' + st.message + ')' }) : st);
    }
    if (d.local) list.push(...localChecks(d.local));
    return list;
  }
  const kv = (st, k) => { const v = (st.values || []).find((x) => x.key === k); return v ? v.value : null; };
  function deviceMetric(d, list) {
    const by = (p) => list.find((s) => s.name.includes(p));
    const hz = (p) => { const s = by(p); const v = s && parseFloat(kv(s, 'frame_rate_node')); return isFinite(v) ? v.toFixed(v < 5 ? 1 : 0) + ' Hz' : ''; };
    switch (d.id) {
      case 'pi': { const p = by('Power and thermal'), c = by('CPU Information'); const t = p && parseFloat(kv(p, 'soc_temp_c')), l = c && parseFloat(kv(c, 'CPU Load Average'));
        return [isFinite(t) ? t.toFixed(0) + '°C' : '', isFinite(l) ? l.toFixed(0) + '% CPU' : ''].filter(Boolean).join(' · '); }
      case 'wifi': { const w = by('Wi-Fi'), r = w && kv(w, 'signal_dbm'); return [r && r !== 'n/a' ? r + ' dBm' : '', link && link.rtt ? Math.round(link.rtt) + ' ms' : ''].filter(Boolean).join(' · '); }
      case 'lidar': return hz('/scan');
      case 'oak': return hz('/oak/rgb/camera_info');
      case 'thermal': return hz('/thermal/image');
      case 'drive': return hz('/odom');
      case 'esp32': return store.base ? store.base.state_name : '';
      case 'packs': return store.base ? U.fmt(store.base.vbat_motor, 1, 'V') + ' / ' + U.fmt(store.base.vbat_elec, 1, 'V') : '';
      case 'tof': return hz('/range/tof_front');
      case 'us': return hz('/range/ultrasonic');
      case 'head': { const s = by('pan_tilt'); return s ? s.message : ''; }
      default: return '';
    }
  }
  const devEls = {};
  (function buildDevices() {
    const nav = $('devices');
    C.devices.forEach((d) => {
      const b = document.createElement('button'); b.className = 'dev'; b.dataset.l = '-1'; b.title = d.part;
      b.innerHTML = `<span class="dot"></span><b>${U.escape(d.label)}</b><span class="m"></span>`;
      b.addEventListener('click', () => showDevice(d)); nav.appendChild(b); devEls[d.id] = b;
    });
  })();
  function renderDevices() {
    C.devices.forEach((d) => {
      const list = deviceStatuses(d), el = devEls[d.id];
      const lvl = list.length ? Math.max(...list.map((s) => (s.level === 3 && d.optional ? -1 : s.level))) : -1;
      if (el.dataset.l !== String(lvl)) el.dataset.l = String(lvl);
      const m = list.length ? deviceMetric(d, list) : (d.optional ? 'not fitted?' : 'no data');
      const mm = el.querySelector('.m'); if (mm.textContent !== m) mm.textContent = m;
      el.title = `${d.part}: ${LVL_TXT[lvl]}` + (list.length ? ' · ' + list.filter((s) => s.level > 0).map((s) => s.message).join('; ') : '');
    });
    if ($('devDlg').open && store.devShown) showDevice(store.devShown, true);
  }
  function showDevice(d, refresh) {
    store.devShown = d;
    const list = deviceStatuses(d);
    $('devDetail').innerHTML = `<h3>${U.escape(d.label)}</h3><p class="part">${U.escape(d.part)}</p>` + (list.length ? list.map((s) => `
      <section class="dstat"><header><b>${U.escape(s.name)}</b><span class="lv${s.level}">${LVL_TXT[s.level] || s.level} · ${U.escape(s.message || '')}</span></header>
      ${s.values && s.values.length ? '<table>' + s.values.map((v) => `<tr><td>${U.escape(v.key)}</td><td>${U.escape(v.value)}</td></tr>`).join('') + '</table>' : ''}
      ${s.hw ? `<small>${U.escape(s.hw)}</small>` : ''}</section>`).join('') : '<p class="muted">No diagnostics received for this device. Check that its driver and the monitors in telemetry.launch.py are running.</p>');
    if (!refresh) $('devDlg').showModal();
  }
  $('devDlg').addEventListener('close', () => { store.devShown = null; });

  // ---------------------------------------------------------------- base / safety
  const ESP_LEVEL = { BOOT: 'warn', DISARMED: '', ARMING: 'warn', ARMED: 'ok', STOPPING: 'warn', ESTOP: 'crit', FAULT: 'crit' };
  function onBase(m) {
    store.base = m;
    const st = m.state_name || '?', chip = $('espState');
    chip.querySelector('b').textContent = st; chip.dataset.l = ESP_LEVEL[st] || '';
    const tile = $('estopTile');
    tile.dataset.s = m.estop_ok ? 'ok' : 'pressed';
    $('estopText').textContent = m.estop_ok ? 'RELEASED' : 'PRESSED';
    setKv('kContactor', m.contactor ? 'CLOSED' : 'OPEN', m.contactor ? '' : 'warn');
    setKv('kHost', m.host_ok ? 'OK' + (m.esp_rx_errors + m.pi_rx_errors ? ` · ${m.esp_rx_errors + m.pi_rx_errors} err` : '') : 'LOST', m.host_ok ? '' : 'crit');
    const chips = [];
    (m.fault_names || []).forEach((f) => chips.push(['crit', f]));
    (m.limit_names || []).forEach((f) => chips.push(['warn', f]));
    if (store.safety) (store.safety.reasons || []).forEach((r) => chips.push(['info', r]));
    const key = JSON.stringify(chips);
    if (key !== store.chipKey) { store.chipKey = key; $('faultChips').innerHTML = chips.map(([k, t]) => `<span class="chip ${k}">${U.escape(t.replace(/_/g, ' '))}</span>`).join(''); }
    const armed = st === 'ARMED';
    $('safetyTag').textContent = (m.faults ? 'FAULT LATCHED' : armed ? 'ARMED' : st);
    $('armBtn').disabled = armed || !m.estop_ok; $('disarmBtn').disabled = !armed && st !== 'ARMING';
    $('rearmBtn').disabled = !m.estop_ok || (!m.faults && st !== 'FAULT');
    store.hist.vm.push(performance.now() / 1000, m.vbat_motor); store.hist.ve.push(performance.now() / 1000, m.vbat_elec);
    renderPack('M', m.vbat_motor); renderPack('E', m.vbat_elec);
    updateDriveEnabled();
  }
  function onSafety(m) {
    store.safety = m;
    const seg = $('modeSeg'); [...seg.children].forEach((b) => b.classList.toggle('on', b.dataset.mode === m.mode));
    const p = U.num(m.nearest_person_m), l = U.num(m.nearest_lidar_front_m);
    setKv('kPerson', p === null ? 'none' : p.toFixed(1) + ' m' + (m.person_hold ? ' · HOLD' : ''), p !== null && p < C.safety.stopRadius ? 'crit' : p !== null && p < C.safety.slowRadius ? 'warn' : '');
    setKv('kLidar', l === null ? 'clear' : l.toFixed(2) + ' m', l !== null && l < 0.5 ? 'warn' : '');
    capBar('capF', m.cap_forward, 0.5); capBar('capR', m.cap_reverse, 0.3);
    setArc('gCap', 1 - U.clamp((U.num(m.cap_forward) ?? 0.5) / 0.5, 0, 1));   // red arc = speeds above the active cap
    updateDriveEnabled();
  }
  function capBar(id, v, max) {
    const f = U.clamp((U.num(v) ?? 0) / max, 0, 1), el = $(id);
    el.style.width = (f * 100) + '%'; el.className = f === 0 ? 'crit' : f < 0.99 ? 'warn' : '';
    $(id + 'v').textContent = U.fmt(v, 2, 'm/s');
  }
  function setKv(id, text, cls) { const el = $(id); el.textContent = text; el.className = cls || ''; }

  // ---------------------------------------------------------------- power
  const packEl = { M: $('packM'), E: $('packE') }, packT = {}, packI = { M: null, E: null };
  ['M', 'E'].forEach((k) => { packT[k] = new U.Tween(packEl[k].querySelector('.v'), 2); });
  (function placeTicks() {
    const b = C.battery, pct = (v) => U.socPct(v, b);
    document.querySelectorAll('.soc .cut').forEach((t) => { t.style.left = pct(b.cutoffV) + '%'; t.title = 'Cut-off ' + b.cutoffV + ' V'; });
    document.querySelectorAll('.soc .end').forEach((t) => { t.style.left = b.missionEndPct + '%'; t.title = 'End mission ' + b.missionEndPct + ' %'; });
    $('batChem').textContent = b.chemistry;
  })();
  function onBattery(k, m) { packI[k] = U.num(m.current) === null ? null : Math.abs(m.current); }
  function renderPack(k, v) {
    const el = packEl[k], pct = U.socPct(v, C.battery);
    packT[k].set(v);
    el.dataset.l = U.batteryLevel(v, C.battery);
    el.querySelector('.soc-fill').style.width = (pct ?? 0) + '%';
    el.querySelector('.pct').textContent = pct === null ? '— %' : Math.round(pct) + ' % (est.)';
    el.querySelector('.amp').textContent = packI[k] === null ? 'no current sensor' : packI[k].toFixed(2) + ' A';
  }

  // ---------------------------------------------------------------- motion
  const vT = new U.Tween($('vNow'), 2), wT = new U.Tween($('wNow'), 2, ' rad/s');
  const ARC = Math.PI * 50;
  ['gVal', 'gCap'].forEach((id) => { const p = $(id); p.style.strokeDasharray = ARC; p.style.strokeDashoffset = ARC; });
  function setArc(id, f) { $(id).style.strokeDashoffset = ARC * (1 - U.clamp(f, 0, 1)); }
  function onOdom(m) {
    const v = m.twist.twist.linear.x, w = m.twist.twist.angular.z, p = m.pose.pose.position;
    vT.set(v); wT.set(w); setArc('gVal', Math.abs(v) / 0.5);
    if (store.lastOdo) store.odoDist += Math.hypot(p.x - store.lastOdo.x, p.y - store.lastOdo.y);
    store.lastOdo = { x: p.x, y: p.y };
    $('odoDist').textContent = store.odoDist.toFixed(1) + ' m';
    if (!store.last.pose || performance.now() - store.last.pose > 2000) {   // no map pose: plot odometry
      plan.setRobot(p.x, p.y, U.yawFromQuat(m.pose.pose.orientation));
      $('poseTag').textContent = `odom x ${p.x.toFixed(2)} y ${p.y.toFixed(2)}`;
    }
  }
  function onPose(m) {
    const p = m.pose.pose.position, th = U.yawFromQuat(m.pose.pose.orientation);
    plan.setRobot(p.x, p.y, th); store.robotPose = { x: p.x, y: p.y, th };
    $('poseTag').textContent = `map x ${p.x.toFixed(2)} y ${p.y.toFixed(2)} θ ${U.deg(th).toFixed(0)}°`;
  }
  function onRange(id, m, fullMm, stopMm, slowMm) {
    const mm = U.num(m.range) === null ? null : m.range * 1000, el = $(id);
    el.style.width = (mm === null ? 100 : U.clamp(mm / fullMm, 0, 1) * 100) + '%';
    const lim = $(id + 'lim'); lim.style.left = (stopMm / fullMm * 100) + '%';
    let cls = '';
    if (id === 'rUs') cls = mm !== null && mm < stopMm ? 'crit' : mm !== null && mm < slowMm ? 'warn' : '';
    else cls = mm === null || mm > stopMm ? 'crit' : '';               // ToF: beyond threshold = cliff
    el.className = cls;
    $(id + 'v').textContent = mm === null ? 'no echo' : Math.round(mm) + ' mm';
  }
  function onImu(m) {
    const a = m.linear_acceleration; if (!a) return;
    const pitch = U.deg(Math.atan2(-a.x, Math.hypot(a.y, a.z))), roll = U.deg(Math.atan2(a.y, a.z));
    $('tiltNow').textContent = `${pitch.toFixed(1)}° / ${roll.toFixed(1)}°`;
  }

  // ---------------------------------------------------------------- head
  function onJoints(m) {
    const i = m.name.indexOf(C.head.jointPan), j = m.name.indexOf(C.head.jointTilt);
    if (i >= 0) store.joints.pan = m.position[i];
    if (j >= 0) store.joints.tilt = m.position[j];
    const pd = store.joints.pan === null ? null : U.deg(store.joints.pan), td = store.joints.tilt === null ? null : U.deg(store.joints.tilt);
    $('hudPan').textContent = 'PAN ' + U.fmt(pd, 0, '°'); $('hudTilt').textContent = 'TILT ' + U.fmt(td, 0, '°');
    $('headOut').textContent = `pan ${U.fmt(pd, 0, '°')} · tilt ${U.fmt(td, 0, '°')}`;
    if (pd !== null) $('panNeedle').style.transform = `rotate(${-pd}deg)`;
    plan.pan = store.joints.pan || 0;
  }

  // ---------------------------------------------------------------- camera / thermal
  let fpsN = 0, fpsT = performance.now(), decoding = false;
  function onRgb(m) {
    fpsN++;
    if (decoding || !m.data) return;                     // drop frames while the previous one decodes (no backlog)
    decoding = true;
    const img = $('camImg'), mime = /png/i.test(m.format || '') ? 'image/png' : 'image/jpeg';
    img.onload = img.onerror = () => { decoding = false; $('cam').classList.add('has-img'); };
    img.src = `data:${mime};base64,${m.data}`;
  }
  function onThermal(m) {
    if (!m.data) return;
    const mime = /png/i.test(m.format || '') ? 'image/png' : 'image/jpeg';
    $('thermImg').src = `data:${mime};base64,${m.data}`;
  }
  setInterval(() => {
    const now = performance.now(), dt = (now - fpsT) / 1000;
    $('camFps').textContent = (fpsN / dt).toFixed(1) + ' fps';
    const bytes = link ? link.rxBytes : 0, kBs = Math.max(0, bytes - (store.rxBytes0 || 0)) / 1024 / dt; store.rxBytes0 = bytes;
    $('linkRate').textContent = `${Math.round(store.rx / dt)} msg/s · ${kBs >= 1000 ? (kBs / 1024).toFixed(1) + ' MB/s' : Math.round(kBs) + ' kB/s'}`;
    fpsN = 0; store.rx = 0; fpsT = now;
  }, 1000);
  $('pip').addEventListener('click', () => $('cam').classList.toggle('swapped'));

  // ---------------------------------------------------------------- mission
  const PIPE = ['NAVIGATE', 'SETTLE', 'POINT_HEAD', 'CAPTURE', 'ANALYZE', 'TAG'];
  function onMission(m) {
    const prev = store.mission; store.mission = m;
    if (!prev || prev.state !== m.state) { store.missionLog.push({ t: new Date().toISOString(), state: m.state, wp: m.waypoint, msg: m.message }); if (store.missionLog.length > 2000) store.missionLog.shift(); }
    $('missionId').textContent = m.mission_id || '—';
    const ms = document.querySelector('.mstate'); ms.dataset.s = m.state;
    $('mState').textContent = m.state.replace('_', ' '); $('mMsg').textContent = m.message || '';
    const idx = PIPE.indexOf(m.state);
    document.querySelectorAll('#pipeline li').forEach((li, i) => { li.classList.toggle('on', i === idx); li.classList.toggle('done', idx > i); });
    const wf = m.waypoints_total ? m.waypoint / m.waypoints_total : 0, pf = m.poses_total ? m.pose_index / m.poses_total : 0;
    $('wpBar').style.width = (wf * 100) + '%'; $('wpTxt').textContent = `${m.waypoint} / ${m.waypoints_total}`;
    $('poseBar').style.width = (pf * 100) + '%'; $('poseTxt').textContent = `${m.pose_index} / ${m.poses_total}`;
    $('hudMission').textContent = m.state + (m.waypoints_total ? ` · WP ${m.waypoint}/${m.waypoints_total}` : '');
    const running = !['IDLE', 'DONE', 'ABORTED', 'PAUSED'].includes(m.state);
    $('mStart').disabled = running || m.state === 'PAUSED'; $('mPause').disabled = !running; $('mResume').disabled = m.state !== 'PAUSED';
    $('mAbort').disabled = !running && m.state !== 'PAUSED';
  }

  // ---------------------------------------------------------------- cracks
  function onCracks(m) {
    if (!m.cracks || !m.cracks.length) { if (m.cracks && linkKind === 'mock' && store.cracks.size && store.mission && store.mission.cracks_found === 0) { store.cracks.clear(); renderCracks(); } return; }
    let fresh = null;
    m.cracks.forEach((c) => {
      const key = (c.mission_id || '') + '#' + c.id;
      if (!store.cracks.has(key)) { fresh = c; c._key = key; c._t = new Date().toISOString(); }
      c.severity = c.severity || U.severity(c.max_width_mm, C.severity);
      store.cracks.set(key, Object.assign(store.cracks.get(key) || {}, c));
    });
    renderCracks();
    if (fresh) flashCrack(fresh);
  }
  function renderCracks() {
    const list = [...store.cracks.values()].sort((a, b) => (b._t || '').localeCompare(a._t || '') || b.id - a.id);
    plan.cracks = list;
    $('cCount').textContent = list.length;
    const wmax = list.reduce((a, c) => Math.max(a, U.num(c.max_width_mm) ?? 0), 0), ltot = list.reduce((a, c) => a + (U.num(c.length_mm) ?? 0), 0);
    $('cMax').textContent = list.length ? wmax.toFixed(2) + ' mm' : '—';
    $('cLen').textContent = list.length ? (ltot >= 1000 ? (ltot / 1000).toFixed(2) + ' m' : ltot.toFixed(0) + ' mm') : '—';
    const counts = Object.fromEntries(SEV_ORDER.map((s) => [s, 0])); list.forEach((c) => { if (counts[c.severity] !== undefined) counts[c.severity]++; });
    document.querySelectorAll('#sevBars > div').forEach((d) => { const n = counts[d.dataset.sev]; d.querySelector('b').textContent = n; d.querySelector('i').style.width = (list.length ? n / list.length * 100 : 0) + '%'; });
    const ul = $('crackList');
    if (!list.length) { ul.innerHTML = '<li class="empty">No cracks yet. Measurements appear here as the mission tags them.</li>'; return; }
    const have = new Set([...ul.children].map((li) => li.dataset.key));
    if (have.size === list.length && list.every((c) => have.has(c._key))) return;     // unchanged: keep DOM (no re-animation)
    ul.innerHTML = list.map((c) => `
      <li data-key="${U.escape(c._key)}">
        <span class="cid mono">#${c.id}</span>
        <span><span class="cw mono">${U.fmt(c.max_width_mm, 2)}<small>mm</small></span><br>
          <span class="cmeta mono">L ${U.fmt(c.length_mm, 0, 'mm')} · ${Math.round((c.confidence || 0) * 100)} % · WP ${c.waypoint}</span></span>
        <span class="sev sev-${c.severity}">${c.severity}</span>
      </li>`).join('');
  }
  $('crackList').addEventListener('click', (e) => { const li = e.target.closest('li[data-key]'); if (li) showCrack(store.cracks.get(li.dataset.key)); });
  let flashT;
  function flashCrack(c) {
    const el = $('crackFlash');
    el.textContent = `CRACK #${c.id} · ${U.fmt(c.max_width_mm, 2, 'mm')} · ${c.severity.toUpperCase()}`;
    el.classList.add('show'); clearTimeout(flashT); flashT = setTimeout(() => el.classList.remove('show'), 3500);
  }
  function showCrack(c) {
    if (!c) return;
    const url = link && link.mediaUrl ? link.mediaUrl(c.image_path) : '';
    const row = (k, v) => `<dt>${k}</dt><dd class="mono">${v}</dd>`;
    $('crackDetail').innerHTML = `
      <div>${url ? `<img src="${U.escape(url)}" alt="crack image">` : '<div class="muted">No image link (needs the rsis_telemetry media server).</div>'}
        <p class="muted mono" style="margin-top:6px;font-size:11px;word-break:break-all">${U.escape(c.image_path || '')}</p></div>
      <div><h3>Crack #${c.id} <span class="sev sev-${c.severity}">${c.severity}</span></h3><dl>
        ${row('Max width', U.fmt(c.max_width_mm, 2, 'mm'))}${row('Mean width', U.fmt(c.mean_width_mm, 2, 'mm'))}
        ${row('Length', U.fmt(c.length_mm, 0, 'mm'))}${row('Stand-off', U.fmt(c.standoff_mm, 0, 'mm'))}
        ${row('Surface angle', U.fmt(c.surface_angle_deg, 1, '°'))}${row('Confidence', U.fmt((c.confidence || 0) * 100, 0, '%'))}
        ${row('Thermal max', U.fmt(c.thermal_max_c, 1, '°C'))}${row('Map position', c.position ? `${c.position.x.toFixed(2)}, ${c.position.y.toFixed(2)}, ${c.position.z.toFixed(2)} m` : '—')}
        ${row('Mission / WP', `${U.escape(c.mission_id || '—')} / ${c.waypoint}`)}
      </dl><p class="muted" style="margin-top:10px;font-size:11px">Width class limits (inspection.yaml): hairline ≤ ${C.severity.hairline}, fine ≤ ${C.severity.fine}, medium ≤ ${C.severity.medium} mm.</p></div>`;
    $('crackDlg').showModal();
  }

  // ---------------------------------------------------------------- log
  const LV = { 10: 'DBG', 20: 'INFO', 30: 'WARN', 40: 'ERR', 50: 'FATAL' };
  let logMin = 20;
  function addLog(m) {
    const t = m.stamp ? new Date((m.stamp.sec + m.stamp.nanosec * 1e-9) * 1000) : new Date();
    const e = { t, level: m.level, name: m.name, msg: m.msg }; store.logs.push(e); if (store.logs.length > 1000) store.logs.shift();
    if (m.level >= 40) RSIS.toast(`${m.name}: ${m.msg}`, 'err');
    if (m.level >= logMin) appendLog(e);
  }
  function appendLog(e) {
    const ol = $('log'), li = document.createElement('li'), stick = ol.scrollTop + ol.clientHeight >= ol.scrollHeight - 8;
    li.className = 'l' + e.level;
    li.innerHTML = `<span class="t">${e.t.toTimeString().slice(0, 8)}</span><span class="lv">${LV[e.level] || e.level}</span><span><span class="n">${U.escape(e.name)}</span> ${U.escape(e.msg)}</span>`;
    ol.appendChild(li); while (ol.children.length > 300) ol.firstChild.remove();
    if (stick) ol.scrollTop = ol.scrollHeight;
  }
  $('logLevel').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    logMin = +b.dataset.l; [...$('logLevel').children].forEach((x) => x.classList.toggle('on', x === b));
    $('log').innerHTML = ''; store.logs.filter((l) => l.level >= logMin).slice(-300).forEach(appendLog);
  });

  // ================================================================== commands
  function call(key, args, label) {
    const s = C.srv[key];
    if (!link || !link.isOpen()) { RSIS.toast('Not connected', 'err'); return Promise.resolve(null); }
    return link.callService(s.name, s.type, args || {}, 6000).then((r) => {
      const ok = r.success !== false;
      RSIS.toast(`${label || s.name}: ${r.message || (ok ? 'ok' : 'failed')}`, ok ? '' : 'err');
      return r;
    }).catch((e) => { RSIS.toast(`${label || s.name}: ${e.message}`, 'err'); return null; });
  }
  function busy(btn, p) { btn.classList.add('busy'); Promise.resolve(p).finally(() => btn.classList.remove('busy')); }
  /** Two-step button: first click arms a 3 s confirm window (no browser dialogs). */
  function confirmClick(btn, fn) {
    btn.addEventListener('click', () => {
      if (btn.dataset.confirm) { delete btn.dataset.confirm; btn.textContent = btn.dataset.label; fn(); return; }
      btn.dataset.label = btn.textContent; btn.dataset.confirm = '1'; btn.textContent = 'Confirm?';
      setTimeout(() => { if (btn.dataset.confirm) { delete btn.dataset.confirm; btn.textContent = btn.dataset.label; } }, 3000);
    });
  }

  $('modeSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) busy(b, call('setMode', { mode: b.dataset.mode }, 'Mode ' + b.dataset.mode)); });
  $('armBtn').addEventListener('click', (e) => busy(e.target, call('arm', { data: true }, 'Arm')));
  $('rearmBtn').addEventListener('click', (e) => busy(e.target, call('rearm', {}, 'Re-arm')));
  confirmClick($('disarmBtn'), () => call('arm', { data: false }, 'Disarm'));
  $('mStart').addEventListener('click', (e) => busy(e.target, call('missionStart', { mission_file: $('missionFile').value.trim() }, 'Mission start')));
  $('mPause').addEventListener('click', (e) => busy(e.target, call('missionPause', {}, 'Mission pause')));
  $('mResume').addEventListener('click', (e) => busy(e.target, call('missionResume', {}, 'Mission resume')));
  confirmClick($('mAbort'), () => call('missionAbort', {}, 'Mission abort'));
  $('captureBtn').addEventListener('click', (e) => busy(e.target, call('capture', { exposure_us: 0, iso: 0, autofocus: true, save_dir: '' }, 'Capture')));
  $('snapBtn').addEventListener('click', () => { const src = $('camImg').src; if (!src) return; const a = document.createElement('a'); a.href = src; a.download = 'rsis_frame_' + Date.now() + '.jpg'; a.click(); });

  /** Software STOP: zero command, supervisor PAUSED (caps 0 -> ESP32 brakes at 2 m/s^2), mission paused.
   *  It does not open the contactor (coasting is longer than braking). It is NOT an emergency stop. */
  function softStop() {
    stopDrive();
    if (!link || !link.isOpen()) { RSIS.toast('Not connected: use the robot E-stop', 'err'); return; }
    call('setMode', { mode: 'PAUSED' }, 'STOP → mode PAUSED');
    if (store.mission && !['IDLE', 'DONE', 'ABORTED', 'PAUSED'].includes(store.mission.state)) call('missionPause', {}, 'STOP → mission pause');
    sendHead({ mode: 0, pan: store.joints.pan ?? 0, tilt: store.joints.tilt ?? U.rad(C.head.tiltParkDeg) });
  }
  $('stopBtn').addEventListener('click', softStop); $('stopBtnM').addEventListener('click', softStop);

  // ---------------------------------------------------------------- drive (dead-man: publishes only while held)
  const drive = { x: 0, y: 0, src: null, zeros: 0, keys: new Set(), kx: 0, ky: 0 };
  const driveAllowed = () => !!(store.safety && store.safety.mode === 'MANUAL' && store.base && store.base.state_name === 'ARMED');
  function updateDriveEnabled() { $('drivePad').classList.toggle('disabled', !driveAllowed()); }
  const pad = new RSIS.Pad($('drivePad'), $('driveKnob'), {
    enabled: () => !!link,
    onMove: (x, y) => { drive.x = x; drive.y = y; drive.src = 'pad'; },
    onRelease: () => stopDrive(),
  });
  function stopDrive() { drive.x = drive.y = 0; drive.src = null; drive.zeros = 3; drive.keys.clear(); drive.kx = drive.ky = 0; }
  function sendTwist(v, w) {
    if (!link) return;
    if (link.congested()) return;                    // never queue drive commands behind a stalled socket
    link.publish(C.pub.teleop.topic, { linear: { x: v, y: 0, z: 0 }, angular: { x: 0, y: 0, z: w } });
  }
  setInterval(() => {
    const dt = 1 / C.teleop.rateHz, k = drive.keys;
    if (k.size) {   // keyboard: ramp toward the held direction
      const tx = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0), ty = (k.has('w') ? 1 : 0) - (k.has('s') ? 1 : 0), r = C.teleop.keyAccel * dt;
      drive.kx += U.clamp(tx - drive.kx, -r, r); drive.ky += U.clamp(ty - drive.ky, -r, r);
      drive.x = drive.kx; drive.y = drive.ky; drive.src = 'keys'; pad.show(drive.x, drive.y);
    }
    if (drive.src) {
      const scale = drive.shift ? 1 : +$('driveScale').value, t = U.stickToTwist(drive.x, drive.y, scale, C.teleop);
      $('driveOut').textContent = `${t.v.toFixed(2)} m/s · ${t.w.toFixed(2)} rad/s`;
      sendTwist(t.v, t.w);
    } else if (drive.zeros > 0) { drive.zeros--; sendTwist(0, 0); $('driveOut').textContent = '0.00 m/s · 0.00 rad/s'; pad.show(0, 0); }
  }, 1000 / C.teleop.rateHz);
  $('driveScale').addEventListener('input', (e) => { $('driveScaleV').textContent = Math.round(e.target.value * 100) + ' %'; });

  // ---------------------------------------------------------------- head
  const head = { active: false, rate: 0, pan: 0, tilt: U.rad(C.head.tiltParkDeg), tiltRate: 0, keys: new Set(), leds: 0 };
  function sendHead(msg) { if (link) link.publish(C.pub.head.topic, Object.assign({ mode: 0, pan: 0, tilt: 0, max_pan_speed: 0 }, msg)); }
  /** The pad / arrows move POSITION targets at a rate (works with the RoboPAN hobby servos, which have no speed mode). */
  function headFromJoints() { head.pan = store.joints.pan ?? head.pan; head.tilt = store.joints.tilt ?? head.tilt; }
  new RSIS.Pad($('headPad'), $('headKnob'), {
    enabled: () => !!link,
    onMove: (x, y) => { if (!head.active) headFromJoints(); head.active = true; head.rate = -x * C.head.panRateMax; head.tiltRate = y * 1.0; },
    onRelease: () => { head.active = false; head.rate = head.tiltRate = 0; },
  });
  setInterval(() => {
    const k = head.keys;
    if (k.size) {
      if (!head.active) headFromJoints();
      head.active = true; head.rate = ((k.has('arrowleft') ? 1 : 0) - (k.has('arrowright') ? 1 : 0)) * C.head.panRateMax * 0.6;
      head.tiltRate = ((k.has('arrowup') ? 1 : 0) - (k.has('arrowdown') ? 1 : 0)) * 0.8;
    }
    if (!head.active) return;
    head.pan = U.clamp(head.pan + head.rate * 0.1, U.rad(C.head.panMinDeg), U.rad(C.head.panMaxDeg));
    head.tilt = U.clamp(head.tilt + head.tiltRate * 0.1, U.rad(C.head.tiltMinDeg), U.rad(C.head.tiltMaxDeg));
    sendHead({ mode: 0, pan: head.pan, tilt: head.tilt });
  }, 100);
  const headGo = (panDeg, tiltDeg) => { head.pan = U.rad(panDeg); head.tilt = U.rad(tiltDeg); sendHead({ mode: 0, pan: head.pan, tilt: head.tilt }); };
  $('headCentre').addEventListener('click', () => headGo(0, C.head.tiltMinDeg));
  $('headWall').addEventListener('click', () => headGo(-90, C.head.tiltWallDeg));
  $('headWallL').addEventListener('click', () => headGo(90, C.head.tiltWallDeg));
  $('headPark').addEventListener('click', () => { call('headPark', {}, 'Head park').then((r) => { if (!r) sendHead({ mode: 2 }); }); });
  function toggleLeds() { head.leds = head.leds ? 0 : 3; if (link) link.publish(C.pub.leds.topic, { data: head.leds }); $('ledBtn').setAttribute('aria-pressed', head.leds ? 'true' : 'false'); }
  $('ledBtn').addEventListener('click', toggleLeds);

  // ---------------------------------------------------------------- keyboard
  const typing = (e) => /input|textarea|select/i.test(e.target.tagName);
  window.addEventListener('keydown', (e) => {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase(); drive.shift = e.shiftKey;
    if ('wasd'.includes(k) && k.length === 1) { drive.keys.add(k); e.preventDefault(); }
    else if (k.startsWith('arrow')) { head.keys.add(k); e.preventDefault(); }
    else if (k === ' ') { e.preventDefault(); softStop(); }
    else if (e.repeat) return;
    else if (k === 'p') $('headPark').click();
    else if (k === 'l') toggleLeds();
    else if (k === 'c') $('captureBtn').click();
    else if (k === 'm') openConnect();
    else if (k === '?') $('helpDlg').showModal();
    else if (k === 'r') openCtl();
    else if (k === 'escape' && plan.tool !== 'pan') setTool('pan');
  });
  window.addEventListener('keyup', (e) => {
    const k = e.key.toLowerCase(); drive.shift = e.shiftKey;
    if (drive.keys.delete(k) && !drive.keys.size) stopDrive();
    if (head.keys.delete(k) && !head.keys.size) { head.active = false; }
  });
  window.addEventListener('blur', () => { if (drive.keys.size) stopDrive(); head.keys.clear(); });

  // ================================================================== plan view
  const plan = new RSIS.PlanView($('mapCv'), C);
  plan.onFollow = (f) => $('mapFollow').setAttribute('aria-pressed', f ? 'true' : 'false');
  $('mapFollow').addEventListener('click', () => plan.setFollow(!plan.follow));
  $('mapFit').addEventListener('click', () => plan.fit());
  $('mapClear').addEventListener('click', () => { plan.trail = []; });
  $('mapLegend').innerHTML = '<span class="crit">■</span> LiDAR · ○ person stop 1.5 m / slow 3.0 m · ▲ cracks';

  // ================================================================== stale data, power sparklines, clock
  setInterval(() => {
    const now = performance.now();
    document.querySelectorAll('.card[data-src]').forEach((card) => {
      const key = card.dataset.src; if (!key || !S[key] || !S[key].staleS) return;
      const t = store.last[key], stale = !!link && link.state === 'live' && (!t || now - t > S[key].staleS * 1000 + 300);
      card.classList.toggle('stale', stale);
    });
    if (store.base && store.last.baseStatus && now - store.last.baseStatus > 1500) $('espState').dataset.l = 'warn';
    const b = C.battery, lines = [[b.cutoffV, '--crit'], [b.warnV, '--warn']];
    RSIS.spark(packEl.M.querySelector('.spark'), store.hist.vm.values(), { span: 300, min: 6.2, max: 8.5, lines });
    RSIS.spark(packEl.E.querySelector('.spark'), store.hist.ve.values(), { span: 300, min: 6.2, max: 8.5, lines });
    $('clock').textContent = new Date().toTimeString().slice(0, 8);
  }, 250);
  setInterval(renderDevices, 1000);

  // ================================================================== export
  function crackCsv() {
    const rows = [['id', 'mission_id', 'waypoint', 'x_m', 'y_m', 'z_m', 'max_width_mm', 'mean_width_mm', 'length_mm', 'severity', 'confidence', 'standoff_mm', 'surface_angle_deg', 'thermal_max_c', 'image_path', 'received_utc', 'source']];
    [...store.cracks.values()].sort((a, b) => a.id - b.id).forEach((c) => rows.push([c.id, c.mission_id, c.waypoint, c.position && c.position.x.toFixed(3), c.position && c.position.y.toFixed(3), c.position && c.position.z.toFixed(3),
      U.num(c.max_width_mm)?.toFixed(3), U.num(c.mean_width_mm)?.toFixed(3), U.num(c.length_mm)?.toFixed(1), c.severity, U.num(c.confidence)?.toFixed(3), U.num(c.standoff_mm)?.toFixed(0),
      U.num(c.surface_angle_deg)?.toFixed(1), U.num(c.thermal_max_c)?.toFixed(1), c.image_path, c._t, linkKind === 'mock' ? 'SIMULATED' : 'robot']));
    return U.csv(rows);
  }
  $('exportCsv').addEventListener('click', () => U.download(`rsis_cracks_${stampName()}.csv`, crackCsv(), 'text/csv'));
  function sessionJson() {
    const t0 = performance.now() / 1000, abs = Date.now() / 1000;
    const hist = (r) => r.values().map(([t, v]) => [+(abs - (t0 - t)).toFixed(2), U.num(v) === null ? null : +v.toFixed(3)]);
    return JSON.stringify({
      app: 'RSIS-AICD Telemetry', source: linkKind === 'mock' ? 'SIMULATED (mock robot)' : C.url, exported_utc: new Date().toISOString(),
      cracks: [...store.cracks.values()], mission_states: store.missionLog, battery_v: { motor: hist(store.hist.vm), electronics: hist(store.hist.ve) },
      diagnostics: [...store.diag.values()].map((d) => ({ name: d.name, level: d.level, message: d.message, values: d.values })),
      last_base_status: store.base, last_safety_state: store.safety, log: store.logs.map((l) => Object.assign({}, l, { t: l.t.toISOString() })),
    }, null, 1);
  }
  const LVL = { 10: 'DEBUG', 20: 'INFO', 30: 'WARN', 40: 'ERROR', 50: 'FATAL' };
  /** One zip with everything this browser saw: crack table, full session data, readable log. */
  $('exportJson').addEventListener('click', () => {
    const log = store.logs.map((l) => `${l.t.toISOString()} ${LVL[l.level] || l.level} [${l.name}] ${l.msg}`).join('\n');
    U.downloadBlob(`rsis_session_${stampName()}.zip`, U.zip([
      { name: 'cracks.csv', data: crackCsv() }, { name: 'session.json', data: sessionJson() }, { name: 'log.txt', data: log + '\n' },
      { name: 'README.txt', data: `RSIS-AICD operator session, exported ${new Date().toISOString()} from ${linkKind === 'mock' ? 'the MOCK robot (SIMULATED)' : C.url}.\n` +
        'cracks.csv = cracks seen in this session; session.json = battery history, mission states, diagnostics, log; log.txt = /rosout as text.\n' +
        'Full mission folders (photos, reports) are on the robot: Robot > Results > Download.\n' },
    ]));
  });
  const stampName = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_');

  // ================================================================== dialogs, theme
  function openConnect() { $('urlInp').value = C.url; $('mediaInp').value = C.mediaBase; setLinkUi(link ? link.state : 'offline', link ? link.rtt : null); $('connectDlg').showModal(); }
  $('linkPill').addEventListener('click', openConnect); $('setBtn').addEventListener('click', openConnect);
  $('helpBtn').addEventListener('click', () => $('helpDlg').showModal());
  // dialogs: every [data-close] button closes its own dialog directly (no form submission, so an out-of-range
  // field elsewhere in the form can never block it), and Enter in a field presses that field's own button
  // instead of submitting the form (which would close the dialog).
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-close]'); if (!b) return;
    const d = b.closest('dialog'); if (d && d.open) { e.preventDefault(); d.close(); }
  });
  const enterFor = { pinInp: 'pinSave', mapName: 'mapSave', planName: 'planSave' };   // never a button that moves the robot
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.id || !(e.target.id in enterFor)) return;
    e.preventDefault(); const b = $(enterFor[e.target.id]); if (b && !b.disabled) b.click();
  });
  ['ctlForm'].forEach((id) => $(id).addEventListener('submit', (e) => { if (!e.submitter || !e.submitter.hasAttribute('data-close')) e.preventDefault(); }));
  $('connectForm').addEventListener('submit', (e) => {
    const v = e.submitter && e.submitter.value; if (!v) return;
    C.url = $('urlInp').value.trim() || C.url; C.mediaBase = $('mediaInp').value.trim().replace(/\/$/, '') || C.mediaBase;
    useLink(v);
  });
  document.querySelectorAll('[data-inj]').forEach((b) => b.addEventListener('click', () => { if (link && link.inject) link.inject(b.dataset.inj); }));
  $('themeBtn').addEventListener('click', () => {
    const r = document.documentElement; r.dataset.theme = r.dataset.theme === 'dark' ? 'light' : 'dark';
    document.querySelector('meta[name=theme-color]').content = r.dataset.theme === 'dark' ? '#0B0B0C' : '#EEEDE8';
    plan.refreshTheme(); save();
  });


  // ================================================================== robot control (maps, missions, results, system)
  const ops = new RSIS.OpsClient(C, () => link);
  const opsErr = (what) => (e) => {
    const pin = e.status === 401 ? ' (enter the operator PIN in Robot ▸ System)' : '';
    RSIS.toast(`${what}: ${e.message}${pin}`, 'err'); return null;
  };
  const ctl = { tab: 'start', segs: [], status: null, poseSet: false, mapSaved: false };
  const fmtT = (s) => new Date(s * 1000).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
  function openCtl(tab) { if (tab) showTab(tab); $('ctlDlg').open || $('ctlDlg').showModal(); refreshTab(); }
  function showTab(t) {
    ctl.tab = t;
    [...$('ctlTabs').children].forEach((b) => b.classList.toggle('on', b.dataset.t === t));
    document.querySelectorAll('.ctl-tab').forEach((s) => { s.hidden = s.dataset.t !== t; });
  }
  $('ctlTabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { showTab(b.dataset.t); refreshTab(); } });
  $('robotBtn').addEventListener('click', () => openCtl());
  function refreshTab() {
    if (ctl.tab === 'start') refreshStatus().then(renderGuide);
    if (ctl.tab === 'map') { refreshStatus(); refreshMaps(); }
    if (ctl.tab === 'missions') { renderSegs(); refreshPlans(); }
    if (ctl.tab === 'results') refreshRuns();
    if (ctl.tab === 'system') { refreshStatus(); $('pinState').textContent = ops.token ? 'PIN stored on this device' : 'no PIN'; }
  }
  const li = (html) => { const e = document.createElement('li'); e.innerHTML = html; return e; };
  const fill = (ul, items, empty) => { ul.innerHTML = ''; if (!items.length) ul.appendChild(li(empty)).className = 'empty'; else items.forEach((i) => ul.appendChild(i)); };

  // ---- status / SLAM
  function refreshStatus() {
    return ops.get('status').then((s) => {
      ctl.status = s;
      const env = s.env || {}, map = (env.SLAM_MAP || '').split('/').pop();
      $('slamNow').textContent = env.SLAM_MODE === 'localization' ? `Localization on “${map}”` : 'Mapping (building a new map)';
      $('svcState').textContent = `${s.robot_service} · disk free ${s.disk_free_gb} GB`;
      $('interlockNote').textContent = s.interlock ? `Locked now: ${s.interlock}.` : 'Restart, stop, reboot and power off are refused while the base is armed or moving.';
      $('interlockNote').classList.toggle('crit', !!s.interlock);
      return s;
    }).catch(opsErr('Robot status'));
  }
  $('slamRefresh').addEventListener('click', refreshStatus); $('svcRefresh').addEventListener('click', refreshStatus);
  function refreshMaps() {
    return ops.get('maps').then((maps) => {
      const cur = ((ctl.status && ctl.status.env && ctl.status.env.SLAM_MAP) || '').split('/').pop();
      fill($('mapList'), maps.map((m) => {
        const e = li(`<div class="grow"><b>${U.escape(m.name)}</b><small>${fmtT(m.modified)} · ${(m.size / 1e6).toFixed(1)} MB${m.has_image ? '' : ' · no image'}</small></div>` +
          (m.name === cur ? '<span class="tag">IN USE</span>' : '<button type="button" class="btn sm ghost">Use this map</button>'));
        if (m.name === cur) e.classList.add('cur');
        const b = e.querySelector('button');
        if (b) confirmClick(b, () => setSlam('localization', m.name));
        return e;
      }), 'No saved maps yet. Drive around in mapping mode, then save the map above.');
    }).catch(opsErr('Maps'));
  }
  function setSlam(mode, map) {
    return ops.post('slam', { mode, map }).then(() => {
      RSIS.toast(mode === 'mapping' ? 'Restarting in mapping mode (about 20 s)' : `Restarting on map ${map} (about 20 s). Then set the robot position with ⌖.`);
      plan.mapImg = null; plan.map = null; plan.fitted = false; plan.trail = [];
      setTimeout(() => { refreshStatus(); refreshMaps(); }, 1500);
    }).catch(opsErr('Switch SLAM'));
  }
  confirmClick($('slamMapping'), () => setSlam('mapping', ''));
  $('mapSave').addEventListener('click', (e) => {
    const n = $('mapName').value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(n)) { RSIS.toast('Map name: letters, digits, _ and - only', 'err'); return; }
    const path = C.mapsDir + '/' + n;
    // slam_toolbox: serialize_map -> .posegraph/.data (needed to localize later), save_map -> .pgm/.yaml (image for people and Nav2)
    const p = link && link.isOpen() ? link.callService(C.srv.saveGraph.name, C.srv.saveGraph.type, { filename: path }, 30000)
      .then((r) => { if (r.result !== 0 && r.result !== undefined) throw new Error('serialize_map result ' + r.result); return link.callService(C.srv.saveImage.name, C.srv.saveImage.type, { name: { data: path } }, 30000); })
      .then((r) => { if (r.result !== 0 && r.result !== undefined) throw new Error('save_map result ' + r.result); RSIS.toast('Map saved: ' + path); ctl.mapSaved = true; refreshMaps(); })
      .catch((err) => RSIS.toast('Save map: ' + err.message, 'err')) : Promise.resolve(RSIS.toast('Not connected', 'err'));
    busy(e.target, p);
  });

  // ---- missions: inspection lines drawn on the plan view -> waypoints (same maths as tools/make_wall_mission.py)
  $('pTmin').min = $('pTmax').min = C.head.tiltMinDeg; $('pTmin').max = $('pTmax').max = C.head.tiltMaxDeg;
  ['pStandoff', 'pOverlap', 'pTmin', 'pTmax'].forEach((id, i) => { $(id).value = [C.plan.standoff, C.plan.overlap, C.plan.tiltMin, C.plan.tiltMax][i]; $(id).addEventListener('input', renderSegs); });
  // read a number field, clamped to its own min/max; empty or invalid -> default
  const numIn = (id, dflt) => { const el = $(id), v = parseFloat(el.value); if (!Number.isFinite(v)) return dflt; return U.clamp(v, el.min !== '' ? +el.min : -Infinity, el.max !== '' ? +el.max : Infinity); };
  $('pHome').addEventListener('change', renderSegs);
  function planOpts() {
    const r = store.robotPose || { x: 0, y: 0, th: 0 };
    return { name: $('planName').value.trim() || 'plan', standoff: numIn('pStandoff', C.plan.standoff), overlap: numIn('pOverlap', C.plan.overlap),
      tiltMin: Math.min(numIn('pTmin', C.plan.tiltMin), numIn('pTmax', C.plan.tiltMax)), tiltMax: Math.max(numIn('pTmin', C.plan.tiltMin), numIn('pTmax', C.plan.tiltMax)),
      returnHome: $('pHome').checked, home: { x: r.x, y: r.y, yaw_deg: U.deg(r.th) } };
  }
  function buildPlan() { return U.wallPlan(ctl.segs, planOpts()); }
  function renderSegs() {
    const so = numIn('pStandoff', C.plan.standoff);
    ctl.segs.forEach((s) => { s.standoff = so; });
    fill($('segList'), ctl.segs.map((s, k) => {
      const L = Math.hypot(s.x1 - s.x0, s.y1 - s.y0);
      const e = li(`<div class="grow"><b>S${k + 1}</b> <span class="mono">(${s.x0.toFixed(2)}, ${s.y0.toFixed(2)}) → (${s.x1.toFixed(2)}, ${s.y1.toFixed(2)}) · ${L.toFixed(2)} m</span></div>` +
        `<select title="Which side of the line the wall is on"><option value="left">wall on left</option><option value="right">wall on right</option></select><button type="button" class="btn sm ghost">✕</button>`);
      const sel = e.querySelector('select'); sel.value = s.side;
      sel.addEventListener('change', () => { s.side = sel.value; renderSegs(); });
      e.querySelector('button').addEventListener('click', () => { ctl.segs.splice(k, 1); renderSegs(); });
      return e;
    }), 'No lines yet. Use ▭ on the plan view.');
    plan.segs = ctl.segs;
    if (ctl.segs.length) {
      const p = buildPlan(); plan.wps = p.waypoints;
      const poses = p.defaults.poses.length;
      $('planInfo').textContent = `${p.waypoints.length} stops × ${poses} photos · ${p._info.waypoint_spacing_m.toFixed(2)} m apart · photo ${p._info.image_width_on_wall_m.toFixed(2)} m wide`;
    } else { plan.wps = []; $('planInfo').textContent = ''; }
  }
  /** Guess which side the wall is on: the nearer occupied cell along the normal in the current map. */
  function guessSide(s) {
    const m = plan.map; if (!m) return 'right';
    const occ = (x, y) => { const i = Math.floor((x - m.ox) / m.res), j = Math.floor((y - m.oy) / m.res); return i >= 0 && j >= 0 && i < m.w && j < m.h && m.raw.data[j * m.w + i] > 50; };
    const L = Math.hypot(s.x1 - s.x0, s.y1 - s.y0), nx = -(s.y1 - s.y0) / L, ny = (s.x1 - s.x0) / L, mx = (s.x0 + s.x1) / 2, my = (s.y0 + s.y1) / 2;
    const hit = (sd) => { for (let d = 0.05; d < 2; d += m.res) if (occ(mx + nx * d * sd, my + ny * d * sd)) return d; return 9; };
    return hit(1) <= hit(-1) ? 'left' : 'right';
  }
  $('planClear').addEventListener('click', () => { ctl.segs = []; renderSegs(); });
  function savePlan() {
    const n = $('planName').value.trim();
    if (!ctl.segs.length) { RSIS.toast('Draw at least one line with ▭ on the plan view', 'err'); return Promise.resolve(null); }
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(n)) { RSIS.toast('Plan name: letters, digits, _ and - only', 'err'); return Promise.resolve(null); }
    return ops.post('plans/' + n, { plan: buildPlan() }).then((r) => { RSIS.toast('Plan saved: ' + r.path); refreshPlans(); return r.path; }).catch(opsErr('Save plan'));
  }
  $('planSave').addEventListener('click', (e) => busy(e.target, savePlan()));
  $('planSaveStart').addEventListener('click', (e) => busy(e.target, savePlan().then((p) => p && startMission(p))));
  /** Start = mode AUTO, then /mission/start with the plan file. The base must already be armed (hardware enable stays with the operator). */
  function startMission(path) {
    if (!store.base || store.base.state_name !== 'ARMED') { RSIS.toast('Arm the base first (Safety panel), then start', 'err'); return Promise.resolve(null); }
    $('missionFile').value = path;
    return call('setMode', { mode: 'AUTO' }, 'Mode AUTO').then((r) => r && r.success !== false && call('missionStart', { mission_file: path }, 'Mission start'))
      .then((r) => { if (r && r.success !== false) $('ctlDlg').close(); return r; });
  }
  function refreshPlans() {
    return ops.get('plans').then((plans) => fill($('planList'), plans.map((p) => {
      const e = li(`<div class="grow"><b>${U.escape(p.name)}</b><small>${p.source} · ${p.waypoints ?? '?'} stops · ${U.escape(p.path)}</small></div>` +
        '<button type="button" class="btn sm ghost" data-a="show">Show</button><button type="button" class="btn sm" data-a="start">Start</button>');
      e.querySelector('[data-a=show]').addEventListener('click', () => ops.get('plans/' + p.name).then((r) => {
        plan.wps = r.plan.waypoints || []; plan.segs = []; RSIS.toast(`Plan ${p.name}: ${plan.wps.length} stops shown on the plan view`); $('ctlDlg').close(); plan.fit();
      }).catch(opsErr('Load plan')));
      e.querySelector('[data-a=start]').addEventListener('click', (ev) => busy(ev.target, startMission(p.path)));
      return e;
    }), 'No plans yet.')).catch(opsErr('Plans'));
  }

  // ---- results
  function refreshRuns() {
    $('dlAll').href = ops.downloadUrl('all'); $('dlLogs').href = $('dlLogs2').href = ops.downloadUrl('logs');
    return ops.get('runs').then((runs) => fill($('runList'), runs.map((r) => {
      const a = (rel, t) => (rel ? `<a class="btn sm ghost" target="_blank" rel="noopener" href="${U.escape(ops.mediaUrl(rel))}">${t}</a>` : '');
      return li(`<div class="grow"><b>${U.escape(r.name)}</b><small>${fmtT(r.modified)} · ${r.state || '—'} · ${r.cracks_found ?? '?'} cracks</small></div>${a(r.report, 'Report')}${a(r.cracks, 'CSV')}` +
        `<a class="btn sm" download href="${U.escape(ops.downloadUrl('run', r.name))}" title="Report, CSV, photos and data of this mission in one zip">Download</a>`);
    }), 'No finished missions yet. Each mission writes a folder in /data/rsis/missions.')).catch(opsErr('Results'));
  }
  $('runsRefresh').addEventListener('click', refreshRuns);
  ['dlAll', 'dlLogs', 'dlLogs2'].forEach((id) => $(id).addEventListener('click', (e) => { if (ops.mock) { e.preventDefault(); ops.mock.downloadZip(id === 'dlAll' ? 'all' : 'logs'); } }));
  $('runList').addEventListener('click', (e) => {
    const a = e.target.closest('a[download]'); if (!a || !ops.mock) return;
    e.preventDefault(); ops.mock.downloadZip('run', decodeURIComponent(a.getAttribute('href').split('/').pop()));
  });

  // ---- start guide: five steps, each turns done from live state
  function guideState() {
    const live = !!(link && link.isOpen()), env = (ctl.status && ctl.status.env) || {}, m = store.mission;
    const mapOk = live && (env.SLAM_MODE === 'localization' || ctl.mapSaved);
    const running = m && !['IDLE'].includes(m.state);
    return { link: live, map: mapOk, pose: mapOk && (ctl.poseSet || env.SLAM_MODE === 'mapping'), mission: !!running, results: !!(m && m.state === 'DONE') };
  }
  function renderGuide() {
    const st = guideState(); let next = null;
    document.querySelectorAll('#guide li').forEach((l) => {
      const done = !!st[l.dataset.g]; l.classList.toggle('done', done);
      l.classList.toggle('next', !done && !next && (next = l) === l);
    });
  }
  setInterval(() => { if ($('ctlDlg').open && ctl.tab === 'start') renderGuide(); }, 1000);
  $('guide').addEventListener('click', (e) => {
    const b = e.target.closest('[data-go]'); if (!b) return;
    const g = b.dataset.go;
    if (g === 'connect') { $('ctlDlg').close(); openConnect(); }
    else if (g === 'pose') { $('ctlDlg').close(); setTool('pose'); }
    else { showTab(g); refreshTab(); }
  });

  // ---- system
  document.querySelectorAll('[data-cmd]').forEach((b) => confirmClick(b, () => {
    const c = b.dataset.cmd;
    ops.post('command/' + c, {}).then(() => {
      RSIS.toast({ robot_start: 'Starting robot software', robot_stop: 'Robot software stopped', robot_restart: 'Restarting robot software (about 20 s)', reboot: 'Rebooting the Pi: the app reconnects by itself', poweroff: 'Pi is shutting down. Wait 20 s before switching off the battery.' }[c]);
      setTimeout(refreshStatus, 1500);
    }).catch(opsErr(b.textContent));
  }));
  $('pinSave').addEventListener('click', (e) => {
    const v = $('pinInp').value.trim(); if (!v) { ops.token = ''; $('pinState').textContent = 'PIN removed'; return; }
    const old = ops.token; ops.token = v;
    busy(e.target, ops.post('auth', {}).then(() => { $('pinState').textContent = 'PIN OK, stored on this device'; $('pinInp').value = ''; })
      .catch((err) => { ops.token = old; $('pinState').textContent = err.status === 401 ? 'wrong PIN' : err.message; }));
  });
  $('journalBtn').addEventListener('click', (e) => busy(e.target, ops.get('journal?n=200').then((r) => { $('journal').textContent = r.text || '(empty)'; $('journal').scrollTop = 1e9; }).catch(opsErr('Journal'))));

  // ---- plan-view tools: set pose, go to, draw inspection lines, cancel
  const HINT = { pan: '', pose: 'Press where the robot really is and drag toward where it faces.', goal: 'Press the target and drag for the heading. Needs mode AUTO and an armed base.', wall: 'Drag along the line the robot should drive, beside the wall. Then open Robot ▸ Missions.' };
  function setTool(t) {
    plan.setTool(t);
    [...$('mapTools').querySelectorAll('[data-tool]')].forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
    $('mapHint').textContent = HINT[t]; $('mapHint').classList.toggle('show', !!HINT[t]);
  }
  $('mapTools').addEventListener('click', (e) => { const b = e.target.closest('[data-tool]'); if (b) setTool(plan.tool === b.dataset.tool ? 'pan' : b.dataset.tool); });
  const quat = (th) => ({ x: 0, y: 0, z: Math.sin(th / 2), w: Math.cos(th / 2) });
  const rosNow = () => { const t = Date.now() / 1000, s = Math.floor(t); return { sec: s, nanosec: Math.round((t - s) * 1e9) }; };
  plan.onTool = (tool, a) => {
    if (tool === 'wall') { const s = Object.assign(a, { side: 'right' }); s.side = guessSide(s); ctl.segs.push(s); renderSegs(); RSIS.toast(`Line S${ctl.segs.length} added (wall on ${s.side}). Robot ▸ Missions to save.`); return; }
    if (!link || !link.isOpen()) { RSIS.toast('Not connected', 'err'); return; }
    if (tool === 'pose') {
      // covariance: 0.25 m^2 in x, y (0.5 m sigma) and 0.068 rad^2 in yaw (15 deg sigma), like RViz "2D Pose Estimate"
      const cov = new Array(36).fill(0); cov[0] = cov[7] = 0.25; cov[35] = 0.0685;
      link.publish(C.pub.initialPose.topic, { header: { stamp: rosNow(), frame_id: 'map' }, pose: { pose: { position: { x: a.x, y: a.y, z: 0 }, orientation: quat(a.th) }, covariance: cov } });
      RSIS.toast(`Robot position set: (${a.x.toFixed(2)}, ${a.y.toFixed(2)}) m, ${U.deg(a.th).toFixed(0)}°`); plan.trail = []; setTool('pan'); ctl.poseSet = true;
    }
    if (tool === 'goal') {
      if (!store.safety || store.safety.mode !== 'AUTO' || !store.base || store.base.state_name !== 'ARMED') { RSIS.toast('Go-to needs mode AUTO and an armed base', 'err'); return; }
      if (store.mission && !['IDLE', 'DONE', 'ABORTED'].includes(store.mission.state)) { RSIS.toast('A mission is running: pause or abort it first', 'err'); return; }
      link.publish(C.pub.goal.topic, { header: { stamp: rosNow(), frame_id: 'map' }, pose: { position: { x: a.x, y: a.y, z: 0 }, orientation: quat(a.th) } });
      plan.goal = a; RSIS.toast(`Going to (${a.x.toFixed(2)}, ${a.y.toFixed(2)}) m`);
    }
  };
  $('navCancel').addEventListener('click', () => {
    plan.goal = null; plan.path = null;
    // all-zero goal id and stamp = cancel every goal (action_msgs/srv/CancelGoal)
    call('navCancel', { goal_info: { goal_id: { uuid: new Array(16).fill(0) }, stamp: { sec: 0, nanosec: 0 } } }, 'Cancel navigation');
  });

  // ---- camera exposure set
  $('camModeBtn').addEventListener('click', (e) => {
    const b = e.currentTarget, next = b.dataset.mode === 'patrol' ? 'inspect' : 'patrol';
    busy(b, call('camMode', { mode: next }, 'Camera ' + next).then((r) => { if (r && r.success !== false) { b.dataset.mode = next; b.textContent = 'Cam · ' + next; } }));
  });

  // ---- gamepad (Gamepad API, standard mapping): hold L1 = dead-man, left stick drives, R1 = full scale, Options = STOP
  const gp = { idx: null, held: false, stop: false };
  window.addEventListener('gamepadconnected', (e) => { gp.idx = e.gamepad.index; $('gpState').hidden = false; RSIS.toast('Gamepad connected: hold L1 and use the left stick'); });
  window.addEventListener('gamepaddisconnected', (e) => { if (e.gamepad.index === gp.idx) { gp.idx = null; $('gpState').hidden = true; if (gp.held) { gp.held = false; stopDrive(); } } });
  setInterval(() => {
    if (gp.idx === null || !navigator.getGamepads) return;
    const g = navigator.getGamepads()[gp.idx], M = C.gamepad; if (!g) return;
    const btn = (i) => !!(g.buttons[i] && g.buttons[i].pressed), dz = (v) => (Math.abs(v) < 0.08 ? 0 : v);
    const stop = btn(M.stop); if (stop && !gp.stop) softStop(); gp.stop = stop;
    const held = btn(M.deadman) && document.visibilityState === 'visible';
    if (held) { drive.x = dz(g.axes[M.axisX] || 0); drive.y = -dz(g.axes[M.axisY] || 0); drive.src = 'gp'; drive.shift = btn(M.turbo); pad.show(drive.x, drive.y); }
    else if (gp.held) stopDrive();
    gp.held = held;
    const st = $('gpState'); st.className = 'gp ' + (held ? 'drive' : 'live');
    st.querySelector('span').textContent = held ? `driving${drive.shift ? ' · full scale' : ''}` : (g.id.split('(')[0].trim() || 'gamepad') + ' · hold L1 to drive';
  }, 50);

  // ================================================================== start
  const q = new URLSearchParams(location.search);
  const start = q.has('mock') ? 'mock' : q.has('live') ? 'live' : (saved.kind && saved.kind !== 'off') ? saved.kind : (servedByRobot ? 'live' : 'mock');
  useLink(start);
  if (start === 'mock') setTimeout(() => RSIS.toast('Mock robot: all values are simulated. Press M to connect to the real robot.'), 900);
  if (!localStorage.getItem('rsis.guided')) { localStorage.setItem('rsis.guided', '1'); setTimeout(() => openCtl('start'), 1400); }   // first visit: show the 5-step guide
  window.RSIS_APP = { store, get link() { return link; } };   // for debugging in the console
})();
