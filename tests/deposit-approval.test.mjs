import test from "node:test";
import assert from "node:assert/strict";
import { evaluateDepositApproval } from "../src/lib/services/ledgerService.ts";

function depositWith(status) {
  return {
    id: "DEP-TEST",
    userId: "EKON-1",
    userName: "Trader",
    amount: 100,
    currency: "USD",
    paymentRail: "Direct Wire",
    transactionRef: "REF-1",
    status: "PENDING",
    createdAt: new Date().toISOString(),
    cvVerification: status
      ? { status, details: "test", verifiedAt: new Date().toISOString() }
      : undefined,
  };
}

const NO_MANUAL = { confirmed: false, note: "" };
const MANUAL_OK = { confirmed: true, note: "Reviewed the bank statement reference manually." };

test("missing verification record blocks crediting", () => {
  assert.equal(evaluateDepositApproval(depositWith(null), MANUAL_OK).allowed, false);
});

test("UNVERIFIED receipt blocks crediting", () => {
  assert.equal(evaluateDepositApproval(depositWith("UNVERIFIED"), MANUAL_OK).allowed, false);
});

test("ERROR receipt blocks crediting (technical failure is not payment confirmation)", () => {
  assert.equal(evaluateDepositApproval(depositWith("ERROR"), MANUAL_OK).allowed, false);
});

test("REJECTED receipt blocks crediting", () => {
  assert.equal(evaluateDepositApproval(depositWith("REJECTED"), MANUAL_OK).allowed, false);
});

test("MANUAL_REVIEW_REQUIRED blocks crediting without explicit confirmation", () => {
  assert.equal(
    evaluateDepositApproval(depositWith("MANUAL_REVIEW_REQUIRED"), NO_MANUAL).allowed,
    false
  );
});

test("MANUAL_REVIEW_REQUIRED blocks confirmation with a too-short note", () => {
  assert.equal(
    evaluateDepositApproval(depositWith("MANUAL_REVIEW_REQUIRED"), {
      confirmed: true,
      note: "ok",
    }).allowed,
    false
  );
});

test("MANUAL_REVIEW_REQUIRED allows crediting only with confirmation and a real note", () => {
  assert.equal(
    evaluateDepositApproval(depositWith("MANUAL_REVIEW_REQUIRED"), MANUAL_OK).allowed,
    true
  );
});

test("VERIFIED receipt allows crediting", () => {
  assert.equal(evaluateDepositApproval(depositWith("VERIFIED"), NO_MANUAL).allowed, true);
});

test("unknown verification state blocks crediting", () => {
  assert.equal(evaluateDepositApproval(depositWith("SOMETHING_ELSE"), MANUAL_OK).allowed, false);
});
