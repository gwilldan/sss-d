# Load testing `/api/analysis`: build and narration guide

This guide rebuilds the load test in about 40 minutes. Each part lists what to build or run, then what to say.

| Part | What | Minutes |
|---|---|---|
| 1 | What we're testing | 3 |
| 2 | Point the app at mock URLs and build the image | 7 |
| 3 | The mock server | 7 |
| 4 | The k6 test | 8 |
| 5 | Run it | 10 |
| 6 | Read the results and decide | 5 |

The app runs in Docker as a production build. The mock and k6 run straight on your Mac. Paths are from `frontend/`:

| File | What it is |
|---|---|
| `Dockerfile` | The production image of the frontend |
| `.dockerignore` | Keeps `.env`, `node_modules`, `.next` and `scripts/` out of the image |
| `scripts/load-test/mock.env` | The container's settings for a test: mock keys and the mock's URLs |
| `scripts/load-test/mock-server.mjs` | An Express mock of FortyGuard, EIA and FRED |
| `scripts/load-test/mock-data.json` | The one data source every mock response comes from |
| `scripts/load-test/load-test.js` | The k6 smoke and burst test |
| `scripts/load-test/results/` | One JSON report per run. Git ignores it. |

## 1. What we're testing (3 min)

```
k6 ── POST /api/analysis ──▶ app (Docker) ──▶ FortyGuard status   every request
                                          ──▶ EIA price           only when the cache is cold
                                          ──▶ FRED 10-year rate   only when the cache is cold
```

**Say:**
- One request is one user's analysis. The app keeps k6's connection open while it waits for FortyGuard, then EIA and FRED. Then it calculates and responds.
- We swap the real APIs for a local mock. That lets us control how slow they are, and we never spend real quota.
- The app runs in a production Docker container with a CPU and memory cap. k6 and the mock run on the Mac, and the container reaches the mock at `host.docker.internal`.
- We're answering two questions:
  - Does `/api/analysis` stay under its p95 limit with under 1% errors? The limit depends on how slow the upstreams are (see part 5).
  - How many simultaneous requests can one instance take?
- The test sends a `fortyGuardActivityId`, so the app fetches the FortyGuard result itself on every request. The browser sends the result inline today, so this is the heavier path.

## 2. Point the app at mock URLs (5 min)

You change three lines. Each URL now reads an environment variable and falls back to the real API when it isn't set.

`src/lib/fortyguard-api.ts`, line 16:

```ts
const API_BASE = process.env.FORTYGUARD_API_BASE || "https://api.fortyguard.com/v1";
```

`src/lib/financial-engine.ts`, lines 63 and 186:

```ts
const eiaUrl = process.env.EIA_API_URL || "https://api.eia.gov/v2/electricity/retail-sales/data/";
```

```ts
const fredCsvUrl = process.env.FRED_CSV_URL || "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10";
```

**Say:**
- Only the host changes. The app's real fetch, parsing, caching and error handling all still run.
- We use `||` rather than `??`, so an empty variable still falls back to the real API.
- Never set these three variables on Vercel.

Make these changes before you build, because the image holds a copy of the code. The build takes a few minutes, so start it now from `frontend/` and let it run while you present parts 3 and 4:

```sh
docker build -t solarsave-frontend .
```

Walk through `Dockerfile` and `.dockerignore`.

**Say:**
- It's a production build: `npm run build`, then `next start`.
- It uses `npm install`, not `npm ci`. The lockfile was made on macOS and is missing some Linux-only packages that `npm ci` insists on.
- `.dockerignore` keeps `.env` out, so no real key is baked into the image. Keys come in when the container starts.

## 3. The mock server (7 min)

```sh
npm i -D express
```

Walk through `mock-data.json`, then `mock-server.mjs`. The server is 30 lines.

**Say:**
- There's one data source. `mock-data.json` holds three real responses:
  - a FortyGuard result for Austin, TX
  - the EIA residential price for Texas: 15.91¢/kWh in September 2026
  - recent 10-year Treasury rates from FRED

  Every request gets the same answer, so latency is the only thing we change.
- One middleware delays every response by `LATENCY_MS` with `setTimeout`:
  - `0` means healthy upstreams, so we measure SolarSave on its own.
  - `3000` means slow upstreams.
  - `15000` means very slow upstreams, just under the app's 20 s FortyGuard timeout.
- FortyGuard returns "Completed" for any id and echoes the id back. That lets you follow a k6 request into the mock's log.
- FRED gets a route too, because `/api/analysis` calls it and has no fallback.
- The log prints the path only, because the EIA URL carries the `api_key`.

## 4. The k6 test (10 min)

Walk through `load-test.js`.

**Say:**
- `BURST` is how many requests fire at the same moment. `BURST=1` is the smoke test.
- Each request id is `<runId>-<n>`:
  - `runId` is the run's start time in milliseconds.
  - `n` is the request's position in the burst.

  The ids are unique without any randomness, and they sort by run. Each id is also sent as the FortyGuard activity id, so it shows up in the mock's log.
- `http.batch` sends every request in parallel. Setting `batch` and `batchPerHost` lifts k6's default of 6 requests per host at a time.
- The burst runs in `setup()`. What `setup()` returns is the only data k6 passes to `handleSummary()`, and `handleSummary()` is the only function that can write a file. That's how every request reaches the report.
- There are two thresholds:
  - the p95 of successful requests must be under `P95_MS` (500 by default)
  - `http_req_failed` must be under 1%

  If either fails, k6 exits with an error.
- The p95 counts successful requests only. A reset connection fails in about 1 ms and would make the p95 look better than it is.

## 5. Run it (10 min)

Open three terminals, all in `frontend/`.

**Terminal 1, the mock:**

```sh
node scripts/load-test/mock-server.mjs
```

**Terminal 2, the app in Docker:**

```sh
docker run --rm -p 3000:3000 --cpus 2 --memory 2g --env-file scripts/load-test/mock.env solarsave-frontend
```

Press Ctrl+C to stop it. Run the same command again to get a cold cache.

**Say:**
- `--cpus 2 --memory 2g` caps the container at 2 CPUs and 2 GB. To match a default Vercel function, use `--cpus 1 --memory 2g`.
- `mock.env` gives the container mock keys and points it at the mock on the Mac. If a URL change was missed, the real API rejects the `mock` key instead of spending quota.

**Terminal 3, k6:**

```sh
k6 run -e BURST=1 scripts/load-test/load-test.js      # smoke
k6 run -e BURST=100 scripts/load-test/load-test.js    # burst
```

After the smoke test, the mock should print three lines: `/fortyguard/status/<id>`, `/eia` and `/fred`. If any is missing, one of the URL changes is too.

k6 prints a warning for every failed request. Add `2>/dev/null` to hide them; the report still has every error.

### The plan

Run each row in order. Restart the mock with the row's latency, then restart the app so the cache starts empty.

| Mock latency | `P95_MS` | Bursts |
|---|---|---|
| 0 ms | 500 | 1, 1000, 5000 |
| 3,000 ms | 7,000 | 1, 1000, 5000 |
| 15,000 ms | 32,000 | 1, 1000, 5000 |

For each row:

```sh
# Terminal 1: the mock, with the row's latency (0, 3000 or 15000)
LATENCY_MS=3000 node scripts/load-test/mock-server.mjs

# Terminal 2: restart the app (Ctrl+C, then the same docker run)

# Terminal 3: all three bursts in one go, with the row's P95_MS
for B in 1 1000 5000; do k6 run -e BURST=$B -e P95_MS=7000 scripts/load-test/load-test.js 2>/dev/null; sleep 20; done
```

- **Don't chain runs with `&&`.** k6 exits with an error when a run fails its limits, and `&&` stops at the first failure. Burst 1000 fails at every latency, so 5000 would never run. The loop runs every burst either way.
- **The 20 s pause** lets the Mac close the last burst's connections. The measured results below had the same pause.
- **Burst 1 goes first,** so it's the run that gets the empty cache.
- A row takes 1–3 minutes.

**Why the limit grows with latency:**
- The app can't answer faster than its upstreams.
- Burst 1 has an empty cache, so it waits for FortyGuard, then EIA and FRED: 2 × latency.
- After that the cache is full, so bursts 1000 and 5000 should take about 1 × latency.
- The limit is 2 × latency plus headroom. Don't set it to the 20 s timeout: a request slower than that already counts as an error, so the p95 could never fail.

### What I measured

Apple Silicon Mac. The app in Docker with 2 CPUs and 2 GB. Your numbers will differ.

| Latency | Burst | Answered | p95 | Errors | p95 limit | Result |
|---|---|---|---|---|---|---|
| 0 ms | 1 | 1 | 140 ms | 0% | 500 ms | ✅ Pass |
| 0 ms | 1,000 | 524 | 928 ms | 48% | 500 ms | ❌ Fail |
| 0 ms | 5,000 | 2,208 | 7,881 ms | 56% | 500 ms | ❌ Fail |
| 3,000 ms | 1 | 1 | 6,155 ms | 0% | 7,000 ms | ✅ Pass |
| 3,000 ms | 1,000 | 759 | 4,252 ms | 24% | 7,000 ms | ❌ Fail (errors) |
| 3,000 ms | 5,000 | 3,388 | 12,623 ms | 32% | 7,000 ms | ❌ Fail |
| 15,000 ms | 1 | 1 | 30,184 ms | 0% | 32,000 ms | ✅ Pass |
| 15,000 ms | 1,000 | 773 | 17,008 ms | 23% | 32,000 ms | ❌ Fail (errors) |
| 15,000 ms | 5,000 | 3,040 | 24,553 ms | 39% | 32,000 ms | ❌ Fail (errors) |

The app peaked at 1.4 of its 2 CPUs and 419 MiB of its 2 GiB, as `docker stats` reported them. It never crashed.

**Say:**
- **One request is as fast as its upstreams allow.** It takes 140 ms with fast upstreams. With slow ones it takes 6.2 s and 30.2 s, which is 2 × latency because the cache was empty.
- **Almost every error comes from the laptop, not the app.** All but 170 are `status: 0` connection resets. The Mac and Docker turned those requests away before the app saw them (see 6.2).
- **The 170 `500 fetch failed` errors hit the same limit on the mock's side.** At 15 s × 5,000, the app couldn't open a connection to the mock.
- **The app's own limit is CPU on one thread.** With fast upstreams, about 500 requests at once took 0.9 s and 2,200 took 7.9 s. Node runs our code on one thread, so one instance finishes about 230–480 analyses a second.
- **Memory isn't a problem.** 3,400 requests waiting at once used 419 MiB.
- **Slow upstreams pass straight through to the user.** At burst 1,000 the p95 is the latency plus 1–2 s.

## 6. Read the results and decide (5 min)

### 6.1 The report

Each run writes `results/burst-<N>-<runId>.json`:

```json
{
  "runId": 1796734857138,
  "url": "http://localhost:3000/api/analysis",
  "burst": 100,
  "limits": { "p95Ms": 500, "maxErrorRate": 0.01 },
  "passed": true,
  "totals": { "requests": 100, "ok": 100, "failed": 0, "errorRate": 0 },
  "latencyMs": { "avg": 131.2, "median": 133.4, "p90": 176.9, "p95": 180.1, "max": 184.0 },
  "requests": [
    { "id": "1796734857138-1", "status": 200, "durationMs": 133, "connectMs": 1, "response": { "npv": -10790.72, "paybackYears": -1 } }
  ]
}
```

The `response` field depends on what came back:
- **Status 200:** `response` holds the analysis metrics. The example above is shortened.
- **Any other status:** it holds the app's `error` message.
- **Status 0:** no response at all (reset, refused or timed out), and `response` holds the network error.

### 6.2 The max backlog limit

On a Mac, bursts above about 130 fail no matter which server you test.

- When many connections arrive at once, the OS holds the ones the server hasn't accepted yet in a queue called the listen backlog.
- The queue's size is the smaller of two numbers:
  - what the server asks for: Node asks for 511
  - the OS maximum, `kern.ipc.somaxconn`: 128 on macOS, 4096 on recent Linux
- When the queue is full, the OS resets new connections. k6 records `status: 0` with "connection reset by peer" or "broken pipe".
- I tested this on this Mac:
  - Bursts of 200–800 got only 130–155 requests through each, with both Next.js and the 30-line Express mock.
  - A bare Node server with its backlog set to 16 let 20 of 300 through.
- So on a Mac, only bursts up to about 120 measure SolarSave. Bigger bursts measure the laptop.
- For bigger bursts, raise the limit until the next reboot with `sudo sysctl -w kern.ipc.somaxconn=1024`. Node then gets its full 511. I haven't tested this here, because it needs sudo.
- The mock has the same limit. On a cold burst, the app opens a connection to the mock for every request.
- Docker lets more through, but not everything:
  - k6 connects to port 3000 on the Mac, where Docker Desktop's port forwarder passes connections into the container.
  - Measured: 52–77% of each 1,000 burst and 44–68% of each 5,000 burst got through.
  - The rest were reset at once, or dropped after about 15 s. The 15 s drop happened with both 3 s and 15 s mock latency, so the app didn't cause it.
  - So the error rate at 1,000 and 5,000 measures the laptop, not the app.
  - If you raise `somaxconn`, restart Docker Desktop afterwards in case the forwarder only reads the limit when it starts.
- On Vercel you don't control the backlog: the platform accepts connections and adds instances. The limit that matters there is 1,024 file descriptors per instance, shared by every request that instance is serving.

### 6.3 Sync, queue or a separate server

**Little's Law:** L = λ × W
- **λ** is the peak arrival rate in requests per second. At Y = 200 a minute, λ = 3.3/s.
- **W** is how long each request spends in the app. Use the p95 from your runs.
- **L** is how many requests are in flight at the same time.

Take three numbers from your runs:
- **W_fast:** the p95 with `LATENCY_MS=0`. That's SolarSave's own cost: 140 ms for one request, 0.9 s for 500 at once.
- **W_slow:** the slowest healthy request, 30.2 s, at 15 s latency with an empty cache. That's the worst case users feel.
- **C:** how many requests one instance held at once: 3,388, with no crash. That's a floor, because the laptop turned the rest away.

**Step 1: capacity.** Divide L by C to get the number of instances you need.
- At peak, L = 3.3 × 30.2 s ≈ 100 requests in flight, even with 15 s upstreams.
- One instance held 3,388, so it covers peak with about 30× headroom.
- CPU: one instance finishes 230–480 analyses a second. Peak needs 3.3.
- A Vercel function gets 1 vCPU and 2 GB by default, and up to 2 vCPU and 4 GB on Pro. Run the container with `--cpus 1 --memory 2g` to measure C at the default size.

**Step 2: the duration limit.** With Fluid compute, a Vercel function can run for 300 s by default. Hobby's maximum is 300 s and Pro's is 800 s, and Vercel kills a request that runs longer.
- The worst W measured here is 36.6 s (15 s latency, burst 5,000).
- But W has no ceiling: the FortyGuard call times out at 20 s, and the EIA and FRED fetches have no timeout at all. A hung upstream holds the request until Vercel kills it.

**Step 3: decide.**

| If your results show | Choose | Why |
|---|---|---|
| W_fast under 500 ms at your burst, W_slow far below the duration limit, and L well below C | **Stay synchronous** | The route itself is fast. When it's slow, it's waiting on upstreams, and it still finishes within one request. |
| W_slow could approach the duration limit, work has to survive a timeout or retry, or upstream quotas cap λ below your peak | **Queue**: return a job id and poll, for example with Vercel Workflows or a job queue | Requests stop holding a function open while they wait, and the queue drains at whatever rate the upstream allows. |
| W_fast misses 500 ms at your burst (the app's own CPU is the bottleneck, not the upstreams), or you need one shared cache, or work runs longer than 800 s | **Separate server**: an always-on Node service | You get more CPU per instance, one cache for the whole process, and no duration limit. |

FortyGuard is already asynchronous: the app submits a job and the browser polls every 30 s. That step already works like a queue.

**With these numbers, stay on Next.js and keep it synchronous.**
- **Stay:** the app never crashed, used a fifth of its memory, and covers peak about 30 times over. Every limit we hit was the laptop's.
- **W_fast misses 500 ms only at 1,000 requests at once.** At peak there are about 100 at once, and those are waiting on upstreams, not using CPU.
- **Queue: not for capacity.** Consider one only if upstreams are often 15 s or slower. Users would wait 15–30 s. A queue lets the app answer at once and retry later.
- **Separate backend: no.** You'd need one only if the app's own CPU became the limit, at hundreds of analyses a second per instance.

Two fixes are worth making:
- **Stop the cache stampede.** In an earlier run, 100 requests on an empty cache made 100 EIA and 100 FRED calls. Store the in-flight EIA and FRED promise in the cache, so concurrent requests share one call.
- **Give W a ceiling.** Add `AbortSignal.timeout(...)` to the EIA and FRED fetches, as FortyGuard's 20 s timeout does, so a request can't run anywhere near Vercel's limit.

Sources: [Vercel Functions limits](https://vercel.com/docs/functions/limitations), [Configuring maximum duration](https://vercel.com/docs/functions/configuring-functions/duration).
