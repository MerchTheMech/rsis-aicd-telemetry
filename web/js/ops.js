/* RSIS-AICD Telemetry - robot operations client: HTTP JSON to the robot's web server (/api/...).
 * Changes carry the operator PIN in the X-RSIS-Token header; the robot checks the PIN and that it stands still. */
(function () {
  class OpsClient {
    constructor(cfg) { this.cfg = cfg; }
    get token() { try { return localStorage.getItem('rsis.pin') || ''; } catch (e) { return this._t || ''; } }
    set token(v) { this._t = v; try { if (v) localStorage.setItem('rsis.pin', v); else localStorage.removeItem('rsis.pin'); } catch (e) { /* private window */ } }
    req(method, path, body) {
      const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 25000), post = method === 'POST';
      return fetch(this.cfg.mediaBase + '/api/' + path, {
        method, signal: ctl.signal, cache: 'no-store',
        headers: post ? { 'Content-Type': 'application/json', 'X-RSIS-Token': this.token } : {},
        body: post ? JSON.stringify(body || {}) : undefined,
      }).then((r) => r.json().catch(() => ({})).then((j) => {
        if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
        return j;
      }), (e) => { throw new Error(e.name === 'AbortError' ? 'the robot did not answer' : 'the robot cannot be reached at ' + this.cfg.mediaBase); })
        .finally(() => clearTimeout(to));
    }
    get(p) { return this.req('GET', p); }
    post(p, b) { return this.req('POST', p, b); }
    downloadUrl(what, name) { return this.cfg.mediaBase + '/api/download/' + what + (name ? '/' + encodeURIComponent(name) : ''); }
    mediaUrl(rel) { return this.cfg.mediaBase + '/media/' + rel.split('/').map(encodeURIComponent).join('/'); }
  }
  RSIS.OpsClient = OpsClient;
})();
