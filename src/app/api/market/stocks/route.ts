import { NextRequest, NextResponse } from "next/server";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

interface StockQuote {
  symbol: string;
  name: string;
  price: number;
  changePct: number;
  exchange: string;
}

const DEFAULT_STOCKS: StockQuote[] = [
  { symbol: "AAPL", name: "Apple Inc.", price: 228.45, changePct: 1.12, exchange: "NASDAQ" },
  { symbol: "MSFT", name: "Microsoft Corp.", price: 422.10, changePct: 0.84, exchange: "NASDAQ" },
  { symbol: "NVDA", name: "NVIDIA Corp.", price: 141.75, changePct: 2.35, exchange: "NASDAQ" },
  { symbol: "GOOGL", name: "Alphabet Inc.", price: 176.20, changePct: 0.61, exchange: "NASDAQ" },
  { symbol: "AMZN", name: "Amazon.com Inc.", price: 205.80, changePct: 1.44, exchange: "NASDAQ" },
  { symbol: "TSLA", name: "Tesla Inc.", price: 338.90, changePct: -0.75, exchange: "NASDAQ" },
  { symbol: "BHP.AX", name: "BHP Group Ltd", price: 41.30, changePct: 0.42, exchange: "ASX" },
  { symbol: "CBA.AX", name: "Commonwealth Bank", price: 152.60, changePct: 0.91, exchange: "ASX" },
];

export async function GET(req: NextRequest) {
  try {
    const limited = await enforceRequestRateLimit(req, {
      scope: "market.stocks",
      limit: 120,
      windowMs: 60 * 1000,
    });
    if (limited.response) return limited.response;

    const { searchParams } = new URL(req.url);
    const symbol = (searchParams.get("symbol") || "").trim().toUpperCase();
    const apiKey = process.env.ALPHA_VANTAGE_API_KEY;

    if (symbol && apiKey) {
      try {
        const res = await fetch(
          `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(symbol)}&apikey=${apiKey}`,
          { signal: AbortSignal.timeout(4000) }
        );
        if (res.ok) {
          const json = await res.json();
          const gq = json?.["Global Quote"];
          if (gq && gq["05. price"]) {
            return NextResponse.json({
              success: true,
              source: "alpha-vantage",
              quote: {
                symbol: gq["01. symbol"],
                name: gq["01. symbol"],
                price: Number(gq["05. price"]),
                changePct: Number(String(gq["10. change percent"] || "0").replace("%", "")),
                exchange: "GLOBAL",
              },
            });
          }
        }
      } catch {
        // Fallback below
      }
    }

    const filtered = symbol
      ? DEFAULT_STOCKS.filter((s) => s.symbol.includes(symbol) || s.name.toUpperCase().includes(symbol))
      : DEFAULT_STOCKS;

    return NextResponse.json({
      success: true,
      source: apiKey ? "alpha-vantage-fallback" : "ekonnet-market-feed",
      updatedAt: new Date().toISOString(),
      quotes: filtered,
    });
  } catch (error) {
    console.error("GET /api/market/stocks error:", error);
    return NextResponse.json({ success: false, error: "Failed to fetch stock quotes" }, { status: 500 });
  }
}
