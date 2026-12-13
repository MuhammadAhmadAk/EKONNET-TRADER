import type { Db } from "mongodb";
import { requireAuthoritativeLedgerDb, SUPPORTED_WALLET_CURRENCIES, verifyJournalEntryIntegrity } from "./walletService";
import { fromMinor, getCurrencyConfig, toMinor } from "./money";

export type DiscrepancyCode =
  | "WITHDRAWAL_WITHOUT_LEDGER"
  | "WITHDRAWAL_WITHOUT_WALLET_DEBIT"
  | "WITHDRAWAL_COMPLETED_WITHOUT_PAYOUT_EVIDENCE"
  | "REFUND_WITHOUT_REVERSAL_JOURNAL"
  | "REFUND_WITHOUT_WALLET_DEBIT"
  | "REFUND_COMPLETED_WITHOUT_REIMBURSEMENT_EVIDENCE"
  | "REFUND_PENDING_EXTERNAL_REIMBURSEMENT"
  | "TRADE_WITHOUT_SETTLEMENT_JOURNAL"
  | "TRADE_WITHOUT_WALLET_MOVEMENT"
  | "DEPOSIT_APPROVED_WITHOUT_JOURNAL"
  | "DEPOSIT_APPROVED_WITHOUT_WALLET_CREDIT"
  | "DUPLICATE_LEDGER_OPERATION_KEY"
  | "NEGATIVE_WALLET_BALANCE"
  | "NEGATIVE_LOCKED_BALANCE"
  | "ORPHANED_INCOMPLETE_WITHDRAWAL"
  | "ORPHANED_INCOMPLETE_REFUND"
  | "ORPHANED_INCOMPLETE_TRADE"
  | "STUCK_INTERMEDIATE_STATE"
  | "WALLET_BALANCE_JOURNAL_MISMATCH"
  | "JOURNAL_WITHOUT_WALLET_OPERATION"
  | "JOURNAL_UNBALANCED_OR_TAMPERED"
  | "OPERATION_STUCK_OPEN"
  | "OPERATION_NEEDS_MANUAL_REVIEW"
  | "DUPLICATE_PAYOUT_REFERENCE"
  | "DUPLICATE_PROVIDER_REFUND_REFERENCE"
  | "DUPLICATE_IDEMPOTENCY_KEY"
  | "LEGACY_WALLET_CONFLICT_QUARANTINED"
  | "WALLET_WITHOUT_OPENING_RECORD"
  | "FEE_POLICY_MISSING_ON_TRANSACTION"
  | "CONVERSION_INCONSISTENCY"
  | "WALLET_OPERATION_KEYS_GROWTH";

export interface ReconciliationDiscrepancy {
  code: DiscrepancyCode;
  severity: "P0" | "P1";
  referenceId: string;
  userId?: string;
  currency?: string;
  details: string;
}

export interface ReconciliationReport {
  reconciledAt: string;
  readOnly: true;
  method: "authoritative_ledger_and_wallet_audit";
  summary: Record<string, number | boolean>;
  aggregatesByCurrency: Record<string, { totalAvailableBalances: number; totalLockedBalances: number; totalJournalVolume: number }>;
  discrepancies: ReconciliationDiscrepancy[];
}

const JOURNAL_TYPES_WITHOUT_WALLET_OP = new Set(["PLATFORM_FEE", "OPENING_BALANCE"]);
const MAX_APPLIED_OPS_BEFORE_WARNING = 500;

function minorOf(j: any): bigint {
  if (j.schemaVersion === 2 && Number.isFinite(j.amountMinor)) return BigInt(Math.round(j.amountMinor));
  return toMinor(Number(j.amount || 0), j.currency);
}

/**
 * Read-only financial reconciliation. NEVER mutates wallets, journals or business records.
 * (It does read `wallet_operation_keys`, `financial_operations`, `refunds`, `trades`, etc.)
 */
export async function runReadOnlyFinancialReconciliation(
  ledgerDbOverride?: Db,
  options: { now?: Date; staleMs?: number; refundReimbursementWarnMs?: number } = {}
): Promise<ReconciliationReport> {
  const ledgerDb = await requireAuthoritativeLedgerDb(ledgerDbOverride);
  const now = options.now || new Date();
  const staleMs = options.staleMs ?? 15 * 60_000;
  const refundWarnMs = options.refundReimbursementWarnMs ?? 24 * 3600_000;

  const [wallets, journals, deposits, withdrawals, refunds, trades, operations, keyDocs] = await Promise.all([
    ledgerDb.collection<any>("wallets").find({}).toArray(),
    ledgerDb.collection<any>("ledger_journal").find({}).toArray(),
    ledgerDb.collection<any>("deposit_requests").find({}).toArray(),
    ledgerDb.collection<any>("withdrawals").find({}).toArray(),
    ledgerDb.collection<any>("refunds").find({}).toArray(),
    ledgerDb.collection<any>("trades").find({}).toArray(),
    ledgerDb.collection<any>("financial_operations").find({}).toArray(),
    ledgerDb.collection<any>("wallet_operation_keys").find({}, { projection: { _id: 1 } }).toArray(),
  ]);

  const d: ReconciliationDiscrepancy[] = [];
  const add = (x: ReconciliationDiscrepancy) => d.push(x);
  const ageMs = (iso?: string) => (iso ? now.getTime() - new Date(iso).getTime() : 0);

  const walletByUser = new Map<string, any>();
  const opKeys = new Set<string>(keyDocs.map((k: any) => String(k._id)));
  for (const w of wallets) {
    walletByUser.set(w.userId, w);
    for (const k of w.appliedOperations || []) opKeys.add(k);
  }

  const journalsByRef = new Map<string, any[]>();
  const opKeyCounts = new Map<string, number>();
  for (const j of journals) {
    if (j.referenceId) journalsByRef.set(j.referenceId, [...(journalsByRef.get(j.referenceId) || []), j]);
    if (j.operationKey) opKeyCounts.set(j.operationKey, (opKeyCounts.get(j.operationKey) || 0) + 1);
  }

  // --- Journal integrity, duplicates, journal -> wallet operation ---
  for (const [k, c] of Array.from(opKeyCounts.entries())) {
    if (c > 1) add({ code: "DUPLICATE_LEDGER_OPERATION_KEY", severity: "P0", referenceId: k, details: `Operation key "${k}" appears ${c} times in ledger_journal.` });
  }
  const netByUser = new Map<string, Record<string, bigint>>();
  const bump = (account: string, cur: string, delta: bigint) => {
    if (!account.startsWith("USER_WALLET_")) return;
    const uid = account.slice("USER_WALLET_".length);
    const rec = netByUser.get(uid) || {};
    rec[cur] = (rec[cur] ?? 0n) + delta;
    netByUser.set(uid, rec);
  };
  for (const j of journals) {
    const integ = verifyJournalEntryIntegrity(j);
    if (!integ.ok) add({ code: "JOURNAL_UNBALANCED_OR_TAMPERED", severity: "P0", referenceId: j.id, currency: j.currency, details: `Journal ${j.id} failed integrity: ${integ.reasons.join(", ")}` });
    if (j.schemaVersion === 2 && !JOURNAL_TYPES_WITHOUT_WALLET_OP.has(j.transactionType) && j.operationKey && !opKeys.has(j.operationKey)) {
      add({ code: "JOURNAL_WITHOUT_WALLET_OPERATION", severity: "P0", referenceId: j.id, userId: j.userId, currency: j.currency, details: `Journal ${j.id} (${j.transactionType}) has no corresponding applied wallet operation ${j.operationKey}.` });
    }
    const m = minorOf(j);
    bump(j.creditAccount, j.currency, m);
    bump(j.debitAccount, j.currency, -m);
  }

  // --- Wallet vs journal, negatives, quarantine, growth ---
  const aggregates: ReconciliationReport["aggregatesByCurrency"] = {};
  for (const c of SUPPORTED_WALLET_CURRENCIES) aggregates[c] = { totalAvailableBalances: 0, totalLockedBalances: 0, totalJournalVolume: 0 };
  for (const w of wallets) {
    if (w.quarantined) add({ code: "LEGACY_WALLET_CONFLICT_QUARANTINED", severity: "P1", referenceId: w.userId, userId: w.userId, details: `Wallet ${w.userId} is quarantined: conflicting legacy balances require manual reconciliation.` });
    if ((w.appliedOperations?.length || 0) > MAX_APPLIED_OPS_BEFORE_WARNING) {
      add({ code: "WALLET_OPERATION_KEYS_GROWTH", severity: "P1", referenceId: w.userId, userId: w.userId, details: `Wallet ${w.userId} appliedOperations has ${w.appliedOperations.length} entries; run key archival.` });
    }
    const hasOpening = !!w.bootstrap;
    if (!hasOpening && !w.quarantined) {
      add({ code: "WALLET_WITHOUT_OPENING_RECORD", severity: "P1", referenceId: w.userId, userId: w.userId, details: `Wallet ${w.userId} predates opening-balance journaling; wallet-vs-journal proof not possible.` });
    }
    const net = netByUser.get(w.userId) || {};
    for (const cur of SUPPORTED_WALLET_CURRENCIES) {
      const availMinor = BigInt(Math.round(Number(w.balancesMinor?.[cur] ?? toMinorSafe(w.balances?.[cur], cur))));
      const lockedMinor = BigInt(Math.round(Number(w.lockedMinor?.[cur] ?? toMinorSafe(w.lockedBalances?.[cur], cur))));
      aggregates[cur].totalAvailableBalances += Number(fromMinor(availMinor, cur));
      aggregates[cur].totalLockedBalances += Number(fromMinor(lockedMinor, cur));
      if (availMinor < 0n) add({ code: "NEGATIVE_WALLET_BALANCE", severity: "P0", referenceId: w.userId, userId: w.userId, currency: cur, details: `Wallet ${w.userId} has negative available ${cur} balance: ${fromMinor(availMinor, cur)}` });
      if (lockedMinor < 0n) add({ code: "NEGATIVE_LOCKED_BALANCE", severity: "P0", referenceId: w.userId, userId: w.userId, currency: cur, details: `Wallet ${w.userId} has negative locked ${cur} balance: ${fromMinor(lockedMinor, cur)}` });
      if (hasOpening && !w.quarantined && w.bootstrap.journaled !== false) {
        const expected = net[cur] ?? 0n;
        if (expected !== availMinor) {
          add({ code: "WALLET_BALANCE_JOURNAL_MISMATCH", severity: "P0", referenceId: w.userId, userId: w.userId, currency: cur, details: `Wallet ${w.userId} ${cur} available ${fromMinor(availMinor, cur)} != journal-derived ${fromMinor(expected, cur)}.` });
        }
      }
    }
  }
  for (const j of journals) {
    if (aggregates[j.currency]) aggregates[j.currency].totalJournalVolume += Number(fromMinor(minorOf(j), j.currency));
  }

  // --- Deposits ---
  for (const dep of deposits) {
    const st = String(dep.status || "").toUpperCase();
    if (st === "APPROVING") {
      add({ code: "STUCK_INTERMEDIATE_STATE", severity: "P1", referenceId: dep.id, userId: dep.userId, details: `Deposit ${dep.id} is in intermediate APPROVING state.` });
    }
    if (["APPROVED", "REFUNDED", "PARTIALLY_REFUNDED"].includes(st)) {
      const refJ = journalsByRef.get(dep.id) || [];
      if (!refJ.some((j) => j.transactionType === "DEPOSIT")) add({ code: "DEPOSIT_APPROVED_WITHOUT_JOURNAL", severity: "P0", referenceId: dep.id, userId: dep.userId, currency: dep.currency, details: `Deposit ${dep.id} is ${dep.status} without a DEPOSIT journal entry.` });
      if (!opKeys.has(`DEPOSIT_APPROVE:${dep.id}`)) add({ code: "DEPOSIT_APPROVED_WITHOUT_WALLET_CREDIT", severity: "P0", referenceId: dep.id, userId: dep.userId, currency: dep.currency, details: `Deposit ${dep.id} has no applied wallet credit operation.` });
      const raw = String(dep.currency || "").toUpperCase();
      if (!(SUPPORTED_WALLET_CURRENCIES as readonly string[]).includes(raw)) {
        const c = dep.conversion;
        let ok = !!c && c.rate && c.quoteReference && c.source;
        try {
          if (ok && dep.creditedAmount !== undefined) ok = toMinor(Number(dep.creditedAmount), dep.creditedCurrency || "USD") === BigInt(c.convertedMinor);
        } catch {
          ok = false;
        }
        if (!ok) add({ code: "CONVERSION_INCONSISTENCY", severity: "P0", referenceId: dep.id, userId: dep.userId, currency: raw, details: `Deposit ${dep.id} (${raw}) was credited without a consistent, recorded FX conversion.` });
      }
    }
  }

  // --- Withdrawals ---
  for (const wdr of withdrawals) {
    const ref = wdr.reference || String(wdr._id);
    const reserveJ = (journalsByRef.get(ref) || []).some((j) => j.transactionType === "WITHDRAWAL_RESERVE");
    const completeJ = (journalsByRef.get(ref) || []).some((j) => j.transactionType === "WITHDRAWAL_COMPLETE");
    const beyondReserve = ["PENDING_APPROVAL", "APPROVED", "PAYOUT_PENDING", "PAYOUT_SUBMITTED", "PAYOUT_CONFIRMED", "COMPLETED", "PAYOUT_FAILED"].includes(wdr.status);

    if (wdr.status === "RESERVING") add({ code: "ORPHANED_INCOMPLETE_WITHDRAWAL", severity: "P1", referenceId: ref, userId: wdr.userId, currency: wdr.currency, details: `Withdrawal ${ref} is stuck in RESERVING and requires recovery.` });
    if (["RELEASING", "PAYOUT_CONFIRMED"].includes(wdr.status)) add({ code: "STUCK_INTERMEDIATE_STATE", severity: "P1", referenceId: ref, userId: wdr.userId, currency: wdr.currency, details: `Withdrawal ${ref} is in intermediate ${wdr.status} state.` });
    if (wdr.status === "PAYOUT_PENDING" && ageMs(wdr.updatedAt) > staleMs) add({ code: "STUCK_INTERMEDIATE_STATE", severity: "P1", referenceId: ref, userId: wdr.userId, currency: wdr.currency, details: `Withdrawal ${ref} payout outcome unresolved for > ${Math.round(staleMs / 60000)} min.` });

    if (beyondReserve) {
      if (!reserveJ || (wdr.status === "COMPLETED" && !completeJ)) add({ code: "WITHDRAWAL_WITHOUT_LEDGER", severity: "P0", referenceId: ref, userId: wdr.userId, currency: wdr.currency, details: `Withdrawal ${ref} (${wdr.status}) is missing required ledger_journal entries.` });
      if (!opKeys.has(`WITHDRAW_RESERVE:${ref}`)) add({ code: "WITHDRAWAL_WITHOUT_WALLET_DEBIT", severity: "P0", referenceId: ref, userId: wdr.userId, currency: wdr.currency, details: `Withdrawal ${ref} (${wdr.status}) has no corresponding wallet debit marker.` });
    }
    if (wdr.status === "COMPLETED") {
      const ev = wdr.payoutEvidence;
      const evOk = ev && ((ev.type === "PROVIDER" && ev.providerReference && ev.providerReference === wdr.providerReference) || (ev.type === "MANUAL" && ev.confirmedBy && ev.reference));
      if (!evOk) add({ code: "WITHDRAWAL_COMPLETED_WITHOUT_PAYOUT_EVIDENCE", severity: "P0", referenceId: ref, userId: wdr.userId, currency: wdr.currency, details: `Withdrawal ${ref} is COMPLETED without verified provider or authorised manual payout evidence.` });
    }
    if (wdr.fee > 0 && wdr.status !== "FAILED" && !wdr.feePolicyId) add({ code: "FEE_POLICY_MISSING_ON_TRANSACTION", severity: "P1", referenceId: ref, userId: wdr.userId, currency: wdr.currency, details: `Withdrawal ${ref} fee ${wdr.fee} has no recorded fee policy.` });
  }

  // --- Refunds ---
  for (const rfd of refunds) {
    const internalDone = ["WALLET_REVERSED", "EXTERNAL_PENDING", "EXTERNAL_SUBMITTED", "EXTERNAL_FAILED", "COMPLETED"].includes(rfd.status);
    if (rfd.status === "PROCESSING") add({ code: "ORPHANED_INCOMPLETE_REFUND", severity: "P1", referenceId: rfd.refundId, userId: rfd.userId, currency: rfd.walletCurrency, details: `Refund ${rfd.refundId} is stuck in PROCESSING.` });
    if (internalDone) {
      if (!(journalsByRef.get(rfd.refundId) || []).some((j) => j.transactionType === "REFUND_REVERSAL")) add({ code: "REFUND_WITHOUT_REVERSAL_JOURNAL", severity: "P0", referenceId: rfd.refundId, userId: rfd.userId, currency: rfd.walletCurrency, details: `Refund ${rfd.refundId} has no REFUND_REVERSAL journal entry.` });
      if (!opKeys.has(`REFUND_DEBIT:${rfd.refundId}`)) add({ code: "REFUND_WITHOUT_WALLET_DEBIT", severity: "P0", referenceId: rfd.refundId, userId: rfd.userId, currency: rfd.walletCurrency, details: `Refund ${rfd.refundId} has no corresponding wallet debit marker.` });
    }
    if (rfd.status === "COMPLETED") {
      const ev = rfd.reimbursementEvidence;
      const ok = ev && ((ev.type === "PROVIDER" && ev.reference && ev.reference === rfd.providerRefundReference) || (ev.type === "MANUAL" && ev.confirmedBy && ev.reference));
      if (!ok) add({ code: "REFUND_COMPLETED_WITHOUT_REIMBURSEMENT_EVIDENCE", severity: "P0", referenceId: rfd.refundId, userId: rfd.userId, currency: rfd.walletCurrency, details: `Refund ${rfd.refundId} is COMPLETED without provider or authorised manual reimbursement evidence.` });
    }
    if (["WALLET_REVERSED", "EXTERNAL_FAILED"].includes(rfd.status) && ageMs(rfd.walletReversedAt) > refundWarnMs) {
      add({ code: "REFUND_PENDING_EXTERNAL_REIMBURSEMENT", severity: "P1", referenceId: rfd.refundId, userId: rfd.userId, currency: rfd.walletCurrency, details: `Refund ${rfd.refundId}: wallet reversed but the original payment source has not been reimbursed (${rfd.reimbursementStatus}).` });
    }
  }

  // --- Trades ---
  for (const trd of trades) {
    if (trd.status === "SETTLING") add({ code: "ORPHANED_INCOMPLETE_TRADE", severity: "P1", referenceId: trd.reference, userId: trd.userId || trd.buyerId, details: `Trade ${trd.reference} is stuck in SETTLING.` });
    if (trd.status === "COMPLETED") {
      if (!(journalsByRef.get(trd.reference) || []).some((j) => j.transactionType === "TRADE_SETTLEMENT")) add({ code: "TRADE_WITHOUT_SETTLEMENT_JOURNAL", severity: "P0", referenceId: trd.reference, userId: trd.userId || trd.buyerId, details: `Completed trade ${trd.reference} has no TRADE_SETTLEMENT journal.` });
      const keys = trd.buyerId
        ? [`BILAT_BUYER_DEBIT:${trd.reference}`, `BILAT_BUYER_CREDIT:${trd.reference}`, `BILAT_SELLER_DEBIT:${trd.reference}`, `BILAT_SELLER_CREDIT:${trd.reference}`]
        : [`TRADE_DEBIT:${trd.reference}`, `TRADE_CREDIT:${trd.reference}`];
      if (!keys.every((k) => opKeys.has(k))) add({ code: "TRADE_WITHOUT_WALLET_MOVEMENT", severity: "P0", referenceId: trd.reference, userId: trd.userId || trd.buyerId, details: `Completed trade ${trd.reference} is missing wallet movements.` });
      if (trd.fee > 0 && !trd.feePolicyId) add({ code: "FEE_POLICY_MISSING_ON_TRANSACTION", severity: "P1", referenceId: trd.reference, details: `Trade ${trd.reference} fee ${trd.fee} has no recorded fee policy.` });
    }
  }

  // --- Outbox ---
  for (const op of operations) {
    if (op.state === "NEEDS_MANUAL_REVIEW") add({ code: "OPERATION_NEEDS_MANUAL_REVIEW", severity: "P1", referenceId: op.operationId, userId: op.userId, details: `Operation ${op.operationId} needs manual review: ${op.lastError?.message || "unknown"}` });
    if (op.state === "OPEN" && ageMs(op.createdAt) > staleMs) add({ code: "OPERATION_STUCK_OPEN", severity: "P1", referenceId: op.operationId, userId: op.userId, details: `Operation ${op.operationId} (${op.type}) has been OPEN for > ${Math.round(staleMs / 60000)} min (attempts ${op.attempts}).` });
  }

  // --- Duplicate external references / idempotency keys ---
  const dupCheck = (rows: any[], field: string, code: DiscrepancyCode, label: string) => {
    const seen = new Map<string, number>();
    for (const r of rows) if (r[field]) seen.set(r[field], (seen.get(r[field]) || 0) + 1);
    for (const [k, n] of Array.from(seen.entries())) if (n > 1) add({ code, severity: "P0", referenceId: k, details: `${label} "${k}" is used by ${n} records.` });
  };
  dupCheck(withdrawals, "providerReference", "DUPLICATE_PAYOUT_REFERENCE", "Payout provider reference");
  dupCheck(refunds, "providerRefundReference", "DUPLICATE_PROVIDER_REFUND_REFERENCE", "Provider refund reference");
  for (const [rows, name] of [[withdrawals, "withdrawals"], [refunds, "refunds"], [trades, "trades"], [deposits, "deposit_requests"]] as Array<[any[], string]>) {
    dupCheck(rows, "idempotencyKey", "DUPLICATE_IDEMPOTENCY_KEY", `Idempotency key (${name})`);
  }

  void getCurrencyConfig;
  return {
    reconciledAt: now.toISOString(),
    readOnly: true,
    method: "authoritative_ledger_and_wallet_audit",
    summary: {
      totalWallets: wallets.length,
      totalLedgerEntries: journals.length,
      totalDeposits: deposits.length,
      approvedDeposits: deposits.filter((x) => String(x.status).toUpperCase() === "APPROVED").length,
      refundedDeposits: deposits.filter((x) => ["REFUNDED", "PARTIALLY_REFUNDED"].includes(String(x.status).toUpperCase())).length,
      totalWithdrawals: withdrawals.length,
      pendingWithdrawals: withdrawals.filter((x) => ["PENDING_APPROVAL", "APPROVED", "PAYOUT_PENDING", "PAYOUT_SUBMITTED"].includes(x.status)).length,
      completedWithdrawals: withdrawals.filter((x) => x.status === "COMPLETED").length,
      totalRefunds: refunds.length,
      completedRefunds: refunds.filter((x) => x.status === "COMPLETED").length,
      refundsAwaitingReimbursement: refunds.filter((x) => ["WALLET_REVERSED", "EXTERNAL_PENDING", "EXTERNAL_SUBMITTED", "EXTERNAL_FAILED"].includes(x.status)).length,
      totalTrades: trades.length,
      completedTrades: trades.filter((x) => x.status === "COMPLETED").length,
      openOperations: operations.filter((x) => x.state === "OPEN").length,
      operationsNeedingManualReview: operations.filter((x) => x.state === "NEEDS_MANUAL_REVIEW").length,
      discrepanciesDetected: d.length,
      healthy: d.length === 0,
    },
    aggregatesByCurrency: aggregates,
    discrepancies: d,
  };
}

function toMinorSafe(v: unknown, cur: string): number {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10 ** getCurrencyConfig(cur).decimals);
}
