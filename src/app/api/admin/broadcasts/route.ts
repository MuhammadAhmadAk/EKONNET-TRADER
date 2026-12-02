import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_ADMIN_COOKIE_NAME, AUTH_COOKIE_NAME } from "@/lib/jwt";
import { ObjectId } from "mongodb";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_COOKIE_NAME)?.value;

    if (!token) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const payload = await verifyAuthToken(token);
    if (!payload || !payload.userId) {
      return NextResponse.json({ success: false, error: "Invalid token" }, { status: 401 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }
    const isAdmin =
      payload.role === "master_admin" ||
      payload.role === "management" ||
      payload.role === "staff";

    const query = isAdmin
      ? {}
      : {
          $or: [
            { targetGroup: "all" },
            { targetGroup: "users" },
            { targetUserId: payload.userId },
          ],
        };

    const broadcasts = await db
      .collection("broadcasts")
      .find(query)
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();

    return NextResponse.json({
      success: true,
      data: broadcasts.map((b: any) => ({
        id: b._id.toString(),
        title: b.title,
        message: b.message,
        category: b.category || "announcement",
        targetGroup: b.targetGroup || "all",
        targetUserId: b.targetUserId || null,
        createdBy: b.createdBy || "Master Admin",
        createdAt: b.createdAt,
      })),
    });
  } catch (error) {
    console.error("GET /api/admin/broadcasts error:", error);
    return NextResponse.json({ success: false, error: "Failed to fetch broadcasts" }, { status: 500 });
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
    if (
      !payload ||
      (payload.role !== "master_admin" && payload.role !== "management")
    ) {
      return NextResponse.json(
        { success: false, error: "Forbidden: Management role required" },
        { status: 403 }
      );
    }

    const body = await req.json();
    const title = String(body.title || "").trim();
    const message = String(body.message || "").trim();
    const category = String(body.category || "announcement").trim();
    const targetGroup = String(body.targetGroup || "all").trim();
    const targetUserId = body.targetUserId ? String(body.targetUserId).trim() : null;

    if (!title || !message) {
      return NextResponse.json(
        { success: false, error: "Title and message are required" },
        { status: 400 }
      );
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }
    const doc = {
      title,
      message,
      category,
      targetGroup,
      targetUserId,
      createdBy: payload.email || payload.userId,
      createdAt: new Date().toISOString(),
    };

    const result = await db.collection("broadcasts").insertOne(doc);

    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role,
      action: "BROADCAST_SENT",
      details: `Sent ${category} "${title}" to ${targetGroup}${targetUserId ? ` (${targetUserId})` : ""}`,
      timestamp: new Date().toISOString(),
    });

    return NextResponse.json({
      success: true,
      data: { id: result.insertedId.toString(), ...doc },
    });
  } catch (error) {
    console.error("POST /api/admin/broadcasts error:", error);
    return NextResponse.json({ success: false, error: "Failed to send broadcast" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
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

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ success: false, error: "Broadcast ID required" }, { status: 400 });
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }
    await db.collection("broadcasts").deleteOne({ _id: new ObjectId(id) });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("DELETE /api/admin/broadcasts error:", error);
    return NextResponse.json({ success: false, error: "Failed to delete broadcast" }, { status: 500 });
  }
}
