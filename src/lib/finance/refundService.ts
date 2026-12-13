import { ObjectId, type Db } from "mongodb";
import {
  requireAuthoritativeLedgerDb,
  normalizeCurrency,
  validatePositiveAmountMinor,
  isSupportedCurrency,
  debitWalletIdempotent,
  recordLedgerEntry,
  getAuthoritativeWallet,
  maybeTriggerFailureHook,
  FinancialValidationError,
} from "./walletService";
import type { SupportedWalletCurrency, WalletBalancesMap } from "./walletService";
import { fromMinor, toMinor, roundDiv } from "./money";
import { registerOperation, completeOperation, operationIdFor } from "./financialOperations";
import { getRefundAdapter, ProviderTimeoutError, ProviderRejectedError } from "./paymentProviders";
import { getDatabase } from "../mongodb";
import { createAuditLog } from "../dbService";

export type RefundStatus =
  | "PROCESSING"
  | "WALLET_REVERSED"
  | "EXTERNAL_PENDING"
  | "EXTERNAL_SUBMITTED"
  | "EXTERNAL_FAILED"
  | "COMPLETED"
  | "FAILED";

export type ReimbursementStatus = "PENDING_MANUAL" | "PENDING_PROVIDER" | "SUBMITTED" | "CONFIRMED" | "FAILED";

export interface RefundRecord {
  refundId: string;
  idempotencyKey?: string;
  originalDepositId: string;
  userId: string;
  userName?: string;
  walletCurrency: SupportedWalletCurrency;
  walletDebitAmount: number;
  walletDebitMinor: number;
  originalPaymentMethod: string;
  originalProviderTransactionId?: string | null;
  originalDepositCurrency: string;
  originalDepositAmount: number;
  originalRefundMinor: number;
  reason: string;
  /** Internal accounting reversal state. */
  accountingStatus: "PENDING" | "REVERSED" | "FAILED";
  /** COMPLETED only once the ORIGINAL payment source has been reimbursed (provider or verified manual evidence). */
  status: RefundStatus;
  reimbursementStatus?: ReimbursementStatus;
  providerRefundReference?: string;
  providerIdempotencyKey?: string;
  reimbursementEvidence?: { type: "PROVIDER" | "MANUAL"; reference: string; note?: string; confirmedBy?: string; at: string };
  externalLastError?: string;
  reversalJournalId?: string;
  originalJournalId?: string;
  refundedBy: string;
  refundedByRole: string;
  createdAt: string;
  walletReversedAt?: string;
  completedAt?: string;
  failureReason?: string;
}

const ADMIN_ROLES = ["master_admin", "management", "staff"];

/** Credited wallet amount recorded at deposit approval; never recomputed from a hardcoded FX rate. */
export function resolveCreditedWalletAmount(deposit: any): { walletCurrency: SupportedWalletCurrency; walletMinor: bigint } {
  if (deposit.creditedCurrency && deposit.creditedAmount !== undefined) {
    const cur = normalizeCurrency(deposit.creditedCurrency);
    return { walletCurrency: cur, walletMinor: toMinor(Number(deposit.creditedAmount), cur) };
  }
  const raw = String(deposit.currency || "USD").toUpperCase();
  if (isSupportedCurrency(raw)) return { walletCurrency: raw, walletMinor: toMinor(Number(deposit.amount), raw) };
  throw new FinancialValidationError(`Deposit ${deposit.id} was credited via a currency conversion that was not recorded; manual review required.`, 409, "CONVERSION_RECORD_MISSING");
}

function refundedSoFarMinor(deposit: any, cur: string): bigint {
  if (deposit.refundedWalletMinor !== undefined) return BigInt(Math.round(Number(deposit.refundedWalletMinor)));
  return deposit.refundedWalletAmount ? toMinor(Number(deposit.refundedWalletAmount), cur) : 0n;
}

type RefundResult = {
  refund: RefundRecord;
  walletBalances: WalletBalancesMap;
  remainingRefundableAmount: number;
  depositStatus: string;
  idempotentReplay: boolean;
};

export async function executeDepositRefund(params: {
  depositId: string;
  refundAmount?: unknown;
  reason?: string;
  actorId: string;
  actorName?: string;
  actorRole: string;
  idempotencyKey?: string;
  auditMeta?: { ip: string; country: string };
  ledgerDb?: Db;
}): Promise<RefundResult> {
  const depositId = String(params.depositId || "").trim();
  if (!depositId) throw new FinancialValidationError("depositId is required.", 400);
  const reason = String(params.reason || "Admin reimbursement to original payment source").trim();
  if (reason.length < 3) throw new FinancialValidationError("A valid refund reason is required.", 400);
  if (!ADMIN_ROLES.includes(params.actorRole)) throw new FinancialValidationError("Forbidden.", 403);

  const ledgerDb = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const depositsCol = ledgerDb.collection<any>("deposit_requests");
  const refundsCol = ledgerDb.collection<RefundRecord>("refunds");

  const scopedKey = params.idempotencyKey ? `REFUND:${depositId}:${String(params.idempotencyKey).trim()}` : undefined;
  if (scopedKey) {
    const existing = await refundsCol.findOne({ idempotencyKey: scopedKey });
    if (existing) {
      if (existing.status === "PROCESSING") return finalizeRefundExecution(existing, ledgerDb, params.auditMeta);
      return replayResult(existing, ledgerDb);
    }
  }

  const deposit = await findDepositAcrossCollections(depositId, ledgerDb);
  if (!deposit) throw new FinancialValidationError("Original deposit record not found.", 404);

  if (deposit.userId === params.actorId && params.actorRole !== "master_admin") {
    throw new FinancialValidationError("Segregation of duties: cannot refund your own deposit.", 403, "SEGREGATION_OF_DUTIES");
  }
  const st = String(deposit.status || "").toUpperCase();
  if (st === "REFUNDED") throw new FinancialValidationError("Deposit has already been fully refunded.", 409);
  if (st !== "APPROVED" && st !== "PARTIALLY_REFUNDED") {
    throw new FinancialValidationError(`Deposit ${deposit.id} is in status "${deposit.status}" and is not eligible for refund. Only APPROVED deposits can be refunded.`, 409);
  }

  const { walletCurrency, walletMinor: totalCreditedMinor } = resolveCreditedWalletAmount(deposit);
  const alreadyMinor = refundedSoFarMinor(deposit, walletCurrency);
  const remainingMinor = totalCreditedMinor - alreadyMinor;
  if (remainingMinor <= 0n) throw new FinancialValidationError("Deposit has zero remaining refundable amount.", 409);

  const requestedMinor =
    params.refundAmount !== undefined && params.refundAmount !== null
      ? validatePositiveAmountMinor(params.refundAmount, walletCurrency, "REFUND")
      : remainingMinor;
  if (requestedMinor > remainingMinor) {
    throw new FinancialValidationError(
      `Refund amount (${fromMinor(requestedMinor, walletCurrency)} ${walletCurrency}) exceeds remaining refundable amount (${fromMinor(remainingMinor, walletCurrency)} ${walletCurrency}).`,
      409
    );
  }

  const origCur = String(deposit.currency || walletCurrency).toUpperCase();
  const origTotalMinor = toMinor(Number(deposit.amount), origCur);
  const origAlready = deposit.refundedOriginalMinor !== undefined ? BigInt(Math.round(Number(deposit.refundedOriginalMinor))) : 0n;
  // Proportional original-currency amount; the final refund takes the exact remainder (no rounding drift).
  const origRefundMinor =
    requestedMinor === remainingMinor
      ? origTotalMinor - origAlready
      : roundDiv(requestedMinor * origTotalMinor, totalCreditedMinor, "DOWN");

  const refundId = `RFD-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const now = new Date().toISOString();

  await registerOperation(
    { type: "REFUND", referenceId: refundId, userId: deposit.userId, currency: walletCurrency, amountMinor: requestedMinor, payload: { refundId, depositId: deposit.id, requestedMinor: Number(requestedMinor) } },
    ledgerDb
  );

  // Atomically claim refundable allowance (blocks concurrent over-refund even if the wallet holds enough).
  const maxPrior = Number(totalCreditedMinor - requestedMinor);
  const claimed = await depositsCol.findOneAndUpdate(
    {
      id: deposit.id,
      status: { $in: ["APPROVED", "approved", "PARTIALLY_REFUNDED"] },
      $or: [{ refundedWalletMinor: { $exists: false } }, { refundedWalletMinor: { $lte: maxPrior } }],
    },
    { $inc: { refundedWalletMinor: Number(requestedMinor), refundedOriginalMinor: Number(origRefundMinor) }, $push: { refundClaims: refundId } as any, $set: { updatedAt: now } },
    { returnDocument: "after" }
  );
  if (!claimed) {
    await completeOperation(operationIdFor("REFUND", refundId), { terminal: "ALLOWANCE_NOT_CLAIMED" }, ledgerDb);
    throw new FinancialValidationError("Concurrent or duplicate refund prevented: refundable balance on deposit was already claimed.", 409);
  }

  const origJournal = await ledgerDb.collection<any>("ledger_journal").findOne({ referenceId: deposit.id, transactionType: "DEPOSIT" });
  const draft: RefundRecord = {
    refundId,
    ...(scopedKey ? { idempotencyKey: scopedKey } : {}),
    originalDepositId: deposit.id,
    userId: deposit.userId,
    userName: deposit.userName,
    walletCurrency,
    walletDebitAmount: Number(fromMinor(requestedMinor, walletCurrency)),
    walletDebitMinor: Number(requestedMinor),
    originalPaymentMethod: deposit.paymentRail || deposit.method || "UNKNOWN",
    originalProviderTransactionId: deposit.providerTransactionId ?? null,
    originalDepositCurrency: origCur,
    originalDepositAmount: Number(fromMinor(origRefundMinor, origCur)),
    originalRefundMinor: Number(origRefundMinor),
    reason,
    accountingStatus: "PENDING",
    status: "PROCESSING",
    originalJournalId: origJournal?.id ? String(origJournal.id) : undefined,
    refundedBy: params.actorId,
    refundedByRole: params.actorRole,
    createdAt: now,
  };
  await refundsCol.insertOne(draft);

  try {
    return await finalizeRefundExecution(draft, ledgerDb, params.auditMeta);
  } catch (err: any) {
    const wallet = await getAuthoritativeWallet(draft.userId, { ledgerDb });
    const debited = wallet.appliedOperations?.includes(`REFUND_DEBIT:${draft.refundId}`);
    if (!debited) {
      await releaseRefundAllowance(draft, ledgerDb, err?.message || "Wallet debit failed during refund");
    }
    throw err;
  }
}

async function releaseRefundAllowance(refund: RefundRecord, ledgerDb: Db, why: string) {
  const res = await ledgerDb.collection<any>("deposit_requests").updateOne(
    { id: refund.originalDepositId, refundClaims: refund.refundId },
    { $inc: { refundedWalletMinor: -refund.walletDebitMinor, refundedOriginalMinor: -refund.originalRefundMinor }, $pull: { refundClaims: refund.refundId } as any, $set: { updatedAt: new Date().toISOString() } }
  );
  await ledgerDb.collection<RefundRecord>("refunds").updateOne(
    { refundId: refund.refundId },
    { $set: { status: "FAILED", accountingStatus: "FAILED", failureReason: why } }
  );
  await completeOperation(operationIdFor("REFUND", refund.refundId), { terminal: "FAILED_BEFORE_DEBIT", allowanceReleased: res.modifiedCount === 1 }, ledgerDb);
}

async function replayResult(refund: RefundRecord, ledgerDb: Db): Promise<RefundResult> {
  const dep = await findDepositAcrossCollections(refund.originalDepositId, ledgerDb);
  const wallet = await getAuthoritativeWallet(refund.userId, { ledgerDb });
  let remaining = 0;
  if (dep) {
    const { walletCurrency, walletMinor } = resolveCreditedWalletAmount(dep);
    remaining = Number(fromMinor(walletMinor - refundedSoFarMinor(dep, walletCurrency), walletCurrency));
  }
  return { refund, walletBalances: wallet.balances, remainingRefundableAmount: Math.max(0, remaining), depositStatus: dep?.status || "REFUNDED", idempotentReplay: true };
}

function reimbursementPlan(refund: RefundRecord): ReimbursementStatus {
  if (refund.originalProviderTransactionId) {
    try {
      const a = getRefundAdapter(refund.originalPaymentMethod);
      if (a.name === "SANDBOX") return "PENDING_PROVIDER";
    } catch {
      // fall through
    }
  }
  return "PENDING_MANUAL";
}

async function finalizeRefundExecution(refund: RefundRecord, ledgerDb: Db, auditMeta?: { ip: string; country: string }): Promise<RefundResult> {
  const depositsCol = ledgerDb.collection<any>("deposit_requests");
  const refundsCol = ledgerDb.collection<RefundRecord>("refunds");
  const opKey = `REFUND_DEBIT:${refund.refundId}`;

  const { wallet } = await debitWalletIdempotent({
    userId: refund.userId,
    currency: refund.walletCurrency,
    amount: refund.walletDebitAmount,
    operationKey: opKey,
    ledgerDb,
  });
  maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");

  const railSlug = refund.originalPaymentMethod.toUpperCase().replace(/\s+/g, "_");
  const { entry: reversal } = await recordLedgerEntry(
    {
      operationKey: opKey,
      transactionType: "REFUND_REVERSAL",
      debitAccount: `USER_WALLET_${refund.userId}`,
      creditAccount: `BANK_CLEARING_${railSlug}`,
      amount: refund.walletDebitAmount,
      currency: refund.walletCurrency,
      referenceId: refund.refundId,
      originalEntryId: refund.originalJournalId || refund.originalDepositId,
      userId: refund.userId,
      description: `Refund ${refund.refundId} internal wallet reversal for deposit ${refund.originalDepositId}: ${refund.reason}`,
    },
    ledgerDb
  );
  maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");

  const dep = await depositsCol.findOne({ id: refund.originalDepositId });
  const { walletCurrency, walletMinor } = resolveCreditedWalletAmount(dep);
  const cumulative = refundedSoFarMinor(dep, walletCurrency);
  const remaining = walletMinor - cumulative;
  const newStatus = remaining <= 0n ? "REFUNDED" : "PARTIALLY_REFUNDED";
  const at = new Date().toISOString();

  await depositsCol.updateOne(
    { id: refund.originalDepositId },
    { $set: { status: newStatus, refundedWalletAmount: Number(fromMinor(cumulative, walletCurrency)), lastRefundId: refund.refundId, refundReason: refund.reason, refundedBy: refund.refundedBy, refundedAt: at, updatedAt: at } }
  );
  const plan = reimbursementPlan(refund);
  // Internal reversal done. The refund is NOT COMPLETED: the original payment source has not been reimbursed yet.
  await refundsCol.updateOne(
    { refundId: refund.refundId, status: "PROCESSING" },
    { $set: { status: "WALLET_REVERSED", accountingStatus: "REVERSED", reimbursementStatus: plan, reversalJournalId: reversal.id, walletReversedAt: at } }
  );
  await completeOperation(operationIdFor("REFUND", refund.refundId), { journalId: reversal.id }, ledgerDb);

  await createAuditLog({
    userId: refund.refundedBy,
    userName: refund.refundedBy,
    role: refund.refundedByRole as any,
    actionType: "SETTLEMENT",
    description: `Refund ${refund.refundId}: reversed ${refund.walletDebitAmount} ${refund.walletCurrency} from wallet ${refund.userId} (deposit ${refund.originalDepositId}). External reimbursement status: ${plan}.`,
    ipAddress: auditMeta?.ip || "Unknown",
    location: `Treasury Refund Engine · ${auditMeta?.country || "Unknown"}`,
    status: "SUCCESS",
  });

  const fresh = (await refundsCol.findOne({ refundId: refund.refundId }))!;
  return {
    refund: fresh,
    walletBalances: wallet.balances,
    remainingRefundableAmount: Math.max(0, Number(fromMinor(remaining, walletCurrency))),
    depositStatus: newStatus,
    idempotentReplay: false,
  };
}

export async function recoverRefund(refundId: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const refund = await db.collection<RefundRecord>("refunds").findOne({ refundId });
  if (!refund) {
    // Operation registered, allowance possibly claimed, but refund record never written -> release the claim.
    const op = await db.collection<any>("financial_operations").findOne({ operationId: operationIdFor("REFUND", refundId) });
    const depositId = op?.payload?.depositId;
    const requested = Number(op?.payload?.requestedMinor || 0);
    if (depositId && requested > 0) {
      await db.collection<any>("deposit_requests").updateOne(
        { id: depositId, refundClaims: refundId },
        { $inc: { refundedWalletMinor: -requested }, $pull: { refundClaims: refundId } as any }
      );
    }
    return completeOperation(operationIdFor("REFUND", refundId), { note: "claim released, no refund record" }, db);
  }
  if (refund.status === "PROCESSING") {
    await finalizeRefundExecution(refund, db);
    return;
  }
  await completeOperation(operationIdFor("REFUND", refundId), { alreadyAt: refund.status }, db);
}

// ---------------------------------------------------------------------------
// External reimbursement to the ORIGINAL payment source
// ---------------------------------------------------------------------------

export async function initiateExternalRefund(params: { refundId: string; actorId: string; actorRole: string; ledgerDb?: Db }): Promise<{ refund: RefundRecord; outcome: "SUBMITTED" | "PENDING_LOOKUP" | "FAILED" }> {
  if (!ADMIN_ROLES.includes(params.actorRole)) throw new FinancialValidationError("Forbidden.", 403);
  const db = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const col = db.collection<RefundRecord>("refunds");
  const refund = await col.findOne({ refundId: params.refundId });
  if (!refund) throw new FinancialValidationError("Refund not found.", 404);
  if (refund.status === "EXTERNAL_SUBMITTED") return { refund, outcome: "SUBMITTED" };
  if (refund.status !== "WALLET_REVERSED" && refund.status !== "EXTERNAL_PENDING" && refund.status !== "EXTERNAL_FAILED") {
    throw new FinancialValidationError(`Refund ${refund.refundId} must be WALLET_REVERSED before external reimbursement (status: ${refund.status}).`, 409);
  }
  if (!refund.originalProviderTransactionId) {
    throw new FinancialValidationError("The original provider transaction id is unknown; reimbursement must be completed manually with evidence.", 409, "REFUND_PROVIDER_TRANSACTION_MISSING");
  }
  const adapter = getRefundAdapter(refund.originalPaymentMethod);
  const key = refund.providerIdempotencyKey || `REFUNDEXT:${refund.refundId}`;
  const existing = await adapter.lookupByIdempotencyKey(key);

  if (refund.status !== "EXTERNAL_PENDING") {
    const claimed = await col.findOneAndUpdate(
      { refundId: refund.refundId, status: { $in: ["WALLET_REVERSED", "EXTERNAL_FAILED"] } },
      { $set: { status: "EXTERNAL_PENDING", providerIdempotencyKey: key } },
      { returnDocument: "after" }
    );
    if (!claimed) throw new FinancialValidationError("Refund was claimed concurrently.", 409);
  }
  await registerOperation({ type: "REFUND_EXTERNAL", referenceId: refund.refundId, userId: refund.userId, currency: refund.originalDepositCurrency, amountMinor: refund.originalRefundMinor, payload: { refundId: refund.refundId }, graceMs: 30_000 }, db);

  const markSubmitted = async (providerRefundReference: string) => {
    await col.updateOne({ refundId: refund.refundId, status: "EXTERNAL_PENDING" }, { $set: { status: "EXTERNAL_SUBMITTED", reimbursementStatus: "SUBMITTED", providerRefundReference, externalLastError: undefined } });
    await completeOperation(operationIdFor("REFUND_EXTERNAL", refund.refundId), { providerRefundReference }, db);
    return (await col.findOne({ refundId: refund.refundId }))!;
  };
  if (existing) return { refund: await markSubmitted(existing.providerReference), outcome: "SUBMITTED" };
  return submitExternalRefund(refund, key, db, markSubmitted);
}

async function submitExternalRefund(refund: RefundRecord, key: string, db: Db, markSubmitted: (ref: string) => Promise<RefundRecord>) {
  const col = db.collection<RefundRecord>("refunds");
  try {
    const res = await getRefundAdapter(refund.originalPaymentMethod).submitRefund({
      idempotencyKey: key,
      refundId: refund.refundId,
      originalProviderTransactionId: refund.originalProviderTransactionId!,
      amountMinor: refund.originalRefundMinor,
      currency: refund.originalDepositCurrency,
      paymentMethod: refund.originalPaymentMethod,
    });
    return { refund: await markSubmitted(res.providerReference), outcome: "SUBMITTED" as const };
  } catch (err: any) {
    if (err instanceof ProviderTimeoutError) {
      await col.updateOne({ refundId: refund.refundId }, { $set: { externalLastError: "TIMEOUT: provider outcome unknown; awaiting lookup" } });
      return { refund: (await col.findOne({ refundId: refund.refundId }))!, outcome: "PENDING_LOOKUP" as const };
    }
    if (err instanceof ProviderRejectedError) {
      await col.updateOne({ refundId: refund.refundId, status: "EXTERNAL_PENDING" }, { $set: { status: "EXTERNAL_FAILED", reimbursementStatus: "FAILED", externalLastError: err.message } });
      await completeOperation(operationIdFor("REFUND_EXTERNAL", refund.refundId), { failed: err.message }, db);
      return { refund: (await col.findOne({ refundId: refund.refundId }))!, outcome: "FAILED" as const };
    }
    throw err;
  }
}

export async function recoverExternalRefund(refundId: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const col = db.collection<RefundRecord>("refunds");
  const refund = await col.findOne({ refundId });
  if (!refund || refund.status !== "EXTERNAL_PENDING") return completeOperation(operationIdFor("REFUND_EXTERNAL", refundId), { alreadyAt: refund?.status ?? "missing" }, db);
  const key = refund.providerIdempotencyKey || `REFUNDEXT:${refundId}`;
  const found = await getRefundAdapter(refund.originalPaymentMethod).lookupByIdempotencyKey(key);
  const markSubmitted = async (ref: string) => {
    await col.updateOne({ refundId, status: "EXTERNAL_PENDING" }, { $set: { status: "EXTERNAL_SUBMITTED", reimbursementStatus: "SUBMITTED", providerRefundReference: ref } });
    await completeOperation(operationIdFor("REFUND_EXTERNAL", refundId), { providerRefundReference: ref }, db);
    return (await col.findOne({ refundId }))!;
  };
  if (found) {
    await markSubmitted(found.providerReference);
    return;
  }
  const res = await submitExternalRefund(refund, key, db, markSubmitted);
  if (res.outcome === "PENDING_LOOKUP") throw new ProviderTimeoutError("refund still unresolved");
}

export async function confirmExternalRefund(params: {
  refundId: string;
  source: "PROVIDER" | "MANUAL";
  providerRefundReference?: string;
  evidenceReference?: string;
  evidenceNote?: string;
  actorId?: string;
  actorRole?: string;
  ledgerDb?: Db;
}): Promise<RefundRecord> {
  const db = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const col = db.collection<RefundRecord>("refunds");
  const refund = await col.findOne({ refundId: params.refundId });
  if (!refund) throw new FinancialValidationError("Refund not found.", 404);
  if (refund.status === "COMPLETED") return refund;

  let evidence: NonNullable<RefundRecord["reimbursementEvidence"]>;
  let from: RefundStatus[];
  if (params.source === "PROVIDER") {
    if (!params.providerRefundReference || params.providerRefundReference !== refund.providerRefundReference) {
      throw new FinancialValidationError("Provider refund reference does not match.", 409, "PROVIDER_REFERENCE_MISMATCH");
    }
    from = ["EXTERNAL_SUBMITTED"];
    evidence = { type: "PROVIDER", reference: params.providerRefundReference, at: new Date().toISOString() };
  } else {
    if (!params.actorId || !params.actorRole || !ADMIN_ROLES.includes(params.actorRole)) throw new FinancialValidationError("Forbidden.", 403);
    if (!params.evidenceReference || params.evidenceReference.trim().length < 6 || !params.evidenceNote || params.evidenceNote.trim().length < 10) {
      throw new FinancialValidationError("Manual reimbursement confirmation requires an evidence reference and note.", 400, "EVIDENCE_REQUIRED");
    }
    if (params.actorId === refund.userId || params.actorId === refund.refundedBy) {
      throw new FinancialValidationError("Segregation of duties: reimbursement evidence must be confirmed by a different operator than the refund initiator.", 403, "SEGREGATION_OF_DUTIES");
    }
    from = ["WALLET_REVERSED", "EXTERNAL_SUBMITTED", "EXTERNAL_FAILED"];
    evidence = { type: "MANUAL", reference: params.evidenceReference.trim(), note: params.evidenceNote.trim(), confirmedBy: params.actorId, at: new Date().toISOString() };
  }
  const updated = await col.findOneAndUpdate(
    { refundId: refund.refundId, status: { $in: from } },
    { $set: { status: "COMPLETED", reimbursementStatus: "CONFIRMED", reimbursementEvidence: evidence, completedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  if (!updated) throw new FinancialValidationError(`Refund ${refund.refundId} cannot be confirmed from status ${refund.status}.`, 409);
  await completeOperation(operationIdFor("REFUND_EXTERNAL", refund.refundId), { confirmed: evidence.type }, db).catch(() => undefined);
  return updated;
}

export async function failExternalRefund(refundId: string, providerRefundReference: string | undefined, reason: string, ledgerDb?: Db): Promise<RefundRecord> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const updated = await db.collection<RefundRecord>("refunds").findOneAndUpdate(
    { refundId, status: "EXTERNAL_SUBMITTED", ...(providerRefundReference ? { providerRefundReference } : {}) },
    { $set: { status: "EXTERNAL_FAILED", reimbursementStatus: "FAILED", externalLastError: reason } },
    { returnDocument: "after" }
  );
  if (!updated) throw new FinancialValidationError("Refund is not awaiting provider outcome.", 409);
  return updated;
}

async function findDepositAcrossCollections(depositId: string, ledgerDb: Db): Promise<any | null> {
  const depositsCol = ledgerDb.collection<any>("deposit_requests");
  let found = await depositsCol.findOne({ id: depositId });
  if (found) return found;
  if (ObjectId.isValid(depositId)) {
    found = await depositsCol.findOne({ _id: new ObjectId(depositId) });
    if (found) return found;
  }
  const legacyDb = await getDatabase();
  if (legacyDb) {
    let legacyDoc: any = await legacyDb.collection("deposits").findOne({ id: depositId });
    if (!legacyDoc && ObjectId.isValid(depositId)) legacyDoc = await legacyDb.collection("deposits").findOne({ _id: new ObjectId(depositId) });
    if (legacyDoc) {
      const normalizedId = legacyDoc.id || legacyDoc._id.toString();
      const { _id, ...rest } = legacyDoc;
      const promoted = { ...rest, id: normalizedId, status: String(legacyDoc.status || "PENDING").toUpperCase(), paymentRail: legacyDoc.paymentRail || legacyDoc.method || "Direct Wire" };
      await depositsCol.updateOne({ id: normalizedId }, { $setOnInsert: promoted }, { upsert: true });
      return (await depositsCol.findOne({ id: normalizedId })) || promoted;
    }
  }
  return null;
}
