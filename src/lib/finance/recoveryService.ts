import type { Db } from "mongodb";
import {
  claimNextDueOperation,
  completeOperation,
  recordOperationFailure,
  newWorkerId,
  type FinancialOperationDoc,
  type FinancialOperationType,
} from "./financialOperations";
import { requireAuthoritativeLedgerDb, maybeTriggerFailureHook } from "./walletService";
import {
  recoverWithdrawalReservation,
  recoverWithdrawalRelease,
  recoverWithdrawalSettlement,
  recoverWithdrawalPayout,
} from "./withdrawalService";
import { recoverRefund, recoverExternalRefund } from "./refundService";
import { recoverDirectTrade, recoverBilateralTrade } from "./tradeSettlementService";
import { recoverDepositApproval } from "../services/ledgerService";
import { recoverTransfer, recoverOfferCreation, recoverP2pRelease } from "./p2pTransferService";

/**
 * Financial recovery worker.
 *
 * Separate, controlled execution path (never run by reconciliation). It claims due
 * operations with an atomic lease, resumes them through the same idempotent service code
 * the original request used, and records bounded retries / permanent failures.
 */

const HANDLERS: Record<FinancialOperationType, (op: FinancialOperationDoc, db: Db) => Promise<void>> = {
  WITHDRAWAL_RESERVE: (op, db) => recoverWithdrawalReservation(op.referenceId, db),
  WITHDRAWAL_RELEASE: (op, db) => recoverWithdrawalRelease(op.referenceId, db),
  WITHDRAWAL_SETTLE: (op, db) => recoverWithdrawalSettlement(op.referenceId, db),
  WITHDRAWAL_PAYOUT: (op, db) => recoverWithdrawalPayout(op.referenceId, db),
  REFUND: (op, db) => recoverRefund(op.referenceId, db),
  REFUND_EXTERNAL: (op, db) => recoverExternalRefund(op.referenceId, db),
  TRADE_DIRECT: (op, db) => recoverDirectTrade(op.referenceId, db),
  TRADE_BILATERAL: (op, db) => recoverBilateralTrade(op.referenceId, db),
  DEPOSIT_APPROVE: (op, db) => recoverDepositApproval(op.referenceId, db),
  TRANSFER: (op, db) => recoverTransfer(op.referenceId, db),
  P2P_OFFER_CREATE: (op, db) => recoverOfferCreation(op.referenceId, db),
  P2P_RELEASE: (op, db) => recoverP2pRelease(op.referenceId, db),
};

export interface RecoveryRunSummary {
  workerId: string;
  claimed: number;
  completed: number;
  retryScheduled: number;
  manualReview: number;
  details: Array<{ operationId: string; type: string; outcome: "COMPLETED" | "RETRY" | "MANUAL_REVIEW"; error?: string }>;
}

export async function runFinancialRecovery(
  options: { workerId?: string; limit?: number; now?: Date; leaseMs?: number; ignoreRetryTime?: boolean; types?: FinancialOperationType[]; ledgerDb?: Db } = {}
): Promise<RecoveryRunSummary> {
  const db = await requireAuthoritativeLedgerDb(options.ledgerDb);
  const workerId = options.workerId || newWorkerId("recovery");
  const summary: RecoveryRunSummary = { workerId, claimed: 0, completed: 0, retryScheduled: 0, manualReview: 0, details: [] };
  const limit = options.limit ?? 25;

  for (let i = 0; i < limit; i++) {
    const op = await claimNextDueOperation(
      workerId,
      { leaseMs: options.leaseMs, now: options.now, ignoreRetryTime: options.ignoreRetryTime, types: options.types },
      db
    );
    if (!op) break;
    summary.claimed++;
    try {
      maybeTriggerFailureHook("failDuringRecoveryExecution");
      const handler = HANDLERS[op.type];
      if (!handler) throw new Error(`No recovery handler for ${op.type}`);
      await handler(op, db);
      await completeOperation(op.operationId, { recoveredBy: workerId }, db);
      summary.completed++;
      summary.details.push({ operationId: op.operationId, type: op.type, outcome: "COMPLETED" });
    } catch (err: any) {
      const state = await recordOperationFailure(op, err, db);
      if (state === "NEEDS_MANUAL_REVIEW") {
        summary.manualReview++;
        summary.details.push({ operationId: op.operationId, type: op.type, outcome: "MANUAL_REVIEW", error: String(err?.message || err) });
      } else {
        summary.retryScheduled++;
        summary.details.push({ operationId: op.operationId, type: op.type, outcome: "RETRY", error: String(err?.message || err) });
      }
    }
  }
  return summary;
}
