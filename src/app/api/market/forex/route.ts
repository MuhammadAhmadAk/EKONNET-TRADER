import { NextRequest, NextResponse } from "next/server";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

let cachedForex: { base: string; rates: Record<string, number>; updatedAt: string; ts: number } | null = null;
const CACHE_TTL_MS = 60_000;

const FALLBACK_RATES: Record<string, number> = {
  USD: 1, EUR: 0.92, GBP: 0.79, AUD: 1.53, CAD: 1.39, JPY: 151.4, CHF: 0.88,
  PKR: 278.5, AED: 3.6725, SAR: 3.75, CNY: 7.24, INR: 84.4, SGD: 1.34, NZD: 1.68,
};

export async function GET(req: NextRequest) {
  try {
    const limited = await enforceRequestRateLimit(req, {
      scope: "market.forex",
      limit: 120,
      windowMs: 60 * 1000,
    });
    if (limited.response) return limited.response;

    const { searchParams } = new URL(req.url);
    const base = (searchParams.get("base") || "USD").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 5) || "USD";

    if (cachedForex && cachedForex.base === base && Date.now() - cachedForex.ts < CACHE_TTL_MS) {
      return NextResponse.json({
        success: true,
        cached: true,
        base: cachedForex.base,
        count: Object.keys(cachedForex.rates).length,
        updatedAt: cachedForex.updatedAt,
        rates: cachedForex.rates,
      });
    }

    try {
      const res = await fetch(`https://open.er-api.com/v6/latest/${base}`, {
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const json = await res.json();
        if (json?.rates && typeof json.rates === "object") {
          const updatedAt = new Date().toISOString();
          cachedForex = { base, rates: json.rates, updatedAt, ts: Date.now() };
          return NextResponse.json({
            success: true,
            cached: false,
            base,
            count: Object.keys(json.rates).length,
            updatedAt,
            rates: json.rates,
          });
        }
      }
    } catch {
      // Fallback if external FX feed is unreachable
    }

    return NextResponse.json({
      success: true,
      cached: false,
      fallback: true,
      base: "USD",
      count: Object.keys(FALLBACK_RATES).length,
      updatedAt: new Date().toISOString(),
      rates: FALLBACK_RATES,
    });
  } catch (error) {
    console.error("GET /api/market/forex error:", error);
    return NextResponse.json({ success: false, error: "Failed to fetch forex rates" }, { status: 500 });
  }
}
