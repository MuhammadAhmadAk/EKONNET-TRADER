import { NextResponse } from "next/server";
import { getDatabase } from "@/lib/mongodb";
import { getLedgerDb } from "@/lib/database";
import { requireAdminPermission } from "@/lib/permissionsServer";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminPermission("security_audit", "view_audit_logs");
  if (!auth.ok) return auth.response;

  try {
    const [db, ledgerDb] = await Promise.all([getDatabase(), getLedgerDb()]);
    if (!db || !ledgerDb) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const [totalUsers, activeUsers, suspendedUsers, totalDeposits, approvedDeposits, totalTickets] =
      await Promise.all([
        db.collection("users").countDocuments({}),
        db.collection("users").countDocuments({ isLocked: { $ne: true } }),
        db.collection("users").countDocuments({ isLocked: true }),
        ledgerDb.collection("deposit_requests").countDocuments({}),
        ledgerDb.collection("deposit_requests").countDocuments({ status: "APPROVED" }),
        db.collection("support_tickets").countDocuments({}),
      ]);

    // Simple 3-month linear extrapolation based on current user base
    const monthlyGrowthRate = 0.18;
    const forecast = [1, 2, 3].map((m) => ({
      monthOffset: `+${m}M`,
      projectedUsers: Math.round(totalUsers * Math.pow(1 + monthlyGrowthRate, m)),
      projectedDeposits: Math.round(totalDeposits * Math.pow(1 + monthlyGrowthRate, m)),
    }));

    return NextResponse.json({
      success: true,
      data: {
        generatedAt: new Date().toISOString(),
        users: { total: totalUsers, active: activeUsers, suspended: suspendedUsers },
        finance: { totalDeposits, approvedDeposits },
        support: { totalTickets },
        forecast,
      },
    });
  } catch (error) {
    console.error("GET /api/admin/analytics error:", error);
    return NextResponse.json({ success: false, error: "Analytics failed" }, { status: 500 });
  }
}
