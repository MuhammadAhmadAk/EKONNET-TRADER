import { NextResponse } from "next/server";
import { getUsers, updateUser, createAuditLog } from "@/lib/dbService";
import { requireAdminPermission, sanitizeUserForClient, type PermissionCheck } from "@/lib/permissionsServer";
import { getClientMeta } from "@/lib/requestMeta";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminPermission("users_governance", "view_profiles");
  if (!auth.ok) return auth.response;

  try {
    const users = await getUsers();
    return NextResponse.json({
      success: true,
      data: users.map(sanitizeUserForClient)
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to retrieve user directory" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json();
    const { userId, isLocked, kycStatus } = body;

    if (!userId) {
      return NextResponse.json({ error: "userId is required" }, { status: 400 });
    }

    if (typeof isLocked !== "boolean" && !kycStatus) {
      return NextResponse.json({ error: "No supported fields supplied." }, { status: 400 });
    }

    let actor: PermissionCheck | null = null;

    if (typeof isLocked === "boolean") {
      const lockAuth = await requireAdminPermission("users_governance", "freeze_accounts");
      if (!lockAuth.ok) return lockAuth.response;
      actor = lockAuth;
    }

    if (kycStatus) {
      const kycBox = kycStatus === "approved" ? "approve_kyc" : "reject_kyc";
      const kycAuth = await requireAdminPermission("kyc_compliance", kycBox);
      if (!kycAuth.ok) return kycAuth.response;
      actor = kycAuth;
    }

    if (!actor) {
      return NextResponse.json({ error: "No supported fields supplied." }, { status: 400 });
    }

    const updates: Record<string, any> = {};
    if (typeof isLocked === "boolean") {
      updates.isLocked = isLocked;
      if (!isLocked) {
        updates.failedLoginAttempts = 0;
        updates.lockoutUntil = null;
      }
    }
    if (kycStatus) {
      updates.kycStatus = kycStatus;
      if (kycStatus === "approved") {
        updates.kycNoteVerified = true;
      }
    }

    await updateUser(userId, updates);

    const meta = getClientMeta(request);
    const adminId = actor.session.userId;
    const adminName = actor.session.fullName || actor.session.username || "Administrator";

    await createAuditLog({
      userId: adminId,
      userName: adminName,
      role: actor.session.role,
      actionType: updates.isLocked !== undefined ? "ACCOUNT_LOCK" : "KYC_REVIEW",
      description: `Administrative update on ${userId} by ${adminName} (${adminId}): ${JSON.stringify(updates)}`,
      ipAddress: meta.ip,
      location: `Admin Governance Gateway · ${meta.country}`,
      status: "SUCCESS"
    });

    const refreshedUsers = await getUsers();

    return NextResponse.json({
      success: true,
      message: `User ${userId} successfully updated.`,
      data: refreshedUsers.map(sanitizeUserForClient)
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to update user" }, { status: 500 });
  }
}
