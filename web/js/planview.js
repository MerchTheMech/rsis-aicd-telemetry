/* RSIS-AICD Telemetry - plan view (map frame, +X right, +Y up on screen).
 * Draws: map, driven path (optionally coloured by signal), LiDAR points, robot, camera direction, cracks, planned lines. Drag = move, wheel or pinch = zoom.
 */
(function () {
  const U = RSIS.U;

  class PlanView {
    constructor(cv, cfg) {
      this.cv = cv; this.cfg = cfg; this.scale = 60; this.cx = 0; this.cy = 0; this.follow = true;
      this.robot = null; this.shown = null; this.scan = null; this.cracks = []; this.trail = []; this.mapImg = null; this.map = null; this.pan = 0;
      this.pointers = new Map();
      // tools: pan | pose | goal | wall. A press-drag in pose/goal/wall makes an arrow or a line in map metres.
      this.tool = 'pan'; this.drag = null; this.segs = []; this.path = null; this.goal = null; this.wps = []; this.signal = null; this.bySignal = false; this.compact = false;
      const toMap = (e) => { const r = cv.getBoundingClientRect(); return [this.cx + (e.clientX - r.left - r.width / 2) / this.scale, this.cy - (e.clientY - r.top - r.height / 2) / this.scale]; };
      cv.addEventListener('pointerdown', (e) => {
        cv.setPointerCapture(e.pointerId);
        if (this.tool !== 'pan' && e.isPrimary) { const m = toMap(e); this.drag = { a: m, b: m }; return; }
        this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      });
      cv.addEventListener('pointermove', (e) => {
        if (this.drag) { this.drag.b = toMap(e); return; }
        const p = this.pointers.get(e.pointerId); if (!p) return;
        if (this.pointers.size === 1) { this.cx -= (e.clientX - p[0]) / this.scale; this.cy += (e.clientY - p[1]) / this.scale; this.setFollow(false); }
        else if (this.pointers.size === 2) {
          const [a, b] = [...this.pointers.values()], d0 = Math.hypot(a[0] - b[0], a[1] - b[1]);
          this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
          const [c, d] = [...this.pointers.values()], d1 = Math.hypot(c[0] - d[0], c[1] - d[1]);
          if (d0 > 0) this.scale = U.clamp(this.scale * d1 / d0, 8, 400);
          return;
        }
        this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      });
      const up = (e) => {
        this.pointers.delete(e.pointerId);
        if (!this.drag) return;
        const d = this.drag; this.drag = null;
        if (e.type === 'pointercancel') return;
        const [x0, y0] = d.a, [x1, y1] = d.b, L = Math.hypot(x1 - x0, y1 - y0);
        if (this.tool === 'wall') { if (L > 0.3) this.onTool && this.onTool('wall', { x0, y0, x1, y1 }); }
        else this.onTool && this.onTool(this.tool, { x: x0, y: y0, th: L > 0.05 ? Math.atan2(y1 - y0, x1 - x0) : (this.robot ? this.robot.th : 0) });
      };
      cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
      cv.addEventListener('wheel', (e) => { e.preventDefault(); this.scale = U.clamp(this.scale * Math.exp(-e.deltaY * 0.0015), 8, 400); }, { passive: false });
      let last = 0; const loop = (t) => { if (cv.offsetParent && (t - last > 45 || this.drag || this.pointers.size)) { last = t; this.draw(); } requestAnimationFrame(loop); };   // 20 frames a second are enough and spare the battery
      requestAnimationFrame(loop);
    }
    setTool(t) { this.tool = t; this.drag = null; this.cv.style.cursor = t === 'pan' ? 'grab' : 'crosshair'; }
    setFollow(f) { this.follow = f; this.onFollow && this.onFollow(f); }
    setRobot(x, y, th) {
      this.robot = { x, y, th };
      const last = this.trail[this.trail.length - 1];
      if (!last || Math.hypot(last[0] - x, last[1] - y) > 0.04) { this.trail.push([x, y, this.signal]); if (this.trail.length > 5000) this.trail.shift(); }
    }
    setMap(m) {
      const w = m.info.width, h = m.info.height; if (!w || !h) return;
      const c = this.mapImg || document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d'), img = g.createImageData(w, h), css = getComputedStyle(document.documentElement);
      const hex = (s) => { s = s.trim().replace('#', ''); if (s.length === 3) s = s.split('').map((q) => q + q).join(''); return [0, 2, 4].map((i) => parseInt(s.substr(i, 2), 16)); };
      const free = hex(css.getPropertyValue('--map-free')), occ = hex(css.getPropertyValue('--map-occ')), unk = hex(css.getPropertyValue('--map-unk'));
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const v = m.data[j * w + i], col = v < 0 ? unk : v > 50 ? occ : free, o = ((h - 1 - j) * w + i) * 4;   // flip: row 0 is the bottom
        img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 255;
      }
      g.putImageData(img, 0, 0); this.mapImg = c;
      this.map = { w, h, res: m.info.resolution, ox: m.info.origin.position.x, oy: m.info.origin.position.y, raw: m };
      if (!this.fitted && this.cv.offsetParent) { const f = this.follow; this.fit(); this.fitted = true; this.setFollow(f); }
    }
    refreshTheme() { if (this.map) this.setMap(this.map.raw); }
    fit() {
      const r = this.cv.getBoundingClientRect(); if (!r.width) return;
      if (this.map) {
        const W = this.map.w * this.map.res, H = this.map.h * this.map.res;
        this.scale = Math.min(r.width / W, r.height / H) * 0.92; this.cx = this.map.ox + W / 2; this.cy = this.map.oy + H / 2;
      } else if (this.robot) { this.cx = this.robot.x; this.cy = this.robot.y; this.scale = 60; }
      this.setFollow(false);
    }

    draw() {
      const cv = this.cv, dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
      if (!w || !h) return;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      const g = cv.getContext('2d'), css = getComputedStyle(document.documentElement), col = (n) => css.getPropertyValue(n).trim();
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      // smooth robot pose (critically damped toward the latest message)
      if (this.robot) {
        if (!this.shown) this.shown = Object.assign({}, this.robot);
        const k = 0.4, s = this.shown, r = this.robot;
        s.x += (r.x - s.x) * k; s.y += (r.y - s.y) * k;
        s.th += Math.atan2(Math.sin(r.th - s.th), Math.cos(r.th - s.th)) * k;
        if (this.follow) { this.cx += (s.x - this.cx) * 0.3; this.cy += (s.y - this.cy) * 0.3; }
      }
      const S = this.scale, X = (x) => w / 2 + (x - this.cx) * S, Y = (y) => h / 2 - (y - this.cy) * S;
      // occupancy grid
      if (this.mapImg) {
        g.imageSmoothingEnabled = false;
        const m = this.map; g.drawImage(this.mapImg, X(m.ox), Y(m.oy + m.h * m.res), m.w * m.res * S, m.h * m.res * S);
      }
      // driven path; with bySignal each piece has the level of the signal margin measured there (0 good, 1 weak, 2 almost lost)
      if (this.trail.length > 1) {
        const C3 = [col('--ok'), col('--warn'), col('--crit')]; g.lineWidth = this.bySignal ? 4 : 1.5; g.lineCap = 'round';
        let i = 1;
        while (i < this.trail.length) {
          const lv = this.bySignal ? this.trail[i][2] : null; g.strokeStyle = lv === null || lv === undefined ? col('--muted') : C3[lv];
          g.beginPath(); g.moveTo(X(this.trail[i - 1][0]), Y(this.trail[i - 1][1]));
          while (i < this.trail.length && (!this.bySignal || (this.trail[i][2] ?? null) === (lv ?? null))) { g.lineTo(X(this.trail[i][0]), Y(this.trail[i][1])); i++; }
          g.stroke();
        }
        g.lineCap = 'butt';
      }
      const s = this.shown;
      if (s) {
        // LiDAR points (scan in the laser frame -> robot -> map)
        if (this.scan) {
          const L = this.cfg.laser, sc = this.scan, c = Math.cos(s.th), sn = Math.sin(s.th);
          g.fillStyle = col('--scan');
          for (let i = 0; i < sc.ranges.length; i++) {
            const r = sc.ranges[i]; if (U.num(r) === null || r < sc.range_min || r > sc.range_max) continue;
            const a = sc.angle_min + i * sc.angle_increment + L.yaw, lx = L.x + r * Math.cos(a), ly = L.y + r * Math.sin(a);
            g.fillRect(X(s.x + c * lx - sn * ly) - 1.2, Y(s.y + sn * lx + c * ly) - 1.2, 2.4, 2.4);
          }
        }
        // head direction cone
        const ha = s.th + this.pan;
        g.fillStyle = col('--ink'); g.globalAlpha = .13; g.beginPath(); g.moveTo(X(s.x), Y(s.y));
        const fov = U.rad(69 / 2), rr = 1.2;   // OAK-D Lite RGB HFOV ~69 deg
        g.arc(X(s.x), Y(s.y), rr * S, -(ha + fov), -(ha - fov)); g.closePath(); g.fill(); g.globalAlpha = 1;
        // footprint
        const fp = this.cfg.footprint;
        g.save(); g.translate(X(s.x), Y(s.y)); g.rotate(-s.th);
        g.fillStyle = col('--ink'); g.globalAlpha = .9; const K = Math.max(S, 36); g.fillRect(-fp.length / 2 * K, -fp.width / 2 * K, fp.length * K, fp.width * K);
        g.globalAlpha = 1; g.fillStyle = col('--bg'); g.beginPath();
        const L2 = fp.length / 2 * K, W2 = fp.width / 2 * K;
        g.moveTo(L2 * .85, 0); g.lineTo(L2 * .1, -W2 * .55); g.lineTo(L2 * .1, W2 * .55); g.closePath(); g.fill();
        g.restore();
      }
      // Nav2 global path, goal, planned inspection lines and waypoints
      if (this.path && this.path.length > 1) {
        g.strokeStyle = col('--ok'); g.lineWidth = 2; g.globalAlpha = .8; g.beginPath();
        this.path.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)))); g.stroke(); g.globalAlpha = 1;
      }
      const arrow = (x, y, th, c, dash) => {
        g.strokeStyle = c; g.fillStyle = c; g.lineWidth = 2.5; g.setLineDash(dash ? [5, 4] : []);
        const ex = X(x) + Math.cos(th) * 26, ey = Y(y) - Math.sin(th) * 26;
        g.beginPath(); g.arc(X(x), Y(y), 5, 0, Math.PI * 2); g.stroke(); g.beginPath(); g.moveTo(X(x), Y(y)); g.lineTo(ex, ey); g.stroke(); g.setLineDash([]);
        g.beginPath(); g.moveTo(ex, ey); g.lineTo(ex - Math.cos(th - .45) * 9, ey + Math.sin(th - .45) * 9); g.lineTo(ex - Math.cos(th + .45) * 9, ey + Math.sin(th + .45) * 9); g.closePath(); g.fill();
      };
      if (this.goal) arrow(this.goal.x, this.goal.y, this.goal.th, col('--ok'));
      this.segs.forEach((sg, k) => {
        const nx = -(sg.y1 - sg.y0), ny = sg.x1 - sg.x0, L = Math.hypot(nx, ny) || 1, sd = sg.side === 'left' ? 1 : -1, off = (sg.standoff || 0.45) * sd;
        g.strokeStyle = col('--warn'); g.lineWidth = 2; g.setLineDash([6, 4]); g.beginPath(); g.moveTo(X(sg.x0), Y(sg.y0)); g.lineTo(X(sg.x1), Y(sg.y1)); g.stroke(); g.setLineDash([]);
        g.lineWidth = 4; g.globalAlpha = .6; g.beginPath();   // the wall, stand-off metres to the chosen side
        g.moveTo(X(sg.x0 + nx / L * off), Y(sg.y0 + ny / L * off)); g.lineTo(X(sg.x1 + nx / L * off), Y(sg.y1 + ny / L * off)); g.stroke(); g.globalAlpha = 1;
        g.fillStyle = col('--warn'); g.font = '700 10px Archivo, sans-serif'; g.textAlign = 'center'; g.fillText('S' + (k + 1), X(sg.x0) - 8, Y(sg.y0) - 8);
      });
      this.wps.forEach((w) => { g.fillStyle = col('--warn'); g.beginPath(); g.arc(X(w.x), Y(w.y), 3.5, 0, Math.PI * 2); g.fill(); });
      if (this.drag) {
        const [x0, y0] = this.drag.a, [x1, y1] = this.drag.b;
        if (this.tool === 'wall') { g.strokeStyle = col('--warn'); g.lineWidth = 2; g.setLineDash([6, 4]); g.beginPath(); g.moveTo(X(x0), Y(y0)); g.lineTo(X(x1), Y(y1)); g.stroke(); g.setLineDash([]);
          g.fillStyle = col('--ink'); g.font = '600 10px Archivo, sans-serif'; g.textAlign = 'left'; g.fillText(Math.hypot(x1 - x0, y1 - y0).toFixed(2) + ' m', X(x1) + 8, Y(y1)); }
        else arrow(x0, y0, Math.atan2(y1 - y0, x1 - x0), this.tool === 'goal' ? col('--ok') : col('--crit'), true);
      }
      // crack pins
      this.cracks.forEach((c) => {
        const p = c.position; if (!p) return;
        const sev = c.severity || 'unknown', px = X(p.x), py = Y(p.y);
        g.fillStyle = sev === 'wide' ? col('--crit') : sev === 'medium' ? col('--warn') : col('--ink');
        g.strokeStyle = col('--bg'); g.lineWidth = 2;
        g.beginPath(); g.moveTo(px, py); g.arc(px, py - 11, 6, Math.PI * 0.75, Math.PI * 0.25); g.closePath(); g.fill(); g.stroke();
        g.fillStyle = col('--bg'); g.font = '700 8px Archivo, sans-serif'; g.textAlign = 'center'; g.fillText(String(c.id), px, py - 8.5);
      });
      // scale bar
      const bar = [0.5, 1, 2, 5, 10].find((m) => m * S > 50) || 10;
      g.strokeStyle = col('--ink'); g.lineWidth = 2; g.beginPath(); g.moveTo(w - 14 - bar * S, h - 12); g.lineTo(w - 14, h - 12); g.stroke();
      g.fillStyle = col('--muted'); g.font = '600 10px Archivo, sans-serif'; g.textAlign = 'right'; g.fillText(bar + ' m', w - 14, h - 17);
    }
  }
  RSIS.PlanView = PlanView;
})();
