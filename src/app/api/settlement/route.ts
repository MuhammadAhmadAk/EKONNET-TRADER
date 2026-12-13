import { NextResponse } from "next/server";
import { getSettlementOffers, createAuditLog } from "@/lib/dbService";
import { createSettlementOffer, advanceSettlementState } from "@/lib/finance/p2pTransferService";
import { getSessionPayload, getAdminSessionPayload } from "@/lib/session";
import { getClientMeta } from "@/lib/requestMeta";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";
import { FinancialValidationError, FinancialStoreUnavailableError } from "@/lib/finance/walletService";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const offers = await getSettlementOffers();
    return NextResponse.json({
      success: true,
      data: offers
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to fetch settlement trades" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSessionPayload();
    if (!session) {
      return NextResponse.json(
        { error: "Unauthorized: Please log in to create settlement offers." },
        { status: 401 }
      );
    }

    const limited = await enforceRequestRateLimit(request, {
      scope: "settlement.create",
      limit: 15,
      windowMs: 60_000,
      account: session.userId,
      accountLimit: 8,
      accountWindowMs: 10 * 60_000,
    });
    if (limited.response) return limited.response;

    const body = await request.json();
    const { 
      offerType, 
      cryptoSymbol, 
      fiatCurrency = "USD", 
      amount, 
      pricePerUnit, 
      paymentRail 
    } = body;

    if (!offerType || !cryptoSymbol || !amount || !pricePerUnit || !paymentRail) {
      return NextResponse.json({ error: "Missing required offer fields" }, { status: 400 });
    }

    const totalFiat = Number((amount * pricePerUnit).toFixed(2));
    const creatorId = session.userId;
    const creatorName = session.fullName || session.username || "Trader";

    const newOffer = await createSettlementOffer({
      offerType,
      creatorId,
      creatorName,
      cryptoSymbol,
      fiatCurrency,
      amount,
      pricePerUnit,
      totalFiat,
      paymentRail
    });

    const meta = getClientMeta(request);
    await createAuditLog({
      userId: creatorId,
      userName: creatorName,
      role: session.role,
      actionType: "SETTLEMENT",
      description: `Offer created: ${offerType} ${amount} ${cryptoSymbol} at ${pricePerUnit} USD via ${paymentRail}`,
      ipAddress: meta.ip,
      location: `Direct Clearing P2P Desk · ${meta.country}`,
      status: "SUCCESS"
    });

    return NextResponse.json({
      success: true,
      message: "Direct milestone settlement offer listed successfully.",
      data: newOffer
    }, { status: 201 });
  } catch (error: any) {
    if (error instanceof FinancialValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    if (error instanceof FinancialStoreUnavailableError) {
      return NextResponse.json({ error: "Financial store unavailable" }, { status: 503 });
    }
    return NextResponse.json({ error: error?.message || "Failed to create settlement offer" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const userSession = await getSessionPayload();
    const adminSession = await getAdminSessionPayload();
    const session = userSession || adminSession;
    if (!session) {
      return NextResponse.json(
        { error: "Unauthorized: Please log in to advance settlement state." },
        { status: 401 }
      );
    }

    const limited = await enforceRequestRateLimit(request, {
      scope: "settlement.advance",
      limit: 30,
      windowMs: 60_000,
      account: session.userId,
      accountLimit: 15,
      accountWindowMs: 60_000,
    });
    if (limited.response) return limited.response;

    const body = await request.json();
    const { offerId, action } = body;

    if (!offerId || !action) {
      return NextResponse.json({ error: "offerId and action are required" }, { status: 400 });
    }

    const validActions = ["lock", "confirm_payment", "release", "dispute", "cancel"];
    if (!validActions.includes(action)) {
      return NextResponse.json({ error: `Action must be one of: ${validActions.join(", ")}` }, { status: 400 });
    }

    const actorId = session.userId;
    const actorName = session.fullName || session.username || "Trader";

    const result = await advanceSettlementState(offerId, action, actorId, actorName, session.role);

    if (!result.success) {
      return NextResponse.json({ error: result.message }, { status: 400 });
    }

    const meta = getClientMeta(request);
    await createAuditLog({
      userId: actorId,
      userName: actorName,
      role: session.role,
      actionType: "SETTLEMENT",
      description: `Settlement action '${action}' executed on trade ${offerId}`,
      ipAddress: meta.ip,
      location: `Smart Settlement Ledger · ${meta.country}`,
      status: "SUCCESS"
    });

    return NextResponse.json({
      success: true,
      message: result.message,
      data: result.offer
    });
  } catch (error: any) {
    if (error instanceof FinancialValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    if (error instanceof FinancialStoreUnavailableError) {
      return NextResponse.json({ error: "Financial store unavailable" }, { status: 503 });
    }
    return NextResponse.json({ error: error?.message || "Failed to advance settlement state" }, { status: 500 });
  }
}
