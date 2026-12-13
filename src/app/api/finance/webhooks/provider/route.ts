import { NextRequest, NextResponse } from "next/server";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";
import { verifyWebhookSignature } from "@/lib/finance/paymentProviders";
import { confirmWithdrawalPayout, failWithdrawalPayout } from "@/lib/finance/withdrawalService";
import { confirmExternalRefund, failExternalRefund } from "@/lib/finance/refundService";
import { financeErrorResponse } from "@/lib/finance/apiErrors";

export const dynamic = "force-dynamic";

/**
 * Provider callback. Authenticated ONLY by an HMAC signature over `timestamp.rawBody`
 * (PAYOUT_WEBHOOK_SECRET, >= 32 chars) with a 5-minute replay window. No cookie auth.
 * Real provider payload formats are NOT VERIFIED; this fixes the internal contract.
 */
export async function POST(req: NextRequest) {
  const limited = await enforceRequestRateLimit(req, { scope: "finance.provider_webhook", limit: 120, windowMs: 60_000 });
  if (limited.response) return limited.response;

  const raw = await req.text();
  const ok = verifyWebhookSignature(
    process.env.PAYOUT_WEBHOOK_SECRET,
    req.headers.get("x-ekonnet-timestamp"),
    req.headers.get("x-ekonnet-signature"),
    raw
  );
  if (!ok) return NextResponse.json({ success: false, error: "Invalid webhook signature" }, { status: 401 });

  try {
    const evt = JSON.parse(raw);
    if (evt.kind === "payout" && evt.status === "CONFIRMED") {
      const r = await confirmWithdrawalPayout({ reference: String(evt.reference), source: "PROVIDER", providerReference: String(evt.providerReference) });
      return NextResponse.json({ success: true, status: r.withdrawal.status });
    }
    if (evt.kind === "payout" && evt.status === "FAILED") {
      const w = await failWithdrawalPayout({ reference: String(evt.reference), providerReference: evt.providerReference, reason: String(evt.reason || "provider reported failure") });
      return NextResponse.json({ success: true, status: w.status });
    }
    if (evt.kind === "refund" && evt.status === "CONFIRMED") {
      const r = await confirmExternalRefund({ refundId: String(evt.refundId), source: "PROVIDER", providerRefundReference: String(evt.providerRefundReference) });
      return NextResponse.json({ success: true, status: r.status });
    }
    if (evt.kind === "refund" && evt.status === "FAILED") {
      const r = await failExternalRefund(String(evt.refundId), evt.providerRefundReference, String(evt.reason || "provider reported failure"));
      return NextResponse.json({ success: true, status: r.status });
    }
    return NextResponse.json({ success: false, error: "Unsupported webhook event" }, { status: 400 });
  } catch (error) {
    return financeErrorResponse(error, "POST /api/finance/webhooks/provider");
  }
}
