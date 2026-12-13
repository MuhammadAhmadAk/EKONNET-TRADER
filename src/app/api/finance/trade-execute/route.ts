import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifyAuthToken, AUTH_COOKIE_NAME, AUTH_ADMIN_COOKIE_NAME } from "@/lib/jwt";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";
import { requireAdminPermission } from "@/lib/permissionsServer";
import { getClientMeta } from "@/lib/requestMeta";
import { executeAndSettleDirectTrade, executeBilateralTradeSettlement } from "@/lib/finance/tradeSettlementService";
import { createFinancialConfirmation, consumeFinancialConfirmation, confirmationRequired } from "@/lib/finance/transactionConfirmation";
import { financeErrorResponse } from "@/lib/finance/apiErrors";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const userToken = cookieStore.get(AUTH_COOKIE_NAME)?.value;
    const adminToken = cookieStore.get(AUTH_ADMIN_COOKIE_NAME)?.value;
    const body = await req.json();
    const isBilateral = Boolean(body.buyerId && body.sellerId);
    const idempotencyKey =
      req.headers.get("Idempotency-Key") || req.headers.get("X-Idempotency-Key") || (typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined);

    if (isBilateral) {
      if (!adminToken) {
        return NextResponse.json({ success: false, error: "Forbidden: Bilateral settlement requires administrative clearing authorization." }, { status: 403 });
      }
      const auth = await requireAdminPermission("crypto_trading", "execute_direct_settlement");
      if (!auth.ok) return auth.response;
      const limited = await enforceRequestRateLimit(req, {
        scope: "finance.trade_execute",
        limit: 30,
        windowMs: 60_000,
        account: auth.session.userId,
        accountLimit: 15,
        accountWindowMs: 60_000,
      });
      if (limited.response) return limited.response;
      const result = await executeBilateralTradeSettlement({
        tradeId: typeof body.tradeId === "string" ? body.tradeId : undefined,
        buyerId: String(body.buyerId).trim(),
        sellerId: String(body.sellerId).trim(),
        baseAsset: String(body.baseAsset || "BTC"),
        quoteAsset: String(body.quoteAsset || "USD"),
        quantity: body.quantity,
        price: body.price,
        idempotencyKey,
        auditMeta: getClientMeta(req),
      });
      return NextResponse.json({ success: true, idempotentReplay: result.idempotentReplay, data: result.settlement, buyerBalances: result.buyerBalances, sellerBalances: result.sellerBalances });
    }

    if (!userToken) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    const payload = await verifyAuthToken(userToken);
    if (!payload?.userId || payload.role !== "user") {
      return NextResponse.json({ success: false, error: "Valid authenticated customer session required" }, { status: 401 });
    }
    if (body.userId && String(body.userId) !== payload.userId) {
      return NextResponse.json({ success: false, error: "Forbidden: Cannot execute trade on behalf of another user" }, { status: 403 });
    }
    const limited = await enforceRequestRateLimit(req, {
      scope: "finance.trade_execute",
      limit: 30,
      windowMs: 60_000,
      account: payload.userId,
      accountLimit: 15,
      accountWindowMs: 60_000,
    });
    if (limited.response) return limited.response;
    if (body.side !== undefined && body.side !== "BUY" && body.side !== "SELL") {
      return NextResponse.json({ success: false, error: "Trade side must be BUY or SELL" }, { status: 400 });
    }
    const side = body.side === "SELL" ? "SELL" : "BUY";
    const baseAsset = String(body.baseAsset || "BTC");
    const quoteAsset = String(body.quoteAsset || "USD");

    if (confirmationRequired()) {
      const binding = { userId: payload.userId, operationType: "TRADE" as const, amount: body.quantity, currency: baseAsset, destination: `${side}:${quoteAsset}`, extra: String(body.price) };
      const c = body.confirmation;
      if (!c?.challengeId || !c?.token) {
        const ch = await createFinancialConfirmation({ ...binding, email: payload.email || "" });
        return NextResponse.json({ success: true, confirmationRequired: true, challengeId: ch.challengeId, expiresAt: ch.expiresAt }, { status: 202 });
      }
      await consumeFinancialConfirmation({ ...binding, challengeId: String(c.challengeId), token: String(c.token) });
    }

    const result = await executeAndSettleDirectTrade({
      userId: payload.userId,
      userRole: payload.role,
      side,
      baseAsset,
      quoteAsset,
      quantity: body.quantity,
      price: body.price,
      idempotencyKey,
      auditMeta: getClientMeta(req),
    });
    return NextResponse.json({ success: true, idempotentReplay: result.idempotentReplay, data: result.trade, walletBalances: result.walletBalances });
  } catch (error) {
    return financeErrorResponse(error, "POST /api/finance/trade-execute");
  }
}
