import { NextRequest, NextResponse } from "next/server";
import { verifyReceiptWithPython } from "@/lib/pythonBridge";
import { getSessionPayload, getAdminSessionPayload } from "@/lib/session";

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

    return NextResponse.json({
      success: true,
      analysis: result,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Failed to analyze receipt." },
      { status: 500 }
    );
  }
}
