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
    if (
      !payload ||
      (payload.role !== "master_admin" && payload.role !== "management" && payload.role !== "staff")
    ) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const [totalUsers, activeUsers, suspendedUsers, totalDeposits, approvedDeposits, totalTickets] =
      await Promise.all([
        db.collection("users").countDocuments({}),
        db.collection("users").countDocuments({ status: { $ne: "suspended" } }),
        db.collection("users").countDocuments({ status: "suspended" }),
        db.collection("deposits").countDocuments({}),
        db.collection("deposits").countDocuments({ status: "approved" }),
        db.collection("tickets").countDocuments({}),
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
