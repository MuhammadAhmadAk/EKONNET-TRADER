import { NextRequest, NextResponse } from "next/server";
import { getUserById } from "@/lib/dbService";
import { executeWalletTransfer } from "@/lib/finance/p2pTransferService";
import { getSessionPayload, getAdminSessionPayload } from "@/lib/session";
import { requireAdminPermission } from "@/lib/permissionsServer";
import { getClientMeta } from "@/lib/requestMeta";
import { enforceRequestRateLimit } from "@/lib/rateLimitGuard";
import {
  getAuthoritativeWallet,
  requireAuthoritativeLedgerDb,
  SUPPORTED_WALLET_CURRENCIES,
  FinancialStoreUnavailableError,
  FinancialValidationError,
} from "@/lib/finance/walletService";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const userSession = await getSessionPayload();
    const adminSession = await getAdminSessionPayload();
    const session = adminSession || userSession;

    if (!session) {
      return NextResponse.json(
        { error: "Unauthorized: Please log in to access wallet balances." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const requestedUserId = searchParams.get("userId") || session.userId;
    const includeHistory = searchParams.get("includeHistory") === "true";

    const isAdmin =
      Boolean(adminSession) &&
      (adminSession!.role === "master_admin" ||
        adminSession!.role === "management" ||
        adminSession!.role === "staff");

    // Regular users are strictly quarantined to their own wallet
    if (requestedUserId !== session.userId) {
      if (!isAdmin) {
        return NextResponse.json(
          { error: "Forbidden: You are not authorized to view this wallet." },
          { status: 403 }
        );
      }
      const perm = await requireAdminPermission("users_governance", "view_profiles");
      if (!perm.ok) return perm.response;
    }

    const user = await getUserById(requestedUserId);
    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const authWallet = await getAuthoritativeWallet(user.id, {
      username: user.username,
      legacySeedBalances: user.walletBalances,
    });

    let ledgerHistory: any[] | undefined;
    if (includeHistory) {
      const ledgerDb = await requireAuthoritativeLedgerDb();
      const userAccountTag = `USER_WALLET_${user.id}`;
      ledgerHistory = await ledgerDb
        .collection("ledger_journal")
        .find({
          $or: [
            { userId: user.id },
            { debitAccount: userAccountTag },
            { creditAccount: userAccountTag },
          ],
        })
        .sort({ timestamp: -1 })
        .limit(50)
        .toArray();
    }

    return NextResponse.json({
      success: true,
      data: {
        userId: user.id,
        fullName: user.fullName,
        walletBalances: authWallet.balances,
        lockedBalances: authWallet.lockedBalances,
        authoritativeSource: "ekonnet_ledger.wallets",
        corePairs: SUPPORTED_WALLET_CURRENCIES,
        ...(ledgerHistory ? { ledgerHistory } : {}),
      },
    });
  } catch (error) {
    if (error instanceof FinancialStoreUnavailableError) {
      return NextResponse.json({ error: "Financial store unavailable" }, { status: 503 });
    }
    return NextResponse.json({ error: "Failed to retrieve wallet" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const userSession = await getSessionPayload();
    const adminSession = await getAdminSessionPayload();
    const session = userSession || adminSession;

    if (!session) {
      return NextResponse.json(
        { error: "Unauthorized: Please log in to execute wallet transfers." },
        { status: 401 }
      );
    }

    const limited = await enforceRequestRateLimit(request, {
      scope: "finance.wallet_transfer",
      limit: 15,
      windowMs: 60_000,
      account: session.userId,
      accountLimit: 8,
      accountWindowMs: 10 * 60_000,
    });
    if (limited.response) return limited.response;

    const body = await request.json();
    const { senderId, receiverId, currency, amount } = body;

    if (!receiverId || !currency || typeof amount !== "number") {
      return NextResponse.json(
        { error: "receiverId, currency, and numerical amount are required" },
        { status: 400 }
      );
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json(
        { error: "Transfer amount must be greater than zero." },
        { status: 400 }
      );
    }

    // Security Invariant: Customer can NEVER spend from another user's wallet.
    // Even if senderId is passed, reject spoofing explicitly instead of silently ignoring or allowing staff transfers.
    if (senderId && String(senderId) !== session.userId) {
      if (!adminSession || adminSession.role !== "master_admin") {
        return NextResponse.json(
          { error: "Forbidden: Cannot transfer funds from another user's wallet." },
          { status: 403 }
        );
      }
    }

    // Staff policy (§27.2): Employee staff cannot transfer customer funds or trade
    if (session.role === "staff" || session.role === "management") {
      return NextResponse.json(
        { error: "Forbidden: Staff and management accounts cannot initiate wallet fund transfers." },
        { status: 403 }
      );
    }

    const effectiveSenderId =
      adminSession?.role === "master_admin" && senderId ? String(senderId) : session.userId;

    const upperCurr = String(currency).toUpperCase();
    if (!(SUPPORTED_WALLET_CURRENCIES as readonly string[]).includes(upperCurr)) {
      return NextResponse.json(
        { error: `Currency must be one of: ${SUPPORTED_WALLET_CURRENCIES.join(", ")}` },
        { status: 400 }
      );
    }

    const idempotencyKey =
      request.headers.get("Idempotency-Key") ||
      request.headers.get("X-Idempotency-Key") ||
      (typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined);

    const result = await executeWalletTransfer(
      effectiveSenderId,
      String(receiverId).trim(),
      upperCurr as any,
      amount,
      getClientMeta(request),
      idempotencyKey
    );

    if (!result.success) {
      return NextResponse.json({ error: result.message }, { status: 400 });
    }

    const authWallet = await getAuthoritativeWallet(effectiveSenderId);

    return NextResponse.json({
      success: true,
      message: result.message,
      data: {
        feeCharged: result.feeCharged,
        netAmount: result.netAmount,
        currency: upperCurr,
        remainingBalance: authWallet.balances[upperCurr] ?? 0,
        walletBalances: authWallet.balances,
      },
    });
  } catch (error) {
    if (error instanceof FinancialValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    if (error instanceof FinancialStoreUnavailableError) {
      return NextResponse.json({ error: "Financial store unavailable" }, { status: 503 });
    }
    return NextResponse.json({ error: "Failed to process wallet transfer" }, { status: 500 });
  }
}
