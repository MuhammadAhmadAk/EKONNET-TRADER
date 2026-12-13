import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/permissionsServer";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";
import { getClientMeta } from "@/lib/requestMeta";
import { executeDepositRefund, initiateExternalRefund, confirmExternalRefund } from "@/lib/finance/refundService";
import { financeErrorResponse } from "@/lib/finance/apiErrors";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await requireAdminPermission("payments_deposits", "execute_reimbursements");
  if (!auth.ok) return auth.response;
  try {
    const limited = await enforceRequestRateLimit(req, {
      scope: "finance.refund",
      limit: 15,
      windowMs: 60_000,
      account: auth.session.userId,
      accountLimit: 8,
      accountWindowMs: 10 * 60_000,
    });
    if (limited.response) return limited.response;

    const body = await req.json();
    const idempotencyKey =
      req.headers.get("Idempotency-Key") || req.headers.get("X-Idempotency-Key") || (typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined);

    const result = await executeDepositRefund({
      depositId: String(body.depositId || "").trim(),
      refundAmount: body.amount !== undefined ? body.amount : body.refundAmount,
      reason: String(body.reason || "Admin reimbursement to original payment source").trim(),
      actorId: auth.session.userId,
      actorName: auth.session.fullName || auth.session.username,
      actorRole: auth.session.role,
      idempotencyKey,
      auditMeta: getClientMeta(req),
    });
    return NextResponse.json({
      success: true,
      idempotentReplay: result.idempotentReplay,
      message: "Internal wallet reversal recorded. The original payment source has NOT yet been reimbursed; complete the external reimbursement to finish this refund.",
      refund: result.refund,
      depositStatus: result.depositStatus,
      remainingRefundableAmount: result.remainingRefundableAmount,
      walletBalances: result.walletBalances,
      reimbursementStatus: result.refund.reimbursementStatus,
    });
  } catch (error) {
    return financeErrorResponse(error, "POST /api/finance/refund");
  }
}

/** External reimbursement lifecycle for an existing refund: INITIATE_EXTERNAL | CONFIRM_MANUAL. */
export async function PATCH(req: NextRequest) {
  const auth = await requireAdminPermission("payments_deposits", "execute_reimbursements");
  if (!auth.ok) return auth.response;
  try {
    const body = await req.json();
    const refundId = String(body.refundId || "").trim();
    const action = String(body.action || "").toUpperCase();
    if (action === "INITIATE_EXTERNAL") {
      const r = await initiateExternalRefund({ refundId, actorId: auth.session.userId, actorRole: auth.session.role });
      return NextResponse.json({ success: true, outcome: r.outcome, refund: r.refund });
    }
    if (action === "CONFIRM_MANUAL") {
      const refund = await confirmExternalRefund({
        refundId,
        source: "MANUAL",
        evidenceReference: typeof body.evidenceReference === "string" ? body.evidenceReference : undefined,
        evidenceNote: typeof body.evidenceNote === "string" ? body.evidenceNote : undefined,
        actorId: auth.session.userId,
        actorRole: auth.session.role,
      });
      return NextResponse.json({ success: true, refund });
    }
    return NextResponse.json({ success: false, error: "Unsupported action" }, { status: 400 });
  } catch (error) {
    return financeErrorResponse(error, "PATCH /api/finance/refund");
  }
}
