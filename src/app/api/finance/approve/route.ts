import { NextRequest, NextResponse } from "next/server";
import { approveDeposit } from "@/lib/services/ledgerService";
import { requireAdminPermission } from "@/lib/permissionsServer";
import { getClientMeta } from "@/lib/requestMeta";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await requireAdminPermission("payments_deposits", "approve_credit_wallet");
  if (!auth.ok) return auth.response;

  try {
    const limited = await enforceRequestRateLimit(req, {
      scope: "finance.approve",
      limit: 20,
      windowMs: 60_000,
      account: auth.session.userId,
      accountLimit: 10,
      accountWindowMs: 60_000,
    });
    if (limited.response) return limited.response;

    const body = await req.json();
    const { depositId, manualVerificationConfirmed, manualVerificationNote } = body;

    if (!depositId) {
      return NextResponse.json(
        { error: "depositId is required." },
        { status: 400 }
      );
    }

    if (manualVerificationNote !== undefined && typeof manualVerificationNote !== "string") {
      return NextResponse.json(
        { error: "manualVerificationNote must be text." },
        { status: 400 }
      );
    }

    const staffDisplayName = auth.session.fullName || auth.session.username || "Compliance Officer";
    const result = await approveDeposit(
      depositId,
      staffDisplayName,
      getClientMeta(req),
      {
        confirmed: manualVerificationConfirmed === true,
        note: manualVerificationNote,
      },
      {
        approverId: auth.session.userId,
        approverRole: auth.session.role,
      }
    );

    if (!result.success) {
      return NextResponse.json(
        { error: result.message },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      message: result.message,
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || "Failed to approve deposit." },
      { status: 500 }
    );
  }
}
