import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_COOKIE_NAME)?.value;
    if (!token) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });

    const payload = await verifyAuthToken(token);
    if (!payload || !["master_admin", "management"].includes(payload.role || "")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json();
    const userId = String(body.userId || "").trim();
    const restrictedModule = String(body.module || "").toLowerCase();
    const restricted = Boolean(body.restricted);
    const reason = String(body.reason || "").trim();

    if (!userId || !["trading", "withdrawals", "deposits", "profile"].includes(restrictedModule) || !reason) {
      return NextResponse.json(
        { success: false, error: "Valid userId, module (trading|withdrawals|deposits|profile), and reason required" },
        { status: 400 }
      );
    }

    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });

    const now = new Date().toISOString();
    await db.collection("user_restrictions").updateOne(
      { userId, module: restrictedModule },
      {
        $set: {
          userId,
          module: restrictedModule,
          restricted,
          reason,
          updatedBy: payload.userId,
          updatedAt: now,
        },
      },
      { upsert: true }
    );

    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role,
      action: restricted ? "USER_SECTION_RESTRICTED" : "USER_SECTION_RESTORED",
      targetUserId: userId,
      details: `Module ${restrictedModule} ${restricted ? "restricted" : "restored"}: ${reason}`,
      timestamp: now,
    });

    return NextResponse.json({ success: true, userId, module: restrictedModule, restricted, updatedAt: now });
  } catch (error) {
    console.error("POST /api/admin/users/restrict error:", error);
    return NextResponse.json({ success: false, error: "Failed to update user restriction" }, { status: 500 });
  }
}
