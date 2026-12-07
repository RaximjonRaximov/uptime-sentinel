// Uptime Sentinel dashboard
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const COLORS = { up: '#22c55e', degraded: '#f59e0b', down: '#ef4444', flapping: '#f59e0b', paused: '#7a8a9e', pending: '#7a8a9e' };
  let monitors = [], openId = null, editing = null;

  const api = async (u, method = 'GET', body) => {
    const r = await fetch(u, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const d = r.status === 204 ? {} : await r.json();
    if (!r.ok) throw Object.assign(new Error(d.error || (d.errors || []).join(', ')), { data: d });
    return d;
  };
  const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2400); };
  const ago = t => { if (!t) return 'never'; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };
  const pct = v => v == null ? '—' : v.toFixed(v === 100 ? 0 : 2) + '%';

  async function loadAll() {
    const [s, m, i] = await Promise.all([api('/api/summary'), api('/api/monitors'), api('/api/incidents')]);
    monitors = m.monitors; renderSummary(s); renderMonitors(); renderIncidents(i.incidents);
    if (openId) renderDrawer();
  }

  function renderSummary(s) {
    const label = { operational: 'All systems operational', degraded: 'Partial degradation', major_outage: 'Major outage' }[s.overall];
    $('#summary').innerHTML = `
      <div class="sum overall ${s.overall}"><div class="k">Overall</div><div class="v">${label}</div></div>
      <div class="sum"><div class="k">Up</div><div class="v" style="color:var(--up)">${s.counts.up || 0}</div></div>
      <div class="sum"><div class="k">Degraded</div><div class="v" style="color:var(--deg)">${(s.counts.degraded || 0) + (s.counts.flapping || 0)}</div></div>
      <div class="sum"><div class="k">Down</div><div class="v" style="color:var(--down)">${s.counts.down || 0}</div></div>
      <div class="sum"><div class="k">Avg uptime 24h</div><div class="v">${pct(s.avgUptime24h)}</div></div>`;
  }

  function renderMonitors() {
    const q = $('#filter').value.toLowerCase();
    const list = monitors.filter(m => !q || m.name.toLowerCase().includes(q) || m.group.toLowerCase().includes(q));
    $('#monitors').innerHTML = list.map(m => `
      <div class="mon" data-id="${m.id}">
        <span class="dot ${m.state}"></span>
        <div class="name"><b>${esc(m.name)}<span class="tag">${esc(m.group)}</span>${m.paused ? '<span class="tag">paused</span>' : ''}</b><small>${esc(m.method)} ${esc(m.url)}</small></div>
        <canvas width="360" height="72" data-spark="${m.id}"></canvas>
        <div class="metric lat">${m.lastCheck?.ok ? m.lastCheck.latencyMs + 'ms' : '—'}<small>${ago(m.lastCheck?.t)}</small></div>
        <div class="metric">${pct(m.stats.h24.uptime)}<small>24h</small></div>
      </div>`).join('') || '<p class="empty">No monitors yet. Click “Add monitor” to start watching a URL.</p>';
    list.forEach(m => spark(document.querySelector(`[data-spark="${m.id}"]`), m.spark, COLORS[m.state]));
    document.querySelectorAll('.mon').forEach(el => el.onclick = () => openDrawer(el.dataset.id));
  }

  function spark(cv, data, color) {
    if (!cv) return;
    const c = cv.getContext('2d'), w = cv.width, h = cv.height;
    c.clearRect(0, 0, w, h);
    const vals = data.filter(v => v >= 0), max = Math.max(50, ...vals) * 1.15;
    const step = w / Math.max(1, data.length - 1);
    c.beginPath();
    data.forEach((v, i) => { const y = v < 0 ? h : h - (v / max) * h; i ? c.lineTo(i * step, y) : c.moveTo(0, y); });
    c.strokeStyle = color; c.lineWidth = 3; c.stroke();
    c.lineTo(w, h); c.lineTo(0, h); c.closePath();
    const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, color + '55'); g.addColorStop(1, color + '00'); c.fillStyle = g; c.fill();
    data.forEach((v, i) => { if (v < 0) { c.fillStyle = '#ef4444'; c.fillRect(i * step - 2, 0, 4, h); } });
  }

  function renderIncidents(list) {
    $('#incidents').innerHTML = list.slice(0, 20).map(i => `<div class="inc ${i.resolvedAt ? 'resolved' : 'open'}"><b>${i.resolvedAt ? '✓' : '●'} ${esc(i.monitorName)}</b><span>${esc(i.reason)}</span><small>${new Date(i.startedAt).toLocaleString()} ${i.resolvedAt ? '· ' + Math.max(1, Math.round(i.durationSec / 60)) + ' min' : '· ongoing'}</small></div>`).join('') || '<p class="empty">No incidents. Quiet night. 🌙</p>';
  }

  // ---------- Drawer ----------
  async function openDrawer(id) { openId = id; $('#drawer').classList.add('show'); renderDrawer(); }
  $('#drawer-close').onclick = () => { openId = null; $('#drawer').classList.remove('show'); };

  async function renderDrawer() {
    const m = monitors.find(x => x.id === openId); if (!m) return;
    const { history } = await api(`/api/monitors/${m.id}/history?limit=300`);
    const sla = m.sla;
    const slaColor = !sla ? '#7a8a9e' : sla.usedPct < 50 ? '#22c55e' : sla.usedPct < 100 ? '#f59e0b' : '#ef4444';
    $('#drawer-body').innerHTML = `
      <div class="d-head"><span class="dot ${m.state}"></span><h2>${esc(m.name)}</h2></div>
      <div class="d-url">${esc(m.method)} ${esc(m.url)} · every ${m.intervalSec}s · expect ${m.expectStatus.join('-')}${m.keyword ? ` · keyword “${esc(m.keyword)}”` : ''}</div>
      <div class="d-stats">
        <div><b>${pct(m.stats.h24.uptime)}</b><small>Uptime 24h</small></div>
        <div><b>${pct(m.stats.d7.uptime)}</b><small>Uptime 7d</small></div>
        <div><b>${m.stats.h24.avgMs ?? '—'}ms</b><small>Avg latency</small></div>
        <div><b>${m.stats.h24.p95Ms ?? '—'}ms</b><small>p95 latency</small></div>
      </div>
      <canvas id="chart" width="1120" height="400"></canvas>
      <div class="bars">${m.bars.map(b => `<i class="bar ${b}"></i>`).join('')}</div>
      <div class="sla">SLA ${m.slaTarget}% · 30-day error budget ${sla ? `used <b style="color:${slaColor}">${sla.usedPct}%</b> of ${sla.allowedDownMin} min` : 'no data yet'}
        <div class="track"><div class="fill" style="width:${Math.min(100, sla?.usedPct || 0)}%;background:${slaColor}"></div></div></div>
      <div class="d-actions">
        <button class="btn primary sm" id="d-check">⟳ Check now</button>
        <button class="btn sm" id="d-pause">${m.paused ? '▶ Resume' : '⏸ Pause'}</button>
        <button class="btn sm" id="d-edit">✎ Edit</button>
        <button class="btn danger sm" id="d-del">Delete</button>
      </div>
      <div class="log">${history.slice(-60).reverse().map(h => `<div class="${h.ok ? 'ok' : 'bad'}"><span>${new Date(h.t).toLocaleTimeString()}</span><span>${h.ok ? '✓' : '✕'} ${h.status ?? '---'}</span><span>${h.latencyMs}ms</span><span>${esc(h.error || (h.degraded ? 'slow' : ''))}</span></div>`).join('') || '<div>No checks yet</div>'}</div>`;
    chart($('#chart'), history, m.degradedMs);
    $('#d-check').onclick = async () => { const r = await api(`/api/monitors/${m.id}/check`, 'POST'); toast(r.entry.ok ? `Up · ${r.entry.latencyMs}ms` : `Down · ${r.entry.error}`); loadAll(); };
    $('#d-pause').onclick = async () => { await api(`/api/monitors/${m.id}/${m.paused ? 'resume' : 'pause'}`, 'POST'); loadAll(); };
    $('#d-edit').onclick = () => openForm(m);
    $('#d-del').onclick = async () => { if (!confirm(`Delete ${m.name}?`)) return; await api(`/api/monitors/${m.id}`, 'DELETE'); openId = null; $('#drawer').classList.remove('show'); toast('Monitor deleted'); loadAll(); };
  }

  function chart(cv, hist, degradedMs) {
    const c = cv.getContext('2d'), W = cv.width, H = cv.height, P = 40;
    c.clearRect(0, 0, W, H);
    if (!hist.length) { c.fillStyle = '#7a8a9e'; c.font = '24px Inter'; c.fillText('Waiting for first check…', P, H / 2); return; }
    const okLat = hist.filter(h => h.ok).map(h => h.latencyMs);
    const max = Math.max(degradedMs * 1.1, ...okLat, 100);
    const x = i => P + (i / Math.max(1, hist.length - 1)) * (W - P * 2), y = v => H - P - (v / max) * (H - P * 2);
    c.strokeStyle = '#1f2b3a'; c.fillStyle = '#7a8a9e'; c.font = '20px IBM Plex Mono';
    for (let k = 0; k <= 4; k++) { const v = max * k / 4; c.beginPath(); c.moveTo(P, y(v)); c.lineTo(W - P, y(v)); c.stroke(); c.fillText(Math.round(v) + '', 2, y(v) + 6); }
    c.setLineDash([8, 8]); c.strokeStyle = '#f59e0b88'; c.beginPath(); c.moveTo(P, y(degradedMs)); c.lineTo(W - P, y(degradedMs)); c.stroke(); c.setLineDash([]);
    hist.forEach((h, i) => { if (!h.ok) { c.fillStyle = '#ef444433'; c.fillRect(x(i) - 4, P, 8, H - P * 2); } });
    c.beginPath(); let started = false;
    hist.forEach((h, i) => { if (!h.ok) { started = false; return; } started ? c.lineTo(x(i), y(h.latencyMs)) : c.moveTo(x(i), y(h.latencyMs)); started = true; });
    c.strokeStyle = '#38bdf8'; c.lineWidth = 3; c.stroke();
  }

  // ---------- Form ----------
  function openForm(m = null) {
    editing = m; const f = $('#form'); f.reset();
    $('#form-title').textContent = m ? `Edit ${m.name}` : 'Add monitor';
    if (m) {
      Object.entries({ name: m.name, url: m.url, method: m.method, intervalSec: m.intervalSec, timeoutMs: m.timeoutMs, degradedMs: m.degradedMs, slaTarget: m.slaTarget, keyword: m.keyword, group: m.group }).forEach(([k, v]) => f[k].value = v);
      f.expect.value = m.expectStatus.join('-'); f.public.checked = m.public;
    }
    $('#form-errors').textContent = ''; $('#form-modal').classList.add('show');
  }
  $('#btn-add').onclick = () => openForm();
  document.querySelector('[data-close]').onclick = () => $('#form-modal').classList.remove('show');
  $('#form').onsubmit = async e => {
    e.preventDefault();
    const f = e.target, [lo, hi] = f.expect.value.split('-').map(Number);
    const body = { name: f.name.value, url: f.url.value.trim(), method: f.method.value, intervalSec: +f.intervalSec.value, timeoutMs: +f.timeoutMs.value, degradedMs: +f.degradedMs.value, slaTarget: +f.slaTarget.value, keyword: f.keyword.value, group: f.group.value || 'General', public: f.public.checked, expectStatus: [lo, hi || lo] };
    try {
      editing ? await api(`/api/monitors/${editing.id}`, 'PUT', body) : await api('/api/monitors', 'POST', body);
      $('#form-modal').classList.remove('show'); toast(editing ? 'Monitor updated' : 'Monitor added, first check running…'); loadAll();
    } catch (err) { $('#form-errors').innerHTML = esc(err.message); }
  };
  $('#filter').oninput = renderMonitors;

  // ---------- Live updates ----------
  let refreshT;
  function connect() {
    const es = new EventSource('/api/events');
    es.onopen = () => $('#live').classList.add('on');
    es.onerror = () => $('#live').classList.remove('on');
    es.onmessage = e => {
      const ev = JSON.parse(e.data);
      if (ev.type === 'incident' && !ev.incident.resolvedAt) toast(`🚨 ${ev.incident.monitorName} is DOWN`);
      if (ev.type === 'incident' && ev.incident.resolvedAt) toast(`✅ ${ev.incident.monitorName} recovered`);
      clearTimeout(refreshT); refreshT = setTimeout(loadAll, 300);
    };
  }
  loadAll(); connect(); setInterval(loadAll, 30000);
})();
