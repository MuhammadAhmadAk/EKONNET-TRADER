import type { Db } from "mongodb";
import {
  requireAuthoritativeLedgerDb,
  normalizeCurrency,
  validatePositiveAmountMinor,
  debitWalletIdempotent,
  resolveLockedFundsIdempotent,
  recordLedgerEntry,
  getAuthoritativeWallet,
  maybeTriggerFailureHook,
  FinancialValidationError,
} from "./walletService";
import type { SupportedWalletCurrency, WalletBalancesMap } from "./walletService";
import { fromMinor } from "./money";
import { quoteFee, feeSnapshot } from "./feePolicy";
import { registerOperation, completeOperation, reopenOperation, operationIdFor } from "./financialOperations";
import {
  getPayoutAdapter,
  openDestination,
  sealDestination,
  ProviderTimeoutError,
  ProviderRejectedError,
} from "./paymentProviders";
import { createAuditLog } from "../dbService";

export type WithdrawalLifecycleStatus =
  | "RESERVING"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "PAYOUT_PENDING"
  | "PAYOUT_SUBMITTED"
  | "PAYOUT_CONFIRMED"
  | "COMPLETED"
  | "PAYOUT_FAILED"
  | "RELEASING"
  | "REJECTED"
  | "CANCELLED"
  | "FAILED";

export interface PayoutEvidence {
  type: "PROVIDER" | "MANUAL";
  reference: string;
  providerReference?: string;
  note?: string;
  confirmedBy?: string;
  at: string;
}

export interface WithdrawalDocument {
  reference: string;
  idempotencyKey?: string;
  userId: string;
  userName?: string;
  currency: SupportedWalletCurrency;
  method: string;
  destinationMasked: string;
  destinationSealed?: string | null;
  amount: number;
  fee: number;
  netPayout: number;
  feePolicyId?: string;
  feePolicyVersion?: number;
  feeRateMicros?: number;
  feeRounding?: string;
  status: WithdrawalLifecycleStatus;
  reserveJournalId?: string;
  resolutionJournalId?: string;
  feeJournalId?: string;
  approvedBy?: string;
  approvedAt?: string;
  decidedBy?: string;
  decisionReason?: string;
  pendingResolution?: { target: "REJECTED" | "CANCELLED"; actorId: string; actorRole: string; reason?: string };
  payoutAttemptNo?: number;
  payoutIdempotencyKey?: string;
  providerReference?: string;
  payoutLastError?: string;
  payoutEvidence?: PayoutEvidence;
  payoutReference?: string;
  createdAt: string;
  updatedAt: string;
  processedAt?: string;
}

type Result = {
  withdrawal: WithdrawalDocument;
  walletBalances: WalletBalancesMap;
  lockedBalances: WalletBalancesMap;
  idempotentReplay: boolean;
};

const ADMIN_ROLES = ["master_admin", "management", "staff"];

async function walletResult(doc: WithdrawalDocument, ledgerDb: Db, replay: boolean): Promise<Result> {
  const w = await getAuthoritativeWallet(doc.userId, { ledgerDb });
  return { withdrawal: stripSecret(doc), walletBalances: w.balances, lockedBalances: w.lockedBalances, idempotentReplay: replay };
}

function stripSecret(doc: WithdrawalDocument): WithdrawalDocument {
  const { destinationSealed, ...rest } = doc as any;
  return rest;
}

function col(ledgerDb: Db) {
  return ledgerDb.collection<WithdrawalDocument>("withdrawals");
}

// ---------------------------------------------------------------------------
// Submit + reserve
// ---------------------------------------------------------------------------

export async function submitWithdrawal(params: {
  userId: string;
  userName?: string;
  role?: string;
  currency: string;
  amount: unknown;
  method: string;
  destination: string;
  idempotencyKey?: string;
  auditMeta?: { ip: string; country: string };
  ledgerDb?: Db;
}): Promise<Result> {
  if (!params.userId) throw new FinancialValidationError("Authenticated userId is required.", 401);
  const destination = String(params.destination || "").trim();
  if (destination.length < 3) throw new FinancialValidationError("Valid withdrawal destination is required.", 400);
  const method = String(params.method || "Bank Transfer").trim();
  if (!method) throw new FinancialValidationError("Valid withdrawal method is required.", 400);

  const currency = normalizeCurrency(params.currency);
  const amountMinor = validatePositiveAmountMinor(params.amount, currency, "WITHDRAWAL");
  const ledgerDb = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const feeQuote = await quoteFee("WITHDRAWAL", currency, amountMinor, ledgerDb);
  const netMinor = amountMinor - feeQuote.feeMinor;
  if (netMinor <= 0n) throw new FinancialValidationError("Withdrawal amount is too small after fee calculation.", 400);

  const withdrawals = col(ledgerDb);
  const scopedKey = params.idempotencyKey ? `${params.userId}:${String(params.idempotencyKey).trim()}` : undefined;

  if (scopedKey) {
    const existing = await withdrawals.findOne({ idempotencyKey: scopedKey });
    if (existing) {
      if (existing.userId !== params.userId) throw new FinancialValidationError("Idempotency key belongs to another principal.", 403);
      if (existing.status === "RESERVING") return finalizeWithdrawalReservation(existing, ledgerDb, params.auditMeta);
      return walletResult(existing, ledgerDb, true);
    }
  }

  const now = new Date().toISOString();
  const reference = `WDR-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const draft: WithdrawalDocument = {
    reference,
    ...(scopedKey ? { idempotencyKey: scopedKey } : {}),
    userId: params.userId,
    userName: params.userName,
    currency,
    method,
    destinationMasked: destination.length > 6 ? `***${destination.slice(-4)}` : `***${destination.slice(-2)}`,
    destinationSealed: sealDestination(destination),
    amount: Number(fromMinor(amountMinor, currency)),
    fee: Number(fromMinor(feeQuote.feeMinor, currency)),
    netPayout: Number(fromMinor(netMinor, currency)),
    ...feeSnapshot(feeQuote),
    status: "RESERVING",
    createdAt: now,
    updatedAt: now,
  };

  // Outbox first: if the process dies after this point the recovery worker owns completion.
  await registerOperation(
    { type: "WITHDRAWAL_RESERVE", referenceId: reference, userId: params.userId, currency, amountMinor, idempotencyKey: scopedKey, payload: { reference } },
    ledgerDb
  );

  try {
    await withdrawals.insertOne(draft);
  } catch (err: any) {
    if (err?.code === 11000 && scopedKey) {
      const existing = await withdrawals.findOne({ idempotencyKey: scopedKey });
      if (existing) {
        if (existing.status === "RESERVING") return finalizeWithdrawalReservation(existing, ledgerDb, params.auditMeta);
        return walletResult(existing, ledgerDb, true);
      }
    }
    throw err;
  }
  return finalizeWithdrawalReservation(draft, ledgerDb, params.auditMeta);
}

async function finalizeWithdrawalReservation(doc: WithdrawalDocument, ledgerDb: Db, auditMeta?: { ip: string; country: string }): Promise<Result> {
  const withdrawals = col(ledgerDb);
  const opKey = `WITHDRAW_RESERVE:${doc.reference}`;
  try {
    await debitWalletIdempotent({ userId: doc.userId, currency: doc.currency, amount: doc.amount, operationKey: opKey, reserveIntoLocked: true, ledgerDb });
    maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");
    const { entry: journal } = await recordLedgerEntry(
      {
        operationKey: opKey,
        transactionType: "WITHDRAWAL_RESERVE",
        debitAccount: `USER_WALLET_${doc.userId}`,
        creditAccount: `WITHDRAWAL_RESERVE_${doc.userId}`,
        amount: doc.amount,
        currency: doc.currency,
        referenceId: doc.reference,
        userId: doc.userId,
        description: `Withdrawal funds reserved (${doc.amount} ${doc.currency} via ${doc.method}; fee ${doc.fee} ${doc.currency})`,
      },
      ledgerDb
    );
    maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");
    const updatedAt = new Date().toISOString();
    await withdrawals.updateOne(
      { reference: doc.reference, status: "RESERVING" },
      { $set: { status: "PENDING_APPROVAL", reserveJournalId: journal.id, updatedAt } }
    );
    await completeOperation(operationIdFor("WITHDRAWAL_RESERVE", doc.reference), { journalId: journal.id }, ledgerDb);
    await createAuditLog({
      userId: doc.userId,
      userName: doc.userName || doc.userId,
      role: "user",
      actionType: "WALLET_TRANSFER",
      description: `Withdrawal ${doc.reference} reserved ${doc.amount} ${doc.currency} via ${doc.method} (Fee: ${doc.fee} ${doc.currency})`,
      ipAddress: auditMeta?.ip || "Unknown",
      location: `Treasury Withdrawal Gate · ${auditMeta?.country || "Unknown"}`,
      status: "SUCCESS",
    });
    const fresh = (await withdrawals.findOne({ reference: doc.reference }))!;
    return walletResult(fresh, ledgerDb, false);
  } catch (err: any) {
    const w = await getAuthoritativeWallet(doc.userId, { ledgerDb });
    const debited = w.appliedOperations?.includes(opKey);
    if (!debited && !String(err?.message).startsWith("INJECTED_FAILURE")) {
      // Business failure before any wallet effect (e.g. insufficient funds): terminal, nothing to recover.
      await withdrawals.updateOne(
        { reference: doc.reference, status: "RESERVING" },
        { $set: { status: "FAILED", decisionReason: err?.message || "Reservation failed before debit", updatedAt: new Date().toISOString() } }
      );
      await completeOperation(operationIdFor("WITHDRAWAL_RESERVE", doc.reference), { terminal: "FAILED_BEFORE_DEBIT" }, ledgerDb);
    } else if (!debited) {
      // Injected/transient crash before the wallet changed: draft is marked FAILED only if no retry can resume it.
      await withdrawals.updateOne(
        { reference: doc.reference, status: "RESERVING" },
        { $set: { status: "FAILED", decisionReason: err?.message || "Reservation failed before debit", updatedAt: new Date().toISOString() } }
      );
      await completeOperation(operationIdFor("WITHDRAWAL_RESERVE", doc.reference), { terminal: "FAILED_BEFORE_DEBIT" }, ledgerDb);
    }
    throw err;
  }
}

export async function recoverWithdrawalReservation(reference: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const doc = await col(db).findOne({ reference });
  if (!doc) return completeOperation(operationIdFor("WITHDRAWAL_RESERVE", reference), { note: "no draft existed" }, db);
  if (doc.status === "RESERVING") {
    await finalizeWithdrawalReservation(doc, db);
    return;
  }
  await completeOperation(operationIdFor("WITHDRAWAL_RESERVE", reference), { alreadyAt: doc.status }, db);
}

// ---------------------------------------------------------------------------
// Approve / reject / cancel
// ---------------------------------------------------------------------------

export async function resolveWithdrawal(params: {
  reference: string;
  action: "APPROVE" | "REJECT" | "CANCEL";
  actorId: string;
  actorRole: string;
  reason?: string;
  auditMeta?: { ip: string; country: string };
  ledgerDb?: Db;
}): Promise<Result> {
  const reference = String(params.reference || "").trim();
  if (!reference) throw new FinancialValidationError("Withdrawal reference is required.", 400);
  const ledgerDb = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const withdrawals = col(ledgerDb);

  let doc: WithdrawalDocument | null = await withdrawals.findOne({ reference });
  if (!doc) throw new FinancialValidationError("Withdrawal record not found.", 404);

  const isAdmin = ADMIN_ROLES.includes(params.actorRole);
  if (params.action === "CANCEL") {
    if (doc.userId !== params.actorId && !isAdmin) throw new FinancialValidationError("Forbidden: You cannot cancel another user's withdrawal.", 403);
  } else {
    if (!isAdmin) throw new FinancialValidationError("Forbidden: Administrative authorization required to approve or reject withdrawals.", 403);
    if (doc.userId === params.actorId && params.actorRole !== "master_admin") {
      throw new FinancialValidationError("Segregation of duties: requester cannot approve or reject their own withdrawal.", 403, "SEGREGATION_OF_DUTIES");
    }
  }

  if (doc.status === "RESERVING") doc = (await finalizeWithdrawalReservation(doc, ledgerDb, params.auditMeta)).withdrawal as WithdrawalDocument;
  const stored = (await withdrawals.findOne({ reference }))!;

  if (params.action === "APPROVE") {
    if (stored.status === "APPROVED") return walletResult(stored, ledgerDb, true);
    const claimed = await withdrawals.findOneAndUpdate(
      { reference, status: "PENDING_APPROVAL" },
      { $set: { status: "APPROVED", approvedBy: params.actorId, approvedAt: new Date().toISOString(), updatedAt: new Date().toISOString() } },
      { returnDocument: "after" }
    );
    if (!claimed) throw new FinancialValidationError(`Withdrawal ${reference} cannot be approved from status ${stored.status}.`, 409);
    await createAuditLog({
      userId: params.actorId,
      userName: params.actorId,
      role: params.actorRole as any,
      actionType: "WALLET_TRANSFER",
      description: `Withdrawal ${reference} APPROVED for payout (funds remain reserved until payout is confirmed)`,
      ipAddress: params.auditMeta?.ip || "Unknown",
      location: `Treasury Approval · ${params.auditMeta?.country || "Unknown"}`,
      status: "SUCCESS",
    });
    return walletResult(claimed, ledgerDb, false);
  }

  const target: "REJECTED" | "CANCELLED" = params.action === "REJECT" ? "REJECTED" : "CANCELLED";
  if (stored.status === target) return walletResult(stored, ledgerDb, true);

  const allowedFrom: WithdrawalLifecycleStatus[] =
    params.action === "CANCEL" ? ["PENDING_APPROVAL"] : ["PENDING_APPROVAL", "APPROVED", "PAYOUT_FAILED"];

  let releasing = stored;
  if (stored.status !== "RELEASING") {
    const claimed = await withdrawals.findOneAndUpdate(
      { reference, status: { $in: allowedFrom } },
      {
        $set: {
          status: "RELEASING",
          pendingResolution: { target, actorId: params.actorId, actorRole: params.actorRole, reason: params.reason },
          updatedAt: new Date().toISOString(),
        },
      },
      { returnDocument: "after" }
    );
    if (!claimed) throw new FinancialValidationError(`Withdrawal ${reference} cannot transition via ${params.action} from status ${stored.status}.`, 409);
    releasing = claimed;
  }
  await registerOperation(
    { type: "WITHDRAWAL_RELEASE", referenceId: reference, userId: releasing.userId, currency: releasing.currency, amountMinor: BigInt(Math.round(releasing.amount * 1e8)), payload: { reference } },
    ledgerDb
  );
  return completeWithdrawalRelease(releasing, ledgerDb, params.auditMeta);
}

async function completeWithdrawalRelease(doc: WithdrawalDocument, ledgerDb: Db, auditMeta?: { ip: string; country: string }): Promise<Result> {
  const pending = doc.pendingResolution!;
  const releaseOpKey = `WITHDRAW_RELEASE:${doc.reference}`;
  await resolveLockedFundsIdempotent({ userId: doc.userId, currency: doc.currency, amount: doc.amount, operationKey: releaseOpKey, mode: "RELEASE_TO_AVAILABLE", ledgerDb });
  maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");
  const { entry } = await recordLedgerEntry(
    {
      operationKey: releaseOpKey,
      transactionType: "WITHDRAWAL_RELEASE",
      debitAccount: `WITHDRAWAL_RESERVE_${doc.userId}`,
      creditAccount: `USER_WALLET_${doc.userId}`,
      amount: doc.amount,
      currency: doc.currency,
      referenceId: doc.reference,
      originalEntryId: doc.reserveJournalId,
      userId: doc.userId,
      description: `Withdrawal ${pending.target}: reserved ${doc.amount} ${doc.currency} returned to spendable balance (${pending.reason || pending.target})`,
    },
    ledgerDb
  );
  maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");
  const now = new Date().toISOString();
  await col(ledgerDb).updateOne(
    { reference: doc.reference, status: "RELEASING" },
    { $set: { status: pending.target, decidedBy: pending.actorId, decisionReason: pending.reason || `Withdrawal ${pending.target.toLowerCase()}`, resolutionJournalId: entry.id, processedAt: now, updatedAt: now }, $unset: { pendingResolution: "" } }
  );
  await completeOperation(operationIdFor("WITHDRAWAL_RELEASE", doc.reference), { journalId: entry.id }, ledgerDb);
  await createAuditLog({
    userId: pending.actorId,
    userName: pending.actorId,
    role: pending.actorRole as any,
    actionType: "WALLET_TRANSFER",
    description: `Withdrawal ${doc.reference} ${pending.target}: released ${doc.amount} ${doc.currency} back to ${doc.userId}`,
    ipAddress: auditMeta?.ip || "Unknown",
    location: `Treasury Settlement · ${auditMeta?.country || "Unknown"}`,
    status: "SUCCESS",
  });
  const fresh = (await col(ledgerDb).findOne({ reference: doc.reference }))!;
  return walletResult(fresh, ledgerDb, false);
}

export async function recoverWithdrawalRelease(reference: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const doc = await col(db).findOne({ reference });
  if (doc?.status === "RELEASING" && doc.pendingResolution) {
    await completeWithdrawalRelease(doc, db);
    return;
  }
  await completeOperation(operationIdFor("WITHDRAWAL_RELEASE", reference), { alreadyAt: doc?.status ?? "missing" }, db);
}

// ---------------------------------------------------------------------------
// External payout lifecycle
// ---------------------------------------------------------------------------

function payoutKey(ref: string, attemptNo: number) {
  return `PAYOUT:${ref}:${attemptNo}`;
}

async function markSubmitted(doc: WithdrawalDocument, providerReference: string, ledgerDb: Db): Promise<WithdrawalDocument> {
  const updated = await col(ledgerDb).findOneAndUpdate(
    { reference: doc.reference, status: "PAYOUT_PENDING" },
    { $set: { status: "PAYOUT_SUBMITTED", providerReference, payoutLastError: undefined, updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  await completeOperation(operationIdFor("WITHDRAWAL_PAYOUT", doc.reference), { providerReference }, ledgerDb);
  return updated || (await col(ledgerDb).findOne({ reference: doc.reference }))!;
}

export async function submitWithdrawalPayout(params: {
  reference: string;
  actorId: string;
  actorRole: string;
  ledgerDb?: Db;
}): Promise<{ withdrawal: WithdrawalDocument; outcome: "SUBMITTED" | "PENDING_LOOKUP" | "FAILED" }> {
  const ledgerDb = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const withdrawals = col(ledgerDb);
  const doc = await withdrawals.findOne({ reference: params.reference });
  if (!doc) throw new FinancialValidationError("Withdrawal record not found.", 404);
  if (!ADMIN_ROLES.includes(params.actorRole)) throw new FinancialValidationError("Forbidden.", 403);
  if (doc.status === "PAYOUT_SUBMITTED") return { withdrawal: stripSecret(doc), outcome: "SUBMITTED" };
  if (doc.status !== "APPROVED" && doc.status !== "PAYOUT_PENDING") {
    throw new FinancialValidationError(`Withdrawal ${doc.reference} must be APPROVED before payout (status: ${doc.status}).`, 409);
  }
  const adapter = getPayoutAdapter(doc.method);
  const attemptNo = doc.payoutAttemptNo ?? 1;
  const key = doc.payoutIdempotencyKey || payoutKey(doc.reference, attemptNo);

  // Preflight: never claim the withdrawal for an unconfigured provider; also detects prior accepted submissions.
  const existing = await adapter.lookupByIdempotencyKey(key);

  const claimed =
    doc.status === "PAYOUT_PENDING"
      ? doc
      : await withdrawals.findOneAndUpdate(
          { reference: doc.reference, status: "APPROVED" },
          { $set: { status: "PAYOUT_PENDING", payoutAttemptNo: attemptNo, payoutIdempotencyKey: key, updatedAt: new Date().toISOString() } },
          { returnDocument: "after" }
        );
  if (!claimed) throw new FinancialValidationError("Withdrawal payout was claimed concurrently.", 409);
  await registerOperation(
    { type: "WITHDRAWAL_PAYOUT", referenceId: doc.reference, userId: doc.userId, currency: doc.currency, amountMinor: BigInt(Math.round(doc.netPayout * 1e8)), payload: { reference: doc.reference, key }, graceMs: 30_000 },
    ledgerDb
  );
  if (doc.status === "PAYOUT_PENDING") await reopenOperation(operationIdFor("WITHDRAWAL_PAYOUT", doc.reference), 0, ledgerDb);

  if (existing) {
    const updated = await markSubmitted(claimed, existing.providerReference, ledgerDb);
    return { withdrawal: stripSecret(updated), outcome: "SUBMITTED" };
  }
  return executePayoutSubmission(claimed, key, ledgerDb);
}

async function executePayoutSubmission(doc: WithdrawalDocument, key: string, ledgerDb: Db) {
  const destination = openDestination(doc.destinationSealed);
  if (!destination) {
    await col(ledgerDb).updateOne({ reference: doc.reference }, { $set: { payoutLastError: "Payout destination is not available to the payout service.", updatedAt: new Date().toISOString() } });
    throw new FinancialValidationError("Payout destination is unavailable (PAYOUT_DESTINATION_KEY not configured).", 409, "PAYOUT_DESTINATION_UNAVAILABLE");
  }
  const adapter = getPayoutAdapter(doc.method);
  try {
    const res = await adapter.submitPayout({
      idempotencyKey: key,
      reference: doc.reference,
      amountMinor: Math.round(doc.netPayout * 10 ** (doc.currency === "USD" ? 2 : 8)),
      currency: doc.currency,
      method: doc.method,
      destination,
    });
    const updated = await markSubmitted(doc, res.providerReference, ledgerDb);
    return { withdrawal: stripSecret(updated), outcome: "SUBMITTED" as const };
  } catch (err: any) {
    if (err instanceof ProviderTimeoutError) {
      // Outcome unknown: NEVER blindly resubmit. Recovery does lookup-by-idempotency-key first.
      await col(ledgerDb).updateOne({ reference: doc.reference }, { $set: { payoutLastError: "TIMEOUT: provider outcome unknown; awaiting lookup", updatedAt: new Date().toISOString() } });
      const fresh = (await col(ledgerDb).findOne({ reference: doc.reference }))!;
      return { withdrawal: stripSecret(fresh), outcome: "PENDING_LOOKUP" as const };
    }
    if (err instanceof ProviderRejectedError) {
      await col(ledgerDb).updateOne({ reference: doc.reference, status: "PAYOUT_PENDING" }, { $set: { status: "PAYOUT_FAILED", payoutLastError: err.message, updatedAt: new Date().toISOString() } });
      await completeOperation(operationIdFor("WITHDRAWAL_PAYOUT", doc.reference), { failed: err.message }, ledgerDb);
      const fresh = (await col(ledgerDb).findOne({ reference: doc.reference }))!;
      return { withdrawal: stripSecret(fresh), outcome: "FAILED" as const };
    }
    throw err;
  }
}

export async function recoverWithdrawalPayout(reference: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const doc = await col(db).findOne({ reference });
  if (!doc || doc.status !== "PAYOUT_PENDING") return completeOperation(operationIdFor("WITHDRAWAL_PAYOUT", reference), { alreadyAt: doc?.status ?? "missing" }, db);
  const key = doc.payoutIdempotencyKey || payoutKey(reference, doc.payoutAttemptNo ?? 1);
  const adapter = getPayoutAdapter(doc.method);
  const found = await adapter.lookupByIdempotencyKey(key);
  if (found) {
    await markSubmitted(doc, found.providerReference, db);
    return;
  }
  const res = await executePayoutSubmission(doc, key, db);
  if (res.outcome === "PENDING_LOOKUP") throw new ProviderTimeoutError("payout still unresolved");
}

export async function failWithdrawalPayout(params: { reference: string; providerReference?: string; reason: string; ledgerDb?: Db }): Promise<WithdrawalDocument> {
  const ledgerDb = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const updated = await col(ledgerDb).findOneAndUpdate(
    { reference: params.reference, status: { $in: ["PAYOUT_SUBMITTED", "PAYOUT_PENDING"] }, ...(params.providerReference ? { providerReference: params.providerReference } : {}) },
    { $set: { status: "PAYOUT_FAILED", payoutLastError: params.reason, updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  if (!updated) throw new FinancialValidationError("Withdrawal is not awaiting provider outcome.", 409);
  await completeOperation(operationIdFor("WITHDRAWAL_PAYOUT", params.reference), { failed: params.reason }, ledgerDb);
  return stripSecret(updated);
}

export async function retryWithdrawalPayout(reference: string, actorRole: string, ledgerDb?: Db): Promise<WithdrawalDocument> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  if (!ADMIN_ROLES.includes(actorRole)) throw new FinancialValidationError("Forbidden.", 403);
  const doc = await col(db).findOne({ reference });
  if (!doc || doc.status !== "PAYOUT_FAILED") throw new FinancialValidationError("Only PAYOUT_FAILED withdrawals can be retried.", 409);
  const next = (doc.payoutAttemptNo ?? 1) + 1;
  const updated = await col(db).findOneAndUpdate(
    { reference, status: "PAYOUT_FAILED" },
    { $set: { status: "APPROVED", payoutAttemptNo: next, payoutIdempotencyKey: payoutKey(reference, next), updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  return stripSecret(updated!);
}

/**
 * Marks a withdrawal financially COMPLETED. Allowed only with trustworthy evidence:
 *  - PROVIDER: status PAYOUT_SUBMITTED and a matching provider reference (webhook already signature-verified), or
 *  - MANUAL: authorised operator, different from the approver and the customer, with an evidence reference.
 */
export async function confirmWithdrawalPayout(params: {
  reference: string;
  source: "PROVIDER" | "MANUAL";
  providerReference?: string;
  evidenceReference?: string;
  evidenceNote?: string;
  actorId?: string;
  actorRole?: string;
  auditMeta?: { ip: string; country: string };
  ledgerDb?: Db;
}): Promise<Result> {
  const ledgerDb = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const withdrawals = col(ledgerDb);
  const doc = await withdrawals.findOne({ reference: params.reference });
  if (!doc) throw new FinancialValidationError("Withdrawal record not found.", 404);
  if (doc.status === "COMPLETED") return walletResult(doc, ledgerDb, true);

  let evidence: PayoutEvidence;
  let allowedFrom: WithdrawalLifecycleStatus[];
  if (params.source === "PROVIDER") {
    if (!params.providerReference || params.providerReference !== doc.providerReference) {
      throw new FinancialValidationError("Provider reference does not match this withdrawal.", 409, "PROVIDER_REFERENCE_MISMATCH");
    }
    allowedFrom = ["PAYOUT_SUBMITTED", "PAYOUT_CONFIRMED"];
    evidence = { type: "PROVIDER", reference: params.providerReference, providerReference: params.providerReference, at: new Date().toISOString() };
  } else {
    if (!params.actorId || !params.actorRole || !ADMIN_ROLES.includes(params.actorRole)) throw new FinancialValidationError("Forbidden.", 403);
    if (!params.evidenceReference || params.evidenceReference.trim().length < 6) {
      throw new FinancialValidationError("Manual payout confirmation requires an evidence reference (e.g. bank transfer reference).", 400, "EVIDENCE_REQUIRED");
    }
    if (!params.evidenceNote || params.evidenceNote.trim().length < 10) {
      throw new FinancialValidationError("Manual payout confirmation requires an evidence note of at least 10 characters.", 400, "EVIDENCE_REQUIRED");
    }
    if (params.actorId === doc.userId) throw new FinancialValidationError("Segregation of duties: cannot confirm payout of own withdrawal.", 403, "SEGREGATION_OF_DUTIES");
    if (doc.approvedBy && params.actorId === doc.approvedBy) {
      throw new FinancialValidationError("Segregation of duties: payout evidence must be confirmed by a different operator than the approver.", 403, "SEGREGATION_OF_DUTIES");
    }
    allowedFrom = ["APPROVED", "PAYOUT_SUBMITTED", "PAYOUT_FAILED", "PAYOUT_CONFIRMED"];
    evidence = { type: "MANUAL", reference: params.evidenceReference.trim(), note: params.evidenceNote.trim(), confirmedBy: params.actorId, at: new Date().toISOString() };
  }

  let confirmed = doc;
  if (doc.status !== "PAYOUT_CONFIRMED") {
    const claimed = await withdrawals.findOneAndUpdate(
      { reference: doc.reference, status: { $in: allowedFrom } },
      { $set: { status: "PAYOUT_CONFIRMED", payoutEvidence: evidence, payoutReference: evidence.reference, updatedAt: new Date().toISOString() } },
      { returnDocument: "after" }
    );
    if (!claimed) throw new FinancialValidationError(`Withdrawal ${doc.reference} cannot be confirmed from status ${doc.status}.`, 409);
    confirmed = claimed;
  }
  await registerOperation(
    { type: "WITHDRAWAL_SETTLE", referenceId: doc.reference, userId: doc.userId, currency: doc.currency, amountMinor: BigInt(Math.round(doc.amount * 1e8)), payload: { reference: doc.reference }, graceMs: 30_000 },
    ledgerDb
  );
  return completeWithdrawalSettlement(confirmed, ledgerDb, params.auditMeta, params.actorId || "PROVIDER_WEBHOOK", params.actorRole || "system");
}

async function completeWithdrawalSettlement(doc: WithdrawalDocument, ledgerDb: Db, auditMeta: { ip: string; country: string } | undefined, actorId: string, actorRole: string): Promise<Result> {
  const settleKey = `WITHDRAW_SETTLE:${doc.reference}`;
  const feeKey = `WITHDRAW_FEE:${doc.reference}`;
  await resolveLockedFundsIdempotent({ userId: doc.userId, currency: doc.currency, amount: doc.amount, operationKey: settleKey, mode: "SETTLE_OUT", ledgerDb });
  maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");
  const { entry: payout } = await recordLedgerEntry(
    {
      operationKey: settleKey,
      transactionType: "WITHDRAWAL_COMPLETE",
      debitAccount: `WITHDRAWAL_RESERVE_${doc.userId}`,
      creditAccount: `EXTERNAL_PAYOUT_CLEARING_${doc.method.toUpperCase().replace(/\s+/g, "_")}`,
      amount: doc.netPayout,
      currency: doc.currency,
      referenceId: doc.reference,
      originalEntryId: doc.reserveJournalId,
      userId: doc.userId,
      description: `Withdrawal payout confirmed (${doc.netPayout} ${doc.currency}) evidence: ${doc.payoutEvidence?.type}:${doc.payoutEvidence?.reference}`,
      metadata: { feePolicyId: doc.feePolicyId, feePolicyVersion: doc.feePolicyVersion },
    },
    ledgerDb
  );
  let feeJournalId: string | undefined;
  if (doc.fee > 0) {
    const { entry: fee } = await recordLedgerEntry(
      {
        operationKey: feeKey,
        transactionType: "PLATFORM_FEE",
        debitAccount: `WITHDRAWAL_RESERVE_${doc.userId}`,
        creditAccount: `PLATFORM_FEE_REVENUE_${doc.currency}`,
        amount: doc.fee,
        currency: doc.currency,
        referenceId: doc.reference,
        originalEntryId: doc.reserveJournalId,
        userId: doc.userId,
        description: `Withdrawal platform fee (${doc.fee} ${doc.currency}) policy ${doc.feePolicyId} v${doc.feePolicyVersion}`,
        metadata: { feePolicyId: doc.feePolicyId, feePolicyVersion: doc.feePolicyVersion, feeRateMicros: doc.feeRateMicros },
      },
      ledgerDb
    );
    feeJournalId = fee.id;
  }
  maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");
  const now = new Date().toISOString();
  await col(ledgerDb).updateOne(
    { reference: doc.reference, status: "PAYOUT_CONFIRMED" },
    { $set: { status: "COMPLETED", resolutionJournalId: payout.id, ...(feeJournalId ? { feeJournalId } : {}), processedAt: now, updatedAt: now } }
  );
  await completeOperation(operationIdFor("WITHDRAWAL_SETTLE", doc.reference), { journalId: payout.id }, ledgerDb);
  await createAuditLog({
    userId: actorId,
    userName: actorId,
    role: actorRole as any,
    actionType: "WALLET_TRANSFER",
    description: `Withdrawal ${doc.reference} COMPLETED for ${doc.userId} (${doc.netPayout} ${doc.currency}, fee ${doc.fee}) — payout evidence ${doc.payoutEvidence?.type}`,
    ipAddress: auditMeta?.ip || "Unknown",
    location: `Treasury Settlement · ${auditMeta?.country || "Unknown"}`,
    status: "SUCCESS",
  });
  const fresh = (await col(ledgerDb).findOne({ reference: doc.reference }))!;
  return walletResult(fresh, ledgerDb, false);
}

export async function recoverWithdrawalSettlement(reference: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const doc = await col(db).findOne({ reference });
  if (doc?.status === "PAYOUT_CONFIRMED") {
    await completeWithdrawalSettlement(doc, db, undefined, "RECOVERY_WORKER", "system");
    return;
  }
  await completeOperation(operationIdFor("WITHDRAWAL_SETTLE", reference), { alreadyAt: doc?.status ?? "missing" }, db);
}

export async function listWithdrawals(params: { userId?: string; isAdmin: boolean; limit?: number; ledgerDb?: Db }): Promise<WithdrawalDocument[]> {
  const ledgerDb = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const query = params.isAdmin && !params.userId ? {} : { userId: params.userId };
  return ledgerDb
    .collection<WithdrawalDocument>("withdrawals")
    .find(query, { projection: { destinationSealed: 0 } })
    .sort({ createdAt: -1 })
    .limit(params.limit || 50)
    .toArray();
}
