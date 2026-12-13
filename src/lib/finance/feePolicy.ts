import type { Db } from "mongodb";
import { getLedgerDb } from "../database";
import {
  applyRateMicros,
  assertWithinLimits,
  getCurrencyConfig,
  MoneyError,
  type RoundingPolicy,
} from "./money";

/**
 * Centralised, versioned fee policy.
 *
 * No commercial fee rate is hardcoded in financial execution code. A transaction
 * that requires a fee is REJECTED when no effective policy exists. Every executed
 * transaction records the policy id/version/rate that was applied so historical
 * fees stay reproducible after policy changes.
 */

export const FEE_TRANSACTION_TYPES = [
  "DEPOSIT",
  "WITHDRAWAL",
  "TRANSFER",
  "CONVERSION",
  "TRADE",
  "P2P_SETTLEMENT",
] as const;
export type FeeTransactionType = (typeof FEE_TRANSACTION_TYPES)[number];

export interface FeePolicyDoc {
  policyId: string;
  transactionType: FeeTransactionType;
  /** Currency code the policy applies to, or "*" for any currency. */
  asset: string;
  /** Parts per million. 1500 = 0.15%. */
  rateMicros: number;
  minFeeMinor?: number;
  maxFeeMinor?: number;
  rounding: RoundingPolicy;
  version: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status: "ACTIVE" | "SUPERSEDED";
  createdBy: string;
  approvedBy?: string;
  reason: string;
  createdAt: string;
}

export interface AppliedFee {
  feeMinor: bigint;
  policyId: string;
  policyVersion: number;
  rateMicros: number;
  rounding: RoundingPolicy;
}

export class FeeConfigurationMissingError extends Error {
  code = "FEE_CONFIGURATION_MISSING";
  statusCode = 503;
  constructor(type: string, asset: string) {
    super(`No effective fee policy is configured for ${type}/${asset}. The operation was rejected; a Management user must configure a fee policy.`);
    this.name = "FeeConfigurationMissingError";
  }
}

async function feeCol(db?: Db | null) {
  const ledger = db ?? (await getLedgerDb());
  if (!ledger) throw new MoneyError("FEE_STORE_UNAVAILABLE", "Fee policy store is unavailable.");
  const col = ledger.collection<FeePolicyDoc>("fee_policies");
  try {
    await col.createIndex({ policyId: 1 }, { unique: true });
    await col.createIndex({ transactionType: 1, asset: 1, effectiveFrom: -1, version: -1 });
  } catch {
    // indexes may already exist
  }
  return col;
}

export async function resolveFeePolicy(
  type: FeeTransactionType,
  asset: string,
  at: Date = new Date(),
  db?: Db | null
): Promise<FeePolicyDoc> {
  const col = await feeCol(db);
  const iso = at.toISOString();
  const candidates = await col
    .find({
      transactionType: type,
      status: "ACTIVE",
      asset: { $in: [asset.toUpperCase(), "*"] },
      effectiveFrom: { $lte: iso },
    })
    .toArray();
  const live = candidates.filter((p) => !p.effectiveTo || p.effectiveTo > iso);
  if (live.length === 0) throw new FeeConfigurationMissingError(type, asset);
  live.sort((a, b) => {
    const spec = (a.asset === "*" ? 0 : 1) - (b.asset === "*" ? 0 : 1);
    if (spec !== 0) return -spec; // asset-specific first
    if (a.effectiveFrom !== b.effectiveFrom) return a.effectiveFrom < b.effectiveFrom ? 1 : -1;
    return b.version - a.version;
  });
  return live[0];
}

export function computeFeeFromPolicy(amountMinor: bigint, currency: string, policy: FeePolicyDoc): AppliedFee {
  let fee = applyRateMicros(amountMinor, policy.rateMicros, policy.rounding);
  if (policy.minFeeMinor !== undefined && fee < BigInt(policy.minFeeMinor)) fee = BigInt(policy.minFeeMinor);
  if (policy.maxFeeMinor !== undefined && fee > BigInt(policy.maxFeeMinor)) fee = BigInt(policy.maxFeeMinor);
  if (fee < 0n) fee = 0n;
  if (fee > 0n) assertWithinLimits(fee, currency);
  return {
    feeMinor: fee,
    policyId: policy.policyId,
    policyVersion: policy.version,
    rateMicros: policy.rateMicros,
    rounding: policy.rounding,
  };
}

export async function quoteFee(
  type: FeeTransactionType,
  currency: string,
  amountMinor: bigint,
  db?: Db | null,
  at: Date = new Date()
): Promise<AppliedFee> {
  getCurrencyConfig(currency);
  const policy = await resolveFeePolicy(type, currency, at, db);
  return computeFeeFromPolicy(amountMinor, currency, policy);
}

export function feeSnapshot(fee: AppliedFee) {
  return {
    feePolicyId: fee.policyId,
    feePolicyVersion: fee.policyVersion,
    feeRateMicros: fee.rateMicros,
    feeRounding: fee.rounding,
  };
}

export async function createFeePolicy(
  input: {
    transactionType: FeeTransactionType;
    asset?: string;
    rateMicros: number;
    minFeeMinor?: number;
    maxFeeMinor?: number;
    rounding?: RoundingPolicy;
    effectiveFrom?: string;
    reason: string;
    createdBy: string;
    approvedBy?: string;
  },
  db?: Db | null
): Promise<FeePolicyDoc> {
  if (!FEE_TRANSACTION_TYPES.includes(input.transactionType)) {
    throw new MoneyError("INVALID_FEE_POLICY", "Unknown fee transaction type.");
  }
  if (!Number.isInteger(input.rateMicros) || input.rateMicros < 0 || input.rateMicros > 100_000) {
    throw new MoneyError("INVALID_FEE_POLICY", "rateMicros must be an integer between 0 and 100000 (10%).");
  }
  const asset = (input.asset || "*").toUpperCase();
  if (asset !== "*") getCurrencyConfig(asset);
  if (!input.reason || input.reason.trim().length < 5) {
    throw new MoneyError("INVALID_FEE_POLICY", "A change reason of at least 5 characters is required.");
  }
  const col = await feeCol(db);
  const now = new Date().toISOString();
  const effectiveFrom = input.effectiveFrom || now;
  const last = await col
    .find({ transactionType: input.transactionType, asset })
    .sort({ version: -1 })
    .limit(1)
    .toArray();
  const version = (last[0]?.version ?? 0) + 1;
  // Close the previous open policy at the new policy's effective time (history is preserved).
  await col.updateMany(
    { transactionType: input.transactionType, asset, status: "ACTIVE", $or: [{ effectiveTo: null }, { effectiveTo: { $exists: false } }] },
    { $set: { effectiveTo: effectiveFrom, status: "SUPERSEDED" } }
  );
  const doc: FeePolicyDoc = {
    policyId: `FEE-${input.transactionType}-${asset}-v${version}`,
    transactionType: input.transactionType,
    asset,
    rateMicros: input.rateMicros,
    ...(input.minFeeMinor !== undefined ? { minFeeMinor: input.minFeeMinor } : {}),
    ...(input.maxFeeMinor !== undefined ? { maxFeeMinor: input.maxFeeMinor } : {}),
    rounding: input.rounding || "HALF_UP",
    version,
    effectiveFrom,
    effectiveTo: null,
    status: "ACTIVE",
    createdBy: input.createdBy,
    ...(input.approvedBy ? { approvedBy: input.approvedBy } : {}),
    reason: input.reason.trim(),
    createdAt: now,
  };
  await col.insertOne(doc);
  return doc;
}

export async function listFeePolicies(db?: Db | null): Promise<FeePolicyDoc[]> {
  const col = await feeCol(db);
  return col.find({}).sort({ transactionType: 1, asset: 1, version: -1 }).toArray();
}

/**
 * ISOLATED TEST/DEV ONLY. Seeds explicit policies so tests can exercise fee logic.
 * These values are test fixtures, NOT approved commercial rates, and this function
 * refuses to run in production.
 */
export async function seedTestFeePoliciesForIsolatedEnvironment(
  rates: Partial<Record<FeeTransactionType, number>>,
  db?: Db | null
): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Test fee policy seeding is disabled in production.");
  }
  for (const [type, rateMicros] of Object.entries(rates)) {
    await createFeePolicy(
      {
        transactionType: type as FeeTransactionType,
        rateMicros: rateMicros as number,
        reason: "ISOLATED TEST FIXTURE - not an approved commercial rate",
        createdBy: "TEST_FIXTURE",
      },
      db
    );
  }
}
