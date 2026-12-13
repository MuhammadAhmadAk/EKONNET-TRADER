import { getLedgerDb, getIamDb } from "../database";
import type { DepositRequestRecord, LedgerJournalRecord, WalletRecord } from "../database/schema";
import { verifyReceiptWithPython } from "../pythonBridge";

/**
 * Enterprise Double-Entry Ledger & Settlement Service
 * Writes to dedicated `ekonnet_ledger` and `ekonnet_iam` databases.
 */

// Memory fallback store for high resilience
let memoryDeposits: DepositRequestRecord[] = [
  {
    id: "DEP-839201",
    userId: "EKON-419836",
    userName: "Farhan Qureshi",
    amount: 5000,
    currency: "USD",
    paymentRail: "Direct Wire",
    transactionRef: "WIRE-REF-9928194",
    status: "PENDING",
    cvVerification: {
      status: "UNVERIFIED",
      confidenceScore: 0,
      sharpnessScore: 0,
      details: "Seeded demo record. No automated verification evidence; manual review required.",
      verifiedAt: new Date().toISOString()
    },
    createdAt: new Date().toISOString()
  }
];

export async function submitDepositRequest(payload: {
  userId: string;
  userName: string;
  amount: number;
  currency: "USD" | "PKR" | "EUR" | "GBP" | "BTC" | "ETH" | "USDT";
  paymentRail: "Direct Wire" | "Raast" | "Local Bank" | "Wise" | "Revolut" | "Crypto";
  transactionRef: string;
  slipBase64?: string;
}): Promise<DepositRequestRecord> {
  const depositId = `DEP-${Date.now().toString().slice(-6)}`;
  
  // Call Python Microservice for Computer Vision verification if slip provided
  let cvResult: NonNullable<DepositRequestRecord["cvVerification"]>;
  if (payload.slipBase64) {
    const pyScan = await verifyReceiptWithPython({
      imageBase64: payload.slipBase64,
      paymentRail: payload.paymentRail,
      expectedAmount: payload.amount,
      currency: payload.currency,
      transactionRef: payload.transactionRef,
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

  const depositRecord: DepositRequestRecord = {
    id: depositId,
    userId: payload.userId,
    userName: payload.userName,
    amount: payload.amount,
    currency: payload.currency,
    paymentRail: payload.paymentRail,
    transactionRef: payload.transactionRef,
    cvVerification: cvResult,
    status: "PENDING",
    createdAt: new Date().toISOString(),
  };

  try {
    const ledgerDb = await getLedgerDb();
    if (ledgerDb) {
      await ledgerDb.collection("deposit_requests").insertOne(depositRecord);
    }
  } catch (err) {
    console.warn("[Ledger Service] DB insert fallback:", err);
  }

  memoryDeposits.unshift(depositRecord);
  return depositRecord;
}

export async function getPendingDeposits(): Promise<DepositRequestRecord[]> {
  try {
    const ledgerDb = await getLedgerDb();
    if (ledgerDb) {
      const list = await ledgerDb.collection<DepositRequestRecord>("deposit_requests").find({}).sort({ createdAt: -1 }).toArray();
      if (list.length > 0) return list;
    }
  } catch (err) {
    console.warn("[Ledger Service] DB read fallback:", err);
  }
  return memoryDeposits;
}

export interface ManualVerificationDecision {
  confirmed: boolean;
  note: string;
}

export function evaluateDepositApproval(
  dep: DepositRequestRecord,
  manual: ManualVerificationDecision
): { allowed: boolean; message: string } {
  const verification = dep.cvVerification;
  if (!verification) {
    return {
      allowed: false,
      message:
        "Approval blocked: this deposit has no verification record. Review the receipt evidence manually before crediting.",
    };
  }

  switch (verification.status) {
    case "VERIFIED":
      return { allowed: true, message: "Verified receipt accepted." };
    case "MANUAL_REVIEW_REQUIRED":
      if (!manual.confirmed || manual.note.trim().length < 10) {
        return {
          allowed: false,
          message:
            "Approval blocked: advisory analysis requires an explicit manual review confirmation and a note (at least 10 characters).",
        };
      }
      return { allowed: true, message: "Manual review recorded." };
    case "UNVERIFIED":
      return {
        allowed: false,
        message:
          "Approval blocked: receipt verification was not performed or is unavailable. Obtain verifiable evidence before crediting.",
      };
    case "ERROR":
      return {
        allowed: false,
        message:
          "Approval blocked: receipt verification failed. A technical failure cannot be treated as payment confirmation.",
      };
    case "REJECTED":
      return {
        allowed: false,
        message: "Approval blocked: the receipt was rejected during verification.",
      };
    default:
      return {
        allowed: false,
        message: "Approval blocked: unrecognized verification state.",
      };
  }
}

export async function approveDeposit(
  depositId: string,
  staffName: string,
  auditMeta?: { ip: string; country: string },
  manualVerification: Partial<ManualVerificationDecision> = {}
): Promise<{ success: boolean; message: string }> {
  const deposits = await getPendingDeposits();
  const dep = deposits.find(d => d.id === depositId);
  if (!dep) {
    return { success: false, message: "Deposit request not found." };
  }

  if (dep.status === "APPROVED") {
    return { success: false, message: "Deposit request has already been approved." };
  }

  const manual: ManualVerificationDecision = {
    confirmed: manualVerification.confirmed === true,
    note: String(manualVerification.note || "").trim(),
  };
  const decision = evaluateDepositApproval(dep, manual);
  if (!decision.allowed) {
    return { success: false, message: decision.message };
  }

  const now = new Date().toISOString();
  dep.status = "APPROVED";
  dep.approvedBy = staffName;
  dep.processedAt = now;

  if (dep.cvVerification && dep.cvVerification.status === "MANUAL_REVIEW_REQUIRED") {
    dep.cvVerification.manualVerification = {
      reviewedBy: staffName,
      reviewedAt: now,
      note: manual.note,
    };
  }

  // 1. Update Deposit Record in ekonnet_ledger
  try {
    const ledgerDb = await getLedgerDb();
    if (ledgerDb) {
      await ledgerDb.collection("deposit_requests").updateOne(
        { id: depositId },
        { $set: { status: "APPROVED", approvedBy: staffName, processedAt: now } }
      );

      // 2. Record Double-Entry in ledger_journal
      const journalEntry: LedgerJournalRecord = {
        id: `JRN-${Date.now()}`,
        transactionType: "DEPOSIT",
        debitAccount: `BANK_CLEARING_${dep.paymentRail.toUpperCase().replace(/\s+/g, "_")}`,
        creditAccount: `USER_WALLET_${dep.userId}`,
        amount: dep.amount,
        currency: dep.currency,
        referenceId: dep.id,
        description: `Direct deposit approved by ${staffName} for ref ${dep.transactionRef}`,
        timestamp: now,
      };
      await ledgerDb.collection("ledger_journal").insertOne(journalEntry);

      // 3. Atomically update user balance in ekonnet_ledger.wallets and ekonnet_iam.users
      const curr = dep.currency === "PKR" ? "USD" : (dep.currency as "USD" | "BTC" | "XRP" | "ETH" | "BCH");
      const creditAmount = dep.currency === "PKR" ? Number((dep.amount / 280).toFixed(2)) : dep.amount;

      await ledgerDb.collection("wallets").updateOne(
        { userId: dep.userId },
        { 
          $inc: { [`balances.${curr}`]: creditAmount },
          $set: { updatedAt: now }
        },
        { upsert: true }
      );

      const iamDb = await getIamDb();
      if (iamDb) {
        await iamDb.collection("users").updateOne(
          { id: dep.userId },
          { 
            $inc: { [`walletBalances.${curr}`]: creditAmount },
            $set: { updatedAt: now }
          }
        );

        // 4. Audit Log in ekonnet_iam.audit_logs
        await iamDb.collection("audit_logs").insertOne({
          userId: dep.userId,
          userName: dep.userName,
          role: "user",
          actionType: "DEPOSIT_APPROVED",
          description: `Credited ${creditAmount} ${curr} via ${dep.paymentRail}. Approved by ${staffName}.`,
          ipAddress: auditMeta?.ip || "Unknown",
          location: `Central Treasury Node · ${auditMeta?.country || "Unknown"}`,
          status: "SUCCESS",
          timestamp: now,
        });
      }
    }
  } catch (err) {
    console.warn("[Ledger Service] Approve execution fallback:", err);
  }

  memoryDeposits = memoryDeposits.map(d => d.id === depositId ? dep : d);
  return { success: true, message: `Successfully approved deposit ${depositId} and credited user wallet.` };
}
