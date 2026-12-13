import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("landing page never treats a query parameter as KYC approval", () => {
  const page = read("src/app/page.tsx");
  assert.doesNotMatch(page, /successfully approved by Compliance/);
  assert.match(page, /Sign in to view your current KYC status/);
});

test("admin telemetry no longer shows fabricated cluster metrics", () => {
  const page = read("src/app/admin/page.tsx");
  const panel = read("src/components/admin/TelemetryPanel.tsx");
  assert.doesNotMatch(page, /99\.98%/);
  assert.doesNotMatch(page, /PostgreSQL 16/);
  assert.doesNotMatch(page, /Redis 7 Alpine/);
  assert.doesNotMatch(panel, /IOPS/);
  assert.doesNotMatch(panel, /ACTIVE MASTER/);
  assert.match(panel, /\/api\/health/);
});

test("ticket summarization calls the real API and is marked advisory", () => {
  const page = read("src/app/admin/page.tsx");
  assert.match(page, /\/api\/admin\/tickets\/summarize/);
  assert.doesNotMatch(page, /Gorelo AI conversation summary generated successfully/);
  assert.doesNotMatch(page, /Transaction verified against Wise API rail/);
});

test("admin login footer does not claim a hardware enclave or host IP", () => {
  const page = read("src/app/admin/login/page.tsx");
  assert.doesNotMatch(page, /Hardware Enclave/);
  assert.doesNotMatch(page, /82\.165\.10\.77/);
});

test("document-count reconciliation does not assert zero discrepancies", () => {
  const route = read("src/app/api/admin/finance/reconcile/route.ts");
  assert.doesNotMatch(route, /discrepanciesDetected:\s*0/);
  assert.match(route, /discrepanciesDetected:\s*null/);
  assert.match(route, /document_counts_only/);
});
