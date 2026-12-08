/* RSIS-AICD Telemetry - mock robot.
 * Same API as RosLink, so the whole UI runs without the robot (demo, training, report screenshots).
 * Simulates: 12 x 8 m room, skid-steer base, ESP32 state machine, Pi supervisor (person / mode caps),
 * mission state machine along the walls, crack finds, two 2S LiPo packs, LiDAR, ToF/US, RoboPAN head, camera, thermal, logs.
 * Numbers are plausible, not measured: everything shown in mock mode is SIMULATED.
 */
(function () {
  const U = RSIS.U;
  const W = 12, H = 8, RES = 0.05;                   // room (m), grid resolution (m/cell)
  const STATES = ['BOOT', 'DISARMED', 'ARMING', 'ARMED', 'STOPPING', 'ESTOP', 'FAULT'];

  function stamp(t) { const s = Math.floor(t); return { sec: s, nanosec: Math.round((t - s) * 1e9) }; }
  function hdr(t, frame) { return { stamp: stamp(t), frame_id: frame || '' }; }
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function gauss() { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

  class MockLink {
    constructor(cfg) {
      this.cfg = cfg; this.state = 'offline'; this.mode = 'mock'; this.rtt = null;
      this.listeners = {}; this.subs = new Map(); this.timers = []; this.rx = 0; this.rxBytes = 0;
      this.media = new Map(); this.buildWorld(); this.reset();
    }
    on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev, a) { (this.listeners[ev] || []).forEach((f) => f(a)); }
    subscribe(topic, type, opts, cb) { let s = this.subs.get(topic); if (!s) { s = new Set(); this.subs.set(topic, s); } s.add(cb); }
    advertise() {}
    congested() { return this.state !== 'live'; }
    isOpen() { return this.state === 'live'; }
    mediaUrl(p) { return this.media.get(p) || ''; }
    out(topic, msg) {
      // while the robot software is stopped/restarting only the telemetry service (rosbridge + Pi monitors) keeps talking
      if (this.down && topic !== this.cfg.sub.diagnostics.topic && topic !== this.cfg.sub.rosout.topic) return;
      const s = this.subs.get(topic); if (s) { this.rx++; s.forEach((cb) => cb(msg)); }
    }
    now() { return Date.now() / 1000; }

    connect() {
      this.state = 'connecting'; this.emit('status', { state: 'connecting', rtt: null });
      setTimeout(() => {
        this.state = 'live'; this.rtt = 4; this.emit('status', { state: 'live', rtt: 4 });
        const T = this.cfg.sub, C = this.cfg;
        const every = (ms, fn) => this.timers.push(setInterval(fn, ms));
        every(20, () => this.step(0.02));
        every(100, () => this.pubFast());
        every(250, () => this.pubScan());
        every(Math.max(150, T.rgb.throttle), () => this.pubCamera());
        every(500, () => this.pubSlow());
        every(2000, () => { this.rtt = 3 + Math.random() * 6; this.emit('status', { state: 'live', rtt: this.rtt }); });
        this.pubMap();
        every(5000, () => this.pubMap());
        every(1000, () => this.pubDiag());
        this.log(20, 'rsis_bringup', 'Mock robot started: every value on this screen is SIMULATED');
        this.log(20, 'esp32_bridge', 'connected to /dev/rsis_esp32, firmware params sent');
        this.boot = setTimeout(() => { this.base.state = 1; this.log(20, 'esp32_bridge', 'ESP32 state BOOT -> DISARMED'); }, 1200);
        void C;
      }, 450);
    }
    disconnect() {
      this.timers.forEach(clearInterval); this.timers = []; clearTimeout(this.boot);
      this.state = 'offline'; this.emit('status', { state: 'offline', rtt: null });
    }

    // ---------------------------------------------------------------- world
    buildWorld() {
      const nx = Math.round(W / RES), ny = Math.round(H / RES), g = new Int8Array(nx * ny);
      const box = (x0, y0, x1, y1) => {
        for (let j = Math.floor(y0 / RES); j < Math.ceil(y1 / RES); j++)
          for (let i = Math.floor(x0 / RES); i < Math.ceil(x1 / RES); i++) if (i >= 0 && j >= 0 && i < nx && j < ny) g[j * nx + i] = 100;
      };
      box(0, 0, W, 0.1); box(0, H - 0.1, W, H); box(0, 0, 0.1, H); box(W - 0.1, 0, W, H);   // walls
      box(5.8, 3.6, 6.2, 4.4);                     // column
      box(3.0, 5.6, 4.2, 6.2);                     // crate
      box(8.4, 1.7, 9.4, 2.3);                     // bench
      box(4, 0.1, 5.2, 0.4);                       // wall niche obstacle
      this.grid = { nx, ny, g };
      // inspection waypoints along the walls (robot faces along the wall, head looks at it)
      this.demoWps = [
        [1.0, 1.0, 0], [3.0, 1.0, 0], [6.5, 0.8, 0], [9.0, 0.8, 0], [11.0, 1.0, Math.PI / 2], [11.0, 4.0, Math.PI / 2],
        [11.0, 7.0, Math.PI], [8.0, 7.0, Math.PI], [5.0, 7.0, Math.PI], [1.0, 7.0, -Math.PI / 2], [1.0, 4.0, -Math.PI / 2],
      ];
      this.usePlan(this.demoPlan(), 'demo_room');
    }
    /** The demo loop as a mission plan (same YAML keys as tools/make_wall_mission.py). Walls are on the robot's right. */
    demoPlan() {
      return { mission_id: 'demo_room', frame: 'map', return_home: true, home: { x: 1.0, y: 1.0, yaw_deg: 0 }, settle_s: 1.0, head_timeout_s: 4.0,
        leds_bits: 3, patrol_head: [0, 90], defaults: { poses: [[-90, 15], [-90, 55]] },
        waypoints: this.demoWps.map(([x, y, th], i) => ({ name: 'W' + (i + 1), x, y, yaw_deg: +U.deg(th).toFixed(1) })) };
    }
    usePlan(plan, name) {
      const def = (plan.defaults && plan.defaults.poses) || [[-90, 0]];
      this.waypoints = plan.waypoints.map((w) => [w.x, w.y, U.rad(w.yaw_deg || 0), w.poses || def]);
      this.home = plan.home ? [plan.home.x, plan.home.y, U.rad(plan.home.yaw_deg || 0)] : [1, 1, 0];
      this.returnHome = plan.return_home !== false; this.planName = name;
    }
    occ(x, y) {
      const i = Math.floor(x / RES), j = Math.floor(y / RES), G = this.grid;
      if (i < 0 || j < 0 || i >= G.nx || j >= G.ny) return true;
      return G.g[j * G.nx + i] > 50;
    }
    ray(x, y, a, max) {
      const dx = Math.cos(a), dy = Math.sin(a);
      for (let r = 0.12; r < max; r += 0.025) if (this.occ(x + dx * r, y + dy * r)) return r;
      return null;
    }

    reset() {
      this.t = 0;
      this.pose = { x: 1.0, y: 1.0, th: 0 }; this.trail = [];
      this.vel = { v: 0, w: 0 };
      this.base = { state: 0, estop: true, contactor: false, faults: 0, limits: 0, capF: 0.25, capR: 0.20 };
      this.sup = { mode: 'MANUAL', reasons: [], person: Infinity, lidar: Infinity, hold: false, capF: 0.25, capR: 0.20, holdUntil: 0 };
      this.bat = { m: { ah: 0.35, r: 0.02 }, e: { ah: 0.30, r: 0.03 } };
      this.tele = { v: 0, w: 0, t: -10 };
      this.head = { pan: 0, tilt: U.rad(90), panT: 0, tiltT: U.rad(90), mode: 2, panRate: 0, leds: 0 };
      this.mission = { id: '', state: 'IDLE', wp: 0, total: this.waypoints.length, pose: 0, poses: 3, cracks: 0, msg: 'Ready', t: 0 };
      this.nav = null; this.camMode = 'patrol';
      this.cracks = []; this.person = null; this.stall = false; this.drain = 0; this.thermalHot = false;
    }

    // ---------------------------------------------------------------- simulation step
    step(dt) {
      this.t += dt;
      const b = this.base, s = this.sup, now = this.now();
      // person event
      if (this.person) {
        this.person.d -= this.person.dir * 0.5 * dt;
        if (this.person.d < 0.9) this.person.dir = -1;
        if (this.person.d > 4.5 && this.person.dir < 0) this.person = null;
      }
      s.person = this.person ? this.person.d : Infinity;
      // LiDAR front box
      const fr = this.ray(this.pose.x, this.pose.y, this.pose.th, 2.0);
      s.lidar = fr === null ? Infinity : fr;
      // supervisor caps (safety.yaml rules)
      s.reasons = []; let capF = 0.25, capR = 0.20;   // safety.yaml v_max / v_rev_max (report: 0.25 m/s)
      if (s.mode === 'PAUSED') { capF = capR = 0; s.reasons.push('mode PAUSED'); }
      if (s.person < this.cfg.safety.stopRadius) { s.holdUntil = this.t + 3; }
      if (this.t < s.holdUntil) { capF = capR = 0; s.reasons.push('person < 1.5 m (3 s hold)'); s.hold = true; } else s.hold = false;
      if (!s.hold && s.person < this.cfg.safety.slowRadius) { capF = Math.min(capF, 0.2); capR = Math.min(capR, 0.2); s.reasons.push('person < 3.0 m'); }
      if (s.lidar < 0.21 + 0.35 - 0.085) { capF = 0; s.reasons.push('LiDAR front box'); }
      s.capF = capF; s.capR = capR;
      // ESP32 state machine
      b.limits = 0;
      if (capF < 0.25) b.limits |= 1 << 4;
      const usNear = s.lidar < 0.8 ? 1 : 0; if (usNear) b.limits |= 1 << 2;
      if (s.lidar < 0.25) b.limits |= 1 << 3;
      const vm = this.packV('m'), ve = this.packV('e');
      if (ve < this.cfg.battery.warnV) b.limits |= 1 << 7;
      if (!b.estop) { if (b.state !== 5) this.log(30, 'esp32', 'E-stop pressed: contactor open'); b.state = 5; b.faults |= 1; }
      else if (b.state === 5) { b.state = 6; this.log(30, 'esp32', 'E-stop released: FAULT latched, operator must re-arm'); }
      if (b.state === 3 && vm < this.cfg.battery.cutoffV) { b.faults |= 4; b.state = 4; this.log(40, 'esp32', 'motor pack below 6.6 V (3.3 V/cell) for 2 s: STOPPING -> FAULT'); }
      if (b.state === 3 && this.stall) { b.faults |= 8; b.state = 4; this.stall = false; this.log(40, 'esp32', 'left side stall: power >= 80/127 at < 0.03 m/s for 1.5 s'); }
      if (b.state === 4 && Math.abs(this.vel.v) < 0.01) b.state = 6;
      if (b.state === 2 && this.t > this.armAt) { b.state = 3; this.log(20, 'esp32', 'ARMED: contactor K1 closed'); }
      b.contactor = b.state === 2 || b.state === 3 || b.state === 4;
      b.capF = Math.min(capF, 0.25); b.capR = Math.min(capR, 0.20);
      // command source
      let cv = 0, cw = 0;
      if (s.mode === 'MANUAL' && this.t - this.tele.t < 0.5) { cv = this.tele.v; cw = this.tele.w; }
      if (s.mode === 'AUTO') { const c = this.nav && !this.missionActive() ? this.navStep() : this.missionStep(dt); cv = c.v; cw = c.w; } else this.missionIdle(dt);
      cv = cv >= 0 ? Math.min(cv, b.capF) : Math.max(cv, -b.capR);
      cw = U.clamp(cw, -1.5, 1.5);
      if (b.state !== 3) { cv = 0; cw = 0; }
      this.cmd = { v: cv, w: cw };
      // accel limits 1 m/s^2, brake 2 m/s^2
      const acc = (Math.abs(cv) < Math.abs(this.vel.v) ? 2.0 : 1.0) * dt;
      this.vel.v += U.clamp(cv - this.vel.v, -acc, acc);
      this.vel.w += U.clamp(cw - this.vel.w, -4 * dt, 4 * dt);
      // move with collision check
      const nx = this.pose.x + this.vel.v * Math.cos(this.pose.th) * dt, ny = this.pose.y + this.vel.v * Math.sin(this.pose.th) * dt;
      const fx = nx + Math.cos(this.pose.th) * 0.22 * Math.sign(this.vel.v || 1), fy = ny + Math.sin(this.pose.th) * 0.22 * Math.sign(this.vel.v || 1);
      if (!this.occ(fx, fy)) { this.pose.x = nx; this.pose.y = ny; } else this.vel.v = 0;
      this.pose.th = Math.atan2(Math.sin(this.pose.th + this.vel.w * dt), Math.cos(this.pose.th + this.vel.w * dt));
      if (!this.trail.length || Math.hypot(this.trail[this.trail.length - 1][0] - this.pose.x, this.trail[this.trail.length - 1][1] - this.pose.y) > 0.05) {
        this.trail.push([this.pose.x, this.pose.y]); if (this.trail.length > 4000) this.trail.shift();
      }
      // battery: motors ~ 1.2 A idle armed + 9 A/(m/s) + turning; electronics 2.35 A typical (A8)
      const iM = b.contactor ? 0.4 + 9 * Math.abs(this.vel.v) + 1.5 * Math.abs(this.vel.w) : 0.0;
      const iE = 2.35 + (this.head.leds ? 0.5 : 0) + (s.mode === 'AUTO' ? 0.4 : 0);
      this.bat.m.i = iM; this.bat.e.i = iE;
      this.bat.m.ah += (iM * dt) / 3600 * 8;       // x8 time-lapse so the demo shows discharge
      this.bat.e.ah += (iE * dt) / 3600 * 8;
      // head
      const h = this.head, tiltRate = 2.0 * dt;
      if (h.mode === 1) { h.pan += h.panRate * dt; h.tilt += U.clamp(h.tiltT - h.tilt, -tiltRate, tiltRate); this.headAt = false; if (this.t - h.velT > 0.5) h.panRate = 0; }
      else {
        const pr = 2.0 * dt;   // rad/s
        h.pan += U.clamp(h.panT - h.pan, -pr, pr); h.tilt += U.clamp(h.tiltT - h.tilt, -tiltRate, tiltRate);
        this.headAt = Math.abs(h.panT - h.pan) < U.rad(1) && Math.abs(h.tiltT - h.tilt) < U.rad(1);
      }
      void now;
    }
    packV(k) {
      // 2S LiPo: resting curve from config (per cell) inverted, minus I*R sag (65C pack ~ 0.02 ohm incl. wiring, assumed)
      const p = this.bat[k], soc = 100 * U.clamp(1 - p.ah / this.cfg.battery.capacityAh - (k === 'm' ? this.drain : 0), 0, 1), c = this.cfg.battery.curve;
      let cell = c[0][0];
      for (let i = 1; i < c.length; i++) if (soc <= c[i][1]) { cell = c[i - 1][0] + (c[i][0] - c[i - 1][0]) * (soc - c[i - 1][1]) / (c[i][1] - c[i - 1][1]); break; } else cell = c[i][0];
      return 2 * cell - (p.i || 0) * p.r;
    }

    missionIdle() { if (this.mission.state !== 'IDLE' && this.mission.state !== 'DONE' && this.mission.state !== 'ABORTED') { /* MANUAL keeps last state */ } }
    missionActive() { return !['IDLE', 'DONE', 'ABORTED'].includes(this.mission.state); }
    /** Very small stand-in for Nav2: turn, drive, turn to the goal heading. */
    driveTo(t) {
      const dx = t[0] - this.pose.x, dy = t[1] - this.pose.y, d = Math.hypot(dx, dy);
      if (d < 0.08) {
        const eh = Math.atan2(Math.sin(t[2] - this.pose.th), Math.cos(t[2] - this.pose.th));
        return Math.abs(eh) > 0.06 ? { v: 0, w: U.clamp(2 * eh, -0.8, 0.8) } : null;
      }
      const a = Math.atan2(dy, dx), e = Math.atan2(Math.sin(a - this.pose.th), Math.cos(a - this.pose.th));
      if (Math.abs(e) > 0.5) return { v: 0, w: U.clamp(2 * e, -0.9, 0.9) };
      return { v: Math.min(0.25, 0.6 * d), w: U.clamp(2 * e, -0.9, 0.9) };
    }
    navStep() {
      const c = this.driveTo(this.nav);
      if (!c) { this.log(20, 'bt_navigator', 'Goal succeeded'); this.nav = null; this.out(this.cfg.sub.navPath.topic, { header: hdr(this.now(), 'map'), poses: [] }); return { v: 0, w: 0 }; }
      if (this.base.state !== 3) return { v: 0, w: 0 };
      return c;
    }
    missionStep(dt) {
      const m = this.mission;
      if (['IDLE', 'DONE', 'ABORTED', 'PAUSED'].includes(m.state)) return { v: 0, w: 0 };
      m.t += dt;
      const wp = this.waypoints[m.wp % this.waypoints.length];
      if (m.state === 'NAVIGATE' || m.state === 'RETURN') {
        const c = this.driveTo(m.state === 'RETURN' ? this.home : wp);
        if (c) return c;
        if (m.state === 'RETURN') { this.finish(); return { v: 0, w: 0 }; }
        m.poses = wp[3].length; this.setMission('SETTLE', 'Waypoint ' + (m.wp + 1) + ' reached'); m.pose = 0; return { v: 0, w: 0 };
      }
      if (m.state === 'SETTLE' && m.t > 0.8) {
        // head looks at the wall on the right of the robot (walls are on the robot's right along this loop)
        const ps = wp[3][m.pose] || [-90, 0];
        this.head.mode = 0; this.head.panT = U.rad(ps[0]); this.head.tiltT = U.rad(ps[1]); this.head.leds = 3;
        this.setMission('POINT_HEAD', 'Pose ' + (m.pose + 1) + '/' + m.poses);
        this.pending = Math.random() < 0.32 ? { id: this.cracks.length + 1, max_width_mm: Math.max(0.08, Math.exp(gauss() * 0.9 - 0.6)), length_mm: rnd(40, 420) } : null;
      } else if (m.state === 'POINT_HEAD' && this.headAt && m.t > 0.3) this.setMission('CAPTURE', '13 MP still + aligned depth');
      else if (m.state === 'CAPTURE' && m.t > 0.7) this.setMission('ANALYZE', 'Crack segmentation (ONNX)');
      else if (m.state === 'ANALYZE' && m.t > 1.0) {
        if (this.pending) { this.addCrack(this.pending); this.pending = null; this.setMission('TAG', 'Crack measured and tagged'); }
        else this.nextPose();
      } else if (m.state === 'TAG' && m.t > 0.6) this.nextPose();
      return { v: 0, w: 0 };
    }
    nextPose() {
      const m = this.mission; m.pose++;
      if (m.pose < m.poses) { this.setMission('SETTLE', 'Next head pose'); return; }
      this.head.mode = 0; this.head.panT = 0; this.head.tiltT = U.rad(this.cfg.head.tiltParkDeg); this.head.leds = 0;   // parked up to drive
      m.wp++;
      if (m.wp >= m.total) { if (this.returnHome) this.setMission('RETURN', 'Returning to start'); else this.finish(); return; }
      this.setMission('NAVIGATE', 'To waypoint ' + (m.wp + 1) + '/' + m.total);
    }
    finish() {
      const m = this.mission;
      this.setMission('DONE', 'Mission complete: ' + m.cracks + ' cracks'); this.sup.mode = 'MANUAL';
      this.log(20, 'mission', 'mission ' + m.id + ' DONE, report written');
      if (this.onMissionEnd) this.onMissionEnd({ id: m.id, plan: this.planName, state: 'DONE' });
    }
    /** rsis-robot.service restart: robot topics go quiet ~6 s (real robot ~20 s), ESP32 drops to DISARMED. */
    stackDown(stay) {
      this.down = true; this.nav = null; this.sup.mode = 'MANUAL'; if (this.base.state !== 5) this.base.state = 1;
      if (this.missionActive()) this.setMission('ABORTED', 'Robot software stopped');
      this.log(30, 'systemd', 'rsis-robot.service stopping'); return stay;
    }
    restartStack(env, done) {
      this.stackDown(false);
      setTimeout(() => {
        this.down = false; this.slamMode = env.SLAM_MODE;
        if (env.SLAM_MODE === 'mapping') this.log(20, 'slam_toolbox', 'mapping mode: new map started');
        else this.log(20, 'slam_toolbox', 'localization on ' + env.SLAM_MAP + ': set the initial pose');
        this.log(20, 'rsis_bringup', 'robot software started'); done && done();
      }, 6000);
    }
    setMission(st, msg) { this.mission.state = st; this.mission.msg = msg; this.mission.t = 0; }

    addCrack(pre) {
      const m = this.mission, id = this.cracks.length + 1;
      const a = this.pose.th + this.head.pan, d = this.ray(this.pose.x, this.pose.y, a, 3) || 0.5;
      const w = pre.max_width_mm;                                    // lognormal, median ~0.55 mm
      const so = 300 + rnd(0, 150);
      const c = {
        header: hdr(this.now(), 'map'), id, mission_id: m.id, waypoint: m.wp + 1,
        position: { x: this.pose.x + Math.cos(a) * d, y: this.pose.y + Math.sin(a) * d, z: rnd(0.2, 1.1) },
        length_mm: pre.length_mm, max_width_mm: w, mean_width_mm: w * rnd(0.45, 0.7), standoff_mm: so,
        surface_angle_deg: rnd(-8, 8), confidence: rnd(0.62, 0.97), severity: U.severity(w, this.cfg.severity),
        image_path: '/data/rsis/missions/' + m.id + '/crack_' + String(id).padStart(3, '0') + '.jpg',
        thermal_max_c: this.thermalHot ? rnd(36, 41) : rnd(21, 25),
      };
      this.media.set(c.image_path, this.crackImage(c));
      this.cracks.push(c); m.cracks++;
      this.log(20, 'crack_detector', 'crack #' + id + ': max width ' + w.toFixed(2) + ' mm, length ' + c.length_mm.toFixed(0) + ' mm, ' + c.severity);
      this.out(this.cfg.sub.cracks.topic, { header: hdr(this.now(), 'map'), cracks: this.cracks.slice() });
      this.lastCrackAt = this.t; this.lastCrack = c;
    }

    // ---------------------------------------------------------------- publishers
    pubFast() {
      const T = this.cfg.sub, t = this.now(), b = this.base, s = this.sup, p = this.pose;
      this.out(T.baseStatus.topic, {
        header: hdr(t), state: b.state, state_name: STATES[b.state], estop_ok: b.estop, contactor: b.contactor,
        faults: b.faults, limits: b.limits, fault_names: this.bitNames(b.faults, ['ESTOP', 'HOST_TIMEOUT', 'BATT_MOTOR', 'STALL_LEFT', 'STALL_RIGHT', 'TILT', 'TOF_FAIL', 'ULTRASONIC_FAIL']),
        limit_names: this.bitNames(b.limits, ['CLIFF_FRONT', 'CLIFF_REAR', 'OBSTACLE_SLOW', 'OBSTACLE_STOP', 'PI_CAP', 'TILT_SLOW', 'LOW_OBJECT', 'BATT_ELEC_WARN']),
        vbat_motor: this.packV('m'), vbat_elec: this.packV('e'), cap_forward: b.capF, cap_reverse: b.capR, host_ok: true, esp_rx_errors: 0, pi_rx_errors: 0,
      });
      this.out(T.safety.topic, {
        header: hdr(t), mode: s.mode, base_armed: b.state === 3, cap_forward: s.capF, cap_reverse: s.capR, reasons: s.reasons.slice(),
        nearest_person_m: isFinite(s.person) ? s.person : null, nearest_lidar_front_m: isFinite(s.lidar) ? s.lidar : null, person_hold: s.hold,
      });
      const q = { x: 0, y: 0, z: Math.sin(p.th / 2), w: Math.cos(p.th / 2) };
      this.out(T.odom.topic, { header: hdr(t, 'odom'), child_frame_id: 'base_footprint', pose: { pose: { position: { x: p.x - 1, y: p.y - 1, z: 0 }, orientation: q } },
        twist: { twist: { linear: { x: this.vel.v, y: 0, z: 0 }, angular: { x: 0, y: 0, z: this.vel.w } } } });
      this.out(T.pose.topic, { header: hdr(t, 'map'), pose: { pose: { position: { x: p.x, y: p.y, z: 0 }, orientation: q } } });
      this.out(T.cmdSafe.topic, { linear: { x: this.cmd ? this.cmd.v : 0, y: 0, z: 0 }, angular: { x: 0, y: 0, z: this.cmd ? this.cmd.w : 0 } });
      const rng = (a, max) => { const r = this.ray(p.x, p.y, p.th + a, max); return r === null ? null : r; };
      const tofF = 0.189 + gauss() * 0.003;   // 189 mm slant range to a flat floor (base.yaml: cliff at 189 + 40/sin 25 deg = 284 mm)
      this.out(T.tofFront.topic, { header: hdr(t, 'tof_front'), radiation_type: 1, min_range: 0.03, max_range: 1.2, range: tofF });
      this.out(T.tofRear.topic, { header: hdr(t, 'tof_rear'), radiation_type: 1, min_range: 0.03, max_range: 1.2, range: tofF + gauss() * 0.004 });
      this.out(T.ultrasonic.topic, { header: hdr(t, 'ultrasonic'), radiation_type: 0, min_range: 0.02, max_range: 4.0, range: rng(0, 4.0) });
      const h = this.head;
      this.out(T.joints.topic, { header: hdr(t), name: ['pan_joint', 'tilt_joint'], position: [h.pan, h.tilt], velocity: [], effort: [] });
      this.out(T.headAt.topic, { data: !!this.headAt });
      if (this.cfg.mockImu) this.out(T.imu.topic, { header: hdr(t, 'imu_link'), linear_acceleration: { x: 0.12 * this.vel.v + gauss() * 0.03, y: gauss() * 0.03, z: 9.81 } });
    }
    pubSlow() {
      const T = this.cfg.sub, t = this.now(), m = this.mission;
      const bat = (k, v, i) => ({ header: hdr(t), voltage: v, current: -i, percentage: U.socPct(v, this.cfg.battery) / 100, design_capacity: 5, present: true, power_supply_technology: 3 });
      this.out(T.batMotor.topic, bat('m', this.packV('m'), NaN));
      this.out(T.batElec.topic, bat('e', this.packV('e'), NaN));
      this.out(T.mission.topic, { header: hdr(t), mission_id: m.id, state: m.state, waypoint: Math.min(m.wp + 1, m.total), waypoints_total: m.total,
        pose_index: Math.min(m.pose + 1, m.poses), poses_total: m.poses, cracks_found: m.cracks, message: m.msg });
      const hot = this.thermalHot || (this.person && this.person.d < 3);
      const tmax = hot ? 34 + rnd(0, 2) : 24 + rnd(0, 1);
      this.out(T.hotspot.topic, { data: [tmax, 22.4, tmax - 22.4, 12, 16, hot ? 18 : 0, hot ? 1 : 0] });
      this.out(T.thermal.topic, { header: hdr(t), format: 'png', data: this.thermalImage(hot) });
    }
    pubDiag() {
      const t = this.now(), kv = (o) => Object.entries(o).map(([key, value]) => ({ key, value: String(value) }));
      const cpu = 18 + (this.sup.mode === 'AUTO' ? 35 : 0) + rnd(-4, 4) + (this.mission.state === 'ANALYZE' ? 30 : 0);
      this.socT = (this.socT || 52) + ((48 + cpu * 0.32 + (this.thermalHot ? 18 : 0)) - (this.socT || 52)) * 0.08;
      const thr = this.socT >= 80 ? 0x40006 : this.socT >= 75 ? 0x40000 : 0;
      const st = (name, level, message, values, hw) => ({ level, name, message, hardware_id: hw || '', values: kv(values || {}) });
      const gw = (topic, hz, expected, dead) => {
        const f = dead ? 0 : hz * (1 + gauss() * 0.02);
        const bad = expected && (dead || Math.abs(f - expected) / expected > 0.2);
        return st(topic, bad ? 2 : 0, bad ? 'FPS OUT OF RANGE' : '', { frame_rate_node: f.toFixed(2), frame_rate_msg: f.toFixed(2), current_delay_from_realtime_ms: dead ? 'n/a' : (2 + rnd(0, 6)).toFixed(1), expected_frequency: expected, tolerance: 20, total_dropped_frames: dead ? 12 : 0 }, 'greenwave');
      };
      const rssi = -48 - Math.min(30, Math.hypot(this.pose.x - 1, this.pose.y - 1) * 3) + gauss();
      const status = [
        st('pi5: Power and thermal', this.socT >= 85 ? 2 : thr ? 1 : 0, this.socT >= 80 ? 'throttled now; SoC ' + this.socT.toFixed(0) + ' C' : this.socT >= 75 ? 'SoC ' + this.socT.toFixed(0) + ' C' : 'OK',
          { soc_temp_c: this.socT.toFixed(1), cpu_freq_mhz: this.socT >= 80 ? 1500 : 2400, throttled: '0x' + thr.toString(16), ext5v_v: (5.12 - (this.sup.mode === 'AUTO' ? 0.06 : 0) + gauss() * 0.01).toFixed(3), fan_rpm: Math.round(2000 + Math.max(0, this.socT - 50) * 120) }, 'Raspberry Pi 5'),
        st('pi5: Wi-Fi', rssi < -70 ? 1 : 0, rssi < -70 ? 'weak signal ' + rssi.toFixed(0) + ' dBm' : rssi.toFixed(0) + ' dBm', { iface: 'wlan0', signal_dbm: rssi.toFixed(0), ap_clients: 1 }, 'Raspberry Pi 5'),
        st('cpu_monitor_rsis: CPU Information', cpu > 90 ? 1 : 0, 'CPU Average ' + cpu.toFixed(2) + ' percent', { 'CPU Load Average': cpu.toFixed(2), 'CPU 0 Load': (cpu + 5).toFixed(2), 'CPU 1 Load': (cpu - 3).toFixed(2), 'CPU 2 Load': cpu.toFixed(2), 'CPU 3 Load': (cpu - 6).toFixed(2) }),
        st('ram_monitor_rsis: RAM Information', 0, 'RAM Average 31.40 percent', { 'RAM Load Average': (31.4 + rnd(-0.5, 0.5)).toFixed(2) }),
        st('hd_monitor_rsis: rsis HD Usage', 0, 'OK', { Path: '/data', 'Free Space': '96.1G', 'Total Space': '117.2G', 'Free Percent': '82' }),
        gw('/scan', 10, 10, this.lidarDead), gw('/oak/rgb/camera_info', 10, 10), gw('/oak/depth/camera_info', 10, 10), gw('/thermal/image', 2, 2),
        gw('/joint_states', 50, 0), gw('/range/tof_front', 25, 25), gw('/range/tof_rear', 25, 25), gw('/range/ultrasonic', 10, 10),
        gw('/odom', 50, 50), gw('/base/status', 10, 10),
      ];
      this.out(this.cfg.sub.diagnostics.topic, { header: hdr(t), status });
      this.out(this.cfg.sub.headDiag.topic, { header: hdr(t), status: [st('pan_tilt', 0, 'ok', { pan_deg: U.deg(this.head.pan).toFixed(1), tilt_deg: U.deg(this.head.tilt).toFixed(1), tilt_trim_us: '4', servo_temp_c: '34', servo_voltage_v: '6.0' }, 'pan-tilt head')] });
    }
    pubScan() {
      if (this.lidarDead) return;
      const p = this.pose, L = this.cfg.laser, n = 360, ranges = new Array(n);
      const lx = p.x + Math.cos(p.th) * L.x, ly = p.y + Math.sin(p.th) * L.x;
      for (let k = 0; k < n; k++) {
        const a = -Math.PI + k * 2 * Math.PI / n;
        const r = this.ray(lx, ly, p.th + L.yaw + a, 12);
        ranges[k] = r === null ? null : r + gauss() * 0.01;
      }
      this.out(this.cfg.sub.scan.topic, { header: hdr(this.now(), 'laser'), angle_min: -Math.PI, angle_max: Math.PI, angle_increment: 2 * Math.PI / n,
        range_min: 0.05, range_max: 12, ranges });
    }
    pubMap() {
      const G = this.grid, data = Array.from(G.g);
      this.out(this.cfg.sub.map.topic, { header: hdr(this.now(), 'map'), info: { resolution: RES, width: G.nx, height: G.ny,
        origin: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }, data });
    }

    // ---------------------------------------------------------------- synthetic images
    ensureCanvas() {
      if (this.cv) return;
      this.cv = document.createElement('canvas'); this.cv.width = 640; this.cv.height = 480;
      const tex = document.createElement('canvas'); tex.width = 1280; tex.height = 800;
      const g = tex.getContext('2d'), img = g.createImageData(1280, 800);
      for (let i = 0; i < img.data.length; i += 4) {
        const n = 118 + gauss() * 14 + (Math.random() < 0.01 ? -40 : 0);
        img.data[i] = n + 4; img.data[i + 1] = n + 2; img.data[i + 2] = n; img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      g.globalAlpha = 0.05; for (let k = 0; k < 400; k++) { g.fillStyle = Math.random() < 0.5 ? '#000' : '#fff'; g.beginPath(); g.arc(rnd(0, 1280), rnd(0, 800), rnd(2, 18), 0, 7); g.fill(); }
      g.globalAlpha = 1; this.tex = tex;
      this.crackPath = (seed, w, len) => { const pts = []; let x = 320 - len / 2, y = 240 + Math.sin(seed) * 40; for (let s = 0; s <= 40; s++) { pts.push([x, y]); x += len / 40; y += gauss() * 7; } return pts; };
    }
    drawCrack(g, c, scale) {
      const pts = this.crackPath(c.id * 7.3, c.max_width_mm, Math.min(560, c.length_mm * scale));
      g.strokeStyle = '#1b1915'; g.lineCap = 'round'; g.lineJoin = 'round';
      g.lineWidth = Math.max(1, c.max_width_mm * 3); g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
      g.lineWidth = Math.max(0.6, c.max_width_mm * 1.2); g.strokeStyle = '#000'; g.stroke();
    }
    pubCamera() {
      if (typeof document === 'undefined') return;
      this.ensureCanvas();
      const g = this.cv.getContext('2d'), p = this.pose, h = this.head;
      const ox = ((p.x * 180 + p.y * 120 + h.pan * 300) % 640 + 640) % 640, oy = ((h.tilt * 260) % 320 + 320) % 320;   // stays inside the 1280 x 800 texture
      g.drawImage(this.tex, ox, oy, 640, 480, 0, 0, 640, 480);
      const lit = h.leds ? 0.0 : 0.18; g.fillStyle = 'rgba(0,0,0,' + lit + ')'; g.fillRect(0, 0, 640, 480);
      const st = this.mission.state;
      if (this.pending && this.headAt && ['CAPTURE', 'ANALYZE'].includes(st)) this.drawCrack(g, Object.assign({ id: this.pending.id }, this.pending), 1.6);
      if (this.lastCrack && st === 'TAG') {          // detector overlay: box + measured width, as in the annotated image
        this.drawCrack(g, this.lastCrack, 1.6);
        const L = Math.min(560, this.lastCrack.length_mm * 1.6);
        g.strokeStyle = '#FF2A1F'; g.lineWidth = 2; g.strokeRect(320 - L / 2 - 14, 170, L + 28, 140);
        g.fillStyle = '#FF2A1F'; g.fillRect(320 - L / 2 - 14, 148, 190, 22);
        g.fillStyle = '#fff'; g.font = '700 13px sans-serif'; g.fillText('crack ' + this.lastCrack.max_width_mm.toFixed(2) + ' mm', 320 - L / 2 - 8, 164);
      }
      const v = g.createRadialGradient(320, 240, 160, 320, 240, 420); v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.45)');
      g.fillStyle = v; g.fillRect(0, 0, 640, 480);
      const url = this.cv.toDataURL('image/jpeg', 0.7);
      this.rxBytes += url.length;
      this.out(this.cfg.sub.rgb.topic, { header: hdr(this.now(), 'oak_rgb_optical'), format: 'jpeg', data: url.slice(url.indexOf(',') + 1) });
    }
    crackImage(c) {
      this.ensureCanvas();
      const cv = document.createElement('canvas'); cv.width = 320; cv.height = 240;
      const g = cv.getContext('2d'); g.drawImage(this.tex, rnd(0, 640), rnd(0, 320), 640, 480, 0, 0, 320, 240);
      g.save(); g.scale(0.5, 0.5); this.drawCrack(g, c, 1.6); g.restore();
      return cv.toDataURL('image/jpeg', 0.8);
    }
    thermalImage(hot) {
      if (typeof document === 'undefined') return '';
      if (!this.tc) { this.tc = document.createElement('canvas'); this.tc.width = 32; this.tc.height = 24; }
      const g = this.tc.getContext('2d'), img = g.createImageData(32, 24);
      for (let j = 0; j < 24; j++) for (let i = 0; i < 32; i++) {
        let T = 22 + 1.2 * Math.sin(i / 5 + this.t * 0.2) + gauss() * 0.25;
        if (hot) T += 13 * Math.exp(-((i - 16) ** 2 / 18 + (j - 12) ** 2 / 40));
        const k = U.clamp((T - 20) / 18, 0, 1), o = (j * 32 + i) * 4;   // inferno-like ramp
        img.data[o] = 255 * Math.min(1, k * 1.8); img.data[o + 1] = 255 * Math.max(0, k * 1.6 - 0.6); img.data[o + 2] = 255 * (k < 0.4 ? k * 1.5 : Math.max(0, 0.6 - (k - 0.4) * 1.5) + Math.max(0, k - 0.85) * 4);
        img.data[o + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      const u = this.tc.toDataURL('image/png'); return u.slice(u.indexOf(',') + 1);
    }

    bitNames(v, names) { return names.filter((_, i) => v & (1 << i)); }
    log(level, name, msg) { this.out(this.cfg.sub.rosout.topic, { stamp: stamp(this.now()), level, name, msg }); }

    // ---------------------------------------------------------------- inputs
    publish(topic, msg) {
      const P = this.cfg.pub;
      if (topic === P.teleop.topic) { this.tele = { v: msg.linear.x, w: msg.angular.z, t: this.t }; return true; }
      if (topic === P.head.topic) {
        const h = this.head; h.mode = msg.mode;
        if (msg.mode === 1) { h.panRate = msg.pan; h.tiltT = msg.tilt; h.velT = this.t; }
        else if (msg.mode === 2) { h.panT = 0; h.tiltT = U.rad(this.cfg.head.tiltParkDeg); h.leds = 0; h.mode = 0; }
        else { h.panT = msg.pan; h.tiltT = msg.tilt; }
        return true;
      }
      if (topic === P.leds.topic) { this.head.leds = msg.data; return true; }
      if (topic === P.initialPose.topic) {
        const p = msg.pose.pose, th = U.yawFromQuat(p.orientation);
        if (this.occ(p.position.x, p.position.y)) { this.log(30, 'slam_toolbox', 'initial pose is inside an obstacle: ignored (SIM)'); return true; }
        this.pose = { x: p.position.x, y: p.position.y, th }; this.log(20, 'slam_toolbox', `initial pose set (${p.position.x.toFixed(2)}, ${p.position.y.toFixed(2)}, ${U.deg(th).toFixed(0)}°)`); return true;
      }
      if (topic === P.goal.topic) {
        if (this.down) return true;
        const p = msg.pose; this.nav = [p.position.x, p.position.y, U.yawFromQuat(p.orientation)];
        if (this.missionActive()) { this.log(30, 'bt_navigator', 'goal rejected: mission running (SIM)'); this.nav = null; return true; }
        this.log(20, 'bt_navigator', `Begin navigating to (${this.nav[0].toFixed(2)}, ${this.nav[1].toFixed(2)})`);
        const n = 20, path = []; for (let i = 0; i <= n; i++) path.push({ pose: { position: { x: this.pose.x + (this.nav[0] - this.pose.x) * i / n, y: this.pose.y + (this.nav[1] - this.pose.y) * i / n, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } });
        this.out(this.cfg.sub.navPath.topic, { header: hdr(this.now(), 'map'), poses: path });
        if (this.sup.mode !== 'AUTO') this.log(30, 'safety_supervisor', 'Nav2 output ignored: mode is ' + this.sup.mode + ' (set AUTO)');
        return true;
      }
      return false;
    }
    callService(name, type, args) {
      const S = this.cfg.srv, b = this.base, m = this.mission;
      const ok = (message, extra) => Promise.resolve(Object.assign({ success: true, message }, extra || {}));
      const no = (message) => Promise.resolve({ success: false, message });
      return new Promise((r) => setTimeout(r, 60 + Math.random() * 80)).then(() => {
        switch (name) {
          case S.arm.name:
            if (!args.data) { b.state = 1; return ok('disarmed'); }
            if (!b.estop) return no('E-stop pressed: release it first');
            b.faults = 0; b.state = 2; this.armAt = this.t + 0.6; this.log(20, 'esp32', 'arm requested: ARMING'); return ok('arming');
          case S.rearm.name:
            if (!b.estop) return no('E-stop pressed: release it first');
            b.faults = 0; b.state = 2; this.armAt = this.t + 0.6; this.sup.mode = 'MANUAL'; this.log(20, 'safety_supervisor', 're-arm requested; mode MANUAL');
            return ok('re-arm requested; mode MANUAL');
          case S.setMode.name:
            if (!['MANUAL', 'AUTO', 'PAUSED'].includes(args.mode)) return no('unknown mode');
            this.sup.mode = args.mode; this.log(20, 'safety_supervisor', 'mode -> ' + args.mode); return ok('mode ' + args.mode);
          case S.missionStart.name: {
            if (this.sup.mode !== 'AUTO') return no('set mode AUTO first');
            if (b.state !== 3) return no('base not armed');
            const f = (args.mission_file || '').trim();
            if (f && this.ops) {
              const hit = [...this.ops.plans].find(([n, v]) => v.path === f || n === f);
              if (!hit) return no('cannot read mission file ' + f);
              this.usePlan(hit[1].plan, hit[0]);
            } else this.usePlan(this.demoPlan(), 'demo_room');
            m.total = this.waypoints.length; this.nav = null;
            m.id = 'M' + new Date().toISOString().slice(2, 16).replace(/[-:T]/g, '');
            m.wp = 0; m.pose = 0; m.cracks = 0; this.cracks = []; this.setMission('NAVIGATE', 'To waypoint 1/' + m.total);
            this.out(this.cfg.sub.cracks.topic, { header: hdr(this.now(), 'map'), cracks: [] });
            this.log(20, 'mission', 'mission ' + m.id + ' started: plan ' + this.planName + ', ' + m.total + ' waypoints'); return ok('started', { mission_id: m.id }); }
          case S.missionPause.name:
            if (['IDLE', 'DONE', 'ABORTED'].includes(m.state)) return no('no mission running');
            m.prev = m.state; this.setMission('PAUSED', 'Paused by operator'); this.log(30, 'mission', 'paused by operator'); return ok('paused');
          case S.missionResume.name:
            if (m.state !== 'PAUSED') return no('not paused');
            this.setMission(m.prev === 'NAVIGATE' || m.prev === 'RETURN' ? m.prev : 'SETTLE', 'Resumed'); return ok('resumed');
          case S.missionAbort.name:
            if (['IDLE', 'DONE', 'ABORTED'].includes(m.state)) return no('no mission running');
            this.setMission('ABORTED', 'Aborted by operator'); this.log(30, 'mission', 'aborted by operator');
            if (this.onMissionEnd) this.onMissionEnd({ id: m.id, plan: this.planName, state: 'ABORTED' }); return ok('aborted');
          case S.camMode.name:
            if (!['patrol', 'inspect'].includes(String(args.mode).toLowerCase())) return no('mode must be patrol or inspect');
            this.camMode = args.mode; this.log(20, 'oakd', 'camera mode ' + args.mode); return ok('camera ' + args.mode);
          case S.saveGraph.name: case S.saveImage.name: {
            if (this.slamMode !== 'mapping' && name === S.saveGraph.name) this.log(30, 'slam_toolbox', 'serializing in localization mode (map is updated in place)');
            const fn = name === S.saveGraph.name ? args.filename : (args.name && args.name.data);
            const nm = String(fn || '').split('/').pop();
            if (!nm) return Promise.resolve({ result: 255 });
            if (this.ops) this.ops.saveMap(nm);
            this.log(20, 'slam_toolbox', (name === S.saveGraph.name ? 'pose graph' : 'map image') + ' saved: ' + fn);
            return Promise.resolve(name === S.saveGraph.name ? { result: 0 } : { result: 0 }); }
          case S.navCancel.name:
            if (!this.nav) return Promise.resolve({ return_code: 1, goals_canceling: [] });
            this.nav = null; this.log(20, 'bt_navigator', 'Goal canceled'); this.out(this.cfg.sub.navPath.topic, { header: hdr(this.now(), 'map'), poses: [] });
            return Promise.resolve({ return_code: 0, goals_canceling: [{}] });
          case S.headPark.name: this.head.mode = 0; this.head.panT = 0; this.head.tiltT = U.rad(this.cfg.head.tiltParkDeg); this.head.leds = 0; return ok('parked');
          case S.capture.name: return ok('captured', { image_path: '/data/rsis/stills/manual_' + Date.now() + '.jpg', standoff_mm: 380 + rnd(-20, 20), width: 4208, height: 3120 });
          default: return no('mock: service not simulated');
        }
      });
    }

    // fault injection (mock panel)
    inject(what) {
      const b = this.base;
      if (what === 'estop') b.estop = !b.estop;
      if (what === 'person') { this.person = { d: 4.5, dir: 1 }; this.log(20, 'oakd', 'person detected at 4.5 m'); }
      if (what === 'battery') { this.drain = Math.min(0.95, this.drain + 0.25); this.log(30, 'esp32_bridge', 'SIM: motor pack drained 25 %'); }
      if (what === 'stall') this.stall = true;
      if (what === 'hot') { this.thermalHot = !this.thermalHot; }
      if (what === 'lidar') { this.lidarDead = !this.lidarDead; this.log(this.lidarDead ? 40 : 20, 'sllidar_node', this.lidarDead ? 'SIM: RPLIDAR C1 stopped (USB unplugged?)' : 'SIM: RPLIDAR C1 back'); }
    }
  }

  RSIS.MockLink = MockLink;
})();
