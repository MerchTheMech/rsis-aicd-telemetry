/* RSIS-AICD Telemetry - widgets: joystick pad, sparkline, toasts. */
(function () {
  const U = RSIS.U;

  /** Press-and-hold pad. onMove(x, y) with x right, y up in -1..1 while held; onRelease() when let go.
   *  Releases on pointerup, pointercancel, lost capture, window blur and page hide (dead-man behaviour). */
  class Pad {
    constructor(el, knob, opts) {
      this.el = el; this.knob = knob; this.o = opts; this.active = false; this.x = 0; this.y = 0;
      el.addEventListener('pointerdown', (e) => { if (this.o.enabled && !this.o.enabled()) { this.o.onBlocked && this.o.onBlocked(); return; }
        el.setPointerCapture(e.pointerId); this.pid = e.pointerId; this.active = true; el.classList.add('active'); this.move(e); });
      el.addEventListener('pointermove', (e) => { if (this.active && e.pointerId === this.pid) this.move(e); });
      const end = () => this.release();
      el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end); el.addEventListener('lostpointercapture', end);
      window.addEventListener('blur', end); document.addEventListener('visibilitychange', () => { if (document.hidden) end(); });
    }
    move(e) {
      const r = this.el.getBoundingClientRect(), R = Math.min(r.width, r.height) * 0.39;
      let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      const d = Math.hypot(dx, dy); if (d > R) { dx *= R / d; dy *= R / d; }
      this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.x = dx / R; this.y = -dy / R; this.o.onMove(this.x, this.y);
    }
    /** Show an externally driven position (keyboard) without capturing the pointer. */
    show(x, y) {
      if (this.active) return;
      const r = this.el.getBoundingClientRect(), R = Math.min(r.width, r.height) * 0.39;
      this.knob.style.transform = `translate(${x * R}px, ${-y * R}px)`;
    }
    release() {
      if (!this.active) return;
      this.active = false; this.x = this.y = 0; this.el.classList.remove('active'); this.knob.style.transform = '';
      this.o.onRelease();
    }
  }

  /** Sparkline of the last N seconds, with optional horizontal limit lines. */
  function spark(cv, pts, opt) {
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if (!w) return;
    if (cv.width !== w * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const css = getComputedStyle(document.documentElement);
    const t1 = performance.now() / 1000, first = pts.length ? pts[0][0] : t1, lo = opt.min, hi = opt.max;
    const t0 = Math.max(t1 - opt.span, Math.min(first, t1 - 20)), span = t1 - t0;   // grow the window until it reaches opt.span
    const X = (t) => (t - t0) / span * w, Y = (v) => h - 2 - (v - lo) / (hi - lo) * (h - 4);
    (opt.lines || []).forEach(([v, col]) => { g.strokeStyle = css.getPropertyValue(col); g.globalAlpha = .7; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(0, Y(v)); g.lineTo(w, Y(v)); g.stroke(); });
    g.setLineDash([]); g.globalAlpha = 1;
    const p = pts.filter((q) => q[0] >= t0 && U.num(q[1]) !== null);
    if (p.length < 2) return;
    const ink = css.getPropertyValue('--ink');
    const grad = g.createLinearGradient(0, 0, 0, h); grad.addColorStop(0, ink.trim() ? 'rgba(128,128,128,.25)' : '#888'); grad.addColorStop(1, 'rgba(128,128,128,0)');
    g.beginPath(); p.forEach(([t, v], i) => (i ? g.lineTo(X(t), Y(v)) : g.moveTo(X(t), Y(v))));
    g.strokeStyle = ink; g.lineWidth = 1.5; g.stroke();
    g.lineTo(X(p[p.length - 1][0]), h); g.lineTo(X(p[0][0]), h); g.closePath(); g.fillStyle = grad; g.fill();
  }

  function toast(text, kind) {
    const box = document.getElementById('toasts'), el = document.createElement('div');
    el.className = 'toast' + (kind === 'err' ? ' err' : ''); el.textContent = text; box.appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, kind === 'err' ? 4200 : 2600);
  }

  RSIS.Pad = Pad; RSIS.spark = spark; RSIS.toast = toast;
})();
