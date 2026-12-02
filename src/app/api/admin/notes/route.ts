import { NextResponse } from "next/server";
import { getInternalNotes, addInternalNote, createAuditLog } from "@/lib/dbService";
import { requireAdminPermission, requireAnyAdminPermission } from "@/lib/permissionsServer";
import { getClientMeta } from "@/lib/requestMeta";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireAnyAdminPermission("users_governance", ["view_profiles", "write_internal_notes"]);
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const userId = searchParams.get("userId") || undefined;
    const notes = await getInternalNotes(userId);

    return NextResponse.json({
      success: true,
      data: notes
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to retrieve internal staff notes" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminPermission("users_governance", "write_internal_notes");
  if (!auth.ok) return auth.response;

  try {
    const body = await request.json();
    const { targetUserId, noteText, actionTaken = "Internal Observation" } = body;

    if (!targetUserId || !noteText) {
      return NextResponse.json({ error: "targetUserId and noteText are required" }, { status: 400 });
    }

    // Identity comes from the verified session, never from the request body.
    const staffId = auth.session.userId;
    const staffName = auth.session.fullName || auth.session.username || "Staff";

    const newNote = await addInternalNote({
      targetUserId,
      staffId,
      staffName,
      noteText,
      actionTaken
    });

    const meta = getClientMeta(request);
    await createAuditLog({
      userId: staffId,
      userName: staffName,
      role: auth.session.role,
      actionType: "INTERNAL_NOTE",
      description: `Private note on ${targetUserId} by ${staffName}: ${actionTaken}`,
      ipAddress: meta.ip,
      location: `Staff Compliance Console · ${meta.country}`,
      status: "SUCCESS"
    });

    const allNotes = await getInternalNotes(targetUserId);

    return NextResponse.json({
      success: true,
      message: "Internal staff note recorded securely.",
      data: allNotes
    }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: "Failed to save internal note" }, { status: 500 });
  }
}
