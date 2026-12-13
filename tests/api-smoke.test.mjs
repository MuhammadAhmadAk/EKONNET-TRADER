import test from "node:test";
import assert from "node:assert/strict";

// Smoke tests only run against an explicitly supplied target. They must never
// default to the production site.
const BASE = (process.env.EKONNET_TEST_URL || "").replace(/\/+$/, "");
const SKIP = BASE ? false : "Set EKONNET_TEST_URL to run live smoke tests.";
const maybeTest = BASE
  ? test
  : (name, fn) => test(name, { skip: SKIP }, fn);

maybeTest("GET / returns 200", async () => {
  const res = await fetch(`${BASE}/`);
  assert.equal(res.status, 200);
});

maybeTest("GET /about, /support, /report-abuse, /explorer return 200", async () => {
  for (const route of ["/about", "/support", "/report-abuse", "/explorer"]) {
    const res = await fetch(`${BASE}${route}`);
    assert.equal(res.status, 200, `Expected 200 for ${route}`);
  }
});

maybeTest("GET /api/market/forex returns 200 and rates object", async () => {
  const res = await fetch(`${BASE}/api/market/forex`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(json.count >= 10);
});

maybeTest("GET /api/market/stocks returns 200 and quotes array", async () => {
  const res = await fetch(`${BASE}/api/market/stocks`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(Array.isArray(json.quotes));
});

maybeTest("GET /api/explorer returns 200", async () => {
  const res = await fetch(`${BASE}/api/explorer`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
});

maybeTest("GET /api/search?q=btc returns 200 with results", async () => {
  const res = await fetch(`${BASE}/api/search?q=btc`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(json.results.length > 0);
});

maybeTest("POST /api/sso/authorize without session returns 401/403", async () => {
  const res = await fetch(`${BASE}/api/sso/authorize`, { method: "POST" });
  assert.ok(res.status === 401 || res.status === 403);
});

maybeTest("POST /api/admin/broadcasts without session returns 401", async () => {
  const res = await fetch(`${BASE}/api/admin/broadcasts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Test", message: "Test" }),
  });
  assert.ok(res.status === 401 || res.status === 403);
});

maybeTest("POST /api/auth/register rejects under-18 applicant", async () => {
  const res = await fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: `underage_${Date.now()}`,
      password: "Password123!",
      fullName: "Minor User",
      dob: "2012-05-01",
      emails: ["minor@example.com"],
      agreedTerms: true,
    }),
  });
  assert.equal(res.status, 403);
});
