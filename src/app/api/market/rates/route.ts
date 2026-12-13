import { NextResponse } from "next/server";
import { INITIAL_MARKET_TICKERS, BASE_PAIRS } from "@/lib/mockData";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const limited = await enforceRequestRateLimit(request, {
    scope: "market.rates",
    limit: 120,
    windowMs: 60 * 1000,
  });
  if (limited.response) return limited.response;

  return NextResponse.json({
    success: true,
    basePairs: BASE_PAIRS,
    tickers: INITIAL_MARKET_TICKERS,
    timestamp: new Date().toISOString()
  });
}
