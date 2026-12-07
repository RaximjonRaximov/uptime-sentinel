// Performs a single HTTP check with timeout, status-range and optional keyword assertion.
async function runCheck(m) {
  const started = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), m.timeoutMs);
  try {
    const res = await fetch(m.url, { method: m.method, signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': 'UptimeSentinel/1.0' } });
    let body = '';
    if (m.keyword && m.method !== 'HEAD') body = (await res.text()).slice(0, 512 * 1024);
    else await res.arrayBuffer().catch(() => {});
    const latencyMs = Math.round(performance.now() - started);
    const [lo, hi] = m.expectStatus;
    if (res.status < lo || res.status > hi) return { ok: false, status: res.status, latencyMs, error: `Unexpected status ${res.status}` };
    if (m.keyword && !body.includes(m.keyword)) return { ok: false, status: res.status, latencyMs, error: `Keyword "${m.keyword}" not found` };
    const degraded = latencyMs > m.degradedMs;
    return { ok: true, degraded, status: res.status, latencyMs, error: null };
  } catch (e) {
    const latencyMs = Math.round(performance.now() - started);
    const error = e.name === 'AbortError' ? `Timeout after ${m.timeoutMs}ms` : (e.cause?.code || e.message);
    return { ok: false, status: null, latencyMs, error };
  } finally {
    clearTimeout(timer);
  }
}
module.exports = { runCheck };
