import crypto from "crypto";
import { getLedgerDb } from "../database";

/**
 * Provider-independent payout / refund adapter layer.
 *
 * HONESTY RULES
 *  - Real providers (bank, PayPal, Skrill, Neteller, crypto) have NO credentials in this repository.
 *    Their adapters throw PROVIDER_NOT_CONFIGURED. They are NOT VERIFIED and never fabricate success.
 *  - The Sandbox adapter exists for isolated tests only and is refused in production.
 */

export type ProviderTxStatus = "ACCEPTED" | "PROCESSING" | "CONFIRMED" | "FAILED";

export class ProviderTimeoutError extends Error {
  code = "PROVIDER_TIMEOUT";
  constructor(msg = "Provider request timed out; outcome unknown.") {
    super(msg);
    this.name = "ProviderTimeoutError";
  }
}
export class ProviderNotConfiguredError extends Error {
  code = "PROVIDER_NOT_CONFIGURED";
  constructor(provider: string) {
    super(`Payment provider "${provider}" is not configured; no real integration is verified.`);
    this.name = "ProviderNotConfiguredError";
  }
}
export class ProviderRejectedError extends Error {
  code = "PROVIDER_REJECTED";
  constructor(msg = "Provider rejected the request.") {
    super(msg);
    this.name = "ProviderRejectedError";
  }
}

export interface PayoutRequest {
  idempotencyKey: string;
  reference: string;
  amountMinor: number;
  currency: string;
  method: string;
  destination: string;
}
export interface ProviderTxResult {
  providerReference: string;
  status: ProviderTxStatus;
  evidence?: Record<string, unknown>;
}

export interface PayoutAdapter {
  name: string;
  /** true only when the adapter has been proven against the real provider. */
  verifiedAgainstRealProvider: boolean;
  submitPayout(req: PayoutRequest): Promise<ProviderTxResult>;
  lookupByIdempotencyKey(key: string): Promise<ProviderTxResult | null>;
  getStatus(providerReference: string): Promise<ProviderTxResult | null>;
}

export interface RefundRequest {
  idempotencyKey: string;
  refundId: string;
  originalProviderTransactionId: string;
  amountMinor: number;
  currency: string;
  paymentMethod: string;
}
export interface RefundAdapter {
  name: string;
  verifiedAgainstRealProvider: boolean;
  submitRefund(req: RefundRequest): Promise<ProviderTxResult>;
  lookupByIdempotencyKey(key: string): Promise<ProviderTxResult | null>;
  getStatus(providerReference: string): Promise<ProviderTxResult | null>;
}

class NotConfiguredAdapter implements PayoutAdapter, RefundAdapter {
  verifiedAgainstRealProvider = false;
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  async submitPayout(): Promise<ProviderTxResult> {
    throw new ProviderNotConfiguredError(this.name);
  }
  async submitRefund(): Promise<ProviderTxResult> {
    throw new ProviderNotConfiguredError(this.name);
  }
  async lookupByIdempotencyKey(): Promise<ProviderTxResult | null> {
    throw new ProviderNotConfiguredError(this.name);
  }
  async getStatus(): Promise<ProviderTxResult | null> {
    throw new ProviderNotConfiguredError(this.name);
  }
}

export type SandboxBehavior = "ACCEPT" | "TIMEOUT_AFTER_ACCEPT" | "TIMEOUT_BEFORE_ACCEPT" | "REJECT";
let sandboxBehavior: SandboxBehavior = "ACCEPT";
export function setSandboxProviderBehaviorForTesting(b: SandboxBehavior) {
  if (process.env.NODE_ENV === "production") throw new Error("Sandbox provider is disabled in production.");
  sandboxBehavior = b;
}

/** DB-backed so state survives a simulated process restart. Isolated testing only. */
class SandboxAdapter implements PayoutAdapter, RefundAdapter {
  name = "SANDBOX";
  verifiedAgainstRealProvider = false;
  private async col() {
    const db = await getLedgerDb();
    if (!db) throw new ProviderTimeoutError("sandbox store unavailable");
    return db.collection<any>("sandbox_provider_transactions");
  }
  private async accept(kind: "PAYOUT" | "REFUND", idempotencyKey: string, body: Record<string, unknown>): Promise<ProviderTxResult> {
    const col = await this.col();
    if (sandboxBehavior === "REJECT") throw new ProviderRejectedError("sandbox rejected");
    if (sandboxBehavior === "TIMEOUT_BEFORE_ACCEPT") {
      sandboxBehavior = "ACCEPT";
      throw new ProviderTimeoutError();
    }
    const existing = await col.findOne({ idempotencyKey });
    if (existing) return { providerReference: existing.providerReference, status: existing.status };
    const providerReference = `SBX-${kind}-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
    await col.insertOne({ idempotencyKey, providerReference, kind, status: "ACCEPTED", body, createdAt: new Date().toISOString() });
    if (sandboxBehavior === "TIMEOUT_AFTER_ACCEPT") {
      sandboxBehavior = "ACCEPT";
      throw new ProviderTimeoutError();
    }
    return { providerReference, status: "ACCEPTED" };
  }
  async submitPayout(req: PayoutRequest) {
    return this.accept("PAYOUT", req.idempotencyKey, { amountMinor: req.amountMinor, currency: req.currency });
  }
  async submitRefund(req: RefundRequest) {
    return this.accept("REFUND", req.idempotencyKey, { amountMinor: req.amountMinor, currency: req.currency, original: req.originalProviderTransactionId });
  }
  async lookupByIdempotencyKey(key: string) {
    const r = await (await this.col()).findOne({ idempotencyKey: key });
    return r ? { providerReference: r.providerReference, status: r.status } : null;
  }
  async getStatus(providerReference: string) {
    const r = await (await this.col()).findOne({ providerReference });
    return r ? { providerReference, status: r.status } : null;
  }
  /** Test helper: simulates the provider settling a transaction. */
  async settleForTesting(providerReference: string, status: ProviderTxStatus) {
    await (await this.col()).updateOne({ providerReference }, { $set: { status } });
  }
}

const sandbox = new SandboxAdapter();
export function getSandboxAdapterForTesting() {
  if (process.env.NODE_ENV === "production") throw new Error("Sandbox provider is disabled in production.");
  return sandbox;
}

export function normalizeMethod(method: string): string {
  return String(method || "").trim().toUpperCase().replace(/\s+/g, "_");
}

export function getPayoutAdapter(method: string): PayoutAdapter {
  const m = normalizeMethod(method);
  if (m === "SANDBOX" && process.env.NODE_ENV !== "production") return sandbox;
  return new NotConfiguredAdapter(m || "UNKNOWN");
}
export function getRefundAdapter(method: string): RefundAdapter {
  const m = normalizeMethod(method);
  if (m === "SANDBOX" && process.env.NODE_ENV !== "production") return sandbox;
  return new NotConfiguredAdapter(m || "UNKNOWN");
}

// ---------------------------------------------------------------------------
// Destination vault: the payout destination is needed by a real adapter, but the
// withdrawal record must not store it in cleartext.
// ---------------------------------------------------------------------------

function destinationKey(): Buffer | null {
  const hex = process.env.PAYOUT_DESTINATION_KEY;
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return Buffer.from(hex, "hex");
}

export function sealDestination(destination: string): string | null {
  const key = destinationKey();
  if (!key) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(destination, "utf8"), c.final()]);
  return [iv.toString("hex"), c.getAuthTag().toString("hex"), enc.toString("hex")].join(".");
}

export function openDestination(sealed?: string | null): string | null {
  const key = destinationKey();
  if (!key || !sealed) return null;
  try {
    const [iv, tag, enc] = sealed.split(".");
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "hex"));
    d.setAuthTag(Buffer.from(tag, "hex"));
    return Buffer.concat([d.update(Buffer.from(enc, "hex")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Webhook authentication
// ---------------------------------------------------------------------------

export function signWebhookPayload(secret: string, timestamp: string, rawBody: string): string {
  return crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

export function verifyWebhookSignature(
  secret: string | undefined,
  timestamp: string | null,
  signature: string | null,
  rawBody: string,
  toleranceMs = 5 * 60_000
): boolean {
  if (!secret || secret.length < 32 || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > toleranceMs) return false;
  const expected = signWebhookPayload(secret, timestamp, rawBody);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
