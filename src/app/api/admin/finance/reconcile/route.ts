import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_COOKIE_NAME)?.value;
    if (!token) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const payload = await verifyAuthToken(token);
    if (!payload || !["master_admin", "management"].includes(payload.role || "")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const [totalDeposits, approvedDeposits, refundedDeposits, totalWithdrawals, pendingWithdrawals] =
      await Promise.all([
        db.collection("deposits").countDocuments({}),
        db.collection("deposits").countDocuments({ status: "approved" }),
        db.collection("deposits").countDocuments({ status: "refunded" }),
        db.collection("withdrawals").countDocuments({}),
        db.collection("withdrawals").countDocuments({ status: "PENDING_APPROVAL" }),
      ]);

    return NextResponse.json({
      success: true,
      reconciledAt: new Date().toISOString(),
      summary: {
        totalDeposits,
        approvedDeposits,
        refundedDeposits,
        totalWithdrawals,
        pendingWithdrawals,
        // This endpoint counts documents only; it does not compare wallet
        // balances, so no discrepancy verdict is asserted.
        discrepanciesDetected: null,
        method: "document_counts_only",
      },
    });
  } catch (error) {
    console.error("GET /api/admin/finance/reconcile error:", error);
    return NextResponse.json({ success: false, error: "Reconciliation failed" }, { status: 500 });
  }
}
