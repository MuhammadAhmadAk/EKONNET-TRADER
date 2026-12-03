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
    if (!payload || !["master_admin", "management", "staff"].includes(payload.role || "")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });

    const query = payload.role === "staff" ? { assignedTo: payload.userId } : {};
    const tasks = await db.collection("staff_tasks").find(query).sort({ createdAt: -1 }).limit(50).toArray();
    return NextResponse.json({ success: true, data: tasks });
  } catch (error) {
    console.error("GET /api/admin/tasks error:", error);
    return NextResponse.json({ success: false, error: "Failed to load tasks" }, { status: 500 });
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
      return NextResponse.json({ success: false, error: "Forbidden: Management role required" }, { status: 403 });
    }

    const body = await req.json();
    const title = String(body.title || "").trim();
    const assignedTo = String(body.assignedTo || "").trim();
    const priority = String(body.priority || "NORMAL").toUpperCase();

    if (!title || !assignedTo) {
      return NextResponse.json({ success: false, error: "title and assignedTo are required" }, { status: 400 });
    }

    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });

    const now = new Date().toISOString();
    const doc = {
      taskId: `TSK-${Date.now().toString().slice(-6)}`,
      title,
      description: String(body.description || "").trim(),
      assignedTo,
      assignedBy: payload.userId,
      priority,
      status: "NEW",
      createdAt: now,
      updatedAt: now,
    };

    const res = await db.collection("staff_tasks").insertOne(doc);
    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role,
      action: "TASK_ASSIGNED",
      details: `Assigned ${doc.taskId} ("${title}") to ${assignedTo}`,
      timestamp: now,
    });

    return NextResponse.json({ success: true, data: { id: res.insertedId.toString(), ...doc } });
  } catch (error) {
    console.error("POST /api/admin/tasks error:", error);
    return NextResponse.json({ success: false, error: "Failed to assign task" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const token =
      cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value ||
      cookieStore.get(AUTH_COOKIE_NAME)?.value;
    if (!token) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });

    const payload = await verifyAuthToken(token);
    if (!payload || !["master_admin", "management", "staff"].includes(payload.role || "")) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json();
    const id = String(body.id || "").trim();
    const status = String(body.status || "").toUpperCase();
    const allowed = ["NEW", "IN_PROGRESS", "PENDING_REVIEW", "COMPLETED", "REJECTED"];

    if (!id || !allowed.includes(status)) {
      return NextResponse.json({ success: false, error: "Valid task id and status required" }, { status: 400 });
    }

    if ((status === "COMPLETED" || status === "REJECTED") && payload.role === "staff") {
      return NextResponse.json({ success: false, error: "Only management can approve/reject tasks" }, { status: 403 });
    }

    const db = await getDatabase();
    if (!db) return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });

    const now = new Date().toISOString();
    await db.collection("staff_tasks").updateOne(
      { _id: new ObjectId(id) },
      { $set: { status, updatedAt: now, reviewedBy: payload.userId } }
    );

    return NextResponse.json({ success: true, id, status, updatedAt: now });
  } catch (error) {
    console.error("PATCH /api/admin/tasks error:", error);
    return NextResponse.json({ success: false, error: "Failed to update task" }, { status: 500 });
  }
}
