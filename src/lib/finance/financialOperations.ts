import type { Db } from "mongodb";
import crypto from "crypto";
import { requireAuthoritativeLedgerDb, FinancialValidationError } from "./walletService";

/**
 * Persisted financial operation outbox.
 *
 * Every multi-step money movement registers an operation BEFORE touching the wallet.
 * If the process dies mid-flight the operation stays OPEN and the recovery worker
 * resumes it through the same idempotent service code (operation keys guarantee that
 * already-applied steps are never repeated).
 */

export type FinancialOperationType =
  | "WITHDRAWAL_RESERVE"
  | "WITHDRAWAL_RELEASE"
  | "WITHDRAWAL_SETTLE"
  | "WITHDRAWAL_PAYOUT"
  | "REFUND"
  | "REFUND_EXTERNAL"
  | "TRADE_DIRECT"
  | "TRADE_BILATERAL"
  | "DEPOSIT_APPROVE"
  | "TRANSFER"
  | "P2P_OFFER_CREATE"
  | "P2P_RELEASE";

export type FinancialOperationState = "OPEN" | "COMPLETED" | "NEEDS_MANUAL_REVIEW";

export interface FinancialOperationDoc {
  operationId: string;
  type: FinancialOperationType;
  referenceId: string;
  userId: string;
  currency: string;
  amountMinor: number;
  idempotencyKey?: string;
  state: FinancialOperationState;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  lastError?: { classification: "TRANSIENT" | "PERMANENT"; message: string; at: string };
  recoveryEligible: boolean;
  nextRetryAt: string;
  leaseOwner?: string | null;
  leaseExpiresAt?: string | null;
  completionEvidence?: Record<string, unknown>;
  manualResolution?: { by: string; note: string; at: string };
  createdAt: string;
  updatedAt: string;
}

const DEFAULT_GRACE_MS = Number(process.env.FINANCIAL_RECOVERY_GRACE_MS || 60_000);
const BASE_BACKOFF_MS = Number(process.env.FINANCIAL_RECOVERY_BACKOFF_MS || 30_000);
const MAX_BACKOFF_MS = 15 * 60_000;

async function opsCol(db?: Db) {
  const ledger = await requireAuthoritativeLedgerDb(db);
  return ledger.collection<FinancialOperationDoc>("financial_operations");
}

export function operationIdFor(type: FinancialOperationType, referenceId: string): string {
  return `${type}:${referenceId}`;
}

export async function registerOperation(
  input: {
    type: FinancialOperationType;
    referenceId: string;
    userId: string;
    currency: string;
    amountMinor: bigint | number;
    idempotencyKey?: string;
    payload?: Record<string, unknown>;
    operationId?: string;
    graceMs?: number;
    maxAttempts?: number;
  },
  db?: Db
): Promise<FinancialOperationDoc> {
  const col = await opsCol(db);
  const now = new Date();
  const operationId = input.operationId || operationIdFor(input.type, input.referenceId);
  const doc: FinancialOperationDoc = {
    operationId,
    type: input.type,
    referenceId: input.referenceId,
    userId: input.userId,
    currency: input.currency,
    amountMinor: Number(input.amountMinor),
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    state: "OPEN",
    payload: input.payload || {},
    attempts: 0,
    maxAttempts: input.maxAttempts ?? 6,
    recoveryEligible: true,
    nextRetryAt: new Date(now.getTime() + (input.graceMs ?? DEFAULT_GRACE_MS)).toISOString(),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  try {
    await col.updateOne({ operationId }, { $setOnInsert: doc }, { upsert: true });
  } catch (err: any) {
    if (err?.code !== 11000) throw err;
  }
  return (await col.findOne({ operationId })) as FinancialOperationDoc;
}

export async function completeOperation(
  operationId: string,
  evidence: Record<string, unknown> = {},
  db?: Db
): Promise<void> {
  const col = await opsCol(db);
  await col.updateOne(
    { operationId, state: { $ne: "COMPLETED" } },
    {
      $set: {
        state: "COMPLETED",
        recoveryEligible: false,
        completionEvidence: evidence,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: new Date().toISOString(),
      },
    }
  );
}

/** Re-open an operation (e.g. a withdrawal retried after payout failure) with a fresh grace window. */
export async function reopenOperation(operationId: string, graceMs = 0, db?: Db): Promise<void> {
  const col = await opsCol(db);
  await col.updateOne(
    { operationId },
    {
      $set: {
        state: "OPEN",
        recoveryEligible: true,
        attempts: 0,
        nextRetryAt: new Date(Date.now() + graceMs).toISOString(),
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: new Date().toISOString(),
      },
      $unset: { completionEvidence: "" },
    }
  );
}

export function classifyError(err: any): "TRANSIENT" | "PERMANENT" {
  if (err instanceof FinancialValidationError) {
    // 5xx-like store problems are transient; business rule violations are permanent.
    return err.statusCode >= 500 ? "TRANSIENT" : "PERMANENT";
  }
  if (err?.code === "PROVIDER_NOT_CONFIGURED") return "PERMANENT";
  return "TRANSIENT";
}

export function backoffMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
}

export async function claimNextDueOperation(
  workerId: string,
  options: { leaseMs?: number; now?: Date; types?: FinancialOperationType[]; ignoreRetryTime?: boolean } = {},
  db?: Db
): Promise<FinancialOperationDoc | null> {
  const col = await opsCol(db);
  const now = options.now || new Date();
  const iso = now.toISOString();
  const leaseMs = options.leaseMs ?? 120_000;
  const filter: Record<string, unknown> = {
    state: "OPEN",
    recoveryEligible: true,
    ...(options.ignoreRetryTime ? {} : { nextRetryAt: { $lte: iso } }),
    $or: [{ leaseExpiresAt: null }, { leaseExpiresAt: { $exists: false } }, { leaseExpiresAt: { $lt: iso } }],
    ...(options.types ? { type: { $in: options.types } } : {}),
  };
  // Atomic claim: only one worker can take a lease on an operation at a time.
  const claimed = await col.findOneAndUpdate(
    filter,
    {
      $set: {
        leaseOwner: workerId,
        leaseExpiresAt: new Date(now.getTime() + leaseMs).toISOString(),
        updatedAt: iso,
      },
      $inc: { attempts: 1 },
    },
    { sort: { nextRetryAt: 1 }, returnDocument: "after" }
  );
  return claimed || null;
}

export async function recordOperationFailure(op: FinancialOperationDoc, err: any, db?: Db): Promise<FinancialOperationState> {
  const col = await opsCol(db);
  const classification = classifyError(err);
  const now = new Date();
  const exhausted = op.attempts >= op.maxAttempts;
  const toManual = classification === "PERMANENT" || exhausted;
  await col.updateOne(
    { operationId: op.operationId },
    {
      $set: {
        state: toManual ? "NEEDS_MANUAL_REVIEW" : "OPEN",
        recoveryEligible: !toManual,
        lastError: { classification, message: String(err?.message || err).slice(0, 500), at: now.toISOString() },
        nextRetryAt: new Date(now.getTime() + backoffMs(op.attempts)).toISOString(),
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now.toISOString(),
      },
    }
  );
  return toManual ? "NEEDS_MANUAL_REVIEW" : "OPEN";
}

export async function listOperations(
  filter: { state?: FinancialOperationState; type?: FinancialOperationType } = {},
  db?: Db,
  limit = 100
): Promise<FinancialOperationDoc[]> {
  const col = await opsCol(db);
  return col.find(filter as any).sort({ createdAt: -1 }).limit(limit).toArray();
}

/** Controlled manual intervention: re-queue a NEEDS_MANUAL_REVIEW operation. */
export async function requeueOperationManually(operationId: string, actorId: string, note: string, db?: Db): Promise<void> {
  if (!note || note.trim().length < 10) {
    throw new FinancialValidationError("A manual intervention note of at least 10 characters is required.", 400);
  }
  const col = await opsCol(db);
  const res = await col.updateOne(
    { operationId, state: "NEEDS_MANUAL_REVIEW" },
    {
      $set: {
        state: "OPEN",
        recoveryEligible: true,
        attempts: 0,
        nextRetryAt: new Date().toISOString(),
        leaseOwner: null,
        leaseExpiresAt: null,
        manualResolution: { by: actorId, note: note.trim(), at: new Date().toISOString() },
        updatedAt: new Date().toISOString(),
      },
    }
  );
  if (res.matchedCount === 0) throw new FinancialValidationError("Operation is not awaiting manual review.", 409);
}

export function newWorkerId(prefix = "worker"): string {
  return `${prefix}-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
}
