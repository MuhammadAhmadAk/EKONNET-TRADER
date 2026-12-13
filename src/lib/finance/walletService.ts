import type { Db } from "mongodb";
import crypto from "crypto";
import { getLedgerDb, getIamDb } from "../database";
import { getDatabase } from "../mongodb";
import {
  MoneyError,
  SUPPORTED_CURRENCY_CODES,
  assertWithinLimits,
  fromMinor,
  getCurrencyConfig,
  minorToNumber,
  parseDecimal,
  parsePositiveAmountMinor,
  pow10,
  roundDiv,
  toMinor,
  CURRENCIES,
} from "./money";

export const SUPPORTED_WALLET_CURRENCIES = ["USD", "BTC", "XRP", "ETH", "BCH", "USDT"] as const;
export type SupportedWalletCurrency = (typeof SUPPORTED_WALLET_CURRENCIES)[number];

export interface WalletBalancesMap {
  USD: number;
  BTC: number;
  XRP: number;
  ETH: number;
  BCH: number;
  USDT?: number;
  [key: string]: number | undefined;
}

export interface WalletBootstrapRecord {
  source: string;
  evidence: Array<{ source: string; balancesMinor: Record<string, number> }>;
  openingMinor: Record<string, number>;
  journaled: boolean;
  at: string;
}

export interface AuthoritativeWalletDoc {
  userId: string;
  username?: string;
  balances: WalletBalancesMap;
  lockedBalances: WalletBalancesMap;
  /** Exact integer minor units (source of truth). `balances` is the derived decimal projection. */
  balancesMinor?: Record<string, number>;
  lockedMinor?: Record<string, number>;
  appliedOperations?: string[];
  bootstrap?: WalletBootstrapRecord;
  quarantined?: boolean;
  quarantine?: { reason: string; candidates: Array<{ source: string; balancesMinor: Record<string, number> }>; at: string };
  createdAt?: string;
  updatedAt: string;
}

export type LedgerTransactionType =
  | "OPENING_BALANCE"
  | "DEPOSIT"
  | "WITHDRAWAL_RESERVE"
  | "WITHDRAWAL_RELEASE"
  | "WITHDRAWAL_COMPLETE"
  | "REFUND_REVERSAL"
  | "TRADE_SETTLEMENT"
  | "P2P_ESCROW_LOCK"
  | "P2P_ESCROW_RELEASE"
  | "WALLET_TRANSFER"
  | "PLATFORM_FEE";

export interface LedgerEntryInput {
  operationKey: string;
  transactionType: LedgerTransactionType;
  debitAccount: string;
  creditAccount: string;
  amount: number;
  currency: string;
  referenceId: string;
  transactionGroupId?: string;
  originalEntryId?: string;
  userId?: string;
  description: string;
  metadata?: Record<string, unknown>;
  timestamp?: string;
}

export interface LedgerEntryRecord extends LedgerEntryInput {
  id: string;
  timestamp: string;
  schemaVersion: 2;
  amountMinor: number;
  debitAmount: number;
  creditAmount: number;
  debitAmountMinor: number;
  creditAmountMinor: number;
  integrityHash: string;
}

export class FinancialStoreUnavailableError extends Error {
  code = "FINANCIAL_STORE_UNAVAILABLE";
  constructor(msg = "Authoritative financial store (ekonnet_ledger) is unavailable.") {
    super(msg);
    this.name = "FinancialStoreUnavailableError";
  }
}

export class FinancialValidationError extends Error {
  code = "FINANCIAL_VALIDATION_ERROR";
  statusCode: number;
  shortfall?: number;
  liquiditySource?: string;
  constructor(msg: string, statusCode = 400, code?: string) {
    super(msg);
    this.name = "FinancialValidationError";
    this.statusCode = statusCode;
    if (code) this.code = code;
  }
}

function wrapMoney<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof MoneyError) throw new FinancialValidationError(e.message, 400, e.code);
    throw e;
  }
}

export function isSupportedCurrency(currency: unknown): currency is SupportedWalletCurrency {
  if (typeof currency !== "string") return false;
  return (SUPPORTED_WALLET_CURRENCIES as readonly string[]).includes(currency.toUpperCase());
}

export function normalizeCurrency(currency: string): SupportedWalletCurrency {
  const upper = String(currency || "").trim().toUpperCase();
  if (!isSupportedCurrency(upper)) {
    throw new FinancialValidationError(
      `Unsupported currency "${currency}". Supported currencies: ${SUPPORTED_WALLET_CURRENCIES.join(", ")}`,
      400,
      "UNSUPPORTED_CURRENCY"
    );
  }
  return upper;
}

/** Display normalisation only (HALF_UP to platform precision). Never used for money comparisons. */
export function roundFinancialAmount(val: number, currency: string): number {
  return wrapMoney(() => {
    const cfg = getCurrencyConfig(currency);
    const { int, scale } = parseDecimal(val);
    const minor = scale <= cfg.decimals ? int * pow10(cfg.decimals - scale) : roundDiv(int, pow10(scale - cfg.decimals), "HALF_UP");
    return Number(fromMinor(minor, cfg.code));
  });
}

/** Strict positive amount. Excess precision is rejected, not silently rounded. */
export function validatePositiveAmount(amount: unknown, currency: string): number {
  return wrapMoney(() => {
    const minor = parsePositiveAmountMinor(amount, currency);
    return Number(fromMinor(minor, currency));
  });
}

export function validatePositiveAmountMinor(amount: unknown, currency: string, operation?: string): bigint {
  return wrapMoney(() => parsePositiveAmountMinor(amount, currency, operation));
}

export function createZeroBalances(): WalletBalancesMap {
  return { USD: 0, BTC: 0, XRP: 0, ETH: 0, BCH: 0, USDT: 0 };
}

function lenientMinor(value: unknown, currency: string): bigint {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return 0n;
  const cfg = getCurrencyConfig(currency);
  const { int, scale } = parseDecimal(n);
  return scale <= cfg.decimals ? int * pow10(cfg.decimals - scale) : roundDiv(int, pow10(scale - cfg.decimals), "HALF_UP");
}

export function sanitizeBalancesMap(raw: any): WalletBalancesMap {
  const base = createZeroBalances();
  if (!raw || typeof raw !== "object") return base;
  for (const curr of SUPPORTED_WALLET_CURRENCIES) {
    const m = lenientMinor(raw[curr], curr);
    base[curr] = m < 0n ? 0 : Number(fromMinor(m, curr));
  }
  return base;
}

function minorMapFromBalances(raw: any): Record<string, number> {
  const out: Record<string, number> = {};
  for (const curr of SUPPORTED_WALLET_CURRENCIES) {
    const m = lenientMinor(raw?.[curr], curr);
    out[curr] = minorToNumber(m < 0n ? 0n : m);
  }
  return out;
}

function balancesFromMinorMap(raw: any): WalletBalancesMap {
  const out = createZeroBalances();
  for (const curr of SUPPORTED_WALLET_CURRENCIES) {
    out[curr] = Number(fromMinor(BigInt(Math.round(Number(raw?.[curr] ?? 0))), curr));
  }
  return out;
}

function zeroMinorMap(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of SUPPORTED_WALLET_CURRENCIES) out[c] = 0;
  return out;
}

// ---------------------------------------------------------------------------
// Failure injection (isolated tests only)
// ---------------------------------------------------------------------------

export interface FinancialFailureHooks {
  failBeforeWalletMutation?: boolean | number;
  failAfterWalletMutationBeforeLedger?: boolean | number;
  failDuringLedgerInsert?: boolean | number;
  failAfterLedgerBeforeStatusUpdate?: boolean | number;
  failDuringRecoveryExecution?: boolean | number;
}

let activeFailureHooks: FinancialFailureHooks | null = null;

export function setFinancialFailureHooksForTesting(hooks: FinancialFailureHooks | null): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Failure injection hooks cannot be enabled in production.");
  }
  activeFailureHooks = hooks ? { ...hooks } : null;
}

export function maybeTriggerFailureHook(stage: keyof FinancialFailureHooks): void {
  if (process.env.NODE_ENV !== "production" && process.env.FINANCE_TEST_CRASH_STAGE === stage) {
    // Real process termination used by child-process crash tests.
    process.exit(86);
  }
  if (!activeFailureHooks) return;
  const v = activeFailureHooks[stage];
  if (v === true) throw new Error(`INJECTED_FAILURE:${stage}`);
  if (typeof v === "number" && v > 0) {
    activeFailureHooks[stage] = v - 1;
    throw new Error(`INJECTED_FAILURE:${stage}`);
  }
}

// ---------------------------------------------------------------------------
// Store access and indexes
// ---------------------------------------------------------------------------

const indexesEnsuredForDb = new Set<string>();

/** Tests drop databases between cases; this forces unique indexes to be re-created. */
export function resetFinancialIndexCacheForTesting(): void {
  indexesEnsuredForDb.clear();
}

export async function requireAuthoritativeLedgerDb(dbOverride?: Db | null): Promise<Db> {
  const ledgerDb = dbOverride !== undefined ? dbOverride : await getLedgerDb();
  if (!ledgerDb) throw new FinancialStoreUnavailableError();
  await ensureFinancialIndexes(ledgerDb);
  return ledgerDb;
}

export async function ensureFinancialIndexes(ledgerDb: Db): Promise<void> {
  if (indexesEnsuredForDb.has(ledgerDb.databaseName)) return;
  const defs: Array<[string, Record<string, 1 | -1>, Record<string, unknown>]> = [
    ["wallets", { userId: 1 }, { unique: true }],
    ["wallet_operation_keys", { userId: 1, appliedAt: 1 }, {}],
    ["ledger_journal", { operationKey: 1 }, { unique: true, sparse: true }],
    ["ledger_journal", { referenceId: 1 }, {}],
    ["ledger_journal", { transactionGroupId: 1 }, {}],
    ["ledger_journal", { userId: 1, timestamp: -1 }, {}],
    ["withdrawals", { reference: 1 }, { unique: true }],
    ["withdrawals", { idempotencyKey: 1 }, { unique: true, sparse: true }],
    ["withdrawals", { userId: 1, createdAt: -1 }, {}],
    ["withdrawals", { providerReference: 1 }, { unique: true, sparse: true }],
    ["withdrawals", { payoutIdempotencyKey: 1 }, { unique: true, sparse: true }],
    ["deposit_requests", { id: 1 }, { unique: true }],
    ["deposit_requests", { idempotencyKey: 1 }, { unique: true, sparse: true }],
    ["refunds", { refundId: 1 }, { unique: true }],
    ["refunds", { idempotencyKey: 1 }, { unique: true, sparse: true }],
    ["refunds", { originalDepositId: 1 }, {}],
    ["refunds", { providerRefundReference: 1 }, { unique: true, sparse: true }],
    ["trades", { reference: 1 }, { unique: true }],
    ["trades", { idempotencyKey: 1 }, { unique: true, sparse: true }],
    ["financial_operations", { operationId: 1 }, { unique: true }],
    ["financial_operations", { idempotencyKey: 1 }, { unique: true, sparse: true }],
    ["financial_operations", { state: 1, nextRetryAt: 1 }, {}],
    ["financial_confirmations", { challengeId: 1 }, { unique: true }],
    ["financial_confirmations", { expiresAt: 1 }, {}],
  ];
  for (const [col, keys, opts] of defs) {
    try {
      await ledgerDb.collection(col).createIndex(keys, opts);
    } catch {
      // existing/mock collections may reject; creation is best effort and re-attempted per process
    }
  }
  indexesEnsuredForDb.add(ledgerDb.databaseName);
}

// ---------------------------------------------------------------------------
// Journal
// ---------------------------------------------------------------------------

function journalHash(r: {
  operationKey: string;
  transactionType: string;
  debitAccount: string;
  creditAccount: string;
  currency: string;
  debitAmountMinor: number;
  creditAmountMinor: number;
  referenceId: string;
  originalEntryId?: string;
  timestamp: string;
}): string {
  const canonical = [
    r.operationKey,
    r.transactionType,
    r.debitAccount,
    r.creditAccount,
    r.currency,
    r.debitAmountMinor,
    r.creditAmountMinor,
    r.referenceId,
    r.originalEntryId || "",
    r.timestamp,
  ].join("|");
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export function verifyJournalEntryIntegrity(e: any): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (e.schemaVersion !== 2) return { ok: true, reasons: ["legacy_schema"] };
  if (!e.debitAccount || !e.creditAccount || e.debitAccount === e.creditAccount) reasons.push("invalid_accounts");
  if (!Number.isFinite(e.debitAmountMinor) || e.debitAmountMinor !== e.creditAmountMinor) reasons.push("debit_credit_mismatch");
  if (e.debitAmountMinor <= 0) reasons.push("non_positive_amount");
  if (!SUPPORTED_CURRENCY_CODES.includes(String(e.currency))) reasons.push("unsupported_currency");
  if (e.integrityHash !== journalHash(e)) reasons.push("integrity_hash_mismatch");
  return { ok: reasons.length === 0, reasons };
}

/**
 * Appends an immutable journal entry. This function is the ONLY writer of `ledger_journal`.
 * Replaying the same operationKey with an identical payload returns the original entry;
 * replaying it with a DIFFERENT payload is rejected as a conflict.
 */
export async function recordLedgerEntry(
  entry: LedgerEntryInput,
  ledgerDbOverride?: Db
): Promise<{ entry: LedgerEntryRecord; created: boolean }> {
  maybeTriggerFailureHook("failDuringLedgerInsert");

  const ledgerDb = await requireAuthoritativeLedgerDb(ledgerDbOverride);
  const col = ledgerDb.collection<LedgerEntryRecord>("ledger_journal");

  const currency = normalizeCurrency(entry.currency);
  const amountMinorBig = wrapMoney(() => toMinor(entry.amount, currency));
  if (amountMinorBig <= 0n) throw new FinancialValidationError("Journal amount must be positive.", 400, "JOURNAL_INVALID");
  wrapMoney(() => assertWithinLimits(amountMinorBig, currency));
  if (!entry.debitAccount || !entry.creditAccount || entry.debitAccount === entry.creditAccount) {
    throw new FinancialValidationError("Journal requires two distinct accounts.", 400, "JOURNAL_INVALID");
  }
  const amountMinor = minorToNumber(amountMinorBig);

  const existing = await col.findOne({ operationKey: entry.operationKey });
  if (existing) {
    if (
      existing.debitAccount !== entry.debitAccount ||
      existing.creditAccount !== entry.creditAccount ||
      existing.amountMinor !== amountMinor ||
      existing.currency !== currency
    ) {
      throw new FinancialValidationError(
        `Journal operationKey ${entry.operationKey} replayed with a different payload.`,
        409,
        "JOURNAL_OPERATION_CONFLICT"
      );
    }
    return { entry: existing, created: false };
  }

  const now = entry.timestamp || new Date().toISOString();
  const amount = Number(fromMinor(amountMinorBig, currency));
  const base = {
    ...entry,
    currency,
    amount,
    transactionGroupId: entry.transactionGroupId || entry.referenceId,
    id: `JRN-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
    timestamp: now,
    schemaVersion: 2 as const,
    amountMinor,
    debitAmount: amount,
    creditAmount: amount,
    debitAmountMinor: amountMinor,
    creditAmountMinor: amountMinor,
  };
  const record: LedgerEntryRecord = { ...base, integrityHash: journalHash(base) };

  try {
    await col.insertOne(record);
    return { entry: record, created: true };
  } catch (err: any) {
    if (err?.code === 11000) {
      const winner = await col.findOne({ operationKey: entry.operationKey });
      if (winner) return { entry: winner, created: false };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Legacy bootstrap
// ---------------------------------------------------------------------------

export interface LegacyCandidate {
  source: "ekonnet_iam.users" | "ekonnet_trader_db.wallets" | "ekonnet_trader_db.users";
  balancesMinor: Record<string, number>;
  username?: string;
  invalid?: boolean;
}

export async function collectLegacyCandidates(userId: string): Promise<LegacyCandidate[]> {
  const out: LegacyCandidate[] = [];
  try {
    const [iamDb, legacyDb] = await Promise.all([getIamDb(), getDatabase()]);
    const push = (source: LegacyCandidate["source"], doc: any, field: string) => {
      if (!doc) return;
      const raw = doc[field];
      if (!raw || typeof raw !== "object") return;
      let invalid = false;
      for (const c of SUPPORTED_WALLET_CURRENCIES) {
        const n = Number(raw[c] ?? 0);
        if (!Number.isFinite(n) || n < 0) invalid = true;
      }
      out.push({ source, balancesMinor: minorMapFromBalances(raw), username: doc.username, invalid });
    };
    if (iamDb) push("ekonnet_iam.users", await iamDb.collection("users").findOne({ id: userId }), "walletBalances");
    if (legacyDb) {
      push("ekonnet_trader_db.wallets", await legacyDb.collection("wallets").findOne({ userId }), "balances");
      push("ekonnet_trader_db.users", await legacyDb.collection("users").findOne({ id: userId }), "walletBalances");
    }
  } catch {
    // legacy sources unavailable -> no candidates
  }
  return out;
}

function candidatesAgree(cands: LegacyCandidate[]): boolean {
  if (cands.some((c) => c.invalid)) return false;
  const first = cands[0];
  return cands.every((c) => SUPPORTED_WALLET_CURRENCIES.every((cur) => (c.balancesMinor[cur] ?? 0) === (first.balancesMinor[cur] ?? 0)));
}

async function bootstrapWallet(
  userId: string,
  ledgerDb: Db,
  options?: { username?: string; initialBalances?: Partial<WalletBalancesMap> }
): Promise<void> {
  const walletsCol = ledgerDb.collection<any>("wallets");
  const now = new Date().toISOString();
  let username = options?.username || userId;
  let opening = zeroMinorMap();
  let source = "NEW_EMPTY_WALLET";
  let evidence: WalletBootstrapRecord["evidence"] = [];
  let quarantine: AuthoritativeWalletDoc["quarantine"];

  if (options?.initialBalances) {
    opening = minorMapFromBalances(options.initialBalances);
    source = "INITIAL_BALANCES_PROVIDED";
    evidence = [{ source, balancesMinor: opening }];
  } else {
    const cands = await collectLegacyCandidates(userId);
    evidence = cands.map((c) => ({ source: c.source, balancesMinor: c.balancesMinor }));
    if (cands.length > 0) {
      username = options?.username || cands.find((c) => c.username)?.username || username;
      if (candidatesAgree(cands)) {
        opening = { ...zeroMinorMap(), ...cands[0].balancesMinor };
        source = cands.map((c) => c.source).join("+");
      } else {
        source = "QUARANTINED_CONFLICT";
        quarantine = { reason: "LEGACY_BALANCE_CONFLICT", candidates: evidence, at: now };
      }
    }
  }

  const hasOpening = SUPPORTED_WALLET_CURRENCIES.some((c) => opening[c] > 0);
  const doc: AuthoritativeWalletDoc = {
    userId,
    username,
    balances: balancesFromMinorMap(opening),
    lockedBalances: createZeroBalances(),
    balancesMinor: opening,
    lockedMinor: zeroMinorMap(),
    appliedOperations: [],
    bootstrap: { source, evidence, openingMinor: opening, journaled: !hasOpening || !!quarantine, at: now },
    ...(quarantine
      ? { quarantined: true, quarantine, balances: createZeroBalances(), balancesMinor: zeroMinorMap(), bootstrap: { source, evidence, openingMinor: zeroMinorMap(), journaled: true, at: now } }
      : {}),
    createdAt: now,
    updatedAt: now,
  };

  try {
    await walletsCol.updateOne({ userId }, { $setOnInsert: doc }, { upsert: true });
  } catch (err: any) {
    if (err?.code !== 11000) throw err;
  }
}

function normalizeWallet(raw: any): AuthoritativeWalletDoc {
  const balances = raw.balancesMinor ? balancesFromMinorMap(raw.balancesMinor) : sanitizeBalancesMap(raw.balances);
  const lockedBalances = raw.lockedMinor ? balancesFromMinorMap(raw.lockedMinor) : sanitizeBalancesMap(raw.lockedBalances);
  return { ...raw, balances, lockedBalances };
}

export async function ensureAuthoritativeWallet(
  userId: string,
  options?: {
    username?: string;
    initialBalances?: Partial<WalletBalancesMap>;
    ledgerDb?: Db;
    /** Deprecated and IGNORED: caller-supplied seed balances are never trusted as a bootstrap source. */
    legacySeedBalances?: Partial<WalletBalancesMap>;
  }
): Promise<AuthoritativeWalletDoc> {
  if (!userId || typeof userId !== "string") {
    throw new FinancialValidationError("Valid userId is required for wallet lookup.", 400);
  }
  const ledgerDb = await requireAuthoritativeLedgerDb(options?.ledgerDb);
  const walletsCol = ledgerDb.collection<any>("wallets");

  let existing = await walletsCol.findOne({ userId });
  if (!existing) {
    await bootstrapWallet(userId, ledgerDb, options);
    existing = await walletsCol.findOne({ userId });
    if (!existing) throw new FinancialStoreUnavailableError("Failed to initialize authoritative wallet record.");
  }

  // Backfill exact minor-unit fields for wallets created before the exact-money model.
  if (!existing.balancesMinor) {
    await walletsCol.updateOne({ userId, balancesMinor: { $exists: false } }, { $set: { balancesMinor: minorMapFromBalances(existing.balances) } });
  }
  if (!existing.lockedMinor) {
    await walletsCol.updateOne({ userId, lockedMinor: { $exists: false } }, { $set: { lockedMinor: minorMapFromBalances(existing.lockedBalances) } });
  }

  // Opening balances are journaled once so wallet <-> journal reconciliation is provable.
  if (existing.bootstrap && existing.bootstrap.journaled === false && !existing.quarantined) {
    const opening = existing.bootstrap.openingMinor || {};
    for (const cur of SUPPORTED_WALLET_CURRENCIES) {
      const m = BigInt(Math.round(Number(opening[cur] ?? 0)));
      if (m <= 0n) continue;
      await recordLedgerEntry(
        {
          operationKey: `OPENING:${userId}:${cur}`,
          transactionType: "OPENING_BALANCE",
          debitAccount: "LEGACY_OPENING_EQUITY",
          creditAccount: `USER_WALLET_${userId}`,
          amount: Number(fromMinor(m, cur)),
          currency: cur,
          referenceId: `OPENING:${userId}`,
          userId,
          description: `Opening balance recorded at wallet bootstrap (source: ${existing.bootstrap.source})`,
          metadata: { bootstrapSource: existing.bootstrap.source },
        },
        ledgerDb
      );
    }
    await walletsCol.updateOne({ userId }, { $set: { "bootstrap.journaled": true } });
  }

  const fresh = await walletsCol.findOne({ userId });
  return normalizeWallet(fresh);
}

export async function getAuthoritativeWallet(
  userId: string,
  options?: { ledgerDb?: Db; legacySeedBalances?: Partial<WalletBalancesMap>; username?: string }
): Promise<AuthoritativeWalletDoc> {
  return ensureAuthoritativeWallet(userId, options);
}

export async function getAuthoritativeBalancesForUsers(
  users: Array<{ id: string; username?: string; walletBalances?: Partial<WalletBalancesMap> }>,
  ledgerDbOverride?: Db
): Promise<Map<string, WalletBalancesMap>> {
  const result = new Map<string, WalletBalancesMap>();
  if (users.length === 0) return result;
  const ledgerDb = await requireAuthoritativeLedgerDb(ledgerDbOverride);
  for (const u of users) {
    const w = await ensureAuthoritativeWallet(u.id, { username: u.username, ledgerDb });
    result.set(u.id, w.balances);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Operation-key tracking
// ---------------------------------------------------------------------------

export async function isWalletOperationApplied(
  userId: string,
  operationKey: string,
  ledgerDb: Db,
  wallet?: { appliedOperations?: string[] } | null
): Promise<boolean> {
  if (wallet?.appliedOperations?.includes(operationKey)) return true;
  const rec = await ledgerDb.collection<any>("wallet_operation_keys").findOne({ _id: operationKey as any });
  return !!rec;
}

async function recordOperationKey(ledgerDb: Db, userId: string, operationKey: string, currency: string): Promise<void> {
  try {
    await ledgerDb
      .collection<any>("wallet_operation_keys")
      .updateOne({ _id: operationKey as any }, { $setOnInsert: { userId, currency, appliedAt: new Date().toISOString() } }, { upsert: true });
  } catch {
    // durable key record is defence in depth; the atomic wallet guard is authoritative
  }
}

/**
 * Moves old operation keys out of the wallet document array to bound document growth.
 * Keys remain permanently in `wallet_operation_keys` (never deleted) and are consulted
 * before every mutation, so archived operations cannot be replayed.
 */
export async function archiveWalletOperationKeys(
  options: { olderThanMs: number; minArraySize?: number; ledgerDb?: Db } = { olderThanMs: 7 * 24 * 3600_000 }
): Promise<{ walletsScanned: number; keysArchived: number }> {
  const ledgerDb = await requireAuthoritativeLedgerDb(options.ledgerDb);
  const cutoff = new Date(Date.now() - options.olderThanMs).toISOString();
  const minSize = options.minArraySize ?? 200;
  let walletsScanned = 0;
  let keysArchived = 0;
  const wallets = await ledgerDb.collection<any>("wallets").find({ [`appliedOperations.${minSize}`]: { $exists: true } }).toArray();
  for (const w of wallets) {
    walletsScanned++;
    const old = await ledgerDb.collection<any>("wallet_operation_keys").find({ userId: w.userId, appliedAt: { $lt: cutoff } }).toArray();
    const ids = old.map((k: any) => String(k._id)).filter((id: string) => (w.appliedOperations || []).includes(id));
    if (ids.length === 0) continue;
    await ledgerDb.collection<any>("wallets").updateOne({ userId: w.userId }, { $pull: { appliedOperations: { $in: ids } } as any });
    keysArchived += ids.length;
  }
  return { walletsScanned, keysArchived };
}

// ---------------------------------------------------------------------------
// Atomic wallet mutations (pipeline updates keep decimal projection == exact minor)
// ---------------------------------------------------------------------------

async function syncLegacyUserBalanceProjection(userId: string, balances: WalletBalancesMap): Promise<void> {
  const projected: Record<string, number> = {
    USD: balances.USD ?? 0,
    BTC: balances.BTC ?? 0,
    XRP: balances.XRP ?? 0,
    ETH: balances.ETH ?? 0,
    BCH: balances.BCH ?? 0,
    ...(balances.USDT !== undefined ? { USDT: balances.USDT } : {}),
  };
  const now = new Date().toISOString();
  try {
    const [legacyDb, iamDb] = await Promise.all([getDatabase(), getIamDb()]);
    if (legacyDb) {
      await legacyDb.collection("users").updateOne({ id: userId }, { $set: { walletBalances: projected, updatedAt: now } });
      await legacyDb.collection("wallets").updateOne({ userId }, { $set: { balances: projected, updatedAt: now } });
    }
    if (iamDb) await iamDb.collection("users").updateOne({ id: userId }, { $set: { walletBalances: projected, updatedAt: now } });
  } catch {
    // read-model projection only; never authoritative
  }
}

interface MutationParams {
  userId: string;
  currency: string;
  availableDelta: bigint;
  lockedDelta: bigint;
  requireAvailable?: bigint;
  requireLocked?: bigint;
  operationKey: string;
  username?: string;
  ledgerDb?: Db;
}

async function applyWalletMutation(p: MutationParams): Promise<{ wallet: AuthoritativeWalletDoc; appliedNow: boolean }> {
  const currency = normalizeCurrency(p.currency);
  const cfg = getCurrencyConfig(currency);
  const ledgerDb = await requireAuthoritativeLedgerDb(p.ledgerDb);
  const walletsCol = ledgerDb.collection<any>("wallets");

  const initial = await ensureAuthoritativeWallet(p.userId, { username: p.username, ledgerDb });
  if (initial.quarantined) {
    throw new FinancialValidationError(
      "Wallet is quarantined pending manual reconciliation of conflicting legacy balances.",
      423,
      "WALLET_QUARANTINED"
    );
  }
  if (await isWalletOperationApplied(p.userId, p.operationKey, ledgerDb, initial)) {
    return { wallet: initial, appliedNow: false };
  }

  maybeTriggerFailureHook("failBeforeWalletMutation");

  const div = Number(pow10(cfg.decimals));
  const now = new Date().toISOString();
  const bField = `balancesMinor.${currency}`;
  const lField = `lockedMinor.${currency}`;
  const set: Record<string, unknown> = {
    updatedAt: now,
    appliedOperations: { $concatArrays: [{ $ifNull: ["$appliedOperations", []] }, [p.operationKey]] },
  };
  if (p.availableDelta !== 0n) {
    const newB = { $add: [{ $ifNull: [`$${bField}`, 0] }, Number(p.availableDelta)] };
    set[bField] = newB;
    set[`balances.${currency}`] = { $divide: [newB, div] };
  }
  if (p.lockedDelta !== 0n) {
    const newL = { $add: [{ $ifNull: [`$${lField}`, 0] }, Number(p.lockedDelta)] };
    set[lField] = newL;
    set[`lockedBalances.${currency}`] = { $divide: [newL, div] };
  }

  const filter: Record<string, unknown> = {
    userId: p.userId,
    appliedOperations: { $ne: p.operationKey },
    quarantined: { $ne: true },
  };
  const bCond: Record<string, number> = {};
  if (p.requireAvailable !== undefined) bCond.$gte = Number(p.requireAvailable);
  if (p.availableDelta > 0n) bCond.$lte = Number(cfg.maxMinor - p.availableDelta);
  if (Object.keys(bCond).length) filter[bField] = bCond;
  if (p.requireLocked !== undefined) filter[lField] = { $gte: Number(p.requireLocked) };

  const res = await walletsCol.findOneAndUpdate(filter, [{ $set: set }], { returnDocument: "after" });
  if (res) {
    await recordOperationKey(ledgerDb, p.userId, p.operationKey, currency);
    const wallet = normalizeWallet(res);
    await syncLegacyUserBalanceProjection(p.userId, wallet.balances);
    return { wallet, appliedNow: true };
  }

  const after = await ensureAuthoritativeWallet(p.userId, { ledgerDb });
  if (await isWalletOperationApplied(p.userId, p.operationKey, ledgerDb, after)) {
    return { wallet: after, appliedNow: false };
  }
  if (p.requireLocked !== undefined) {
    throw new FinancialValidationError(
      `Insufficient reserved ${currency} funds to resolve. Required: ${fromMinor(p.requireLocked, currency)}, Reserved: ${after.lockedBalances[currency] ?? 0}`,
      409,
      "INSUFFICIENT_RESERVED_FUNDS"
    );
  }
  if (p.requireAvailable !== undefined) {
    throw new FinancialValidationError(
      `Insufficient ${currency} balance. Required: ${fromMinor(p.requireAvailable, currency)}, Available: ${after.balances[currency] ?? 0}`,
      409,
      "INSUFFICIENT_FUNDS"
    );
  }
  throw new FinancialValidationError(`Credit would exceed the ${currency} maximum balance.`, 409, "BALANCE_LIMIT");
}

export async function creditWalletIdempotent(params: {
  userId: string;
  currency: string;
  amount: number;
  operationKey: string;
  username?: string;
  ledgerDb?: Db;
}): Promise<{ wallet: AuthoritativeWalletDoc; appliedNow: boolean }> {
  const currency = normalizeCurrency(params.currency);
  const m = validatePositiveAmountMinor(params.amount, currency);
  return applyWalletMutation({
    userId: params.userId,
    currency,
    availableDelta: m,
    lockedDelta: 0n,
    operationKey: params.operationKey,
    username: params.username,
    ledgerDb: params.ledgerDb,
  });
}

export async function debitWalletIdempotent(params: {
  userId: string;
  currency: string;
  amount: number;
  operationKey: string;
  reserveIntoLocked?: boolean;
  ledgerDb?: Db;
}): Promise<{ wallet: AuthoritativeWalletDoc; appliedNow: boolean }> {
  const currency = normalizeCurrency(params.currency);
  const m = validatePositiveAmountMinor(params.amount, currency);
  return applyWalletMutation({
    userId: params.userId,
    currency,
    availableDelta: -m,
    lockedDelta: params.reserveIntoLocked ? m : 0n,
    requireAvailable: m,
    operationKey: params.operationKey,
    ledgerDb: params.ledgerDb,
  });
}

export async function resolveLockedFundsIdempotent(params: {
  userId: string;
  currency: string;
  amount: number;
  operationKey: string;
  mode: "SETTLE_OUT" | "RELEASE_TO_AVAILABLE";
  ledgerDb?: Db;
}): Promise<{ wallet: AuthoritativeWalletDoc; appliedNow: boolean }> {
  const currency = normalizeCurrency(params.currency);
  const m = validatePositiveAmountMinor(params.amount, currency);
  return applyWalletMutation({
    userId: params.userId,
    currency,
    availableDelta: params.mode === "RELEASE_TO_AVAILABLE" ? m : 0n,
    lockedDelta: -m,
    requireLocked: m,
    operationKey: params.operationKey,
    ledgerDb: params.ledgerDb,
  });
}

/** Exposed for services that need exact minor units of a stored decimal amount. */
export function amountToMinor(amount: number, currency: string): bigint {
  return wrapMoney(() => toMinor(amount, currency));
}

export { CURRENCIES };
