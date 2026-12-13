import type { Db } from "mongodb";
import { getLedgerDb, getIamDb } from "../database";
import type { DepositRequestRecord } from "../database/schema";
import { verifyReceiptWithPython } from "../pythonBridge";
import {
  requireAuthoritativeLedgerDb,
  creditWalletIdempotent,
  recordLedgerEntry,
  validatePositiveAmount,
  isSupportedCurrency,
  getAuthoritativeWallet,
  maybeTriggerFailureHook,
  FinancialValidationError,
} from "../finance/walletService";
import { toMinor, fromMinor, convertMinor, parseRate, MoneyError } from "../finance/money";
import { registerOperation, completeOperation, operationIdFor } from "../finance/financialOperations";

/**
 * Deposit intake and approval.
 * Authoritative financial writes persist to `ekonnet_ledger` (`deposit_requests`, `wallets`, `ledger_journal`).
 * No write failure is swallowed and no success is reported without persistence.
 */

export async function submitDepositRequest(
  payload: {
    userId: string;
    userName: string;
    amount: number;
    currency: "USD" | "PKR" | "EUR" | "GBP" | "BTC" | "ETH" | "USDT" | "XRP" | "BCH";
    paymentRail: "Direct Wire" | "Raast" | "Local Bank" | "Wise" | "Revolut" | "Crypto";
    transactionRef: string;
    slipBase64?: string;
    idempotencyKey?: string;
  },
  ledgerDbOverride?: Db
): Promise<DepositRequestRecord> {
  if (!payload.userId) throw new FinancialValidationError("Authenticated userId is required.", 401);
  const rawCurr = String(payload.currency || "USD").toUpperCase();
  const amount = validatePositiveAmount(payload.amount, rawCurr);
  const transactionRef = String(payload.transactionRef || "").trim();
  if (!transactionRef) throw new FinancialValidationError("transactionRef is required.", 400);

  const ledgerDb = await requireAuthoritativeLedgerDb(ledgerDbOverride);
  const depositsCol = ledgerDb.collection<any>("deposit_requests");

  const scopedIdemKey = payload.idempotencyKey ? `DEPOSIT:${payload.userId}:${String(payload.idempotencyKey).trim()}` : undefined;
  if (scopedIdemKey) {
    const existing = await depositsCol.findOne({ idempotencyKey: scopedIdemKey });
    if (existing) return existing as DepositRequestRecord;
  }

  const depositId = `DEP-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

  let cvResult: NonNullable<DepositRequestRecord["cvVerification"]>;
  if (payload.slipBase64) {
    const pyScan = await verifyReceiptWithPython({
      imageBase64: payload.slipBase64,
      paymentRail: payload.paymentRail,
      expectedAmount: amount,
      currency: rawCurr,
      transactionRef,
    });
    cvResult = {
      status: pyScan.status,
      confidenceScore: pyScan.confidence_score ?? 0,
      sharpnessScore: pyScan.clarity_score ?? 0,
      details: pyScan.reason
        ? `Advisory image analysis only (${pyScan.reason}); manual review required.`
        : `Advisory image analysis only; manual review required. Resolution ${pyScan.resolution || "unknown"}, clarity ${pyScan.clarity_score ?? "unknown"}%.`,
      verifiedAt: pyScan.processed_at,
      advisory: true,
      source: pyScan.source,
      reason: pyScan.reason,
    };
  } else {
    cvResult = {
      status: "UNVERIFIED",
      confidenceScore: 0,
      sharpnessScore: 0,
      details: "No slip image supplied. Automated verification not performed; manual review required.",
      verifiedAt: new Date().toISOString(),
      advisory: true,
      source: "not_submitted",
    };
  }

  const depositRecord: DepositRequestRecord & { idempotencyKey?: string } = {
    id: depositId,
    ...(scopedIdemKey ? { idempotencyKey: scopedIdemKey } : {}),
    userId: payload.userId,
    userName: payload.userName,
    amount,
    currency: rawCurr as any,
    paymentRail: payload.paymentRail,
    transactionRef,
    cvVerification: cvResult,
    status: "PENDING",
    createdAt: new Date().toISOString(),
  };
  await depositsCol.insertOne(depositRecord);
  return depositRecord;
}

export async function getPendingDeposits(ledgerDbOverride?: Db): Promise<DepositRequestRecord[]> {
  const ledgerDb = ledgerDbOverride || (await getLedgerDb());
  if (!ledgerDb) return [];
  return ledgerDb.collection<DepositRequestRecord>("deposit_requests").find({}).sort({ createdAt: -1 }).toArray();
}

export interface ManualVerificationDecision {
  confirmed: boolean;
  note: string;
}

export function evaluateDepositApproval(dep: DepositRequestRecord, manual: ManualVerificationDecision): { allowed: boolean; message: string } {
  const verification = dep.cvVerification;
  if (!verification) {
    return { allowed: false, message: "Approval blocked: this deposit has no verification record. Review the receipt evidence manually before crediting." };
  }
  switch (verification.status) {
    case "VERIFIED":
      return { allowed: true, message: "Verified receipt accepted." };
    case "MANUAL_REVIEW_REQUIRED":
      if (!manual.confirmed || manual.note.trim().length < 10) {
        return { allowed: false, message: "Approval blocked: advisory analysis requires an explicit manual review confirmation and a note (at least 10 characters)." };
      }
      return { allowed: true, message: "Manual review recorded." };
    case "UNVERIFIED":
      return { allowed: false, message: "Approval blocked: receipt verification was not performed or is unavailable. Obtain verifiable evidence before crediting." };
    case "ERROR":
      return { allowed: false, message: "Approval blocked: receipt verification failed. A technical failure cannot be treated as payment confirmation." };
    case "REJECTED":
      return { allowed: false, message: "Approval blocked: the receipt was rejected during verification." };
    default:
      return { allowed: false, message: "Approval blocked: unrecognized verification state." };
  }
}

export interface FxQuote {
  rate: number | string;
  source: string;
  quoteReference: string;
  quotedAt?: string;
}

export async function approveDeposit(
  depositId: string,
  staffName: string,
  auditMeta?: { ip: string; country: string },
  manualVerification: Partial<ManualVerificationDecision> = {},
  options?: { approverId?: string; approverRole?: string; ledgerDb?: Db; fxQuote?: FxQuote; providerTransactionId?: string }
): Promise<{ success: boolean; message: string; idempotentReplay?: boolean }> {
  const ledgerDb = await requireAuthoritativeLedgerDb(options?.ledgerDb);
  const depositsCol = ledgerDb.collection<any>("deposit_requests");

  const dep = await depositsCol.findOne({ id: depositId });
  if (!dep) return { success: false, message: "Deposit request not found." };

  if (options?.approverId && dep.userId === options.approverId && options.approverRole !== "master_admin") {
    return { success: false, message: "Segregation of duties: depositor cannot self-approve their own deposit request." };
  }
  if (dep.status === "APPROVED") {
    return { success: true, message: `Deposit ${depositId} was already approved.`, idempotentReplay: true };
  }
  if (dep.status !== "PENDING" && dep.status !== "APPROVING") {
    return { success: false, message: `Deposit request in status "${dep.status}" cannot be approved.` };
  }

  const manual: ManualVerificationDecision = { confirmed: manualVerification.confirmed === true, note: String(manualVerification.note || "").trim() };
  const decision = evaluateDepositApproval(dep as DepositRequestRecord, manual);
  if (!decision.allowed) return { success: false, message: decision.message };

  const now = new Date().toISOString();
  const rawCurr = String(dep.currency || "USD").toUpperCase();

  // Determine the credited amount exactly. Currencies not held in wallets require an EXPLICIT recorded FX quote.
  let targetCurrency: string;
  let creditMinor: bigint;
  let conversion: Record<string, unknown> | undefined;
  if (dep.status === "APPROVING" && dep.creditedAmount !== undefined && dep.creditedCurrency) {
    targetCurrency = dep.creditedCurrency;
    creditMinor = toMinor(Number(dep.creditedAmount), targetCurrency);
    conversion = dep.conversion;
  } else if (isSupportedCurrency(rawCurr)) {
    targetCurrency = rawCurr;
    creditMinor = toMinor(Number(dep.amount), rawCurr);
  } else {
    if (!options?.fxQuote) {
      return { success: false, message: `Deposit currency ${rawCurr} is not held in wallets. An explicit FX quote (rate, source, quote reference) is required to credit USD.` };
    }
    try {
      parseRate(options.fxQuote.rate);
      if (!options.fxQuote.source || !options.fxQuote.quoteReference) throw new MoneyError("INVALID_FX_QUOTE", "FX quote requires a source and quote reference.");
      targetCurrency = "USD";
      creditMinor = convertMinor(toMinor(Number(dep.amount), rawCurr), rawCurr, "USD", options.fxQuote.rate, "DOWN");
      if (creditMinor <= 0n) throw new MoneyError("INVALID_FX_QUOTE", "Converted amount rounds to zero.");
      conversion = {
        sourceCurrency: rawCurr,
        destinationCurrency: "USD",
        rate: String(options.fxQuote.rate),
        sourceMinor: Number(toMinor(Number(dep.amount), rawCurr)),
        convertedMinor: Number(creditMinor),
        rounding: "DOWN",
        quoteReference: options.fxQuote.quoteReference,
        quotedAt: options.fxQuote.quotedAt || now,
        source: options.fxQuote.source,
      };
    } catch (e) {
      if (e instanceof MoneyError) return { success: false, message: e.message };
      throw e;
    }
  }
  const creditAmount = Number(fromMinor(creditMinor, targetCurrency));
  const opKey = `DEPOSIT_APPROVE:${depositId}`;

  await registerOperation(
    {
      type: "DEPOSIT_APPROVE",
      referenceId: depositId,
      userId: dep.userId,
      currency: targetCurrency,
      amountMinor: creditMinor,
      payload: {
        depositId,
        staffName,
        auditMeta,
        manual,
        approverId: options?.approverId,
        approverRole: options?.approverRole,
        fxQuote: options?.fxQuote,
        providerTransactionId: options?.providerTransactionId,
      },
    },
    ledgerDb
  );

  const claimed = await depositsCol.findOneAndUpdate(
    { id: depositId, status: { $in: ["PENDING", "APPROVING"] } },
    {
      $set: {
        status: "APPROVING",
        creditedCurrency: targetCurrency,
        creditedAmount: creditAmount,
        ...(conversion ? { conversion } : {}),
        ...(options?.providerTransactionId ? { providerTransactionId: options.providerTransactionId } : {}),
        updatedAt: now,
      },
    },
    { returnDocument: "after" }
  );
  if (!claimed) {
    const current = await depositsCol.findOne({ id: depositId });
    if (current?.status === "APPROVED") return { success: true, message: `Deposit ${depositId} was already approved.`, idempotentReplay: true };
    return { success: false, message: "Deposit could not be claimed for approval." };
  }

  await creditWalletIdempotent({ userId: dep.userId, username: dep.userName, currency: targetCurrency, amount: creditAmount, operationKey: opKey, ledgerDb });
  maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");

  const railSlug = String(dep.paymentRail || "DIRECT_WIRE").toUpperCase().replace(/\s+/g, "_");
  const { entry: journalEntry } = await recordLedgerEntry(
    {
      operationKey: opKey,
      transactionType: "DEPOSIT",
      debitAccount: `BANK_CLEARING_${railSlug}`,
      creditAccount: `USER_WALLET_${dep.userId}`,
      amount: creditAmount,
      currency: targetCurrency,
      referenceId: dep.id,
      userId: dep.userId,
      description: `Direct deposit approved by ${staffName} for ref ${dep.transactionRef}`,
      ...(conversion ? { metadata: { conversion } } : {}),
      timestamp: now,
    },
    ledgerDb
  );
  maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");

  const cvUpdate =
    dep.cvVerification && dep.cvVerification.status === "MANUAL_REVIEW_REQUIRED"
      ? { "cvVerification.manualVerification": { reviewedBy: staffName, reviewedAt: now, note: manual.note } }
      : {};
  await depositsCol.updateOne(
    { id: depositId },
    { $set: { status: "APPROVED", approvedBy: staffName, approvedById: options?.approverId, journalId: journalEntry.id, creditedCurrency: targetCurrency, creditedAmount: creditAmount, processedAt: now, updatedAt: now, ...cvUpdate } }
  );
  await completeOperation(operationIdFor("DEPOSIT_APPROVE", depositId), { journalId: journalEntry.id }, ledgerDb);

  try {
    const iamDb = await getIamDb();
    if (iamDb) {
      await iamDb.collection("audit_logs").insertOne({
        userId: dep.userId,
        userName: dep.userName,
        role: "user",
        actionType: "DEPOSIT_APPROVED",
        description: `Credited ${creditAmount} ${targetCurrency} via ${dep.paymentRail}. Approved by ${staffName}.`,
        ipAddress: auditMeta?.ip || "Unknown",
        location: `Central Treasury Node · ${auditMeta?.country || "Unknown"}`,
        status: "SUCCESS",
        timestamp: now,
      });
    }
  } catch {
    // mirror only
  }
  await getAuthoritativeWallet(dep.userId, { ledgerDb });
  return { success: true, message: `Successfully approved deposit ${depositId} and credited ${creditAmount} ${targetCurrency} to user wallet.` };
}

/** Recovery handler: replays an interrupted approval with the context persisted in the outbox. */
export async function recoverDepositApproval(depositId: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const dep = await db.collection<any>("deposit_requests").findOne({ id: depositId });
  // Only a deposit that was actually CLAIMED (APPROVING) is resumed. A PENDING deposit was never approved:
  // the operator was told it failed, so recovery must not approve it behind their back.
  if (!dep || dep.status !== "APPROVING") {
    return completeOperation(operationIdFor("DEPOSIT_APPROVE", depositId), { alreadyAt: dep?.status ?? "missing" }, db);
  }
  const op = await db.collection<any>("financial_operations").findOne({ operationId: operationIdFor("DEPOSIT_APPROVE", depositId) });
  const p = op?.payload || {};
  const res = await approveDeposit(depositId, p.staffName || "RECOVERY_WORKER", p.auditMeta, p.manual || {}, {
    approverId: p.approverId,
    approverRole: p.approverRole,
    fxQuote: p.fxQuote,
    providerTransactionId: p.providerTransactionId,
    ledgerDb: db,
  });
  if (!res.success) throw new FinancialValidationError(res.message, 409);
}
