import type { Db } from "mongodb";
import {
  requireAuthoritativeLedgerDb,
  normalizeCurrency,
  validatePositiveAmountMinor,
  roundFinancialAmount,
  debitWalletIdempotent,
  creditWalletIdempotent,
  resolveLockedFundsIdempotent,
  recordLedgerEntry,
  getAuthoritativeWallet,
  maybeTriggerFailureHook,
  FinancialValidationError,
} from "./walletService";
import type {
  SupportedWalletCurrency,
  WalletBalancesMap,
} from "./walletService";
import { getDatabase } from "../mongodb";
import { createAuditLog } from "../dbService";
import { fromMinor, notionalMinor, MoneyError, assertWithinLimits } from "./money";
import { quoteFee, feeSnapshot } from "./feePolicy";
import { registerOperation, completeOperation, operationIdFor } from "./financialOperations";

export interface DirectTradeRecord {
  reference: string;
  idempotencyKey?: string;
  userId: string;
  side: "BUY" | "SELL";
  baseAsset: SupportedWalletCurrency;
  quoteAsset: SupportedWalletCurrency;
  quantity: number;
  price: number;
  grossQuote: number;
  fee: number;
  netQuote: number;
  liquiditySource: "INTERNAL_INVENTORY";
  status: "SETTLING" | "COMPLETED" | "FAILED";
  debitJournalId?: string;
  creditJournalId?: string;
  feeJournalId?: string;
  failureReason?: string;
  feePolicyId?: string;
  feePolicyVersion?: number;
  feeRateMicros?: number;
  feeRounding?: string;
  priceText?: string;
  createdAt: string;
  executedAt?: string;
}

/**
 * DEF-003 Remediation (Part A): Direct Platform Inventory Trade Execution & Settlement
 *
 * Financial invariant (0.15% trading fee per §19 and existing `trade-execute` contract):
 * - When Customer BUYS `quantity` of `baseAsset` at `price` in `quoteAsset`:
 *   - `grossQuote = round(quantity * price)`
 *   - `fee = round(grossQuote * 0.0015)`
 *   - `totalQuoteDebit = round(grossQuote + fee)`
 *   - Platform Inventory `available` of `baseAsset` is atomically decremented (`available >= quantity`).
 *   - Customer `quoteAsset` balance is atomically debited by `totalQuoteDebit`.
 *   - Customer `baseAsset` balance is atomically credited by `quantity`.
 *   - Ledger journals record:
 *     1. `USER_WALLET_<userId>` -> `PLATFORM_INVENTORY_TREASURY_<quoteAsset>` (`grossQuote`)
 *     2. `USER_WALLET_<userId>` -> `PLATFORM_FEE_REVENUE_<quoteAsset>` (`fee`)
 *     3. `PLATFORM_INVENTORY_TREASURY_<baseAsset>` -> `USER_WALLET_<userId>` (`quantity`)
 *
 * - When Customer SELLS `quantity` of `baseAsset` at `price` in `quoteAsset`:
 *   - `grossQuote = round(quantity * price)`
 *   - `fee = round(grossQuote * 0.0015)`
 *   - `netQuoteCredit = round(grossQuote - fee)`
 *   - Customer `baseAsset` balance is atomically debited by `quantity`.
 *   - Platform Inventory `available` of `baseAsset` is atomically incremented by `quantity`.
 *   - Customer `quoteAsset` balance is atomically credited by `netQuoteCredit`.
 *   - Ledger journals record:
 *     1. `USER_WALLET_<userId>` -> `PLATFORM_INVENTORY_TREASURY_<baseAsset>` (`quantity`)
 *     2. `PLATFORM_INVENTORY_TREASURY_<quoteAsset>` -> `USER_WALLET_<userId>` (`netQuoteCredit`)
 *     3. `PLATFORM_INVENTORY_TREASURY_<quoteAsset>` -> `PLATFORM_FEE_REVENUE_<quoteAsset>` (`fee`)
 *
 * Trade status becomes `COMPLETED` ONLY after all wallet, inventory, and ledger steps succeed.
 * If interrupted mid-settlement, retrying with the same `idempotencyKey` safely completes remaining idempotent legs!
 */
export async function executeAndSettleDirectTrade(params: {
  userId: string;
  userRole?: string;
  side: "BUY" | "SELL";
  baseAsset: string;
  quoteAsset: string;
  quantity: unknown;
  price: unknown;
  idempotencyKey?: string;
  auditMeta?: { ip: string; country: string };
  ledgerDb?: Db;
  inventoryDb?: Db;
}): Promise<{
  trade: DirectTradeRecord;
  walletBalances: WalletBalancesMap;
  idempotentReplay: boolean;
}> {
  if (!params.userId) {
    throw new FinancialValidationError("Authenticated userId is required.", 401);
  }
  if (params.side !== "BUY" && params.side !== "SELL") {
    throw new FinancialValidationError("Trade side must be BUY or SELL.", 400);
  }

  const baseAsset = normalizeCurrency(params.baseAsset);
  const quoteAsset = normalizeCurrency(params.quoteAsset);
  if (baseAsset === quoteAsset) {
    throw new FinancialValidationError("baseAsset and quoteAsset must be distinct currencies.", 400);
  }

  const quantityMinor = validatePositiveAmountMinor(params.quantity, baseAsset, "TRADE");
  const quantity = Number(fromMinor(quantityMinor, baseAsset));
  let grossMinor: bigint;
  try {
    grossMinor = notionalMinor(quantityMinor, baseAsset, params.price as number | string, quoteAsset, "HALF_UP");
    assertWithinLimits(grossMinor, quoteAsset, "TRADE");
  } catch (e) {
    if (e instanceof MoneyError) throw new FinancialValidationError(e.message, 400, e.code);
    throw e;
  }
  const priceText = String(params.price);
  const price = Number(priceText);
  const grossQuote = Number(fromMinor(grossMinor, quoteAsset));

  const ledgerDb = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const invDb = params.inventoryDb || (await getDatabase()) || ledgerDb;
  const tradesCol = ledgerDb.collection<DirectTradeRecord>("trades");

  const feeQuote = await quoteFee("TRADE", quoteAsset, grossMinor, ledgerDb);
  const fee = Number(fromMinor(feeQuote.feeMinor, quoteAsset));
  const netMinor = params.side === "BUY" ? grossMinor + feeQuote.feeMinor : grossMinor - feeQuote.feeMinor;
  if (netMinor <= 0n) throw new FinancialValidationError("Net quote proceeds after fee must be positive.", 400);
  const netQuote = Number(fromMinor(netMinor, quoteAsset));

  const scopedIdemKey = params.idempotencyKey
    ? `TRADE:${params.userId}:${String(params.idempotencyKey).trim()}`
    : undefined;

  if (scopedIdemKey) {
    const existing = await tradesCol.findOne({ idempotencyKey: scopedIdemKey });
    if (existing) {
      if (existing.status === "SETTLING") {
        return settleDirectTradeRecord(existing, ledgerDb, invDb, params.auditMeta);
      }
      if (existing.status === "COMPLETED") {
        const wallet = await getAuthoritativeWallet(params.userId, { ledgerDb });
        return {
          trade: existing,
          walletBalances: wallet.balances,
          idempotentReplay: true,
        };
      }
    }
  }

  // Pre-flight check on buyer funds / inventory before creating trade draft
  const currentWallet = await getAuthoritativeWallet(params.userId, { ledgerDb });
  if (params.side === "BUY") {
    const availQuote = currentWallet.balances[quoteAsset] ?? 0;
    if (availQuote < netQuote) {
      throw new FinancialValidationError(
        `Insufficient ${quoteAsset} balance for BUY order. Required (incl. fee): ${netQuote}, Available: ${availQuote}`,
        409
      );
    }
    const invRow = await invDb.collection("platform_inventory").findOne({ asset: baseAsset });
    const availInv = Number(invRow?.available || 0);
    if (availInv < quantity) {
      const err: any = new FinancialValidationError(
        `Insufficient internal ${baseAsset} inventory (${availInv} available, ${quantity} requested) and no live external CEX liquidity connector is configured.`,
        409
      );
      err.shortfall = roundFinancialAmount(quantity - availInv, baseAsset);
      err.liquiditySource = "INTERNAL_ONLY";
      throw err;
    }
  } else {
    const availBase = currentWallet.balances[baseAsset] ?? 0;
    if (availBase < quantity) {
      throw new FinancialValidationError(
        `Insufficient ${baseAsset} balance for SELL order. Required: ${quantity}, Available: ${availBase}`,
        409
      );
    }
  }

  const now = new Date().toISOString();
  const reference = `TRD-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

  const draftTrade: DirectTradeRecord = {
    reference,
    ...(scopedIdemKey ? { idempotencyKey: scopedIdemKey } : {}),
    userId: params.userId,
    side: params.side,
    baseAsset,
    quoteAsset,
    quantity,
    price,
    grossQuote,
    fee,
    netQuote,
    priceText,
    ...feeSnapshot(feeQuote),
    liquiditySource: "INTERNAL_INVENTORY",
    status: "SETTLING",
    createdAt: now,
  };

  await registerOperation(
    { type: "TRADE_DIRECT", referenceId: reference, userId: params.userId, currency: quoteAsset, amountMinor: netMinor, idempotencyKey: scopedIdemKey, payload: { reference } },
    ledgerDb
  );
  try {
    await tradesCol.insertOne(draftTrade);
  } catch (err: any) {
    if (err?.code === 11000 && scopedIdemKey) {
      const existing = await tradesCol.findOne({ idempotencyKey: scopedIdemKey });
      if (existing) {
        if (existing.status === "SETTLING") {
          return settleDirectTradeRecord(existing, ledgerDb, invDb, params.auditMeta);
        }
        const wallet = await getAuthoritativeWallet(params.userId, { ledgerDb });
        return { trade: existing, walletBalances: wallet.balances, idempotentReplay: true };
      }
    }
    throw err;
  }

  return settleDirectTradeRecord(draftTrade, ledgerDb, invDb, params.auditMeta);
}

async function settleDirectTradeRecord(
  trade: DirectTradeRecord,
  ledgerDb: Db,
  invDb: Db,
  auditMeta?: { ip: string; country: string }
): Promise<{
  trade: DirectTradeRecord;
  walletBalances: WalletBalancesMap;
  idempotentReplay: boolean;
}> {
  const tradesCol = ledgerDb.collection<DirectTradeRecord>("trades");
  const invCol = invDb.collection("platform_inventory");
  const movCol = invDb.collection("inventory_movements");

  const debitOpKey = `TRADE_DEBIT:${trade.reference}`;
  const invOpKey = `TRADE_INV:${trade.reference}`;
  const creditOpKey = `TRADE_CREDIT:${trade.reference}`;
  const feeOpKey = `TRADE_FEE:${trade.reference}`;

  if (trade.side === "BUY") {
    // Step 1: Atomically claim platform inventory (`available >= quantity`) once per `invOpKey`
    const existingMov = await movCol.findOne({ operationKey: invOpKey });
    if (!existingMov) {
      const invClaim = await invCol.findOneAndUpdate(
        {
          asset: trade.baseAsset,
          available: { $gte: trade.quantity },
          appliedOperations: { $ne: invOpKey },
        },
        {
          $inc: { totalOwned: -trade.quantity, available: -trade.quantity },
          $push: { appliedOperations: invOpKey } as any,
          $set: { updatedAt: new Date().toISOString() },
        },
        { returnDocument: "after" }
      );

      if (!invClaim) {
        const recheck = await invCol.findOne({ asset: trade.baseAsset });
        if (!recheck?.appliedOperations?.includes(invOpKey)) {
          await tradesCol.updateOne(
            { reference: trade.reference },
            { $set: { status: "FAILED", failureReason: "Insufficient platform inventory at settlement" } }
          );
          const avail = Number(recheck?.available || 0);
          const err: any = new FinancialValidationError(
            `Insufficient internal ${trade.baseAsset} inventory (${avail} available, ${trade.quantity} requested).`,
            409
          );
          err.shortfall = roundFinancialAmount(Math.max(0, trade.quantity - avail), trade.baseAsset);
          err.liquiditySource = "INTERNAL_ONLY";
          throw err;
        }
      }

      await movCol.insertOne({
        operationKey: invOpKey,
        asset: trade.baseAsset,
        assetType: ["USD", "EUR", "GBP", "AUD", "CAD"].includes(trade.baseAsset) ? "forex" : "crypto",
        movementType: "USER_BUY",
        quantity: trade.quantity,
        referenceId: trade.reference,
        actorId: trade.userId,
        createdAt: new Date().toISOString(),
      });
    }

    // Step 2: Atomically debit buyer's quote currency (`grossQuote + fee`)
    try {
      await debitWalletIdempotent({
        userId: trade.userId,
        currency: trade.quoteAsset,
        amount: trade.netQuote,
        operationKey: debitOpKey,
        ledgerDb,
      });
    } catch (debitErr: any) {
      // Compensate reserved inventory ONLY if buyer debit did NOT apply
      const wCheck = await getAuthoritativeWallet(trade.userId, { ledgerDb });
      if (!wCheck.appliedOperations?.includes(debitOpKey)) {
        const compKey = `TRADE_INV_COMPENSATE:${trade.reference}`;
        await invCol.updateOne(
          { asset: trade.baseAsset, appliedOperations: { $ne: compKey } },
          {
            $inc: { totalOwned: trade.quantity, available: trade.quantity },
            $push: { appliedOperations: compKey } as any,
            $set: { updatedAt: new Date().toISOString() },
          }
        );
        await tradesCol.updateOne(
          { reference: trade.reference },
          { $set: { status: "FAILED", failureReason: debitErr?.message || "Buyer debit failed" } }
        );
      }
      throw debitErr;
    }

    // Step 3: Atomically credit buyer's base asset (`quantity`)
    const { wallet: finalWallet } = await creditWalletIdempotent({
      userId: trade.userId,
      currency: trade.baseAsset,
      amount: trade.quantity,
      operationKey: creditOpKey,
      ledgerDb,
    });

    maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");

    // Step 4: Record balanced double-entry journals
    const { entry: debitJournal } = await recordLedgerEntry(
      {
        operationKey: debitOpKey,
        transactionType: "TRADE_SETTLEMENT",
        debitAccount: `USER_WALLET_${trade.userId}`,
        creditAccount: `PLATFORM_INVENTORY_TREASURY_${trade.quoteAsset}`,
        amount: trade.grossQuote,
        currency: trade.quoteAsset,
        referenceId: trade.reference,
        userId: trade.userId,
        description: `Direct BUY settlement quote leg: ${trade.quantity} ${trade.baseAsset} @ ${trade.price} ${trade.quoteAsset}`,
      },
      ledgerDb
    );

    const { entry: creditJournal } = await recordLedgerEntry(
      {
        operationKey: creditOpKey,
        transactionType: "TRADE_SETTLEMENT",
        debitAccount: `PLATFORM_INVENTORY_TREASURY_${trade.baseAsset}`,
        creditAccount: `USER_WALLET_${trade.userId}`,
        amount: trade.quantity,
        currency: trade.baseAsset,
        referenceId: trade.reference,
        userId: trade.userId,
        description: `Direct BUY settlement base leg: credited ${trade.quantity} ${trade.baseAsset}`,
      },
      ledgerDb
    );

    let feeJournalId: string | undefined;
    if (trade.fee > 0) {
      const { entry: feeJournal } = await recordLedgerEntry(
        {
          operationKey: feeOpKey,
          transactionType: "PLATFORM_FEE",
          debitAccount: `USER_WALLET_${trade.userId}`,
          creditAccount: `PLATFORM_FEE_REVENUE_${trade.quoteAsset}`,
          amount: trade.fee,
          currency: trade.quoteAsset,
          referenceId: trade.reference,
          userId: trade.userId,
          description: `Direct BUY 0.15% trading fee (${trade.fee} ${trade.quoteAsset})`,
        },
        ledgerDb
      );
      feeJournalId = feeJournal.id;
    }

    maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");

    const executedAt = new Date().toISOString();
    await tradesCol.updateOne(
      { reference: trade.reference },
      {
        $set: {
          status: "COMPLETED",
          debitJournalId: debitJournal.id,
          creditJournalId: creditJournal.id,
          ...(feeJournalId ? { feeJournalId } : {}),
          executedAt,
        },
      }
    );

    const completed: DirectTradeRecord = {
      ...trade,
      status: "COMPLETED",
      debitJournalId: debitJournal.id,
      creditJournalId: creditJournal.id,
      ...(feeJournalId ? { feeJournalId } : {}),
      executedAt,
    };

    await completeOperation(operationIdFor("TRADE_DIRECT", trade.reference), { journalIds: [debitJournal.id, creditJournal.id] }, ledgerDb);
    await createAuditLog({
      userId: trade.userId,
      userName: trade.userId,
      role: "user",
      actionType: "TRADE_EXEC",
      description: `BUY ${trade.quantity} ${trade.baseAsset} @ ${trade.price} ${trade.quoteAsset} settled (Total debit: ${trade.netQuote} ${trade.quoteAsset}, Fee: ${trade.fee})`,
      ipAddress: auditMeta?.ip || "Unknown",
      location: `Spot Settlement Engine · ${auditMeta?.country || "Unknown"}`,
      status: "SUCCESS",
    });

    return { trade: completed, walletBalances: finalWallet.balances, idempotentReplay: false };
  } else {
    // SELL flow
    // Step 1: Atomically debit seller's base asset (`quantity`)
    try {
      await debitWalletIdempotent({
        userId: trade.userId,
        currency: trade.baseAsset,
        amount: trade.quantity,
        operationKey: debitOpKey,
        ledgerDb,
      });
    } catch (debitErr: any) {
      const wCheck = await getAuthoritativeWallet(trade.userId, { ledgerDb });
      if (!wCheck.appliedOperations?.includes(debitOpKey)) {
        await tradesCol.updateOne(
          { reference: trade.reference },
          { $set: { status: "FAILED", failureReason: debitErr?.message || "Seller debit failed" } }
        );
      }
      throw debitErr;
    }

    // Step 2: Increment platform inventory idempotently
    const existingMov = await movCol.findOne({ operationKey: invOpKey });
    if (!existingMov) {
      const assetType = ["USD", "EUR", "GBP", "AUD", "CAD"].includes(trade.baseAsset) ? "forex" : "crypto";
      await invCol.updateOne(
        { asset: trade.baseAsset, appliedOperations: { $ne: invOpKey } },
        {
          $inc: { totalOwned: trade.quantity, available: trade.quantity },
          $push: { appliedOperations: invOpKey } as any,
          $set: { asset: trade.baseAsset, assetType, updatedAt: new Date().toISOString() },
        },
        { upsert: true }
      );
      await movCol.insertOne({
        operationKey: invOpKey,
        asset: trade.baseAsset,
        assetType,
        movementType: "USER_SELL",
        quantity: trade.quantity,
        referenceId: trade.reference,
        actorId: trade.userId,
        createdAt: new Date().toISOString(),
      });
    }

    // Step 3: Atomically credit seller's quote proceeds (`grossQuote - fee`)
    const { wallet: finalWallet } = await creditWalletIdempotent({
      userId: trade.userId,
      currency: trade.quoteAsset,
      amount: trade.netQuote,
      operationKey: creditOpKey,
      ledgerDb,
    });

    maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");

    // Step 4: Record balanced double-entry journals
    const { entry: debitJournal } = await recordLedgerEntry(
      {
        operationKey: debitOpKey,
        transactionType: "TRADE_SETTLEMENT",
        debitAccount: `USER_WALLET_${trade.userId}`,
        creditAccount: `PLATFORM_INVENTORY_TREASURY_${trade.baseAsset}`,
        amount: trade.quantity,
        currency: trade.baseAsset,
        referenceId: trade.reference,
        userId: trade.userId,
        description: `Direct SELL settlement base leg: ${trade.quantity} ${trade.baseAsset} @ ${trade.price} ${trade.quoteAsset}`,
      },
      ledgerDb
    );

    const { entry: creditJournal } = await recordLedgerEntry(
      {
        operationKey: creditOpKey,
        transactionType: "TRADE_SETTLEMENT",
        debitAccount: `PLATFORM_INVENTORY_TREASURY_${trade.quoteAsset}`,
        creditAccount: `USER_WALLET_${trade.userId}`,
        amount: trade.netQuote,
        currency: trade.quoteAsset,
        referenceId: trade.reference,
        userId: trade.userId,
        description: `Direct SELL settlement proceeds leg: credited ${trade.netQuote} ${trade.quoteAsset}`,
      },
      ledgerDb
    );

    let feeJournalId: string | undefined;
    if (trade.fee > 0) {
      const { entry: feeJournal } = await recordLedgerEntry(
        {
          operationKey: feeOpKey,
          transactionType: "PLATFORM_FEE",
          debitAccount: `PLATFORM_INVENTORY_TREASURY_${trade.quoteAsset}`,
          creditAccount: `PLATFORM_FEE_REVENUE_${trade.quoteAsset}`,
          amount: trade.fee,
          currency: trade.quoteAsset,
          referenceId: trade.reference,
          userId: trade.userId,
          description: `Direct SELL 0.15% trading fee (${trade.fee} ${trade.quoteAsset})`,
        },
        ledgerDb
      );
      feeJournalId = feeJournal.id;
    }

    maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");

    const executedAt = new Date().toISOString();
    await tradesCol.updateOne(
      { reference: trade.reference },
      {
        $set: {
          status: "COMPLETED",
          debitJournalId: debitJournal.id,
          creditJournalId: creditJournal.id,
          ...(feeJournalId ? { feeJournalId } : {}),
          executedAt,
        },
      }
    );

    const completed: DirectTradeRecord = {
      ...trade,
      status: "COMPLETED",
      debitJournalId: debitJournal.id,
      creditJournalId: creditJournal.id,
      ...(feeJournalId ? { feeJournalId } : {}),
      executedAt,
    };

    await completeOperation(operationIdFor("TRADE_DIRECT", trade.reference), { journalIds: [debitJournal.id, creditJournal.id] }, ledgerDb);
    await createAuditLog({
      userId: trade.userId,
      userName: trade.userId,
      role: "user",
      actionType: "TRADE_EXEC",
      description: `SELL ${trade.quantity} ${trade.baseAsset} @ ${trade.price} ${trade.quoteAsset} settled (Net proceeds: ${trade.netQuote} ${trade.quoteAsset}, Fee: ${trade.fee})`,
      ipAddress: auditMeta?.ip || "Unknown",
      location: `Spot Settlement Engine · ${auditMeta?.country || "Unknown"}`,
      status: "SUCCESS",
    });

    return { trade: completed, walletBalances: finalWallet.balances, idempotentReplay: false };
  }
}

/**
 * DEF-003 Remediation (Part B): Buyer <-> Seller Bilateral Trade & P2P Escrow Settlement
 *
 * Supports two documented modes in EKONNET:
 * 1. **On-Wallet Bilateral Trade Settlement (`executeBilateralTradeSettlement`)**:
 *    Settles both buyer and seller wallets on-platform:
 *    - Buyer pays `grossQuote` (plus optional buyer fee if configured; default 0.15% platform fee deducted from seller proceeds per standard exchange settlement or split clearly).
 *    - Specifically:
 *      - Buyer debited `grossQuote` in `quoteAsset` -> Buyer credited `quantity` in `baseAsset`.
 *      - Seller debited `quantity` in `baseAsset` -> Seller credited `netSellerQuote = grossQuote - fee` in `quoteAsset`.
 *      - Platform Fee Revenue credited `fee = 0.15% of grossQuote` in `quoteAsset`.
 *      - Total `quoteAsset` out of Buyer (`grossQuote`) == Seller Proceeds (`grossQuote - fee`) + Platform Fee (`fee`).
 *      - Total `baseAsset` out of Seller (`quantity`) == Buyer Credit (`quantity`).
 *
 * 2. **P2P Direct Fiat-Rail Escrow Settlement (`/api/settlement`)**:
 *    - `createSettlementOffer` (SELL offer): Seller locks `amount` of `cryptoSymbol` into `lockedBalances` (`P2P_ESCROW_LOCK`).
 *    - `lock` (BUY offer): When a seller locks onto a buyer's BUY offer, Seller locks `amount` of `cryptoSymbol` into `lockedBalances`.
 *    - `release`: Authorized strictly by the Seller (or Admin in dispute resolution). Consumes Seller's locked crypto, deducts 0.15% crypto fee to `PLATFORM_FEE_REVENUE`, and credits net crypto to Buyer's wallet! (Fiat was sent directly over external payment rail per `paymentRail`, confirmed by seller before release).
 *    - `cancel`: Releases locked crypto back to Seller's spendable balance.
 */
export interface BilateralTradeSettlementRecord {
  reference: string;
  idempotencyKey?: string;
  buyerId: string;
  sellerId: string;
  baseAsset: SupportedWalletCurrency;
  quoteAsset: SupportedWalletCurrency;
  quantity: number;
  price: number;
  grossQuote: number;
  fee: number;
  sellerNetProceeds: number;
  status: "SETTLING" | "COMPLETED" | "FAILED";
  journalIds?: string[];
  failureReason?: string;
  feePolicyId?: string;
  feePolicyVersion?: number;
  feeRateMicros?: number;
  feeRounding?: string;
  priceText?: string;
  createdAt: string;
  settledAt?: string;
}

export async function executeBilateralTradeSettlement(params: {
  tradeId?: string;
  buyerId: string;
  sellerId: string;
  baseAsset: string;
  quoteAsset: string;
  quantity: unknown;
  price: unknown;
  idempotencyKey?: string;
  auditMeta?: { ip: string; country: string };
  ledgerDb?: Db;
}): Promise<{
  settlement: BilateralTradeSettlementRecord;
  buyerBalances: WalletBalancesMap;
  sellerBalances: WalletBalancesMap;
  idempotentReplay: boolean;
}> {
  if (!params.buyerId || !params.sellerId) {
    throw new FinancialValidationError("Both buyerId and sellerId are required.", 400);
  }
  if (params.buyerId === params.sellerId) {
    throw new FinancialValidationError("Self-trading between identical buyerId and sellerId is prohibited.", 400);
  }

  const baseAsset = normalizeCurrency(params.baseAsset);
  const quoteAsset = normalizeCurrency(params.quoteAsset);
  if (baseAsset === quoteAsset) {
    throw new FinancialValidationError("baseAsset and quoteAsset must be distinct.", 400);
  }

  const quantityMinor = validatePositiveAmountMinor(params.quantity, baseAsset, "TRADE");
  const quantity = Number(fromMinor(quantityMinor, baseAsset));
  let grossMinor: bigint;
  try {
    grossMinor = notionalMinor(quantityMinor, baseAsset, params.price as number | string, quoteAsset, "HALF_UP");
    assertWithinLimits(grossMinor, quoteAsset, "TRADE");
  } catch (e) {
    if (e instanceof MoneyError) throw new FinancialValidationError(e.message, 400, e.code);
    throw e;
  }
  const priceText = String(params.price);
  const price = Number(priceText);
  const grossQuote = Number(fromMinor(grossMinor, quoteAsset));

  const ledgerDb = await requireAuthoritativeLedgerDb(params.ledgerDb);
  const feeQuote = await quoteFee("TRADE", quoteAsset, grossMinor, ledgerDb);
  const fee = Number(fromMinor(feeQuote.feeMinor, quoteAsset));
  const sellerNetMinor = grossMinor - feeQuote.feeMinor;
  if (sellerNetMinor <= 0n) throw new FinancialValidationError("Seller net proceeds after fee must be positive.", 400);
  const sellerNetProceeds = Number(fromMinor(sellerNetMinor, quoteAsset));
  const tradesCol = ledgerDb.collection<BilateralTradeSettlementRecord>("trades");

  const effectiveIdemKey = params.idempotencyKey
    ? `BILATERAL:${String(params.idempotencyKey).trim()}`
    : params.tradeId
    ? `BILATERAL:${String(params.tradeId).trim()}`
    : undefined;

  if (effectiveIdemKey) {
    const existing = await tradesCol.findOne({ idempotencyKey: effectiveIdemKey });
    if (existing) {
      if (existing.status === "SETTLING") {
        return finalizeBilateralSettlement(existing, ledgerDb, params.auditMeta);
      }
      if (existing.status === "COMPLETED") {
        const [bWallet, sWallet] = await Promise.all([
          getAuthoritativeWallet(existing.buyerId, { ledgerDb }),
          getAuthoritativeWallet(existing.sellerId, { ledgerDb }),
        ]);
        return {
          settlement: existing,
          buyerBalances: bWallet.balances,
          sellerBalances: sWallet.balances,
          idempotentReplay: true,
        };
      }
    }
  }

  const reference =
    params.tradeId?.trim() ||
    `STL-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

  const existingByRef = await tradesCol.findOne({ reference });
  if (existingByRef) {
    if (existingByRef.status === "SETTLING") {
      return finalizeBilateralSettlement(existingByRef, ledgerDb, params.auditMeta);
    }
    if (existingByRef.status === "COMPLETED") {
      const [bWallet, sWallet] = await Promise.all([
        getAuthoritativeWallet(existingByRef.buyerId, { ledgerDb }),
        getAuthoritativeWallet(existingByRef.sellerId, { ledgerDb }),
      ]);
      return {
        settlement: existingByRef,
        buyerBalances: bWallet.balances,
        sellerBalances: sWallet.balances,
        idempotentReplay: true,
      };
    }
  }

  const now = new Date().toISOString();
  const draft: BilateralTradeSettlementRecord = {
    reference,
    ...(effectiveIdemKey ? { idempotencyKey: effectiveIdemKey } : {}),
    buyerId: params.buyerId,
    sellerId: params.sellerId,
    baseAsset,
    quoteAsset,
    quantity,
    price,
    grossQuote,
    fee,
    sellerNetProceeds,
    priceText,
    ...feeSnapshot(feeQuote),
    status: "SETTLING",
    createdAt: now,
  };

  await registerOperation(
    { type: "TRADE_BILATERAL", referenceId: reference, userId: params.buyerId, currency: quoteAsset, amountMinor: grossMinor, idempotencyKey: effectiveIdemKey, payload: { reference } },
    ledgerDb
  );
  try {
    await tradesCol.insertOne(draft);
  } catch (err: any) {
    if (err?.code === 11000) {
      const winner = await tradesCol.findOne(
        effectiveIdemKey ? { idempotencyKey: effectiveIdemKey } : { reference }
      );
      if (winner) {
        if (winner.status === "SETTLING") {
          return finalizeBilateralSettlement(winner, ledgerDb, params.auditMeta);
        }
        const [bWallet, sWallet] = await Promise.all([
          getAuthoritativeWallet(winner.buyerId, { ledgerDb }),
          getAuthoritativeWallet(winner.sellerId, { ledgerDb }),
        ]);
        return {
          settlement: winner,
          buyerBalances: bWallet.balances,
          sellerBalances: sWallet.balances,
          idempotentReplay: true,
        };
      }
    }
    throw err;
  }

  return finalizeBilateralSettlement(draft, ledgerDb, params.auditMeta);
}

async function finalizeBilateralSettlement(
  doc: BilateralTradeSettlementRecord,
  ledgerDb: Db,
  auditMeta?: { ip: string; country: string }
): Promise<{
  settlement: BilateralTradeSettlementRecord;
  buyerBalances: WalletBalancesMap;
  sellerBalances: WalletBalancesMap;
  idempotentReplay: boolean;
}> {
  const tradesCol = ledgerDb.collection<BilateralTradeSettlementRecord>("trades");

  const buyerDebitKey = `BILAT_BUYER_DEBIT:${doc.reference}`;
  const sellerDebitKey = `BILAT_SELLER_DEBIT:${doc.reference}`;
  const buyerCreditKey = `BILAT_BUYER_CREDIT:${doc.reference}`;
  const sellerCreditKey = `BILAT_SELLER_CREDIT:${doc.reference}`;
  const feeJournalKey = `BILAT_FEE:${doc.reference}`;
  const buyerRefundCompKey = `BILAT_BUYER_COMPENSATE:${doc.reference}`;

  // Step 1: Debit Buyer quote funds (`grossQuote`)
  try {
    await debitWalletIdempotent({
      userId: doc.buyerId,
      currency: doc.quoteAsset,
      amount: doc.grossQuote,
      operationKey: buyerDebitKey,
      ledgerDb,
    });
  } catch (err: any) {
    const bCheck = await getAuthoritativeWallet(doc.buyerId, { ledgerDb });
    if (!bCheck.appliedOperations?.includes(buyerDebitKey)) {
      await tradesCol.updateOne(
        { reference: doc.reference },
        { $set: { status: "FAILED", failureReason: err?.message || "Buyer insufficient funds" } }
      );
    }
    throw err;
  }

  // Step 2: Debit Seller base asset (`quantity`); if Seller lacks funds, compensate Buyer immediately!
  try {
    await debitWalletIdempotent({
      userId: doc.sellerId,
      currency: doc.baseAsset,
      amount: doc.quantity,
      operationKey: sellerDebitKey,
      ledgerDb,
    });
  } catch (err: any) {
    const sCheck = await getAuthoritativeWallet(doc.sellerId, { ledgerDb });
    if (!sCheck.appliedOperations?.includes(sellerDebitKey)) {
      // Compensate buyer's debited quoteAsset back immediately so failed settlement leaves zero imbalance
      await creditWalletIdempotent({
        userId: doc.buyerId,
        currency: doc.quoteAsset,
        amount: doc.grossQuote,
        operationKey: buyerRefundCompKey,
        ledgerDb,
      });
      await tradesCol.updateOne(
        { reference: doc.reference },
        {
          $set: {
            status: "FAILED",
            failureReason: err?.message || "Seller insufficient base asset; buyer funds restored",
          },
        }
      );
    }
    throw err;
  }

  // Step 3: Both debits succeeded -> Credit Buyer (`quantity` baseAsset) & Credit Seller (`sellerNetProceeds` quoteAsset)
  const [{ wallet: buyerWallet }, { wallet: sellerWallet }] = await Promise.all([
    creditWalletIdempotent({
      userId: doc.buyerId,
      currency: doc.baseAsset,
      amount: doc.quantity,
      operationKey: buyerCreditKey,
      ledgerDb,
    }),
    creditWalletIdempotent({
      userId: doc.sellerId,
      currency: doc.quoteAsset,
      amount: doc.sellerNetProceeds,
      operationKey: sellerCreditKey,
      ledgerDb,
    }),
  ]);

  maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");

  // Step 4: Record balanced double-entry journal legs
  const j1 = await recordLedgerEntry(
    {
      operationKey: buyerCreditKey,
      transactionType: "TRADE_SETTLEMENT",
      debitAccount: `USER_WALLET_${doc.sellerId}`,
      creditAccount: `USER_WALLET_${doc.buyerId}`,
      amount: doc.quantity,
      currency: doc.baseAsset,
      referenceId: doc.reference,
      userId: doc.buyerId,
      description: `Trade settlement base transfer: ${doc.quantity} ${doc.baseAsset} from seller ${doc.sellerId} to buyer ${doc.buyerId}`,
    },
    ledgerDb
  );

  const j2 = await recordLedgerEntry(
    {
      operationKey: sellerCreditKey,
      transactionType: "TRADE_SETTLEMENT",
      debitAccount: `USER_WALLET_${doc.buyerId}`,
      creditAccount: `USER_WALLET_${doc.sellerId}`,
      amount: doc.sellerNetProceeds,
      currency: doc.quoteAsset,
      referenceId: doc.reference,
      userId: doc.sellerId,
      description: `Trade settlement quote proceeds: ${doc.sellerNetProceeds} ${doc.quoteAsset} from buyer ${doc.buyerId} to seller ${doc.sellerId}`,
    },
    ledgerDb
  );

  const journalIds = [j1.entry.id, j2.entry.id];
  if (doc.fee > 0) {
    const j3 = await recordLedgerEntry(
      {
        operationKey: feeJournalKey,
        transactionType: "PLATFORM_FEE",
        debitAccount: `USER_WALLET_${doc.buyerId}`,
        creditAccount: `PLATFORM_FEE_REVENUE_${doc.quoteAsset}`,
        amount: doc.fee,
        currency: doc.quoteAsset,
        referenceId: doc.reference,
        userId: doc.sellerId,
        description: `Trade settlement 0.15% platform fee (${doc.fee} ${doc.quoteAsset}) on ${doc.reference}`,
      },
      ledgerDb
    );
    journalIds.push(j3.entry.id);
  }

  maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");

  const settledAt = new Date().toISOString();
  await tradesCol.updateOne(
    { reference: doc.reference },
    {
      $set: {
        status: "COMPLETED",
        journalIds,
        settledAt,
      },
    }
  );

  const completed: BilateralTradeSettlementRecord = {
    ...doc,
    status: "COMPLETED",
    journalIds,
    settledAt,
  };

  await completeOperation(operationIdFor("TRADE_BILATERAL", doc.reference), { journalIds }, ledgerDb);
  await createAuditLog({
    userId: doc.buyerId,
    userName: doc.buyerId,
    role: "user",
    actionType: "SETTLEMENT",
    description: `Bilateral trade ${doc.reference} settled: ${doc.quantity} ${doc.baseAsset} @ ${doc.price} ${doc.quoteAsset} between buyer ${doc.buyerId} and seller ${doc.sellerId} (Fee: ${doc.fee} ${doc.quoteAsset})`,
    ipAddress: auditMeta?.ip || "Unknown",
    location: `Trade Settlement Engine · ${auditMeta?.country || "Unknown"}`,
    status: "SUCCESS",
  });

  return {
    settlement: completed,
    buyerBalances: buyerWallet.balances,
    sellerBalances: sellerWallet.balances,
    idempotentReplay: false,
  };
}

// ---------------------------------------------------------------------------
// Recovery handlers (invoked by the recovery worker, idempotent by operation keys)
// ---------------------------------------------------------------------------

export async function recoverDirectTrade(reference: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const col = db.collection<DirectTradeRecord>("trades");
  const trade = await col.findOne({ reference });
  if (trade?.status === "SETTLING") {
    const invDb = (await getDatabase()) || db;
    try {
      await settleDirectTradeRecord(trade, db, invDb);
    } catch (err) {
      const after = await col.findOne({ reference });
      if (after?.status === "FAILED") return completeOperation(operationIdFor("TRADE_DIRECT", reference), { terminal: "FAILED", reason: after.failureReason }, db);
      throw err;
    }
    return;
  }
  await completeOperation(operationIdFor("TRADE_DIRECT", reference), { alreadyAt: trade?.status ?? "missing" }, db);
}

export async function recoverBilateralTrade(reference: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const col = db.collection<BilateralTradeSettlementRecord>("trades");
  const trade = await col.findOne({ reference });
  if (trade?.status === "SETTLING") {
    try {
      await finalizeBilateralSettlement(trade, db);
    } catch (err) {
      const after = await col.findOne({ reference });
      if (after?.status === "FAILED") return completeOperation(operationIdFor("TRADE_BILATERAL", reference), { terminal: "FAILED", reason: after.failureReason }, db);
      throw err;
    }
    return;
  }
  await completeOperation(operationIdFor("TRADE_BILATERAL", reference), { alreadyAt: trade?.status ?? "missing" }, db);
}
