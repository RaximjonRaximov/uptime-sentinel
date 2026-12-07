// Pure helpers for uptime math.
function percentile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1);
  return s[Math.max(0, idx)];
}

function windowStats(history, sinceMs, now = Date.now()) {
  const rows = history.filter(h => now - h.t <= sinceMs);
  if (!rows.length) return { checks: 0, uptime: null, avgMs: null, p95Ms: null };
  const up = rows.filter(h => h.ok).length;
  const lat = rows.filter(h => h.ok).map(h => h.latencyMs);
  return {
    checks: rows.length,
    uptime: Math.round((up / rows.length) * 10000) / 100,
    avgMs: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null,
    p95Ms: percentile(lat, 95)
  };
}

// Buckets history into N equal slots for status-page bars: 'up' | 'degraded' | 'down' | 'none'.
function buckets(history, n, spanMs, now = Date.now()) {
  const size = spanMs / n;
  const out = Array.from({ length: n }, () => ({ total: 0, down: 0, degraded: 0 }));
  for (const h of history) {
    const age = now - h.t;
    if (age < 0 || age >= spanMs) continue;
    const i = n - 1 - Math.floor(age / size);
    out[i].total++;
    if (!h.ok) out[i].down++; else if (h.degraded) out[i].degraded++;
  }
  return out.map(b => (!b.total ? 'none' : b.down ? 'down' : b.degraded ? 'degraded' : 'up'));
}

function slaBudget(targetPct, spanMs, history, now = Date.now()) {
  const w = windowStats(history, spanMs, now);
  if (w.uptime === null) return null;
  const allowedDownMs = spanMs * (1 - targetPct / 100);
  const actualDownMs = spanMs * (1 - w.uptime / 100);
  return { target: targetPct, allowedDownMin: Math.round(allowedDownMs / 60000), usedPct: allowedDownMs ? Math.round((actualDownMs / allowedDownMs) * 100) : 100 };
}

module.exports = { percentile, windowStats, buckets, slaBudget };
