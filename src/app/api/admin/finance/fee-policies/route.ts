import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/permissionsServer";
import { createFeePolicy, listFeePolicies, FEE_TRANSACTION_TYPES } from "@/lib/finance/feePolicy";
import { createAuditLog } from "@/lib/dbService";
import { getClientMeta } from "@/lib/requestMeta";
import { financeErrorResponse } from "@/lib/finance/apiErrors";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireAdminPermission("security_audit", "view_audit_logs");
  if (!auth.ok) return auth.response;
  try {
    return NextResponse.json({ success: true, transactionTypes: FEE_TRANSACTION_TYPES, policies: await listFeePolicies() });
  } catch (e) {
    return financeErrorResponse(e, "GET fee-policies");
  }
}

/** Platform-wide commercial fees: Management / Master Admin only, with the switchboard permission, fully audited. */
export async function POST(req: NextRequest) {
  const auth = await requireAdminPermission("security_audit", "manage_system_status");
  if (!auth.ok) return auth.response;
  if (auth.session.role !== "master_admin" && auth.session.role !== "management") {
    return NextResponse.json({ success: false, error: "Forbidden: only Management or the Master Admin may change platform fees." }, { status: 403 });
  }
  try {
    const body = await req.json();
    const policy = await createFeePolicy({
      transactionType: body.transactionType,
      asset: body.asset,
      rateMicros: Number(body.rateMicros),
      minFeeMinor: body.minFeeMinor !== undefined ? Number(body.minFeeMinor) : undefined,
      maxFeeMinor: body.maxFeeMinor !== undefined ? Number(body.maxFeeMinor) : undefined,
      rounding: body.rounding,
      effectiveFrom: body.effectiveFrom,
      reason: String(body.reason || ""),
      createdBy: auth.session.userId,
    });
    const meta = getClientMeta(req);
    await createAuditLog({
      userId: auth.session.userId,
      userName: auth.session.fullName || auth.session.username || "Administrator",
      role: auth.session.role,
      actionType: "PERM_CHANGE",
      description: `Fee policy ${policy.policyId} created: ${policy.transactionType}/${policy.asset} rate ${policy.rateMicros} ppm effective ${policy.effectiveFrom}. Reason: ${policy.reason}`,
      ipAddress: meta.ip,
      location: `Fee Governance · ${meta.country}`,
      status: "SUCCESS",
    });
    return NextResponse.json({ success: true, policy }, { status: 201 });
  } catch (e) {
    return financeErrorResponse(e, "POST fee-policies");
  }
}
