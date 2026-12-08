/* RSIS-AICD Telemetry - minimal rosbridge v2 client (no dependencies, works offline).
 * Protocol: RobotWebTools rosbridge_suite, ROSBRIDGE_PROTOCOL.md (ops: subscribe, advertise, publish, call_service).
 * Keeps subscriptions and advertisements across reconnects. Emits 'status' {state, rtt}.
 */
(function () {
  const U = RSIS.U;

  class RosLink {
    constructor(cfg) {
      this.cfg = cfg; this.ws = null; this.url = null; this.state = 'offline';
      this.subs = new Map();      // topic -> {type, opts, cbs:Set}
      this.ads = new Map();       // topic -> type
      this.calls = new Map();     // id -> {resolve, reject, timer}
      this.listeners = {}; this.seq = 0; this.backoff = cfg.reconnectMinMs; this.rtt = null;
      this.rx = 0; this.rxBytes = 0; this.mode = 'live';
    }
    on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    emit(ev, a) { (this.listeners[ev] || []).forEach((f) => f(a)); }
    setState(s) { if (s !== this.state) { this.state = s; this.emit('status', { state: s, rtt: this.rtt }); } }

    connect(url) {
      this.url = url; this.wanted = true; this.open();
    }
    disconnect() {
      this.wanted = false; clearTimeout(this.retryT); clearTimeout(this.connT); clearInterval(this.pingT);
      if (this.ws) { try { this.ws.close(); } catch (e) { /* ignore */ } }
      this.ws = null; this.setState('offline');
    }
    open() {
      clearTimeout(this.retryT); clearTimeout(this.connT);
      this.setState('connecting');
      let ws;
      try { ws = new WebSocket(this.url); } catch (e) { this.scheduleRetry(); return; }
      this.ws = ws; this.lastRx = performance.now(); this.pingFails = 0;
      // a host that never answers (wrong IP, mDNS not resolving) can leave the socket CONNECTING for a long time
      this.connT = setTimeout(() => { if (this.ws === ws && ws.readyState === 0) this.drop(ws); }, this.cfg.connectTimeoutMs || 6000);
      ws.onopen = () => {
        if (this.ws !== ws) { try { ws.close(); } catch (e) { /* stale socket */ } return; }
        clearTimeout(this.connT);
        this.backoff = this.cfg.reconnectMinMs;
        this.setState('live');
        for (const [topic, type] of this.ads) this.sendAdvertise(topic, type);
        for (const [topic, s] of this.subs) this.sendSubscribe(topic, s);
        clearInterval(this.pingT);
        this.pingT = setInterval(() => this.ping(), this.cfg.pingPeriodMs); this.ping();
      };
      ws.onmessage = (ev) => { if (this.ws !== ws) return; this.lastRx = performance.now(); this.onMessage(ev.data); };
      ws.onclose = () => { if (this.ws === ws) this.lost(); };   // a socket we already dropped or replaced is ignored
      ws.onerror = () => { /* onclose follows */ };
    }
    // the current socket is gone: fail pending calls, show CONNECTING, retry with back-off
    lost() {
      clearInterval(this.pingT); clearTimeout(this.connT);
      for (const [, c] of this.calls) { clearTimeout(c.timer); c.reject(new Error('connection closed')); }
      this.calls.clear();
      this.ws = null; this.rtt = null; this.pingFails = 0;
      this.setState(this.wanted ? 'connecting' : 'offline');
      if (this.wanted) this.scheduleRetry();
    }
    // give up on a socket without waiting for the TCP close (a silent Wi-Fi drop can take minutes to time out)
    drop(ws) {
      if (this.ws !== ws) return;
      this.lost();
      try { ws.close(); } catch (e) { /* ignore */ }
    }
    scheduleRetry() {
      clearTimeout(this.retryT);
      this.retryT = setTimeout(() => this.open(), this.backoff);
      this.backoff = Math.min(this.cfg.reconnectMaxMs, this.backoff * 1.7);
    }
    isOpen() { return this.ws && this.ws.readyState === 1; }
    send(obj) { if (this.isOpen()) { this.ws.send(JSON.stringify(obj)); return true; } return false; }
    congested() { return !this.isOpen() || this.ws.bufferedAmount > this.cfg.sendBufferLimit; }

    onMessage(data) {
      this.rx++; this.rxBytes += data.length || 0;
      let m; try { m = U.parseRosJson(data); } catch (e) { return; }
      if (m.op === 'publish') {
        const s = this.subs.get(m.topic);
        if (s) s.cbs.forEach((cb) => { try { cb(m.msg); } catch (e) { console.error(e); } });
      } else if (m.op === 'service_response') {
        const c = this.calls.get(m.id);
        if (!c) return;
        clearTimeout(c.timer); this.calls.delete(m.id);
        if (m.result === false) c.reject(new Error(typeof m.values === 'string' ? m.values : 'service call failed'));
        else c.resolve(m.values || {});
      } else if (m.op === 'status' && m.level === 'error') {
        this.emit('rosbridge-error', m.msg);
      }
    }

    sendSubscribe(topic, s) {
      const o = { op: 'subscribe', id: 'sub:' + topic, topic, type: s.type };
      if (s.opts.throttle) o.throttle_rate = s.opts.throttle;
      if (s.opts.queue) o.queue_length = s.opts.queue;
      this.send(o);
    }
    subscribe(topic, type, opts, cb) {
      let s = this.subs.get(topic);
      if (!s) { s = { type, opts: opts || {}, cbs: new Set() }; this.subs.set(topic, s); if (this.isOpen()) this.sendSubscribe(topic, s); }
      s.cbs.add(cb);
    }

    sendAdvertise(topic, type) {
      // Volatile, depth 1: rosbridge's default publisher QoS is transient_local depth 100, which would replay old
      // drive commands to a late-joining subscriber. 'qos' needs protocol 2.1; older servers ignore it (VERIFY version).
      this.send({ op: 'advertise', id: 'adv:' + topic, topic, type, latch: false, queue_size: 1,
        qos: { history: 'keep_last', depth: 1, reliability: 'reliable', durability: 'volatile' } });
    }
    advertise(topic, type) { if (!this.ads.has(topic)) { this.ads.set(topic, type); if (this.isOpen()) this.sendAdvertise(topic, type); } }
    publish(topic, msg) { return this.send({ op: 'publish', topic, msg }); }

    callService(name, type, args, timeoutMs) {
      return new Promise((resolve, reject) => {
        if (!this.isOpen()) { reject(new Error('not connected')); return; }
        const id = 'call:' + (++this.seq);
        const timer = setTimeout(() => { this.calls.delete(id); reject(new Error('timeout')); }, timeoutMs || 5000);
        this.calls.set(id, { resolve, reject, timer });
        this.send({ op: 'call_service', id, service: name, args: args || {}, timeout: (timeoutMs || 5000) / 1000 });   // type is resolved by the server
      });
    }

    /** URL of a robot file (e.g. a crack image under /data/rsis) through the rsis_telemetry web server. */
    mediaUrl(path) {
      if (!path) return '';
      const root = this.cfg.mediaRoot;
      if (!path.startsWith(root + '/')) return '';
      return this.cfg.mediaBase + '/media/' + path.slice(root.length + 1).split('/').map(encodeURIComponent).join('/');
    }

    ping() {
      const t0 = performance.now(), s = this.cfg.srv.getTime;
      this.callService(s.name, s.type, {}, 3000)
        .then(() => { this.rtt = performance.now() - t0; this.emit('status', { state: this.state, rtt: this.rtt }); })
        .then(() => { this.pingFails = 0; }, () => {
          this.rtt = null; this.emit('status', { state: this.state, rtt: null });
          // 3 missed probes and nothing else received for 6 s: the link is dead, reconnect
          this.pingFails = (this.pingFails || 0) + 1;
          if (this.ws && this.pingFails >= 3 && performance.now() - this.lastRx > 6000) this.drop(this.ws);
        });
    }
  }

  RSIS.RosLink = RosLink;
})();
