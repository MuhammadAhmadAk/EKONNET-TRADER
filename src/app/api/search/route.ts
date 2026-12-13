import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

const PLATFORM_CATALOG = [
  { id: "direct-crypto", title: "Direct Crypto Exchange", category: "Trading", url: "/trades/crypto/direct", tags: ["btc", "eth", "usdt", "spot", "limit", "market"] },
  { id: "p2p-crypto", title: "P2P Crypto Marketplace", category: "Trading", url: "/trades/crypto/p2p", tags: ["p2p", "peer", "remitano", "binance", "direct settlement"] },
  { id: "third-party-crypto", title: "Third-Party CEX Routing", category: "Trading", url: "/trades/crypto/third-party", tags: ["mexc", "kucoin", "poloniex", "gatehub", "liquidity"] },
  { id: "forex-trading", title: "Forex & Currency Exchange", category: "Trading", url: "/trades/forex", tags: ["usd", "eur", "gbp", "aud", "cad", "pkr", "exness"] },
  { id: "shares-trading", title: "Shares & Equity Investments", category: "Trading", url: "/trades/shares", tags: ["stocks", "equities", "cmc", "bitpanda", "asx200"] },
  { id: "payments-hub", title: "Unified Payments & Settlement Hub", category: "Payments", url: "/payments", tags: ["swift", "sepa", "wise", "card", "deposit", "withdraw"] },
  { id: "tutorials", title: "Trading Tools & Video Tutorials", category: "Education", url: "/tutorials", tags: ["guide", "learn", "bitfinex", "limit", "stop", "trailing"] },
  { id: "kyc-verify", title: "4-Step KYC Identity Verification", category: "Compliance", url: "/kyc/verify", tags: ["kyc", "passport", "cnic", "biometric", "selfie"] },
  { id: "security", title: "Security & Vault Architecture", category: "Security", url: "/security", tags: ["2fa", "totp", "aes256", "lockout", "encryption"] },
  { id: "dashboard", title: "Trader Wallet & Dashboard", category: "Account", url: "/dashboard", tags: ["wallet", "balance", "ledger", "transactions"] },
];

export async function GET(req: NextRequest) {
  try {
    const limited = await enforceRequestRateLimit(req, {
      scope: "public.search",
      limit: 40,
      windowMs: 60_000,
    });
    if (limited.response) return limited.response;

    const { searchParams } = new URL(req.url);
    const q = (searchParams.get("q") || "").trim().toLowerCase();
    const category = (searchParams.get("category") || "all").trim().toLowerCase();

    if (!q) {
      return NextResponse.json({
        success: true,
        results: PLATFORM_CATALOG.slice(0, 6),
        users: [],
      });
    }

    const catalogResults = PLATFORM_CATALOG.filter((item) => {
      const matchesCat = category === "all" || item.category.toLowerCase() === category;
      const matchesQuery =
        item.title.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.tags.some((t) => t.includes(q));
      return matchesCat && matchesQuery;
    });

    let userResults: Array<{ id: string; username: string; email: string; role: string; country?: string }> = [];
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_COOKIE_NAME)?.value;

    if (token && (category === "all" || category === "users")) {
      const payload = await verifyAuthToken(token);
      if (
        payload &&
        (payload.role === "master_admin" || payload.role === "management" || payload.role === "staff")
      ) {
        const db = await getDatabase();
        if (db) {
          const regex = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
          const users = await db
            .collection("users")
            .find({
              $or: [
                { username: regex },
                { email: regex },
                { fullName: regex },
                { country: regex },
                { userId: regex },
              ],
            })
            .limit(10)
            .toArray();

          userResults = users.map((u: any) => ({
            id: u.userId || u._id.toString(),
            username: u.username || u.fullName || "User",
            email: u.email,
            role: u.role || "user",
            country: u.country || undefined,
          }));
        }
      }
    }

    return NextResponse.json({
      success: true,
      results: catalogResults,
      users: userResults,
    });
  } catch (error) {
    console.error("GET /api/search error:", error);
    return NextResponse.json({ success: false, error: "Search failed" }, { status: 500 });
  }
}
