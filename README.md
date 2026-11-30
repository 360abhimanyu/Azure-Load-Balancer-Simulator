# Azure Load Balancer Simulator

An interactive, browser-based simulator that shows how Azure's four load-balancing services decide where traffic goes. Pick a service, watch requests flow from clients to backends, break things on purpose and see the numbers change in real time.

No build step, no dependencies, no server. Open `index.html` and it runs.

---

## Features

- **Four Azure services, one tool.** Switch between them with the tabs at the top:

  | Service | Layer / scope | How it picks a backend |
  |---|---|---|
  | **Azure Load Balancer** | Layer 4 · regional | Hash of the connection tuple (5-tuple, 2-tuple or 3-tuple) |
  | **Application Gateway** | Layer 7 · regional | URL path rules (`/api/*` vs `/*`), round robin per pool, optional cookie affinity |
  | **Azure Front Door** | Layer 7 · global edge | Lowest priority, then origins within the latency sensitivity window, split by weight |
  | **Traffic Manager** | DNS · global | Performance, Weighted or Priority routing; clients cache the answer for the DNS TTL |

- **Live topology diagram.** Clients on the left, the selected service in the middle, backends on the right. Packets are coloured by client so you can see stickiness and affinity at a glance. Health probes are drawn as diamonds (green = pass, red = fail). For Traffic Manager, the diagram shows the DNS lookup separately from the direct client-to-endpoint connection.
- **Numbers by backend.** For every VM, server, origin or endpoint the table shows:
  - total requests
  - **actual** share vs **expected** share (bar = actual, tick mark = expected)
  - requests per second over the last 10 s
  - active connections
  - editable **weight** and **priority** numbers (Front Door and Traffic Manager)
- **Health probes.** Set the probe interval and the number of failures before a backend is marked unhealthy. Backends keep receiving traffic until the probe notices, exactly as in Azure, so failover speed depends on these settings.
- **Failure scenarios.** Stop or start any backend, break its app (returns HTTP 503), add or remove backends, or trigger a one-click outage (zone 1, web pool or East US region, depending on the service).
- **Request and probe log.** Every request, DNS answer, probe result and state change is logged with its simulated timestamp.
- **KPI strip.** Simulated time, active connections, healthy backends and failed requests.
- **Light and dark themes** follow your operating system; the layout works on phones.

---

## Getting started

### Run locally

1. Download or clone this folder.
2. Open `index.html` in Chrome, Edge, Firefox or Safari.

That's it. If you prefer to serve it over HTTP:

```bash
python3 -m http.server 8080
```

Then browse to <http://localhost:8080>.

### Deploy

Because it is plain static files, it can be hosted anywhere:

- **Azure Static Web Apps** or **Azure Storage static website**: upload the three files.
- **GitHub Pages**: push the folder to a repository and enable Pages.
- Any web server (Nginx, IIS, Apache).

---

## Project structure

```
azure-lb-simulator/
├── index.html   Page markup: header, service tabs, diagram, controls, table, log
├── styles.css   Layout, colours, light/dark theme tokens, responsive rules
├── script.js    Simulation engine, routing algorithms, rendering, event handlers
└── README.md    This file
```

### How `script.js` is organised

| Part | What it does |
|---|---|
| `T` | Definition of each service: name, default probe settings, request rate, connection duration, descriptions |
| `REG` | Approximate round-trip latency (ms) from each client geography (NA, EU, Asia) to each Azure region |
| `fresh()` / `initial()` | Create the starting state: 6 clients and the default backends for the chosen service |
| `dist(client, cfg)` | **Routing brain.** Returns the probability of each backend for one client; used for the *Expected* column and for sampling in Front Door / Traffic Manager |
| `newReq(cfg)` | Creates one request and routes it with the service's real algorithm (hash, round robin, latency + weight, DNS cache) |
| `step(dt)` | Advances the simulation clock: spawns requests, ends connections, moves packets, runs probes |
| `probe(cfg)` | Health probe round: counts failures, marks backends healthy or unhealthy |
| `drawStatic()` / `drawDyn()` | Draw the SVG topology and the moving packets / probes |
| `renderPool()` | Updates the numbers table (rebuilt only when backends change, so number inputs keep focus) |
| `setType(t)` | Switches service, loads its defaults and warms the simulation up by 60 s |

---

## Things to try

1. **Load Balancer: session persistence.** Set *Clients* to 2 and switch to *Client IP (2-tuple)*. Each client's colour now goes to exactly one VM, and the actual share drifts away from the expected 25 % because there are only two clients to hash.
2. **Load Balancer: slow vs fast failover.** Set the probe interval to 60 s, then press *Zone 1 outage*. Watch the failed requests climb until the probe marks the VMs down. Repeat with 5 s.
3. **Application Gateway: path routing.** Move *Requests to /api/** to 80 %. The api pool's share rises; then press *Pool web down* and see `/*` requests return 502 while `/api/*` keeps working.
4. **Front Door: latency sensitivity.** At 50 ms each geography uses its nearest origin. Raise it above 75 ms and Europe starts sharing East US. Then set East US weight to 0 in the table.
5. **Traffic Manager: DNS caching.** Choose *Priority*, set TTL to 300 s and break East US. Clients keep connecting to the failed endpoint until their cached answer expires. Drop TTL to 10 s and compare.

---

## Defaults used

| Service | Probe interval | Failures before unhealthy | Notes |
|---|---|---|---|
| Load Balancer | 5 s | 2 | Probe source IP `168.63.129.16` |
| Application Gateway | 30 s | 3 | Portal default |
| Front Door | 30 s | 3 | Portal default interval is 100 s; shortened so failover is visible |
| Traffic Manager | 30 s | 4 | 3 tolerated failures, degraded on the 4th; default TTL 60 s |

---

## Simplifications

This is a teaching and demo tool, not an exact replica of Azure internals.

- Load Balancer distribution uses an FNV-1a hash of the tuple modulo the healthy backend list. Azure's real hash is internal, but it behaves the same way: stable for a given tuple and re-spread when pool health changes.
- Latencies are rough, fixed round-trip figures per geography; real latency varies.
- Front Door's health is modelled as a simple failure count rather than sample size / successful samples.
- Existing TCP flows stay on a Load Balancer VM that fails its probe (Standard SKU behaviour) and are reset only when the VM stops.
- The Basic Load Balancer SKU was retired on 30 September 2025, so only Standard behaviour is modelled.
- All IP addresses use documentation ranges (`203.0.113.0/24`) or private ranges; host names are examples.

---

## Browser support

Any current version of Chrome, Edge, Firefox or Safari. The page uses CSS `light-dark()` and `color-mix()`, SVG and `ResizeObserver`. Fonts load from Google Fonts; offline, the page falls back to system fonts and still works.

## License

MIT. Use it freely for learning, workshops and demos.
