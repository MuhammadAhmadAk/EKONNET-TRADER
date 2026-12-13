import { NextRequest, NextResponse } from "next/server";
import { quoteFee, FeeConfigurationMissingError, FEE_TRANSACTION_TYPES, type FeeTransactionType } from "@/lib/finance/feePolicy";
import { fromMinor, toMinor, MoneyError } from "@/lib/finance/money";

export const dynamic = "force-dynamic";

/** Fee PREVIEW from the configured fee policy. No fee rate is hardcoded here. */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const type = (searchParams.get("type") || "withdrawal").toUpperCase().replace("-", "_") as FeeTransactionType;
  const currency = (searchParams.get("currency") || "USD").toUpperCase();
  if (!FEE_TRANSACTION_TYPES.includes(type)) return NextResponse.json({ success: false, error: "Unknown fee type" }, { status: 400 });
  try {
    const amountMinor = toMinor(searchParams.get("amount") || "0", currency);
    const q = await quoteFee(type, currency, amountMinor);
    return NextResponse.json({
      success: true,
      preview: {
        type,
        currency,
        amount: fromMinor(amountMinor, currency),
        fee: fromMinor(q.feeMinor, currency),
        netAmount: fromMinor(amountMinor - q.feeMinor, currency),
        feePolicyId: q.policyId,
        feePolicyVersion: q.policyVersion,
      },
    });
  } catch (e) {
    if (e instanceof FeeConfigurationMissingError) return NextResponse.json({ success: false, error: e.message, code: e.code }, { status: 503 });
    if (e instanceof MoneyError) return NextResponse.json({ success: false, error: e.message }, { status: 400 });
    return NextResponse.json({ success: false, error: "Fee preview unavailable" }, { status: 503 });
  }
}
