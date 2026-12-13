import { NextResponse } from "next/server";
import { getSessionPayload } from "@/lib/session";
import { getDatabase } from "@/lib/mongodb";
import { createAuditLog } from "@/lib/dbService";
import { getClientMeta } from "@/lib/requestMeta";

export async function GET() {
  const session = await getSessionPayload();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
    }
    const sessions = await db
      .collection("user_sessions")
      .find({ userId: session.userId, revoked: { $ne: true } })
      .sort({ lastActiveAt: -1 })
      .project({ tokenHash: 0 })
      .toArray();

    return NextResponse.json({ success: true, sessions });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to list sessions" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const session = await getSessionPayload();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const { sessionId, revokeAll } = body as { sessionId?: string; revokeAll?: boolean };
    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ error: "Database unavailable" }, { status: 503 });
    }
    const meta = getClientMeta(request);

    if (revokeAll) {
      const result = await db.collection("user_sessions").updateMany(
        { userId: session.userId, revoked: { $ne: true } },
        { $set: { revoked: true, revokedAt: new Date().toISOString() } }
      );
      await createAuditLog({
        userId: session.userId,
        userName: session.username || session.userId,
        role: session.role,
        actionType: "SECURITY_ALERT",
        description: `Revoked all active sessions (${result.modifiedCount} sessions).`,
        ipAddress: meta.ip,
        location: meta.country,
        status: "SUCCESS",
      });
      return NextResponse.json({ success: true, revokedCount: result.modifiedCount });
    }

    if (!sessionId) {
      return NextResponse.json({ error: "sessionId or revokeAll is required." }, { status: 400 });
    }

    const result = await db.collection("user_sessions").updateOne(
      { sessionId, userId: session.userId, revoked: { $ne: true } },
      { $set: { revoked: true, revokedAt: new Date().toISOString() } }
    );

    if (result.matchedCount === 0) {
      return NextResponse.json({ error: "Session not found or already revoked." }, { status: 404 });
    }

    await createAuditLog({
      userId: session.userId,
      userName: session.username || session.userId,
      role: session.role,
      actionType: "SECURITY_ALERT",
      description: `Revoked session ${sessionId}.`,
      ipAddress: meta.ip,
      location: meta.country,
      status: "SUCCESS",
    });

    return NextResponse.json({ success: true, revokedSessionId: sessionId });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to revoke session" }, { status: 500 });
  }
}
