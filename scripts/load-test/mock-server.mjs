// Mock FortyGuard, EIA and FRED for load testing /api/analysis.
// Every request gets the same data from mock-data.json. LATENCY_MS delays every response.
//
//   node scripts/load-test/mock-server.mjs                    fast upstreams
//   LATENCY_MS=2000 node scripts/load-test/mock-server.mjs    slow upstreams
import express from "express";
import data from "./mock-data.json" with { type: "json" };

const PORT = Number(process.env.PORT || 4010);
const LATENCY_MS = Number(process.env.LATENCY_MS || 0);

const app = express();

// Log the path only: the EIA query string carries the api_key.
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.path}`);
  setTimeout(next, LATENCY_MS);
});

// FortyGuard: the status of an analysis task. Every id is "Completed" with the same result.
app.get("/fortyguard/status/:id", (req, res) => {
  res.json({ ...data.fortyguard, data: { ...data.fortyguard.data, activity_id: req.params.id } });
});

// EIA: the latest residential electricity price.
app.get("/eia", (req, res) => res.json(data.eia));

// FRED: 10-year Treasury yields as CSV. /api/analysis needs this one too.
app.get("/fred", (req, res) => res.type("text/csv").send(data.fred));

app.listen(PORT, () => console.log(`Mock upstreams on http://localhost:${PORT} with ${LATENCY_MS} ms latency`));
