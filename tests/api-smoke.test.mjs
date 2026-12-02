import test from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.EKONNET_TEST_URL || "https://ekonnet.com";

test("GET / returns 200", async () => {
  const res = await fetch(`${BASE}/`);
  assert.equal(res.status, 200);
});

test("GET /api/market/forex returns 200 and rates object", async () => {
  const res = await fetch(`${BASE}/api/market/forex`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(json.count >= 10);
});

test("GET /api/market/stocks returns 200 and quotes array", async () => {
  const res = await fetch(`${BASE}/api/market/stocks`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(Array.isArray(json.quotes));
});

test("GET /api/explorer returns 200", async () => {
  const res = await fetch(`${BASE}/api/explorer`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
});

test("GET /api/search?q=btc returns 200 with results", async () => {
  const res = await fetch(`${BASE}/api/search?q=btc`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(json.results.length > 0);
});

test("POST /api/sso/authorize without session returns 401/403", async () => {
  const res = await fetch(`${BASE}/api/sso/authorize`, { method: "POST" });
  assert.ok(res.status === 401 || res.status === 403);
});
