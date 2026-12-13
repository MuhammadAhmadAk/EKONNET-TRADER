import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";
import { ObjectId } from "mongodb";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_COOKIE_NAME)?.value;

    if (!token) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const payload = await verifyAuthToken(token);
    if (
      !payload ||
      (payload.role !== "master_admin" && payload.role !== "management")
    ) {
      return NextResponse.json(
        { success: false, error: "Forbidden: Management role required" },
        { status: 403 }
      );
    }

    const limited = await enforceRequestRateLimit(req, {
      scope: "finance.refund",
      limit: 15,
      windowMs: 60_000,
      account: payload.userId,
      accountLimit: 8,
      accountWindowMs: 10 * 60_000,
    });
    if (limited.response) return limited.response;

    const body = await req.json();
    const depositId = String(body.depositId || "").trim();
    const reason = String(body.reason || "Admin reimbursement to original payment source").trim();

    if (!depositId) {
      return NextResponse.json({ success: false, error: "depositId is required" }, { status: 400 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }
    const deposit = await db.collection("deposits").findOne({ _id: new ObjectId(depositId) });
    if (!deposit) {
      return NextResponse.json({ success: false, error: "Deposit record not found" }, { status: 404 });
    }

    if (deposit.status === "refunded") {
      return NextResponse.json(
        { success: false, error: "Deposit has already been refunded" },
        { status: 400 }
      );
    }

    const now = new Date().toISOString();
    await db.collection("deposits").updateOne(
      { _id: new ObjectId(depositId) },
      {
        $set: {
          status: "refunded",
          refundReason: reason,
          refundedBy: payload.email || payload.userId,
          refundedAt: now,
        },
      }
    );

    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role,
      action: "FINANCE_REFUND_ISSUED",
      targetUserId: deposit.userId || null,
      details: `Refunded ${deposit.amount || 0} ${deposit.currency || "USD"} (Deposit ${depositId}) — ${reason}`,
      timestamp: now,
    });

    return NextResponse.json({
      success: true,
      message: "Reimbursement recorded and deposit marked as refunded.",
      refundedAt: now,
    });
  } catch (error) {
    console.error("POST /api/finance/refund error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to process reimbursement" },
      { status: 500 }
    );
  }
}
