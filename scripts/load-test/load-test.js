// Burst test for POST /api/analysis: sends BURST requests at the same moment and writes one
// JSON report with every request and the totals. Run from frontend/:
//
//   k6 run -e BURST=1 scripts/load-test/load-test.js      smoke: one request
//   k6 run -e BURST=200 scripts/load-test/load-test.js    burst: 200 at once
//
// The run passes when p95 is under P95_MS (default 500) and under 1% of requests fail.
import http from "k6/http";

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";
const BURST = Number(__ENV.BURST || 1);
const P95_MS = Number(__ENV.P95_MS || 500);
const MAX_ERROR_RATE = 0.01;

export const options = {
  // http.batch sends 6 requests per host at a time unless told otherwise.
  batch: BURST,
  batchPerHost: BURST,
  setupTimeout: "5m",
  thresholds: {
    // p95 of the successful requests only: failures fail fast and would flatter the p95.
    "http_req_duration{expected_response:true}": [`p(95)<${P95_MS}`],
    http_req_failed: [`rate<${MAX_ERROR_RATE}`],
  },
};

// The burst runs in setup() because what setup() returns is the only data k6 passes to
// handleSummary(), the one function that can write a file.
export function setup() {
  const runId = Date.now();
  const ids = Array.from({ length: BURST }, (_, i) => `${runId}-${i + 1}`);

  const responses = http.batch(
    ids.map((id) => ({
      method: "POST",
      url: `${BASE_URL}/api/analysis`,
      // The id doubles as the FortyGuard activity id, so it shows up in the mock's log.
      body: JSON.stringify({ stateCode: "TX", installationCost: 18000, monthlyBill: 150, systemCapacityKw: 6, fortyGuardActivityId: id }),
      params: { headers: { "Content-Type": "application/json" }, timeout: "60s" },
    }))
  );

  return { runId, requests: responses.map((res, i) => toRecord(ids[i], res)) };
}

// Nothing left to do here: setup() already sent the burst.
export default function afterBurst() {}

function toRecord(id, res) {
  let body = null;
  try {
    body = res.json();
  } catch {
    // No response, or not JSON.
  }
  return {
    id,
    status: res.status, // 0 means no response: refused, reset or timed out
    durationMs: Math.round(res.timings.duration),
    connectMs: Math.round(res.timings.connecting),
    response: res.status === 200 ? body.result.metrics : (body?.error ?? res.error),
  };
}

export function handleSummary(data) {
  const { runId, requests } = data.setup_data;
  const failed = requests.filter((r) => r.status !== 200).length;
  const ms = data.metrics["http_req_duration{expected_response:true}"].values;
  const passed = Object.values(data.metrics).every((m) => Object.values(m.thresholds || {}).every((t) => t.ok));

  const report = {
    runId,
    url: `${BASE_URL}/api/analysis`,
    burst: BURST,
    limits: { p95Ms: P95_MS, maxErrorRate: MAX_ERROR_RATE },
    passed,
    totals: { requests: requests.length, ok: requests.length - failed, failed, errorRate: failed / requests.length },
    latencyMs: { avg: ms.avg, median: ms.med, p90: ms["p(90)"], p95: ms["p(95)"], max: ms.max },
    requests,
  };

  const file = `scripts/load-test/results/burst-${BURST}-${runId}.json`;
  const pct = (n) => `${(n * 100).toFixed(1)}%`;
  const text = [
    `Burst of ${BURST} to ${report.url}`,
    `  ${report.totals.ok} ok, ${failed} failed (${pct(report.totals.errorRate)}, limit ${pct(MAX_ERROR_RATE)})`,
    `  p95 ${Math.round(ms["p(95)"])} ms (limit ${P95_MS} ms), median ${Math.round(ms.med)} ms, max ${Math.round(ms.max)} ms`,
    `  ${passed ? "PASSED" : "FAILED"}`,
    `  Report: ${file}`,
  ].join("\n");

  return { [file]: JSON.stringify(report, null, 2), stdout: `\n${text}\n\n` };
}
