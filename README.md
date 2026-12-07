# Uptime Sentinel 📡

A self-hosted uptime monitor with a live dashboard and a public status page. Point it at your sites and APIs; it checks them on a schedule, charts latency, opens and resolves incidents automatically, and tracks your SLA error budget.

## Features
- **HTTP checks**: GET / HEAD / POST, per-monitor interval (5s–1h), timeout, expected status range, **keyword assertion**
- **States**: up · degraded (slow) · flapping · down · paused
- **Incidents**: open after 2 consecutive failures, auto-resolve with duration on recovery
- **Stats**: uptime 24h / 7d / 30d, average and **p95 latency**, 48-slot 24h availability bars
- **SLA error budget**: set a target (e.g. 99.9%) and see how much of the 30-day budget is used
- **Live dashboard** via Server-Sent Events: instant toasts when a service goes down or recovers
- **Public status page** at `/status`: grouped services, overall banner, incident history; private monitors and URLs are never exposed
- JSON-file persistence, Docker healthcheck, ships with demo monitors

## Stack
| Layer | Tech |
|---|---|
| Frontend | Vanilla JS, Canvas latency charts & sparklines, EventSource |
| Backend | Node.js 20, Express, native `fetch` + AbortController, SSE |
| Storage | JSON file with debounced atomic writes |
| Tests | `node:test`, 6 suites against a real local target server |
| DevOps | Dockerfile with HEALTHCHECK, GitHub Actions CI |

## Run locally
```bash
git clone https://github.com/RaximjonRaximov/uptime-sentinel.git
cd uptime-sentinel
npm install
npm test
npm start   # dashboard: http://localhost:3000  ·  status page: http://localhost:3000/status
```
Set `SEED=false` to start without demo monitors.

### Docker
```bash
docker build -t uptime-sentinel .
docker run -p 3000:3000 -v $(pwd)/data:/app/data uptime-sentinel
```

## API
| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/health` | Service status |
| GET | `/api/summary` | Overall state & counts |
| GET/POST | `/api/monitors` | List / create monitor |
| GET/PUT/DELETE | `/api/monitors/:id` | Read / update / delete |
| POST | `/api/monitors/:id/check` | Run a check now |
| POST | `/api/monitors/:id/pause` · `/resume` | Pause / resume |
| GET | `/api/monitors/:id/history?limit=` | Check log |
| GET | `/api/incidents?open=true` | Incidents |
| GET | `/api/status` | Public status payload |
| GET | `/api/events` | SSE live stream |

## License
MIT © Raximjon Raximov
