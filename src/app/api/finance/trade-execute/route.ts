import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDatabase } from "@/lib/mongodb";
import { verifyAuthToken, AUTH_COOKIE_NAME } from "@/lib/jwt";
import { getPlatformInventory, recordInventoryMovement, roundAsset } from "@/lib/finance/inventoryService";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const cookieStore = cookies();
    const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;
    if (!token) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const payload = await verifyAuthToken(token);
    if (!payload?.userId) {
      return NextResponse.json({ success: false, error: "Invalid session" }, { status: 401 });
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

    const body = await req.json();
    const side = body.side === "SELL" ? "SELL" : "BUY";
    const baseAsset = String(body.baseAsset || "BTC").toUpperCase();
    const quoteAsset = String(body.quoteAsset || "USD").toUpperCase();
    const quantity = Number(body.quantity);
    const price = Number(body.price);

    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(price) || price <= 0) {
      return NextResponse.json({ success: false, error: "Valid positive quantity and price required" }, { status: 400 });
    }

    const grossQuote = roundAsset(quantity * price, quoteAsset);
    const fee = roundAsset(grossQuote * 0.0015, quoteAsset); // 0.15% trading fee
    const netQuote = side === "BUY" ? roundAsset(grossQuote + fee, quoteAsset) : roundAsset(grossQuote - fee, quoteAsset);

    // Internal-first inventory check for BUY
    if (side === "BUY") {
      const inv = await getPlatformInventory();
      const assetInv = inv.find((i) => i.asset === baseAsset);
      const available = assetInv ? assetInv.available : 0;

      if (available < quantity) {
        return NextResponse.json(
          {
            success: false,
            error: `Insufficient internal ${baseAsset} inventory (${available} available, ${quantity} requested) and no live external CEX liquidity connector is configured.`,
            shortfall: roundAsset(quantity - available, baseAsset),
            liquiditySource: "INTERNAL_ONLY",
          },
          { status: 409 }
        );
      }
    }

    const db = await getDatabase();
    if (!db) {
      return NextResponse.json({ success: false, error: "Database unavailable" }, { status: 503 });
    }

    const txRef = `TRD-${Date.now().toString().slice(-8)}`;
    const now = new Date().toISOString();

    await recordInventoryMovement({
      asset: baseAsset,
      assetType: ["USD", "EUR", "GBP", "AUD", "CAD"].includes(baseAsset) ? "forex" : "crypto",
      movementType: side === "BUY" ? "USER_BUY" : "USER_SELL",
      quantity,
      referenceId: txRef,
      actorId: payload.userId,
    });

    await db.collection("audit_logs").insertOne({
      actorId: payload.userId,
      actorRole: payload.role || "user",
      action: `TRADE_${side}_EXECUTED`,
      details: `${side} ${quantity} ${baseAsset} @ ${price} ${quoteAsset} (Fee: ${fee} ${quoteAsset})`,
      timestamp: now,
    });

    return NextResponse.json({
      success: true,
      data: {
        reference: txRef,
        side,
        baseAsset,
        quoteAsset,
        quantity,
        price,
        fee,
        netQuote,
        liquiditySource: "INTERNAL_INVENTORY",
        status: "COMPLETED",
        executedAt: now,
      },
    });
  } catch (error) {
    console.error("POST /api/finance/trade-execute error:", error);
    return NextResponse.json({ success: false, error: "Trade execution failed" }, { status: 500 });
  }
}
