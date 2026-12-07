const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { runCheck } = require('./checker');
const { windowStats, buckets, slaBudget } = require('./stats');

const HISTORY_LIMIT = 2000;
const FAIL_THRESHOLD = 2; // consecutive failures before an incident opens
const DAY = 864e5;

class Engine extends EventEmitter {
  constructor({ dataFile, autoStart = true } = {}) {
    super();
    this.dataFile = dataFile;
    this.autoStart = autoStart;
    this.timers = new Map();
    this.db = { monitors: [], history: {}, incidents: [] };
    if (dataFile && fs.existsSync(dataFile)) { try { this.db = { ...this.db, ...JSON.parse(fs.readFileSync(dataFile, 'utf8')) }; } catch (_) {} }
    if (autoStart) this.db.monitors.filter(m => !m.paused).forEach(m => this.schedule(m));
  }

  save() {
    if (!this.dataFile) return;
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => {
      fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
      fs.writeFileSync(this.dataFile + '.tmp', JSON.stringify(this.db));
      fs.renameSync(this.dataFile + '.tmp', this.dataFile);
    }, 200);
  }

  static validate(input) {
    const errors = [];
    let url;
    try { url = new URL(input.url); if (!['http:', 'https:'].includes(url.protocol)) errors.push('url must be http(s)'); } catch { errors.push('url is invalid'); }
    if (!input.name || typeof input.name !== 'string' || !input.name.trim()) errors.push('name is required');
    const iv = input.intervalSec ?? 60;
    if (!Number.isInteger(iv) || iv < 5 || iv > 3600) errors.push('intervalSec must be 5-3600');
    const to = input.timeoutMs ?? 8000;
    if (!Number.isInteger(to) || to < 500 || to > 30000) errors.push('timeoutMs must be 500-30000');
    if (input.method && !['GET', 'HEAD', 'POST'].includes(input.method)) errors.push('method must be GET, HEAD or POST');
    if (input.expectStatus && (!Array.isArray(input.expectStatus) || input.expectStatus.length !== 2 || input.expectStatus.some(n => !Number.isInteger(n) || n < 100 || n > 599))) errors.push('expectStatus must be [min,max]');
    return errors;
  }

  normalize(input, existing = {}) {
    return {
      id: existing.id || crypto.randomBytes(5).toString('hex'),
      name: String(input.name).trim().slice(0, 60),
      url: input.url,
      method: input.method || 'GET',
      intervalSec: input.intervalSec ?? 60,
      timeoutMs: input.timeoutMs ?? 8000,
      degradedMs: input.degradedMs ?? 1500,
      expectStatus: input.expectStatus || [200, 399],
      keyword: input.keyword ? String(input.keyword).slice(0, 200) : '',
      group: input.group ? String(input.group).slice(0, 40) : 'General',
      slaTarget: typeof input.slaTarget === 'number' ? Math.min(100, Math.max(90, input.slaTarget)) : 99.9,
      public: input.public !== false,
      paused: !!existing.paused,
      createdAt: existing.createdAt || new Date().toISOString(),
      state: existing.state || 'pending',
      failStreak: existing.failStreak || 0,
      lastCheck: existing.lastCheck || null
    };
  }

  add(input) {
    const m = this.normalize(input);
    this.db.monitors.push(m);
    this.db.history[m.id] = [];
    this.save();
    if (this.autoStart) this.schedule(m, true);
    return m;
  }

  update(id, input) {
    const m = this.get(id); if (!m) return null;
    Object.assign(m, this.normalize(input, m));
    this.save();
    if (this.autoStart && !m.paused) this.schedule(m);
    return m;
  }

  remove(id) {
    this.unschedule(id);
    const n = this.db.monitors.length;
    this.db.monitors = this.db.monitors.filter(m => m.id !== id);
    delete this.db.history[id];
    this.save();
    return this.db.monitors.length < n;
  }

  setPaused(id, paused) {
    const m = this.get(id); if (!m) return null;
    m.paused = paused; m.state = paused ? 'paused' : 'pending';
    paused ? this.unschedule(id) : this.autoStart && this.schedule(m, true);
    this.save(); this.emit('update', { type: 'monitor', monitor: this.view(m) });
    return m;
  }

  get(id) { return this.db.monitors.find(m => m.id === id); }

  schedule(m, immediate = false) {
    this.unschedule(m.id);
    if (immediate) this.check(m.id).catch(() => {});
    this.timers.set(m.id, setInterval(() => this.check(m.id).catch(() => {}), m.intervalSec * 1000));
  }

  unschedule(id) { clearInterval(this.timers.get(id)); this.timers.delete(id); }

  stop() { for (const id of this.timers.keys()) this.unschedule(id); clearTimeout(this._saveT); }

  async check(id) {
    const m = this.get(id); if (!m) return null;
    const r = await runCheck(m);
    const entry = { t: Date.now(), ok: r.ok, degraded: !!r.degraded, status: r.status, latencyMs: r.latencyMs, error: r.error };
    const h = (this.db.history[id] ||= []);
    h.push(entry); if (h.length > HISTORY_LIMIT) h.splice(0, h.length - HISTORY_LIMIT);
    m.lastCheck = entry;

    if (r.ok) {
      if (m.failStreak >= FAIL_THRESHOLD) this.resolveIncident(m);
      m.failStreak = 0;
      m.state = r.degraded ? 'degraded' : 'up';
    } else {
      m.failStreak++;
      if (m.failStreak === FAIL_THRESHOLD) this.openIncident(m, r.error);
      m.state = m.failStreak >= FAIL_THRESHOLD ? 'down' : 'flapping';
    }
    this.save();
    this.emit('update', { type: 'check', monitor: this.view(m), entry });
    return entry;
  }

  openIncident(m, reason) {
    const inc = { id: crypto.randomBytes(4).toString('hex'), monitorId: m.id, monitorName: m.name, reason, startedAt: new Date().toISOString(), resolvedAt: null };
    this.db.incidents.unshift(inc);
    this.db.incidents = this.db.incidents.slice(0, 200);
    this.emit('update', { type: 'incident', incident: inc });
  }

  resolveIncident(m) {
    const inc = this.db.incidents.find(i => i.monitorId === m.id && !i.resolvedAt);
    if (!inc) return;
    inc.resolvedAt = new Date().toISOString();
    inc.durationSec = Math.round((Date.parse(inc.resolvedAt) - Date.parse(inc.startedAt)) / 1000);
    this.emit('update', { type: 'incident', incident: inc });
  }

  view(m) {
    const h = this.db.history[m.id] || [];
    return {
      ...m,
      stats: { h24: windowStats(h, DAY), d7: windowStats(h, 7 * DAY), d30: windowStats(h, 30 * DAY) },
      sla: slaBudget(m.slaTarget, 30 * DAY, h),
      spark: h.slice(-40).map(x => (x.ok ? x.latencyMs : -1)),
      bars: buckets(h, 48, DAY)
    };
  }

  summary() {
    const views = this.db.monitors.map(m => this.view(m));
    const counts = { up: 0, degraded: 0, down: 0, paused: 0, pending: 0, flapping: 0 };
    views.forEach(v => counts[v.state] = (counts[v.state] || 0) + 1);
    const withUptime = views.filter(v => v.stats.h24.uptime !== null);
    const overall = counts.down ? 'major_outage' : (counts.degraded || counts.flapping) ? 'degraded' : 'operational';
    return {
      overall,
      counts,
      avgUptime24h: withUptime.length ? Math.round(withUptime.reduce((a, v) => a + v.stats.h24.uptime, 0) / withUptime.length * 100) / 100 : null,
      openIncidents: this.db.incidents.filter(i => !i.resolvedAt).length
    };
  }
}

module.exports = { Engine, FAIL_THRESHOLD };
