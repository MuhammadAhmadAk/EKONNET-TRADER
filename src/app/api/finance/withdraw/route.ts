import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifyAuthToken, AUTH_COOKIE_NAME, AUTH_ADMIN_COOKIE_NAME } from "@/lib/jwt";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";
import { requireAdminPermission } from "@/lib/permissionsServer";
import { getClientMeta } from "@/lib/requestMeta";
import {
  submitWithdrawal,
  resolveWithdrawal,
  listWithdrawals,
  submitWithdrawalPayout,
  retryWithdrawalPayout,
  confirmWithdrawalPayout,
} from "@/lib/finance/withdrawalService";
import { createFinancialConfirmation, consumeFinancialConfirmation, confirmationRequired } from "@/lib/finance/transactionConfirmation";
import { financeErrorResponse } from "@/lib/finance/apiErrors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const adminToken = cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value;
    const userToken = cookieStore.get(AUTH_COOKIE_NAME)?.value;
    const token = adminToken || userToken;
    if (!token) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    const payload = await verifyAuthToken(token);
    if (!payload?.userId) return NextResponse.json({ success: false, error: "Invalid session" }, { status: 401 });

    const isAdminSession = Boolean(adminToken) && ["master_admin", "management", "staff"].includes(payload.role || "");
    if (isAdminSession) {
      const auth = await requireAdminPermission("payments_deposits", "view_deposits");
      if (!auth.ok) return auth.response;
    }
    const { searchParams } = new URL(req.url);
    const filterUserId = isAdminSession ? searchParams.get("userId") || undefined : payload.userId;
    const withdrawals = await listWithdrawals({ userId: filterUserId, isAdmin: isAdminSession, limit: 50 });
    return NextResponse.json({ success: true, data: withdrawals });
  } catch (error) {
    return financeErrorResponse(error, "GET /api/finance/withdraw");
  }
}

export async function POST(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;
    if (!token) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    const payload = await verifyAuthToken(token);
    if (!payload?.userId || payload.role !== "user") {
      return NextResponse.json({ success: false, error: "Valid authenticated customer session required" }, { status: 401 });
    }

    const limited = await enforceRequestRateLimit(req, {
      scope: "finance.withdraw",
      limit: 10,
      windowMs: 60_000,
      account: payload.userId,
      accountLimit: 5,
      accountWindowMs: 10 * 60_000,
    });
    if (limited.response) return limited.response;

    const body = await req.json();
    if (body.userId && String(body.userId) !== payload.userId) {
      return NextResponse.json({ success: false, error: "Forbidden: Cannot withdraw from another user's wallet" }, { status: 403 });
    }
    const currency = String(body.currency || "USD");
    const destination = String(body.destination || "");

    // §29: the request only takes effect after a transaction-bound email confirmation.
    if (confirmationRequired()) {
      const c = body.confirmation;
      if (!c?.challengeId || !c?.token) {
        const ch = await createFinancialConfirmation({
          userId: payload.userId,
          email: payload.email || "",
          operationType: "WITHDRAWAL",
          amount: body.amount,
          currency,
          destination,
        });
        return NextResponse.json({ success: true, confirmationRequired: true, challengeId: ch.challengeId, expiresAt: ch.expiresAt }, { status: 202 });
      }
      await consumeFinancialConfirmation({
        userId: payload.userId,
        challengeId: String(c.challengeId),
        token: String(c.token),
        operationType: "WITHDRAWAL",
        amount: body.amount,
        currency,
        destination,
      });
    }

    const idempotencyKey =
      req.headers.get("Idempotency-Key") || req.headers.get("X-Idempotency-Key") || (typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined);

    const result = await submitWithdrawal({
      userId: payload.userId,
      userName: payload.fullName || payload.username,
      role: payload.role,
      currency,
      amount: body.amount,
      method: String(body.method || "Bank Transfer"),
      destination,
      idempotencyKey,
      auditMeta: getClientMeta(req),
    });
    return NextResponse.json({ success: true, idempotentReplay: result.idempotentReplay, data: result.withdrawal, walletBalances: result.walletBalances, lockedBalances: result.lockedBalances });
  } catch (error) {
    return financeErrorResponse(error, "POST /api/finance/withdraw");
  }
}

const PERMISSION_FOR_ACTION: Record<string, string> = {
  APPROVE: "approve_credit_wallet",
  REJECT: "reject_deposit",
  SUBMIT_PAYOUT: "approve_credit_wallet",
  RETRY_PAYOUT: "approve_credit_wallet",
  CONFIRM_MANUAL_PAYOUT: "approve_credit_wallet",
};

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json();
    const reference = String(body.reference || "").trim();
    const action = String(body.action || "").toUpperCase();
    if (!["APPROVE", "REJECT", "CANCEL", "SUBMIT_PAYOUT", "RETRY_PAYOUT", "CONFIRM_MANUAL_PAYOUT"].includes(action)) {
      return NextResponse.json({ success: false, error: "Unsupported action" }, { status: 400 });
    }

    const cookieStore = cookies();
    let actorId = "";
    let actorRole = "";
    if (action === "CANCEL") {
      const adminToken = cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value;
      const userToken = cookieStore.get(AUTH_COOKIE_NAME)?.value;
      if (adminToken) {
        const auth = await requireAdminPermission("payments_deposits", "execute_reimbursements");
        if (!auth.ok) return auth.response;
        actorId = auth.session.userId;
        actorRole = auth.session.role;
      } else if (userToken) {
        const payload = await verifyAuthToken(userToken);
        if (!payload?.userId) return NextResponse.json({ success: false, error: "Invalid session" }, { status: 401 });
        actorId = payload.userId;
        actorRole = payload.role;
      } else {
        return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
      }
    } else {
      const auth = await requireAdminPermission("payments_deposits", PERMISSION_FOR_ACTION[action]);
      if (!auth.ok) return auth.response;
      actorId = auth.session.userId;
      actorRole = auth.session.role;
    }

    const limited = await enforceRequestRateLimit(req, {
      scope: "finance.withdraw_resolve",
      limit: 20,
      windowMs: 60_000,
      account: actorId,
      accountLimit: 10,
      accountWindowMs: 60_000,
    });
    if (limited.response) return limited.response;
    const auditMeta = getClientMeta(req);

    if (action === "SUBMIT_PAYOUT") {
      const r = await submitWithdrawalPayout({ reference, actorId, actorRole });
      return NextResponse.json({ success: true, outcome: r.outcome, data: r.withdrawal });
    }
    if (action === "RETRY_PAYOUT") {
      const w = await retryWithdrawalPayout(reference, actorRole);
      return NextResponse.json({ success: true, data: w });
    }
    if (action === "CONFIRM_MANUAL_PAYOUT") {
      const r = await confirmWithdrawalPayout({
        reference,
        source: "MANUAL",
        evidenceReference: typeof body.evidenceReference === "string" ? body.evidenceReference : undefined,
        evidenceNote: typeof body.evidenceNote === "string" ? body.evidenceNote : undefined,
        actorId,
        actorRole,
        auditMeta,
      });
      return NextResponse.json({ success: true, idempotentReplay: r.idempotentReplay, data: r.withdrawal, walletBalances: r.walletBalances, lockedBalances: r.lockedBalances });
    }

    const result = await resolveWithdrawal({
      reference,
      action: action as "APPROVE" | "REJECT" | "CANCEL",
      actorId,
      actorRole,
      reason: typeof body.reason === "string" ? body.reason : undefined,
      auditMeta,
    });
    return NextResponse.json({ success: true, idempotentReplay: result.idempotentReplay, data: result.withdrawal, walletBalances: result.walletBalances, lockedBalances: result.lockedBalances });
  } catch (error) {
    return financeErrorResponse(error, "PATCH /api/finance/withdraw");
  }
}
