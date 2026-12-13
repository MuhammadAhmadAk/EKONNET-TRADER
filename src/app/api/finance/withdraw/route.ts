import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_COOKIE_NAME, AUTH_ADMIN_COOKIE_NAME } from "@/lib/jwt";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

function roundCurrency(val: number, currency: string): number {
  const isCrypto = ["BTC", "ETH", "XRP", "BCH", "USDT"].includes(currency.toUpperCase());
  const factor = isCrypto ? 1e8 : 100;
  return Math.round(val * factor) / factor;
}

export async function GET() {
  try {
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value;
    if (!token) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const payload = await verifyAuthToken(token);
    if (!payload?.userId) {
      return NextResponse.json({ success: false, error: "Invalid session" }, { status: 401 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const isAdmin = ["master_admin", "management", "staff"].includes(payload.role || "");
    const query = isAdmin ? {} : { userId: payload.userId };
    const withdrawals = await db
      .collection("withdrawals")
      .find(query)
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();

    return NextResponse.json({ success: true, data: withdrawals });
  } catch (error) {
    console.error("GET /api/finance/withdraw error:", error);
    return NextResponse.json({ success: false, error: "Failed to load withdrawals" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;
    if (!token) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const payload = await verifyAuthToken(token);
    if (!payload?.userId) {
      return NextResponse.json({ success: false, error: "Invalid session" }, { status: 401 });
    }

    const limited = await enforceRequestRateLimit(req, {
      scope: "finance.withdraw",
      limit: 10,
      windowMs: 60_000,
      account: payload.userId,
      accountLimit: 5,
      accountWindowMs: 10 * 60_000,
    });
    if (limited.response) return limited.response;

    const body = await req.json();
    const currency = String(body.currency || "USD").toUpperCase();
    const method = String(body.method || "Bank Transfer").trim();
    const destination = String(body.destination || "").trim();
    const amount = Number(body.amount);

    if (!destination || !Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json(
        { success: false, error: "Valid destination and positive amount are required" },
        { status: 400 }
      );
    }

    const feeRate = 0.005; // 0.5% withdrawal fee
    const fee = roundCurrency(amount * feeRate, currency);
    const netPayout = roundCurrency(amount - fee, currency);
    const now = new Date().toISOString();

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const withdrawalDoc = {
      reference: `WDR-${Date.now().toString().slice(-8)}`,
      userId: payload.userId,
      currency,
      method,
      destinationMasked: destination.length > 6 ? `***${destination.slice(-4)}` : "***",
      amount: roundCurrency(amount, currency),
      fee,
      netPayout,
      status: "PENDING_APPROVAL",
      createdAt: now,
    };

    const res = await db.collection("withdrawals").insertOne(withdrawalDoc);
    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role || "user",
      action: "WITHDRAWAL_REQUESTED",
      details: `Requested ${withdrawalDoc.amount} ${currency} via ${method} (Fee: ${fee})`,
      timestamp: now,
    });

    return NextResponse.json({
      success: true,
      data: { id: res.insertedId.toString(), ...withdrawalDoc },
    });
  } catch (error) {
    console.error("POST /api/finance/withdraw error:", error);
    return NextResponse.json({ success: false, error: "Failed to submit withdrawal" }, { status: 500 });
  }
}
