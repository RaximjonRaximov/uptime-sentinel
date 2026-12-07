const express = require('express');
const path = require('path');
const { Engine } = require('./src/engine');

function createApp(opts = {}) {
  const engine = opts.engine || new Engine(opts);
  const app = express();
  app.use(express.json({ limit: '20kb' }));
  app.use(express.static(path.join(__dirname, 'public')));
  app.locals.engine = engine;

  const need = (req, res) => { const m = engine.get(req.params.id); if (!m) res.status(404).json({ error: 'Monitor not found' }); return m; };

  app.get('/api/health', (req, res) => res.json({ status: 'ok', service: 'uptime-sentinel', monitors: engine.db.monitors.length, uptime: Math.floor(process.uptime()) }));
  app.get('/api/summary', (req, res) => res.json(engine.summary()));
  app.get('/api/monitors', (req, res) => res.json({ monitors: engine.db.monitors.map(m => engine.view(m)) }));

  app.post('/api/monitors', (req, res) => {
    const errors = Engine.validate(req.body || {});
    if (errors.length) return res.status(400).json({ errors });
    res.status(201).json(engine.view(engine.add(req.body)));
  });

  app.get('/api/monitors/:id', (req, res) => { const m = need(req, res); if (m) res.json(engine.view(m)); });

  app.put('/api/monitors/:id', (req, res) => {
    const m = need(req, res); if (!m) return;
    const errors = Engine.validate(req.body || {});
    if (errors.length) return res.status(400).json({ errors });
    res.json(engine.view(engine.update(m.id, req.body)));
  });

  app.delete('/api/monitors/:id', (req, res) => { const m = need(req, res); if (!m) return; engine.remove(m.id); res.status(204).end(); });
  app.post('/api/monitors/:id/pause', (req, res) => { const m = need(req, res); if (m) res.json(engine.view(engine.setPaused(m.id, true))); });
  app.post('/api/monitors/:id/resume', (req, res) => { const m = need(req, res); if (m) res.json(engine.view(engine.setPaused(m.id, false))); });
  app.post('/api/monitors/:id/check', async (req, res) => { const m = need(req, res); if (!m) return; const entry = await engine.check(m.id); res.json({ entry, monitor: engine.view(m) }); });

  app.get('/api/monitors/:id/history', (req, res) => {
    const m = need(req, res); if (!m) return;
    const limit = Math.min(2000, Math.max(1, parseInt(req.query.limit, 10) || 200));
    res.json({ history: (engine.db.history[m.id] || []).slice(-limit) });
  });

  app.get('/api/incidents', (req, res) => {
    const open = req.query.open === 'true';
    res.json({ incidents: engine.db.incidents.filter(i => !open || !i.resolvedAt).slice(0, 50) });
  });

  // Public status page payload: only public monitors, no URLs leaked.
  app.get('/api/status', (req, res) => {
    const groups = {};
    engine.db.monitors.filter(m => m.public).forEach(m => {
      const v = engine.view(m);
      (groups[m.group] ||= []).push({ name: m.name, state: v.state, uptime24h: v.stats.h24.uptime, uptime30d: v.stats.d30.uptime, bars: v.bars });
    });
    const publicIds = new Set(engine.db.monitors.filter(m => m.public).map(m => m.id));
    res.json({ ...engine.summary(), groups, incidents: engine.db.incidents.filter(i => publicIds.has(i.monitorId)).slice(0, 10).map(({ monitorId, ...i }) => i) });
  });

  // Server-Sent Events for live dashboard updates.
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const send = ev => res.write(`data: ${JSON.stringify(ev)}\n\n`);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    engine.on('update', send);
    req.on('close', () => { clearInterval(ping); engine.off('update', send); });
  });

  app.get('/status', (req, res) => res.sendFile(path.join(__dirname, 'public', 'status.html')));
  return app;
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  const app = createApp({ dataFile: process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json') });
  const engine = app.locals.engine;
  if (!engine.db.monitors.length && process.env.SEED !== 'false') {
    engine.add({ name: 'Sentinel self-check', url: `http://localhost:${PORT}/api/health`, intervalSec: 15, group: 'Core', keyword: '"ok"' });
    engine.add({ name: 'GitHub', url: 'https://github.com', intervalSec: 60, group: 'Third-party', method: 'HEAD' });
    engine.add({ name: 'Example.com', url: 'https://example.com', intervalSec: 60, group: 'Third-party', keyword: 'Example Domain' });
  }
  app.listen(PORT, () => console.log(`Uptime Sentinel running at http://localhost:${PORT}  (status page: /status)`));
}
module.exports = { createApp };
