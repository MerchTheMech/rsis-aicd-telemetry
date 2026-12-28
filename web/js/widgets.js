/* RSIS-AICD Telemetry - widgets: joystick pad, line chart, toasts. */
(function () {
  const U = RSIS.U;

  /** Press-and-hold pad. onMove(x, y) with x right, y up in -1..1 while held; onRelease() when let go.
   *  Releases on pointerup, pointercancel, lost capture, window blur and page hide (dead-man behaviour). */
  class Pad {
    constructor(el, knob, opts) {
      this.el = el; this.knob = knob; this.o = opts; this.active = false; this.x = 0; this.y = 0;
      el.addEventListener('pointerdown', (e) => { if (this.o.enabled && !this.o.enabled()) return;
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

  /** One line over the last `span` seconds with its scale and one limit. pts: [[t in s, value]]. o: {span, min, max, limit, unit} */
  function chart(cv, pts, o) {
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d'), css = getComputedStyle(document.documentElement), col = (n) => css.getPropertyValue(n).trim();
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const L = 34, t1 = performance.now() / 1000, X = (t) => L + (1 - (t1 - t) / o.span) * (w - L), Y = (v) => 6 + (o.max - U.clamp(v, o.min, o.max)) / (o.max - o.min) * (h - 12);
    g.font = '11px Archivo, sans-serif'; g.fillStyle = col('--muted'); g.textBaseline = 'middle'; g.fillText(String(o.max), 0, 7); g.fillText(String(o.limit), 0, Y(o.limit));
    g.lineWidth = 1; g.strokeStyle = col('--crit'); g.beginPath(); g.moveTo(L, Y(o.limit)); g.lineTo(w, Y(o.limit)); g.stroke();
    g.strokeStyle = col('--ink'); g.lineWidth = 1.75; g.lineJoin = 'round'; g.beginPath(); let pen = false;
    pts.forEach(([t, v]) => { if (t1 - t > o.span) return; if (U.num(v) === null) { pen = false; return; } if (pen) g.lineTo(X(t), Y(v)); else g.moveTo(X(t), Y(v)); pen = true; }); g.stroke();
  }

  function toast(text, kind) {
    const box = document.getElementById('toasts'), dup = [...box.children].find((c) => c.textContent === text), el = document.createElement('div');
    if (dup) dup.remove(); while (box.children.length > 2) box.firstChild.remove();
    el.className = 'toast' + (kind === 'err' ? ' err' : ''); el.textContent = text; box.appendChild(el);
    setTimeout(() => el.remove(), kind === 'err' ? 6000 : 3000);
  }

  RSIS.Pad = Pad; RSIS.chart = chart; RSIS.toast = toast;
})();
