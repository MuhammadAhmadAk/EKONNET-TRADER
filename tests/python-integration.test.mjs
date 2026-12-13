import test from "node:test";
import assert from "node:assert/strict";
import { verifyReceiptWithPython } from "../src/lib/pythonBridge.ts";

const BASE_URL = process.env.PYTHON_ENGINE_TEST_URL;
const SERVICE_SECRET = process.env.PYTHON_SERVICE_TEST_SECRET;
const skip =
  !BASE_URL || !SERVICE_SECRET
    ? "requires PYTHON_ENGINE_TEST_URL and PYTHON_SERVICE_TEST_SECRET"
    : false;

const PAYLOAD = {
  imageBase64:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=",
  paymentRail: "Direct Wire",
  expectedAmount: 100,
  currency: "USD",
  transactionRef: "INTEGRATION-1",
};

test("Node bridge authenticates to the real Python service", { skip }, async () => {
  const result = await verifyReceiptWithPython(PAYLOAD, {
    serviceUrl: BASE_URL,
    serviceSecret: SERVICE_SECRET,
    timeoutMs: 5000,
  });

  assert.equal(result.source, "python_engine");
  assert.equal(result.advisory, true);
  assert.notEqual(result.status, "VERIFIED");
  assert.notEqual(result.status, "PASS");
  assert.ok(["UNVERIFIED", "MANUAL_REVIEW_REQUIRED"].includes(result.status));
  assert.equal(result.recommendation, "MANUAL_REVIEW_REQUIRED");
});

test("Python rejects a wrong service credential over real HTTP", { skip }, async () => {
  const result = await verifyReceiptWithPython(PAYLOAD, {
    serviceUrl: BASE_URL,
    serviceSecret: "wrong-secret-0123456789abcdef0123456789",
    timeoutMs: 5000,
  });

  assert.equal(result.status, "UNVERIFIED");
  assert.equal(result.reason, "service_authentication_failed");
  assert.equal(result.recommendation, "MANUAL_REVIEW_REQUIRED");
});

test("Python health endpoint is minimal and docs are disabled", { skip }, async () => {
  const health = await fetch(`${BASE_URL}/health`, { signal: AbortSignal.timeout(3000) });
  assert.equal(health.status, 200);
  const body = await health.json();
  assert.deepEqual(body, { status: "ok" });

  const docs = await fetch(`${BASE_URL}/docs`, { signal: AbortSignal.timeout(3000) });
  assert.equal(docs.status, 404);
});
