import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { verifyReceiptWithPython } from "../src/lib/pythonBridge.ts";

const SECRET = "python-service-secret-0123456789abcdef";
const PAYLOAD = {
  imageBase64: "aGVsbG8=",
  paymentRail: "Direct Wire",
  expectedAmount: 500,
  currency: "USD",
  transactionRef: "WIRE-1",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("missing service secret fails closed without contacting the engine", async () => {
  let called = false;
  const result = await verifyReceiptWithPython(PAYLOAD, {
    serviceSecret: "",
    fetchImpl: async () => {
      called = true;
      return jsonResponse({ status: "VERIFIED" });
    },
  });
  assert.equal(called, false);
  assert.equal(result.status, "ERROR");
  assert.equal(result.source, "unconfigured");
  assert.equal(result.reason, "service_auth_not_configured");
  assert.equal(result.recommendation, "MANUAL_REVIEW_REQUIRED");
});

test("short service secret is rejected like a missing secret", async () => {
  const result = await verifyReceiptWithPython(PAYLOAD, { serviceSecret: "short" });
  assert.equal(result.status, "ERROR");
  assert.equal(result.source, "unconfigured");
});

test("timeout or network failure is UNVERIFIED, never VERIFIED", async () => {
  const result = await verifyReceiptWithPython(PAYLOAD, {
    serviceSecret: SECRET,
    fetchImpl: async () => {
      throw new Error("The operation was aborted due to timeout");
    },
  });
  assert.equal(result.status, "UNVERIFIED");
  assert.equal(result.reason, "service_timeout_or_unreachable");
  assert.equal(result.advisory, true);
  assert.equal(result.recommendation, "MANUAL_REVIEW_REQUIRED");
});

test("authentication and client errors from the engine are UNVERIFIED", async () => {
  for (const [status, reason] of [
    [401, "service_authentication_failed"],
    [403, "service_authentication_failed"],
    [400, "invalid_image"],
    [413, "request_too_large"],
    [500, "service_error_500"],
  ]) {
    const result = await verifyReceiptWithPython(PAYLOAD, {
      serviceSecret: SECRET,
      fetchImpl: async () => jsonResponse({ status: "VERIFIED" }, status),
    });
    assert.equal(result.status, "UNVERIFIED", `HTTP ${status} must not verify`);
    assert.equal(result.reason, reason);
  }
});

test("malformed JSON body is UNVERIFIED", async () => {
  const result = await verifyReceiptWithPython(PAYLOAD, {
    serviceSecret: SECRET,
    fetchImpl: async () => new Response("<html>bad gateway</html>", { status: 200 }),
  });
  assert.equal(result.status, "UNVERIFIED");
  assert.equal(result.reason, "malformed_response");
});

test("missing status field is treated as malformed", async () => {
  const result = await verifyReceiptWithPython(PAYLOAD, {
    serviceSecret: SECRET,
    fetchImpl: async () => jsonResponse({ ok: true }),
  });
  assert.equal(result.status, "UNVERIFIED");
  assert.equal(result.reason, "malformed_response");
});

test("every successful analysis remains advisory; engine VERIFIED is downgraded", async () => {
  const result = await verifyReceiptWithPython(PAYLOAD, {
    serviceSecret: SECRET,
    fetchImpl: async () =>
      jsonResponse({
        status: "VERIFIED",
        confidence_score: 98,
        clarity_score: 97,
        resolution: "1200x800",
      }),
  });
  assert.equal(result.status, "MANUAL_REVIEW_REQUIRED");
  assert.equal(result.advisory, true);
  assert.equal(result.source, "python_engine");
  assert.equal(result.recommendation, "MANUAL_REVIEW_REQUIRED");
  assert.equal(result.confidence_score, 98);
});

test("explicit engine statuses pass through without becoming success", async () => {
  for (const status of ["REJECTED", "UNVERIFIED", "ERROR", "MANUAL_REVIEW_REQUIRED"]) {
    const result = await verifyReceiptWithPython(PAYLOAD, {
      serviceSecret: SECRET,
      fetchImpl: async () => jsonResponse({ status }),
    });
    assert.equal(result.status, status);
    assert.equal(result.advisory, true);
  }
});

test("unknown or legacy PASS statuses never verify", async () => {
  for (const status of ["PASS", "OK", "SUCCESS", "", 42]) {
    const result = await verifyReceiptWithPython(PAYLOAD, {
      serviceSecret: SECRET,
      fetchImpl: async () => jsonResponse({ status }),
    });
    assert.notEqual(result.status, "VERIFIED");
    assert.notEqual(result.status, "PASS");
    assert.equal(result.status, "UNVERIFIED");
  }
});

test("service key is sent as a header and the secret is not placed in the body", async () => {
  let captured;
  await verifyReceiptWithPython(PAYLOAD, {
    serviceSecret: SECRET,
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return jsonResponse({ status: "UNVERIFIED" });
    },
  });
  assert.ok(captured.url.endsWith("/api/finance/verify-receipt"));
  assert.equal(captured.init.headers["X-Ekonnet-Service-Key"], SECRET);
  assert.ok(!String(captured.init.body).includes(SECRET), "secret must not be serialized into the body");
});

test("KYC analysis route authenticates to Python and never fabricates a PASS fallback", () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/api/kyc/analyze/route.ts"),
    "utf8"
  );
  assert.ok(source.includes("X-Ekonnet-Service-Key"));
  assert.ok(source.includes("PYTHON_SERVICE_SECRET"));
  assert.ok(!source.includes('"PASS"'), "no fabricated PASS status in KYC fallback");
  assert.ok(!source.includes("Live Human Biometric Verified"));
  assert.ok(source.includes('status: "UNVERIFIED"'));
});

test("ticket summarization route forwards the service key", () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/api/admin/tickets/summarize/route.ts"),
    "utf8"
  );
  assert.ok(source.includes("X-Ekonnet-Service-Key"));
  assert.ok(source.includes("PYTHON_SERVICE_SECRET"));
});

test("ledger reconciliation fallback is explicitly unverified", async () => {
  const { reconcileLedgerWithPython } = await import("../src/lib/pythonBridge.ts");
  const previous = process.env.PYTHON_SERVICE_SECRET;
  delete process.env.PYTHON_SERVICE_SECRET;
  try {
    const result = await reconcileLedgerWithPython({
      totalDeposits: 100,
      totalWithdrawals: 40,
      totalTradesVolume: 0,
      walletsAggregateUsd: 60,
      platformFeeReserveUsd: 0,
    });
    assert.equal(result.status, "UNVERIFIED");
    assert.equal(result.audit_passed, false);
    assert.equal(result.source, "local_fallback");
  } finally {
    if (previous !== undefined) process.env.PYTHON_SERVICE_SECRET = previous;
  }
});
