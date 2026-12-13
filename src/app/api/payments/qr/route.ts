import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_COOKIE_NAME } from "@/lib/jwt";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const limited = await enforceRequestRateLimit(req, {
    scope: "payments.qr_lookup",
    limit: 30,
    windowMs: 60_000,
  });
  if (limited.response) return limited.response;

  const { searchParams } = new URL(req.url);
  const ref = (searchParams.get("ref") || "").trim();
  if (!ref) {
    return NextResponse.json({ success: false, error: "QR reference is required" }, { status: 400 });
  }
  const db = await getDatabase();
  if (!db) {
    return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
  }
  const qr = await db.collection("qr_payments").findOne({ reference: ref });
  if (!qr) {
    return NextResponse.json({ success: false, error: "QR payment request not found" }, { status: 404 });
  }
  return NextResponse.json({ success: true, data: qr });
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
      scope: "payments.qr_create",
      limit: 15,
      windowMs: 60_000,
      account: payload.userId,
      accountLimit: 8,
      accountWindowMs: 10 * 60_000,
    });
    if (limited.response) return limited.response;

    const body = await req.json();
    const amount = Number(body.amount);
    const currency = String(body.currency || "USD").toUpperCase();
    const merchantName = String(body.merchantName || "Ekonnet Merchant").trim();

    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ success: false, error: "Valid positive amount required" }, { status: 400 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const now = new Date();
    const doc = {
      reference: `QR-${Date.now().toString().slice(-8)}`,
      recipientUserId: payload.userId,
      merchantName,
      amount: Math.round(amount * 100) / 100,
      currency,
      status: "PENDING",
      expiresAt: new Date(now.getTime() + 15 * 60 * 1000).toISOString(),
      createdAt: now.toISOString(),
    };

    await db.collection("qr_payments").insertOne(doc);
    return NextResponse.json({ success: true, data: doc });
  } catch (error) {
    console.error("POST /api/payments/qr error:", error);
    return NextResponse.json({ success: false, error: "Failed to create QR payment" }, { status: 500 });
  }
}
