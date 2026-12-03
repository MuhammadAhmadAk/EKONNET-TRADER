import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const FEE_RULES: Record<string, { pct: number; minFee: number; maxFee: number }> = {
  deposit: { pct: 0.0025, minFee: 0, maxFee: 50 },
  withdrawal: { pct: 0.005, minFee: 1, maxFee: 100 },
  transfer: { pct: 0.001, minFee: 0, maxFee: 25 },
  conversion: { pct: 0.002, minFee: 0, maxFee: 75 },
  trade: { pct: 0.0015, minFee: 0, maxFee: 250 },
};

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const type = (searchParams.get("type") || "withdrawal").toLowerCase();
  const amount = Number(searchParams.get("amount") || 0);
  const rule = FEE_RULES[type] || FEE_RULES.withdrawal;

  let calculatedFee = Math.round(amount * rule.pct * 100) / 100;
  if (amount > 0) {
    calculatedFee = Math.max(rule.minFee, Math.min(rule.maxFee, calculatedFee));
  }

  return NextResponse.json({
    success: true,
    rules: FEE_RULES,
    preview: {
      type,
      amount,
      fee: calculatedFee,
      netAmount: Math.max(0, Math.round((amount - calculatedFee) * 100) / 100),
    },
  });
}
