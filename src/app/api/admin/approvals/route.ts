import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ObjectId } from "mongodb";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";

export const dynamic = "force-dynamic";

export async function GET() {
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

    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });

    const items = await db.collection("approval_requests").find({}).sort({ createdAt: -1 }).limit(50).toArray();
    return NextResponse.json({ success: true, data: items });
  } catch (error) {
    console.error("GET /api/admin/approvals error:", error);
    return NextResponse.json({ success: false, error: "Failed to load approvals" }, { status: 500 });
  }
}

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
    const action = body.action === "DECIDE" ? "DECIDE" : "REQUEST";

    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });

    const now = new Date().toISOString();

    if (action === "REQUEST") {
      const changeType = String(body.changeType || "").trim();
      const targetId = String(body.targetId || "").trim();
      const reason = String(body.reason || "").trim();
      if (!changeType || !targetId || !reason) {
        return NextResponse.json({ success: false, error: "changeType, targetId, and reason are required" }, { status: 400 });
      }
      const doc = {
        changeType,
        targetId,
        reason,
        requestedBy: payload.userId,
        status: "PENDING_APPROVAL",
        createdAt: now,
      };
      const res = await db.collection("approval_requests").insertOne(doc);
      return NextResponse.json({ success: true, data: { id: res.insertedId.toString(), ...doc } });
    }

    const id = String(body.id || "").trim();
    const decision = body.decision === "APPROVED" ? "APPROVED" : "REJECTED";
    const existing = await db.collection("approval_requests").findOne({ _id: new ObjectId(id) });
    if (!existing) {
      return NextResponse.json({ success: false, error: "Approval request not found" }, { status: 404 });
    }
    if (existing.requestedBy === payload.userId && payload.role !== "master_admin") {
      return NextResponse.json(
        { success: false, error: "Separation of duties: requester cannot self-approve" },
        { status: 403 }
      );
    }

    await db.collection("approval_requests").updateOne(
      { _id: new ObjectId(id) },
      { $set: { status: decision, decidedBy: payload.userId, decidedAt: now } }
    );

    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role,
      action: `APPROVAL_${decision}`,
      details: `${decision} ${existing.changeType} for ${existing.targetId}`,
      timestamp: now,
    });

    return NextResponse.json({ success: true, id, status: decision, decidedAt: now });
  } catch (error) {
    console.error("POST /api/admin/approvals error:", error);
    return NextResponse.json({ success: false, error: "Approval operation failed" }, { status: 500 });
  }
}
