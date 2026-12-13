import { NextRequest, NextResponse } from "next/server";
import { verifyReceiptWithPython } from "@/lib/pythonBridge";
import { getSessionPayload, getAdminSessionPayload } from "@/lib/session";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const session = (await getSessionPayload()) || (await getAdminSessionPayload());
  if (!session) {
    return NextResponse.json(
      { error: "Unauthorized: An authenticated session is required to verify receipts." },
      { status: 401 }
    );
  }

  try {
    const limited = await enforceRequestRateLimit(req, {
      scope: "finance.verify_receipt",
      limit: 12,
      windowMs: 60_000,
      account: session.userId,
      accountLimit: 6,
      accountWindowMs: 60_000,
    });
    if (limited.response) return limited.response;

    const body = await req.json();
    const { imageBase64, paymentRail, expectedAmount, currency, transactionRef } = body;

    if (!imageBase64) {
      return NextResponse.json(
        { error: "imageBase64 is required." },
        { status: 400 }
      );
    }

    const result = await verifyReceiptWithPython({
      imageBase64,
      paymentRail,
      expectedAmount,
      currency,
      transactionRef,
    });

    // Only an explicit VERIFIED state may be reported as success. Advisory
    // metrics, manual-review flags, unavailable engines and errors are never
    // payment confirmation.
    return NextResponse.json({
      success: result.status === "VERIFIED",
      status: result.status,
      advisory: true,
      recommendation: "MANUAL_REVIEW_REQUIRED",
      analysis: result,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Failed to analyze receipt." },
      { status: 500 }
    );
  }
}
