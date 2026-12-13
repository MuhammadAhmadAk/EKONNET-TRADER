/**
 * Ekonnet Python Microservice Engine Bridge
 * Connects the Next.js backend with the FastAPI engine.
 *
 * Verification is advisory only. Heuristic image-quality analysis can never
 * authenticate a payment; every successful analysis requires manual review.
 */

const DEFAULT_PYTHON_ENGINE_URL = "http://127.0.0.1:8000";
const MIN_SERVICE_SECRET_LENGTH = 32;

export type ReceiptVerificationStatus =
  | "VERIFIED"
  | "REJECTED"
  | "UNVERIFIED"
  | "ERROR"
  | "MANUAL_REVIEW_REQUIRED";

export interface ReceiptVerifyResult {
  status: ReceiptVerificationStatus;
  advisory: true;
  source: "python_engine" | "unavailable" | "invalid_response" | "unconfigured";
  reason?: string;
  payment_rail: string;
  currency: string;
  expected_amount?: number;
  transaction_ref?: string;
  resolution?: string | null;
  clarity_score?: number | null;
  brightness_score?: number | null;
  text_density_score?: number | null;
  tampering_risk?: string | null;
  confidence_score?: number | null;
  recommendation: "MANUAL_REVIEW_REQUIRED";
  processed_at: string;
}

export interface ReceiptVerifyOptions {
  fetchImpl?: typeof fetch;
  serviceUrl?: string;
  serviceSecret?: string;
  timeoutMs?: number;
}

function buildBaseResult(
  payload: Parameters<typeof verifyReceiptWithPython>[0],
  overrides: Partial<ReceiptVerifyResult> & Pick<ReceiptVerifyResult, "status" | "source">
): ReceiptVerifyResult {
  return {
    advisory: true,
    payment_rail: payload.paymentRail || "Direct Wire",
    currency: payload.currency || "USD",
    expected_amount: payload.expectedAmount,
    transaction_ref: payload.transactionRef,
    resolution: null,
    clarity_score: null,
    brightness_score: null,
    text_density_score: null,
    tampering_risk: null,
    confidence_score: null,
    recommendation: "MANUAL_REVIEW_REQUIRED",
    processed_at: new Date().toISOString(),
    ...overrides,
  };
}

function resolveServiceSecret(options: ReceiptVerifyOptions): string | null {
  const raw =
    options.serviceSecret !== undefined
      ? options.serviceSecret
      : process.env.PYTHON_SERVICE_SECRET || "";
  const secret = String(raw).trim();
  return secret.length >= MIN_SERVICE_SECRET_LENGTH ? secret : null;
}

function isReceiptAnalysis(data: unknown): data is Record<string, any> {
  if (!data || typeof data !== "object") return false;
  const status = (data as Record<string, unknown>).status;
  return typeof status === "string";
}

function normalizeStatus(rawStatus: string): ReceiptVerificationStatus {
  switch (rawStatus) {
    case "REJECTED":
    case "UNVERIFIED":
    case "ERROR":
    case "MANUAL_REVIEW_REQUIRED":
      return rawStatus;
    case "VERIFIED":
      // Heuristic analysis is never authoritative; downgrade any verify claim.
      return "MANUAL_REVIEW_REQUIRED";
    default:
      return "UNVERIFIED";
  }
}

export async function verifyReceiptWithPython(
  payload: {
    imageBase64: string;
    paymentRail?: string;
    expectedAmount?: number;
    currency?: string;
    transactionRef?: string;
  },
  options: ReceiptVerifyOptions = {}
): Promise<ReceiptVerifyResult> {
  const secret = resolveServiceSecret(options);
  if (!secret) {
    return buildBaseResult(payload, {
      status: "ERROR",
      source: "unconfigured",
      reason: "service_auth_not_configured",
    });
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const serviceUrl = (options.serviceUrl || process.env.PYTHON_ENGINE_URL || DEFAULT_PYTHON_ENGINE_URL).replace(/\/+$/, "");

  let res: Response;
  try {
    res = await fetchImpl(`${serviceUrl}/api/finance/verify-receipt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Ekonnet-Service-Key": secret,
      },
      body: JSON.stringify({
        image_base64: payload.imageBase64,
        payment_rail: payload.paymentRail || "Direct Wire",
        expected_amount: payload.expectedAmount,
        currency: payload.currency || "USD",
        transaction_ref: payload.transactionRef,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
    });
  } catch {
    return buildBaseResult(payload, {
      status: "UNVERIFIED",
      source: "unavailable",
      reason: "service_timeout_or_unreachable",
    });
  }

  if (!res.ok) {
    const reason =
      res.status === 400
        ? "invalid_image"
        : res.status === 401 || res.status === 403
        ? "service_authentication_failed"
        : res.status === 413
        ? "request_too_large"
        : `service_error_${res.status}`;
    return buildBaseResult(payload, { status: "UNVERIFIED", source: "invalid_response", reason });
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return buildBaseResult(payload, {
      status: "UNVERIFIED",
      source: "invalid_response",
      reason: "malformed_response",
    });
  }

  if (!isReceiptAnalysis(data)) {
    return buildBaseResult(payload, {
      status: "UNVERIFIED",
      source: "invalid_response",
      reason: "malformed_response",
    });
  }

  return buildBaseResult(payload, {
    status: normalizeStatus(data.status),
    source: "python_engine",
    reason: typeof data.reason === "string" ? data.reason : undefined,
    resolution: typeof data.resolution === "string" ? data.resolution : null,
    clarity_score: typeof data.clarity_score === "number" ? data.clarity_score : null,
    brightness_score: typeof data.brightness_score === "number" ? data.brightness_score : null,
    text_density_score: typeof data.text_density_score === "number" ? data.text_density_score : null,
    tampering_risk: typeof data.tampering_risk === "string" ? data.tampering_risk : null,
    confidence_score: typeof data.confidence_score === "number" ? data.confidence_score : null,
  });
}

export interface LedgerReconcileResult {
  status: "BALANCED" | "DISCREPANCY_FLAGGED" | "UNVERIFIED";
  net_inflow: number;
  expected_custody_usd: number;
  actual_wallets_aggregate_usd: number;
  platform_fee_reserve_usd: number;
  variance_usd: number;
  audit_passed: boolean;
  reconciled_at: string;
  source?: "python_engine" | "local_fallback";
}

export async function reconcileLedgerWithPython(payload: {
  totalDeposits: number;
  totalWithdrawals: number;
  totalTradesVolume: number;
  walletsAggregateUsd: number;
  platformFeeReserveUsd: number;
}): Promise<LedgerReconcileResult> {
  const secret = resolveServiceSecret({});
  const serviceUrl = (process.env.PYTHON_ENGINE_URL || DEFAULT_PYTHON_ENGINE_URL).replace(/\/+$/, "");

  if (secret) {
    try {
      const res = await fetch(`${serviceUrl}/api/finance/reconcile-ledger`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Ekonnet-Service-Key": secret,
        },
        body: JSON.stringify({
          total_deposits: payload.totalDeposits,
          total_withdrawals: payload.totalWithdrawals,
          total_trades_volume: payload.totalTradesVolume,
          wallets_aggregate_usd: payload.walletsAggregateUsd,
          platform_fee_reserve_usd: payload.platformFeeReserveUsd,
        }),
        signal: AbortSignal.timeout(5000),
      });

      if (res.ok) {
        const data = await res.json();
        return { ...data, source: "python_engine" };
      }
    } catch (err) {
      console.warn("[Python Engine Bridge] Ledger reconcile unavailable:", err instanceof Error ? err.message : "unknown error");
    }
  }

  const net = payload.totalDeposits - payload.totalWithdrawals;
  const expected = net - payload.platformFeeReserveUsd;
  const variance = Math.abs(payload.walletsAggregateUsd - expected);

  return {
    status: "UNVERIFIED",
    net_inflow: Number(net.toFixed(2)),
    expected_custody_usd: Number(expected.toFixed(2)),
    actual_wallets_aggregate_usd: Number(payload.walletsAggregateUsd.toFixed(2)),
    platform_fee_reserve_usd: Number(payload.platformFeeReserveUsd.toFixed(2)),
    variance_usd: Number(variance.toFixed(4)),
    audit_passed: false,
    reconciled_at: new Date().toISOString(),
    source: "local_fallback",
  };
}
