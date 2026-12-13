import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("approve route forwards manual review attestation and is rate limited", () => {
  const source = read("src/app/api/finance/approve/route.ts");
  assert.match(source, /manualVerificationConfirmed/);
  assert.match(source, /manualVerificationNote/);
  assert.match(source, /enforceRequestRateLimit/);
});

test("verify-receipt route reports success only for VERIFIED", () => {
  const source = read("src/app/api/finance/verify-receipt/route.ts");
  assert.match(source, /success:\s*result\.status\s*===\s*"VERIFIED"/);
  assert.doesNotMatch(source, /success:\s*true/);
  assert.match(source, /enforceRequestRateLimit/);
});

test("approveDeposit refuses unverified statuses before writing", () => {
  const source = read("src/lib/services/ledgerService.ts");
  assert.match(source, /evaluateDepositApproval/);
  assert.match(source, /if \(!decision\.allowed\)/);
  assert.match(source, /manualVerification/);
});

test("admin UI collects a manual note and no longer claims a 94.8% pass rate", () => {
  const page = read("src/app/admin/page.tsx");
  const panel = read("src/components/admin/DepositsPanel.tsx");
  assert.match(page, /manualVerificationNote/);
  assert.match(page, /window\.prompt/);
  assert.doesNotMatch(panel, /94\.8%/);
  assert.doesNotMatch(panel, /Ledger Invariant/);
});
