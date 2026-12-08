/* RSIS-AICD Telemetry - operations client.
 * Live: HTTP JSON to the robot's web_server (/api/...), same host as the media server. Changes carry the operator PIN
 *       in the X-RSIS-Token header; the server re-checks the PIN and the motion interlock on every request.
 * Mock: MockOps keeps maps, plans and runs in memory and drives the MockLink, so every control can be tried offline.
 */
(function () {
  const U = RSIS.U;

  class OpsClient {
    constructor(cfg, getLink) { this.cfg = cfg; this.getLink = getLink; this.mock = null; }
    get token() { return localStorage.getItem('rsis.pin') || ''; }
    set token(v) { if (v) localStorage.setItem('rsis.pin', v); else localStorage.removeItem('rsis.pin'); }
    useMock(m) { this.mock = m; }
    req(method, path, body) {
      if (this.mock) return this.mock.handle(method, path, body, this.token);
      const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 25000);
      return fetch(this.cfg.mediaBase + path, {
        method, signal: ctl.signal, cache: 'no-store',
        headers: method === 'POST' ? { 'Content-Type': 'application/json', 'X-RSIS-Token': this.token } : {},
        body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
      }).then((r) => r.json().catch(() => ({})).then((j) => {
        if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
        return j;
      }), (e) => { throw new Error(e.name === 'AbortError' ? 'robot did not answer (timeout)' : 'robot web server unreachable at ' + this.cfg.mediaBase); })
        .finally(() => clearTimeout(to));
    }
    get(p) { return this.req('GET', '/api/' + p); }
    post(p, b) { return this.req('POST', '/api/' + p, b); }
    downloadUrl(what, name) { return this.cfg.mediaBase + '/api/download/' + what + (name ? '/' + encodeURIComponent(name) : ''); }
    mediaUrl(rel) { return this.mock ? this.mock.media(rel) : this.cfg.mediaBase + '/media/' + rel.split('/').map(encodeURIComponent).join('/'); }
  }

  // ------------------------------------------------------------------ mock back end
  const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
  class MockOps {
    constructor(link, cfg) {
      this.link = link; this.cfg = cfg; this.pin = '1234'; this.svc = 'active'; this.env = { SLAM_MODE: 'localization', SLAM_MAP: '/data/rsis/maps/mock_room' };
      this.maps = [{ name: 'mock_room', modified: Date.now() / 1000 - 86400, size: 812345, has_image: true }];
      this.plans = new Map([['demo_room', { path: '/opt/rsis/share/rsis_bringup/missions/demo_room.yaml', source: 'bundled', plan: link.demoPlan() }]]);
      this.runs = []; this.journalLines = []; this.runCsv = {}; this.runHtml = {};
      link.onMissionEnd = (m) => this.addRun(m);
      this.jl('Started rsis-robot.service - RSIS-AICD robot software (SIMULATED).');
    }
    jl(t) { this.journalLines.push(new Date().toISOString().slice(0, 19) + '+00:00 rsis-pi5 ros2[1234]: ' + t); if (this.journalLines.length > 500) this.journalLines.shift(); }
    interlock() {
      const b = this.link.base, v = Math.abs(this.link.vel.v) + Math.abs(this.link.vel.w) * 0.2;
      if ([2, 3, 4].includes(b.state)) return `base is ${['BOOT', 'DISARMED', 'ARMING', 'ARMED', 'STOPPING'][b.state]}: disarm first`;
      if (v > 0.02) return 'robot is moving';
      return null;
    }
    media(rel) { return this.link.mediaUrl('/data/rsis/' + rel); }
    addRun(m) {
      const name = m.id + '_' + (m.plan || 'plan'), csv = ['id,waypoint,x_m,y_m,max_width_mm,length_mm,severity'];
      this.link.cracks.forEach((c) => csv.push([c.id, c.waypoint, c.position.x.toFixed(3), c.position.y.toFixed(3), c.max_width_mm.toFixed(3), c.length_mm.toFixed(0), c.severity].join(',')));
      const html = `<!doctype html><meta charset="utf-8"><title>${name}</title><body style="font:14px system-ui;margin:40px">` +
        `<h1>Mission ${m.id}</h1><p><b>SIMULATED</b> mock run, plan ${m.plan}. ${m.state}, ${this.link.cracks.length} cracks.</p><pre>${csv.join('\n')}</pre>`;
      this.runCsv[name] = csv.join('\n') + '\n'; this.runHtml[name] = html;
      this.link.media.set('/data/rsis/missions/' + name + '/report.html', URL.createObjectURL(new Blob([html], { type: 'text/html' })));
      this.link.media.set('/data/rsis/missions/' + name + '/cracks.csv', URL.createObjectURL(new Blob([csv.join('\n')], { type: 'text/csv' })));
      this.runs.unshift({ name, modified: Date.now() / 1000, report: `missions/${name}/report.html`, cracks: `missions/${name}/cracks.csv`, cracks_found: this.link.cracks.length, state: m.state });
      this.jl(`[mission_node]: report written to /data/rsis/missions/${name}`);
    }
    restart(why) {
      this.svc = 'activating'; this.jl('Stopping rsis-robot.service (' + why + ')');
      this.link.restartStack(this.env, () => { this.svc = 'active'; this.jl('Started rsis-robot.service.'); });
    }
    handle(method, path, body, token) {
      const fail = (status, msg) => Promise.reject(Object.assign(new Error(msg), { status }));
      const wait = (v) => new Promise((r) => setTimeout(() => r(v), 120 + Math.random() * 150));
      const p = path.replace(/^\/api\//, '').split('?')[0].split('/');
      if (method === 'GET') {
        if (p[0] === 'status') return wait({ robot_service: this.svc, env: Object.assign({}, this.env), disk_free_gb: 41.7, time: Date.now() / 1000, interlock: this.interlock() });
        if (p[0] === 'maps') return wait(this.maps.slice());
        if (p[0] === 'plans' && p.length === 1) return wait([...this.plans].map(([name, v]) => ({ name, path: v.path, source: v.source, waypoints: v.plan.waypoints.length, modified: Date.now() / 1000 })));
        if (p[0] === 'plans') { const v = this.plans.get(p[1]); return v ? wait({ path: v.path, plan: v.plan }) : fail(404, 'no such plan'); }
        if (p[0] === 'runs') return wait(this.runs.slice());
        if (p[0] === 'journal') return wait({ text: this.journalLines.slice(-200).join('\n') });
        return fail(404, 'unknown endpoint');
      }
      if (token !== this.pin) return fail(401, 'wrong or missing operator PIN (mock PIN is 1234)');
      if (p[0] === 'auth') return wait({ ok: true });
      if (p[0] === 'plans') {
        if (!NAME.test(p[1] || '')) return fail(400, 'name: letters, digits, _ and - only');
        const plan = body.plan; if (!plan || !Array.isArray(plan.waypoints) || !plan.waypoints.length) return fail(400, 'plan has no waypoints');
        const path2 = '/data/rsis/mission_plans/' + p[1] + '.yaml';
        this.plans.set(p[1], { path: path2, source: 'saved', plan: Object.assign({}, plan, { mission_id: p[1] }) }); this.jl('plan saved ' + path2);
        return wait({ path: path2 });
      }
      if (p[0] === 'slam') {
        if (!['mapping', 'localization'].includes(body.mode)) return fail(400, 'mode must be mapping or localization');
        if (body.mode === 'localization' && !this.maps.some((m) => m.name === body.map)) return fail(404, `map ${body.map} not found`);
        const why = this.interlock(); if (why) return fail(409, why);
        this.env = { SLAM_MODE: body.mode, SLAM_MAP: body.mode === 'mapping' ? '' : '/data/rsis/maps/' + body.map };
        this.restart('SLAM ' + body.mode); return wait({ mode: body.mode, map: this.env.SLAM_MAP });
      }
      if (p[0] === 'command') {
        const c = p[1];
        if (!['robot_start', 'robot_stop', 'robot_restart', 'reboot', 'poweroff'].includes(c)) return fail(400, 'unknown command');
        if (c !== 'robot_start') { const why = this.interlock(); if (why) return fail(409, why); }
        if (c === 'robot_stop') { this.svc = 'inactive'; this.jl('Stopped rsis-robot.service.'); this.link.stackDown(true); }
        else if (c === 'robot_start') { if (this.svc !== 'active') this.restart('start'); }
        else if (c === 'robot_restart') this.restart('restart');
        else { this.jl(`SIM: ${c} requested (the mock does not power anything off)`); }
        return wait({ result: 'ok' });
      }
      return fail(404, 'unknown endpoint');
    }
    /** Mock of /api/download/...: same zip layout as the robot, built in the browser (all files SIMULATED). */
    downloadZip(what, name) {
      const files = [], txt = (n, t) => files.push({ name: n, data: t });
      const runFiles = (r) => {
        const csv = this.runCsv[r.name] || 'id\n', html = this.runHtml[r.name] || '';
        txt(`${r.name}/report.html`, html); txt(`${r.name}/cracks.csv`, csv); txt(`${r.name}/mission.json`, JSON.stringify({ state: r.state, cracks_found: r.cracks_found, simulated: true }, null, 1));
      };
      const logs = () => { txt('logs/rsis-robot.journal.txt', this.journalLines.join('\n') + '\n'); txt('logs/rsis-ops.journal.txt', 'SIMULATED rsis-ops journal\n'); };
      const day = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      if (what === 'run') { const r = this.runs.find((x) => x.name === name); if (!r) return; runFiles(r); U.downloadBlob(`rsis_${name}.zip`, U.zip(files)); return; }
      if (what === 'logs') { logs(); U.downloadBlob(`rsis_logs_${day}.zip`, U.zip(files)); return; }
      const keep = files; this.runs.forEach((r) => { const f0 = keep.length; runFiles(r); for (let i = f0; i < keep.length; i++) keep[i].name = 'missions/' + keep[i].name; });
      [...this.plans].forEach(([n, v]) => txt(`mission_plans/${n}.json`, JSON.stringify(v.plan, null, 1)));
      this.maps.forEach((m) => txt(`maps/${m.name}.txt`, 'SIMULATED map placeholder\n'));
      txt('robot.env', `SLAM_MODE=${this.env.SLAM_MODE}\nSLAM_MAP=${this.env.SLAM_MAP}\n`); logs();
      U.downloadBlob(`rsis_all_${day}.zip`, U.zip(files));
    }
    saveMap(name) {   // called by the mock slam_toolbox services
      const i = this.maps.findIndex((m) => m.name === name), e = { name, modified: Date.now() / 1000, size: 700000 + Math.round(Math.random() * 2e5), has_image: true };
      if (i >= 0) this.maps[i] = e; else this.maps.push(e);
    }
  }

  RSIS.OpsClient = OpsClient; RSIS.MockOps = MockOps;
  void U;
})();
