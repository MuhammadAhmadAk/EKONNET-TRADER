import { NextResponse } from "next/server";
import { getUsers, updateUser, createAuditLog } from "@/lib/dbService";
import { getSessionPayload } from "@/lib/session";
import { requireAdminPermission, sanitizeUserForClient } from "@/lib/permissionsServer";
import { getClientMeta, formatAuditLocation } from "@/lib/requestMeta";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminPermission("kyc_compliance", "view_kyc_docs");
  if (!auth.ok) return auth.response;

  try {
    const users = await getUsers();
    const pending = users.filter(u => u.kycStatus === "pending" || u.kycStatus === "unverified");
    return NextResponse.json({
      success: true,
      data: pending.map(sanitizeUserForClient)
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to fetch KYC dossier queue" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSessionPayload();
    if (!session) {
      return NextResponse.json(
        { error: "Unauthorized: Please log in before submitting KYC verification." },
        { status: 401 }
      );
    }

    const body = await request.json();
    const { 
      fullName,
      dob,
      residentialAddress,
      documentType = "cnic",
      documentNumber,
      documentFrontUrl,
      documentBackUrl,
      selfieUrl,
      proofOfAddressUrl
    } = body;

    // Cryptographically bound to the authenticated user
    const userId = session.userId;

    if (!documentFrontUrl || !selfieUrl) {
      return NextResponse.json({ 
        error: "Original ID Document and Live Selfie are mandatory for identity verification." 
      }, { status: 400 });
    }

    const updatePayload: any = {
      kycStatus: "pending",
      kycDocumentUrl: documentFrontUrl,
      kycNoteVerified: true,
      kycDetails: {
        documentType,
        documentNumber: documentNumber || "PENDING-INPUT",
        documentFrontUrl,
        documentBackUrl: documentBackUrl || null,
        selfieUrl,
        proofOfAddressUrl: proofOfAddressUrl || null,
        residentialAddress: residentialAddress || "",
        submittedAt: new Date().toISOString()
      }
    };

    if (fullName) updatePayload.fullName = fullName;
    if (dob) updatePayload.dateOfBirth = dob;
    if (residentialAddress) updatePayload.city = residentialAddress.split(",")[0] || "Verified Address";

    await updateUser(userId, updatePayload);

    const meta = getClientMeta(request);
    await createAuditLog({
      userId,
      userName: fullName || session.fullName || session.username,
      role: "user",
      actionType: "KYC_REVIEW",
      description: `User submitted 4-step KYC dossier (${documentType.toUpperCase()}) with live selfie via mobile/browser portal.`,
      ipAddress: meta.ip,
      location: formatAuditLocation(meta.country, "User Web Portal"),
      status: "SUCCESS"
    });

    return NextResponse.json({
      success: true,
      message: "KYC Dossier submitted successfully. Compliance verification pending."
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || "Failed to submit KYC dossier" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await request.json();
    const { userId, action, reason = "" } = body;

    if (!userId || !action || !["approve", "reject"].includes(action)) {
      return NextResponse.json({ error: "userId and action ('approve' | 'reject') are required" }, { status: 400 });
    }

    const auth = await requireAdminPermission(
      "kyc_compliance",
      action === "approve" ? "approve_kyc" : "reject_kyc"
    );
    if (!auth.ok) return auth.response;

    const newStatus = action === "approve" ? "approved" : "rejected";
    const staffId = auth.session.userId;
    const staffName = auth.session.fullName || auth.session.username || "Compliance Officer";

    await updateUser(userId, {
      kycStatus: newStatus,
      kycNoteVerified: newStatus === "approved"
    });

    const meta = getClientMeta(request);
    await createAuditLog({
      userId: staffId,
      userName: staffName,
      role: auth.session.role,
      actionType: "KYC_REVIEW",
      description: `Staff ${staffName} (${staffId}) set KYC status for user ${userId} to ${newStatus.toUpperCase()}.${reason ? " Note: " + reason : ""}`,
      ipAddress: meta.ip,
      location: `Admin Compliance Desk · ${meta.country}`,
      status: "SUCCESS"
    });

    return NextResponse.json({
      success: true,
      message: `User ${userId} KYC marked as ${newStatus}.`,
      status: newStatus
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || "Failed to update KYC status" }, { status: 500 });
  }
}
