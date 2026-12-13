import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { requireAdminPermission } from "@/lib/permissionsServer";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";
import { runFinancialRecovery } from "@/lib/finance/recoveryService";
import { listOperations, requeueOperationManually } from "@/lib/finance/financialOperations";
import { financeErrorResponse } from "@/lib/finance/apiErrors";

export const dynamic = "force-dynamic";

function secretOk(req: NextRequest): boolean {
  const secret = process.env.FINANCIAL_RECOVERY_SECRET;
  const supplied = req.headers.get("x-recovery-secret");
  if (!secret || secret.length < 32 || !supplied) return false;
  const a = Buffer.from(secret);
  const b = Buffer.from(supplied);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Recovery worker trigger. Callable by a scheduler (systemd timer / cron) with
 * `x-recovery-secret`, or interactively by an admin with the global switchboard permission.
 * A scheduler is NOT deployed by this repository (operational requirement).
 */
export async function POST(req: NextRequest) {
  try {
    let actor = "scheduler";
    if (!secretOk(req)) {
      const auth = await requireAdminPermission("security_audit", "manage_system_status");
      if (!auth.ok) return auth.response;
      actor = auth.session.userId;
    }
    const limited = await enforceRequestRateLimit(req, { scope: "finance.recovery_run", limit: 30, windowMs: 60_000 });
    if (limited.response) return limited.response;
    const body = await req.json().catch(() => ({}));
    if (body?.action === "REQUEUE" && actor !== "scheduler") {
      await requeueOperationManually(String(body.operationId), actor, String(body.note || ""));
      return NextResponse.json({ success: true, requeued: body.operationId });
    }
    const summary = await runFinancialRecovery({ limit: Math.min(Number(body?.limit) || 25, 100) });
    return NextResponse.json({ success: true, summary });
  } catch (error) {
    return financeErrorResponse(error, "POST /api/finance/recovery");
  }
}

export async function GET() {
  const auth = await requireAdminPermission("security_audit", "manage_system_status");
  if (!auth.ok) return auth.response;
  try {
    const needsReview = await listOperations({ state: "NEEDS_MANUAL_REVIEW" });
    const open = await listOperations({ state: "OPEN" });
    return NextResponse.json({ success: true, needsManualReview: needsReview, open });
  } catch (error) {
    return financeErrorResponse(error, "GET /api/finance/recovery");
  }
}
