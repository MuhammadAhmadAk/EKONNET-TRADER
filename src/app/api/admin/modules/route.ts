import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";
import { INITIAL_PLATFORM_STATUSES } from "@/lib/systemStatus";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: true, data: INITIAL_PLATFORM_STATUSES, fallback: true });
    }
    const stored = await db.collection("system_modules").find({}).toArray();
    const map = new Map(stored.map((s: any) => [s.id, s]));
    const merged = INITIAL_PLATFORM_STATUSES.map((m) => ({
      ...m,
      status: map.get(m.id)?.status || m.status,
      lastUpdated: map.get(m.id)?.lastUpdated || m.lastUpdated,
    }));
    return NextResponse.json({ success: true, data: merged });
  } catch (error) {
    console.error("GET /api/admin/modules error:", error);
    return NextResponse.json({ success: false, error: "Failed to load module statuses" }, { status: 500 });
  }
}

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
    if (!payload || (payload.role !== "master_admin" && payload.role !== "management")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json();
    const id = String(body.id || "").trim();
    const status = body.status === "Maintenance" ? "Maintenance" : "Online";

    if (!id) {
      return NextResponse.json({ success: false, error: "Module id is required" }, { status: 400 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const now = new Date().toISOString();
    await db.collection("system_modules").updateOne(
      { id },
      { $set: { id, status, lastUpdated: now, updatedBy: payload.email || payload.userId } },
      { upsert: true }
    );

    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role,
      action: "MODULE_STATUS_UPDATED",
      details: `Module ${id} set to ${status}`,
      timestamp: now,
    });

    return NextResponse.json({ success: true, id, status, lastUpdated: now });
  } catch (error) {
    console.error("POST /api/admin/modules error:", error);
    return NextResponse.json({ success: false, error: "Failed to update module status" }, { status: 500 });
  }
}
