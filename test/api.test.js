const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createApp } = require('../server');
const { Engine } = require('../src/engine');
const { percentile, windowStats, buckets, slaBudget } = require('../src/stats');

let target, tBase, server, base, healthy = true;
const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) });
const get = u => fetch(base + u).then(r => r.json());

test.before(async () => {
  const t = express();
  t.get('/ok', (req, res) => res.send('hello sentinel'));
  t.get('/flaky', (req, res) => healthy ? res.send('fine') : res.status(503).send('down'));
  t.get('/slow', (req, res) => setTimeout(() => res.send('late'), 300));
  t.get('/hang', () => {});
  target = t.listen(0); await new Promise(r => target.once('listening', r));
  tBase = `http://127.0.0.1:${target.address().port}`;
  server = createApp({ autoStart: false }).listen(0); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); target.closeAllConnections(); target.close(); });

test('stats helpers', () => {
  assert.equal(percentile([10, 20, 30, 40, 100], 95), 100);
  assert.equal(percentile([], 50), null);
  const now = Date.now();
  const h = [{ t: now - 1000, ok: true, latencyMs: 100 }, { t: now - 2000, ok: false, latencyMs: 0 }, { t: now - 9e9, ok: false }];
  const w = windowStats(h, 864e5, now);
  assert.equal(w.checks, 2); assert.equal(w.uptime, 50); assert.equal(w.avgMs, 100);
  const b = buckets([{ t: now - 10, ok: true, degraded: true }], 4, 4000, now);
  assert.deepEqual(b, ['none', 'none', 'none', 'degraded']);
  assert.equal(slaBudget(99, 1000, [{ t: now, ok: true }], now).usedPct, 0);
});

test('validation rejects bad monitors', async () => {
  assert.ok(Engine.validate({ name: 'x', url: 'ftp://a' }).length);
  const r = await post('/api/monitors', { name: '', url: 'nope', intervalSec: 1 });
  assert.equal(r.status, 400);
  assert.ok((await r.json()).errors.length >= 3);
});

test('healthy monitor with keyword assertion goes up', async () => {
  const m = await (await post('/api/monitors', { name: 'OK', url: tBase + '/ok', keyword: 'sentinel', group: 'Core' })).json();
  const r = await (await post(`/api/monitors/${m.id}/check`)).json();
  assert.equal(r.entry.ok, true); assert.equal(r.monitor.state, 'up'); assert.equal(r.monitor.stats.h24.uptime, 100);
  const bad = await (await post('/api/monitors', { name: 'KW', url: tBase + '/ok', keyword: 'missing-word' })).json();
  const r2 = await (await post(`/api/monitors/${bad.id}/check`)).json();
  assert.equal(r2.entry.ok, false); assert.match(r2.entry.error, /Keyword/);
});

test('incident opens after 2 failures and resolves on recovery', async () => {
  const m = await (await post('/api/monitors', { name: 'Flaky API', url: tBase + '/flaky' })).json();
  healthy = false;
  let r = await (await post(`/api/monitors/${m.id}/check`)).json();
  assert.equal(r.monitor.state, 'flapping');
  r = await (await post(`/api/monitors/${m.id}/check`)).json();
  assert.equal(r.monitor.state, 'down');
  let inc = (await get('/api/incidents?open=true')).incidents.find(i => i.monitorName === 'Flaky API');
  assert.ok(inc); assert.match(inc.reason, /503/);
  assert.equal((await get('/api/summary')).overall, 'major_outage');
  healthy = true;
  r = await (await post(`/api/monitors/${m.id}/check`)).json();
  assert.equal(r.monitor.state, 'up');
  inc = (await get('/api/incidents')).incidents.find(i => i.monitorName === 'Flaky API');
  assert.ok(inc.resolvedAt);
});

test('timeout and degraded latency are detected', async () => {
  const hang = await (await post('/api/monitors', { name: 'Hang', url: tBase + '/hang', timeoutMs: 500 })).json();
  const r = await (await post(`/api/monitors/${hang.id}/check`)).json();
  assert.equal(r.entry.ok, false); assert.match(r.entry.error, /Timeout/);
  const slow = await (await post('/api/monitors', { name: 'Slow', url: tBase + '/slow', degradedMs: 100 })).json();
  const r2 = await (await post(`/api/monitors/${slow.id}/check`)).json();
  assert.equal(r2.entry.ok, true); assert.equal(r2.monitor.state, 'degraded');
});

test('public status hides URLs and private monitors; pause/delete work', async () => {
  const priv = await (await post('/api/monitors', { name: 'Secret DB', url: tBase + '/ok', public: false })).json();
  const s = await get('/api/status');
  const names = Object.values(s.groups).flat().map(m => m.name);
  assert.ok(names.includes('OK')); assert.ok(!names.includes('Secret DB'));
  assert.ok(!JSON.stringify(s).includes(tBase));
  assert.equal((await (await post(`/api/monitors/${priv.id}/pause`)).json()).state, 'paused');
  assert.equal((await fetch(`${base}/api/monitors/${priv.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await fetch(`${base}/api/monitors/${priv.id}`)).status, 404);
  const hist = await get(`/api/monitors/${(await get('/api/monitors')).monitors[0].id}/history`);
  assert.ok(hist.history.length >= 1);
});
