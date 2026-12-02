import { NextResponse } from "next/server";
import { getStaffPermissions, updateStaffPermission, createAuditLog, createUser, getUserById } from "@/lib/dbService";
import { getAdminSessionPayload } from "@/lib/session";
import { requireAdminPermission, staffPermissionAllows, sanitizeSectionPermissions, sanitizeLegacyBooleans } from "@/lib/permissionsServer";
import { getClientMeta } from "@/lib/requestMeta";
import { generateEkonnetId } from "@/lib/utils";
import { hashPassword } from "@/lib/password";
import { createEmptySectionPermissions } from "@/lib/permissionRegistry";
import { User } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getAdminSessionPayload();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized: Administrative session required." }, { status: 401 });
  }

  try {
    const all = await getStaffPermissions();

    if (session.role === "master_admin") {
      return NextResponse.json({ success: true, data: all });
    }

    const own = all.find((p) => p.staffId === session.userId);
    const canViewAll = staffPermissionAllows(own, "users_governance", "view_profiles");

    // Staff without profile-view rights still receive their own row so the
    // console can render their permission-aware navigation correctly.
    return NextResponse.json({
      success: true,
      data: canViewAll ? all : own ? [own] : [],
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to fetch staff permissions" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const auth = await requireAdminPermission("users_governance", "delegate_staff_tasks");
  if (!auth.ok) return auth.response;

  try {
    const body = await request.json();
    const { staffId, permissions } = body;

    if (!staffId || !permissions || typeof permissions !== "object") {
      return NextResponse.json({ error: "staffId and permissions payload are required" }, { status: 400 });
    }

    // No self-escalation: only the master admin may edit their own row.
    if (staffId === auth.session.userId && auth.session.role !== "master_admin") {
      return NextResponse.json(
        { error: "Forbidden: You cannot modify your own permission matrix. Ask a Master Admin." },
        { status: 403 }
      );
    }

    const all = await getStaffPermissions();
    const target = all.find((p) => p.staffId === staffId);
    if (!target) {
      return NextResponse.json({ error: "Staff permission record not found." }, { status: 404 });
    }

    // Master admin rows can only be altered by a master admin.
    const targetRole = target.role as string | undefined;
    if (targetRole === "master_admin" && auth.session.role !== "master_admin") {
      return NextResponse.json(
        { error: "Forbidden: Master Admin permissions cannot be modified." },
        { status: 403 }
      );
    }

    const cleanUpdates = {
      ...sanitizeLegacyBooleans(permissions),
      sectionPermissions: sanitizeSectionPermissions(permissions.sectionPermissions),
    };

    const actorLabel = `${auth.session.fullName || auth.session.username} (${auth.session.userId})`;
    await updateStaffPermission(staffId, cleanUpdates, actorLabel);

    const meta = getClientMeta(request);
    await createAuditLog({
      userId: auth.session.userId,
      userName: auth.session.fullName || auth.session.username || "Administrator",
      role: auth.session.role,
      actionType: "PERM_CHANGE",
      description: `Permissions updated for ${staffId} by ${actorLabel}`,
      ipAddress: meta.ip,
      location: `Admin Governance Gateway · ${meta.country}`,
      status: "SUCCESS"
    });

    const refreshed = await getStaffPermissions();

    return NextResponse.json({
      success: true,
      message: `Permissions for staff ${staffId} successfully updated and recorded in audit log.`,
      data: refreshed
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to persist permissions" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const authPayload = await getAdminSessionPayload();
    if (!authPayload) {
      return NextResponse.json({ error: "Unauthorized: Admin session required" }, { status: 401 });
    }
    if (authPayload.role !== "master_admin" && authPayload.role !== "management") {
      return NextResponse.json(
        { error: "Forbidden: Only Master Admin or Management can create staff accounts" },
        { status: 403 }
      );
    }

    const body = await request.json();
    const fullName = String(body.fullName || "").trim();
    const username = String(body.username || "").trim().toLowerCase();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const requestedRole = body.role === "management" ? "management" : "staff";

    // Management can create employees only; peer management accounts require a Master Admin.
    if (requestedRole === "management" && authPayload.role !== "master_admin") {
      return NextResponse.json(
        { error: "Forbidden: Only a Master Admin can create Management accounts." },
        { status: 403 }
      );
    }
    const role = requestedRole;

    if (!fullName || !username || !email || password.length < 6) {
      return NextResponse.json(
        { error: "Full name, username, email, and password (min 6 characters) are required." },
        { status: 400 }
      );
    }

    const existingByUsername = await getUserById(username);
    const existingByEmail = await getUserById(email);
    if (existingByUsername || existingByEmail) {
      return NextResponse.json(
        { error: "Username or email is already registered." },
        { status: 409 }
      );
    }

    const staffId = generateEkonnetId("EKON");
    const hashedPassword = await hashPassword(password);
    const nowIso = new Date().toISOString();

    const newAdminUser: User = {
      id: staffId,
      username,
      password: hashedPassword,
      fullName,
      role,
      emails: [email],
      phones: [],
      dateOfBirth: "1990-01-01",
      age: 35,
      country: "United Kingdom",
      city: "London",
      kycStatus: "approved",
      packageTier: "Enterprise",
      isLocked: false,
      failedLoginAttempts: 0,
      twoFactorEnabled: false,
      twoFactorType: "totp",
      createdAt: nowIso,
      walletBalances: {
        USD: 0,
        BTC: 0,
        XRP: 0,
        ETH: 0,
        BCH: 0,
      },
    };

    await createUser(newAdminUser);

    const createdByLabel = `${authPayload.role === "master_admin" ? "Master Admin" : "Management"} (${authPayload.userId})`;

    await updateStaffPermission(
      staffId,
      {
        staffId,
        staffName: fullName,
        role,
        canViewUsers: false,
        canApproveKYC: false,
        canFreezeAccounts: false,
        canManageTickets: false,
        canAccessLiveChat: false,
        canWriteInternalNotes: false,
        canViewAuditLogs: false,
        canExecuteReimbursements: false,
        sectionPermissions: createEmptySectionPermissions(),
      },
      createdByLabel
    );

    const meta = getClientMeta(request);
    await createAuditLog({
      userId: String(authPayload.userId),
      userName: authPayload.role === "master_admin" ? "Master Admin" : "Management",
      role: authPayload.role,
      actionType: "PERM_CHANGE",
      description: `Created ${role} account ${fullName} (${staffId}) by ${createdByLabel}`,
      ipAddress: meta.ip,
      location: `Admin Governance Gateway · ${meta.country}`,
      status: "SUCCESS",
    });

    const refreshed = await getStaffPermissions();
    return NextResponse.json({
      success: true,
      message: `${role === "management" ? "Management" : "Staff"} account ${fullName} (${staffId}) created.`,
      createdStaffId: staffId,
      data: refreshed,
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to create staff account" }, { status: 500 });
  }
}
