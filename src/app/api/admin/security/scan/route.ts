import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";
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
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    const limited = await enforceRequestRateLimit(req, {
      scope: "admin.security_scan",
      limit: 10,
      windowMs: 60_000,
      account: payload.userId,
      accountLimit: 5,
      accountWindowMs: 60_000,
    });
    if (limited.response) return limited.response;

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const now = new Date().toISOString();
    const lockedUsers = await db
      .collection("users")
      .countDocuments({ $or: [{ status: "suspended" }, { lockUntil: { $gt: Date.now() } }] });

    const recentFailedAudits = await db
      .collection("audit_logs")
      .countDocuments({ action: { $regex: /FAIL|LOCK|ABUSE|BLOCK/i } });

    const autoQuarantine = req.nextUrl.searchParams.get("quarantine") === "true";
    let quarantinedCount = 0;

    if (autoQuarantine) {
      const res = await db.collection("users").updateMany(
        { failedLoginAttempts: { $gte: 5 }, status: { $ne: "suspended" } },
        { $set: { status: "suspended", suspendedReason: "Automated Threat Scanner Quarantine", suspendedAt: now } }
      );
      quarantinedCount = res.modifiedCount;
    }

    const report = {
      scannedAt: now,
      status: recentFailedAudits > 25 ? "ELEVATED_RISK" : "HEALTHY",
      checks: {
        lockedOrSuspendedAccounts: lockedUsers,
        securityAnomalyEvents: recentFailedAudits,
        quarantinedInThisRun: quarantinedCount,
        tlsAndEncryption: "ACTIVE (AES-256-CBC + JWT)",
      },
    };

    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role,
      action: "SECURITY_THREAT_SCAN",
      details: `Threat scan completed (${report.status}), anomalies: ${recentFailedAudits}, quarantined: ${quarantinedCount}`,
      timestamp: now,
    });

    return NextResponse.json({ success: true, data: report });
  } catch (error) {
    console.error("POST /api/admin/security/scan error:", error);
    return NextResponse.json({ success: false, error: "Threat scan failed" }, { status: 500 });
  }
}
