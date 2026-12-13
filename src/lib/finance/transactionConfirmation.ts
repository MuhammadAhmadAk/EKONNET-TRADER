import type { Db } from "mongodb";
import crypto from "crypto";
import { amountToMinor, requireAuthoritativeLedgerDb, FinancialValidationError } from "./walletService";

/**
 * Transaction-bound email confirmation (client requirement §29).
 *
 * A confirmation is bound to: user, operation type, exact amount, currency and
 * destination. Changing any of them invalidates the challenge. Tokens are single-use,
 * short-lived, stored only as SHA-256 hashes, and lock after repeated wrong guesses.
 *
 * EMAIL DELIVERY: this repository has no SMTP/mail provider integration. Messages are
 * written to `email_outbox`. In production, a delivery worker/provider is a required
 * (currently missing) dependency; until then confirmation fails closed in production
 * unless explicitly disabled by an authorised operator for a controlled window.
 */

export type ConfirmationOperation = "WITHDRAWAL" | "TRADE" | "DEPOSIT" | "INVESTMENT";

export interface ConfirmationDoc {
  challengeId: string;
  userId: string;
  operationType: ConfirmationOperation;
  bindingHash: string;
  tokenHash: string;
  email: string;
  status: "PENDING" | "CONSUMED" | "VOID" | "LOCKED";
  attempts: number;
  createdAt: string;
  expiresAt: string;
  consumedAt?: string;
  deliveryStatus: "QUEUED" | "FAILED" | "NOT_CONFIGURED";
}

export type DeliveryMode = "outbox_only" | "not_configured" | "fail";
let deliveryModeOverride: DeliveryMode | null = null;
export function setEmailDeliveryModeForTesting(mode: DeliveryMode | null) {
  if (process.env.NODE_ENV === "production") throw new Error("Not available in production.");
  deliveryModeOverride = mode;
}

function deliveryMode(): DeliveryMode {
  if (deliveryModeOverride) return deliveryModeOverride;
  if (process.env.EMAIL_DELIVERY_MODE === "outbox_only") {
    // Outbox-only delivery exposes tokens only to the database, so it is restricted to
    // non-production runs or production BUILDS pointed at a loopback (isolated) database.
    const uri = process.env.MONGODB_URI || "";
    const loopback = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(uri);
    if (process.env.NODE_ENV !== "production" || loopback) return "outbox_only";
  }
  // No SMTP provider exists in this codebase: delivery is not configured.
  return "not_configured";
}

export function confirmationRequired(): boolean {
  if (process.env.FINANCIAL_CONFIRMATION_MODE === "disabled" && process.env.NODE_ENV !== "production") return false;
  return true;
}

export function bindingHashFor(p: {
  userId: string;
  operationType: ConfirmationOperation;
  amount: number | string;
  currency: string;
  destination?: string;
  extra?: string;
}): string {
  const minor = amountToMinor(Number(p.amount), p.currency).toString();
  return crypto
    .createHash("sha256")
    .update([p.userId, p.operationType, minor, p.currency.toUpperCase(), p.destination || "", p.extra || ""].join("|"))
    .digest("hex");
}

async function col(db?: Db) {
  const ledger = await requireAuthoritativeLedgerDb(db);
  return ledger.collection<ConfirmationDoc>("financial_confirmations");
}

async function queueEmail(
  db: Db,
  msg: { to: string; subject: string; body: string; challengeId: string }
): Promise<"QUEUED" | "FAILED" | "NOT_CONFIGURED"> {
  const mode = deliveryMode();
  if (mode === "fail") return "FAILED";
  if (mode === "not_configured") return "NOT_CONFIGURED";
  await db.collection("email_outbox").insertOne({ ...msg, status: "QUEUED", createdAt: new Date().toISOString() });
  return "QUEUED";
}

export async function createFinancialConfirmation(
  p: {
    userId: string;
    email: string;
    operationType: ConfirmationOperation;
    amount: number | string;
    currency: string;
    destination?: string;
    extra?: string;
    ttlMs?: number;
  },
  db?: Db
): Promise<{ challengeId: string; expiresAt: string }> {
  const ledger = await requireAuthoritativeLedgerDb(db);
  const c = await col(ledger);
  const token = crypto.randomBytes(24).toString("hex");
  const challengeId = `CNF-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + (p.ttlMs ?? 15 * 60_000)).toISOString();
  const doc: ConfirmationDoc = {
    challengeId,
    userId: p.userId,
    operationType: p.operationType,
    bindingHash: bindingHashFor(p),
    tokenHash: crypto.createHash("sha256").update(token).digest("hex"),
    email: p.email,
    status: "PENDING",
    attempts: 0,
    createdAt: now.toISOString(),
    expiresAt,
    deliveryStatus: "QUEUED",
  };
  await c.insertOne(doc);
  const delivery = await queueEmail(ledger, {
    to: p.email,
    subject: `Confirm your ${p.operationType.toLowerCase()} request`,
    body: `Confirmation code for challenge ${challengeId}: ${token}. It expires at ${expiresAt}. If you did not request this, do not use it.`,
    challengeId,
  });
  if (delivery !== "QUEUED") {
    await c.updateOne({ challengeId }, { $set: { status: "VOID", deliveryStatus: delivery } });
    throw new FinancialValidationError(
      "The confirmation email could not be delivered, so the operation was not started.",
      503,
      "CONFIRMATION_DELIVERY_FAILED"
    );
  }
  return { challengeId, expiresAt };
}

export async function consumeFinancialConfirmation(
  p: {
    userId: string;
    challengeId: string;
    token: string;
    operationType: ConfirmationOperation;
    amount: number | string;
    currency: string;
    destination?: string;
    extra?: string;
  },
  db?: Db
): Promise<void> {
  const c = await col(db);
  const now = new Date().toISOString();
  const tokenHash = crypto.createHash("sha256").update(String(p.token || "")).digest("hex");
  const bindingHash = bindingHashFor(p);

  const consumed = await c.findOneAndUpdate(
    {
      challengeId: String(p.challengeId),
      userId: p.userId,
      operationType: p.operationType,
      status: "PENDING",
      expiresAt: { $gt: now },
      bindingHash,
      tokenHash,
    },
    { $set: { status: "CONSUMED", consumedAt: now } },
    { returnDocument: "after" }
  );
  if (consumed) return;

  // Diagnose (without revealing more than necessary) and count wrong guesses.
  const doc = await c.findOne({ challengeId: String(p.challengeId) });
  if (!doc || doc.userId !== p.userId) throw new FinancialValidationError("Invalid confirmation.", 403, "CONFIRMATION_INVALID");
  if (doc.status === "CONSUMED") throw new FinancialValidationError("This confirmation was already used.", 409, "CONFIRMATION_REPLAY");
  if (doc.status !== "PENDING") throw new FinancialValidationError("This confirmation is no longer valid.", 403, "CONFIRMATION_INVALID");
  if (doc.expiresAt <= now) throw new FinancialValidationError("This confirmation has expired.", 410, "CONFIRMATION_EXPIRED");
  if (doc.bindingHash !== bindingHash) {
    throw new FinancialValidationError("The confirmed transaction details have changed. A new confirmation is required.", 409, "CONFIRMATION_BINDING_MISMATCH");
  }
  const upd = await c.findOneAndUpdate({ challengeId: doc.challengeId }, { $inc: { attempts: 1 } }, { returnDocument: "after" });
  if (upd && upd.attempts >= 5) await c.updateOne({ challengeId: doc.challengeId }, { $set: { status: "LOCKED" } });
  throw new FinancialValidationError("Invalid confirmation code.", 403, "CONFIRMATION_INVALID");
}
