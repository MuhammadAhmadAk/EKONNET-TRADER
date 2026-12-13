import type { Db } from "mongodb";
import crypto from "crypto";
import { getDatabase } from "../mongodb";
import { getUserById, createAuditLog } from "../dbService";
import type { SettlementOffer } from "../dbService";
import {
  requireAuthoritativeLedgerDb,
  normalizeCurrency,
  validatePositiveAmountMinor,
  debitWalletIdempotent,
  creditWalletIdempotent,
  resolveLockedFundsIdempotent,
  recordLedgerEntry,
  maybeTriggerFailureHook,
  FinancialValidationError,
} from "./walletService";
import { fromMinor, notionalMinor, toMinor, MoneyError } from "./money";
import { quoteFee, FeeConfigurationMissingError } from "./feePolicy";
import { registerOperation, completeOperation, operationIdFor } from "./financialOperations";

const ADMIN_ROLES = ["master_admin", "management", "staff"];

// ---------------------------------------------------------------------------
// Wallet-to-wallet transfer
// ---------------------------------------------------------------------------

interface TransferPayload {
  opBase: string;
  senderId: string;
  receiverId: string;
  currency: string;
  amount: number;
  fee: number;
  net: number;
  feePolicyId: string;
  feePolicyVersion: number;
  feeRateMicros: number;
  auditMeta?: { ip: string; country: string };
}

async function performTransferSteps(p: TransferPayload, ledgerDb: Db): Promise<void> {
  const debitKey = `${p.opBase}:DEBIT`;
  const creditKey = `${p.opBase}:CREDIT`;
  const feeKey = `${p.opBase}:FEE`;
  await debitWalletIdempotent({ userId: p.senderId, currency: p.currency, amount: p.amount, operationKey: debitKey, ledgerDb });
  maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");
  await creditWalletIdempotent({ userId: p.receiverId, currency: p.currency, amount: p.net, operationKey: creditKey, ledgerDb });
  await recordLedgerEntry(
    {
      operationKey: creditKey,
      transactionType: "WALLET_TRANSFER",
      debitAccount: `USER_WALLET_${p.senderId}`,
      creditAccount: `USER_WALLET_${p.receiverId}`,
      amount: p.net,
      currency: p.currency,
      referenceId: p.opBase,
      userId: p.senderId,
      description: `Internal wallet transfer from ${p.senderId} to ${p.receiverId}`,
    },
    ledgerDb
  );
  if (p.fee > 0) {
    await recordLedgerEntry(
      {
        operationKey: feeKey,
        transactionType: "PLATFORM_FEE",
        debitAccount: `USER_WALLET_${p.senderId}`,
        creditAccount: `PLATFORM_FEE_REVENUE_${p.currency}`,
        amount: p.fee,
        currency: p.currency,
        referenceId: p.opBase,
        userId: p.senderId,
        description: `Wallet transfer platform fee (${p.fee} ${p.currency}) policy ${p.feePolicyId} v${p.feePolicyVersion}`,
        metadata: { feePolicyId: p.feePolicyId, feePolicyVersion: p.feePolicyVersion, feeRateMicros: p.feeRateMicros },
      },
      ledgerDb
    );
  }
  maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");
  await completeOperation(operationIdFor("TRANSFER", p.opBase), { debitKey, creditKey }, ledgerDb);
}

export async function executeWalletTransfer(
  senderId: string,
  receiverId: string,
  currency: string,
  amount: number,
  auditMeta?: { ip: string; country: string },
  idempotencyKey?: string
): Promise<{ success: boolean; message: string; feeCharged: number; netAmount: number }> {
  try {
    const cur = normalizeCurrency(currency);
    const amountMinor = validatePositiveAmountMinor(amount, cur, "TRANSFER");
    if (senderId === receiverId) return { success: false, message: "Sender and receiver cannot be the same account", feeCharged: 0, netAmount: 0 };
    const sender = await getUserById(senderId);
    const receiver = await getUserById(receiverId);
    if (!sender) return { success: false, message: "Sender not found", feeCharged: 0, netAmount: 0 };
    if (!receiver) return { success: false, message: "Receiver not found", feeCharged: 0, netAmount: 0 };

    const ledgerDb = await requireAuthoritativeLedgerDb();
    const opBase = idempotencyKey
      ? `TRANSFER:${senderId}:${String(idempotencyKey).trim()}`
      : `TRANSFER:${senderId}:${receiverId}:${Date.now()}:${crypto.randomBytes(3).toString("hex")}`;

    const existingOp = await ledgerDb.collection<any>("financial_operations").findOne({ operationId: operationIdFor("TRANSFER", opBase) });
    let payload: TransferPayload;
    if (existingOp) {
      payload = existingOp.payload as TransferPayload;
      if (payload.receiverId !== receiver.id || payload.currency !== cur || payload.amount !== Number(fromMinor(amountMinor, cur))) {
        return { success: false, message: "Idempotency key was already used for a different transfer.", feeCharged: 0, netAmount: 0 };
      }
    } else {
      const feeQuote = await quoteFee("TRANSFER", cur, amountMinor, ledgerDb);
      const netMinor = amountMinor - feeQuote.feeMinor;
      if (netMinor <= 0n) return { success: false, message: "Transfer amount too small after fee calculation", feeCharged: 0, netAmount: 0 };
      payload = {
        opBase,
        senderId: sender.id,
        receiverId: receiver.id,
        currency: cur,
        amount: Number(fromMinor(amountMinor, cur)),
        fee: Number(fromMinor(feeQuote.feeMinor, cur)),
        net: Number(fromMinor(netMinor, cur)),
        feePolicyId: feeQuote.policyId,
        feePolicyVersion: feeQuote.policyVersion,
        feeRateMicros: feeQuote.rateMicros,
        auditMeta,
      };
      await registerOperation(
        { type: "TRANSFER", referenceId: opBase, userId: sender.id, currency: cur, amountMinor, idempotencyKey: opBase, payload: payload as any },
        ledgerDb
      );
    }

    await performTransferSteps(payload, ledgerDb);
    await createAuditLog({
      userId: sender.id,
      userName: sender.fullName,
      role: sender.role,
      actionType: "WALLET_TRANSFER",
      description: `Transfer ${payload.amount} ${cur} to ${receiver.id}. Fee collected: ${payload.fee} ${cur}`,
      ipAddress: auditMeta?.ip || "Unknown",
      location: `Direct Clearing Node · ${auditMeta?.country || "Unknown"}`,
      status: "SUCCESS",
    });
    return { success: true, message: `Successfully transferred ${payload.net} ${cur} (Platform Fee: ${payload.fee} ${cur})`, feeCharged: payload.fee, netAmount: payload.net };
  } catch (err: any) {
    if (err instanceof FinancialValidationError) return { success: false, message: err.message, feeCharged: 0, netAmount: 0 };
    if (err instanceof FeeConfigurationMissingError) return { success: false, message: err.message, feeCharged: 0, netAmount: 0 };
    throw err;
  }
}

export async function recoverTransfer(opBase: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const op = await db.collection<any>("financial_operations").findOne({ operationId: operationIdFor("TRANSFER", opBase) });
  if (!op) return;
  await performTransferSteps(op.payload as TransferPayload, db);
}

// ---------------------------------------------------------------------------
// P2P escrow settlement
// ---------------------------------------------------------------------------

async function finishOfferCreation(offer: SettlementOffer, ledgerDb: Db): Promise<void> {
  const db = await getDatabase();
  if (!db) throw new FinancialValidationError("Database unavailable for P2P settlement offer.", 503);
  if (offer.offerType === "SELL") {
    const lockOpKey = `P2P_ESCROW_LOCK:${offer.id}`;
    await debitWalletIdempotent({ userId: offer.creatorId, currency: offer.cryptoSymbol, amount: offer.amount, operationKey: lockOpKey, reserveIntoLocked: true, ledgerDb });
    maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");
    await recordLedgerEntry(
      {
        operationKey: lockOpKey,
        transactionType: "P2P_ESCROW_LOCK",
        debitAccount: `USER_WALLET_${offer.creatorId}`,
        creditAccount: `P2P_ESCROW_VAULT_${offer.id}`,
        amount: offer.amount,
        currency: offer.cryptoSymbol,
        referenceId: offer.id,
        userId: offer.creatorId,
        description: `P2P SELL offer ${offer.id}: locked ${offer.amount} ${offer.cryptoSymbol} in escrow vault`,
      },
      ledgerDb
    );
    maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");
  }
  await db.collection("settlement_offers").updateOne({ id: offer.id }, { $setOnInsert: offer as any }, { upsert: true });
  await completeOperation(operationIdFor("P2P_OFFER_CREATE", offer.id), {}, ledgerDb);
}

export async function createSettlementOffer(offerData: Omit<SettlementOffer, "id" | "createdAt" | "status">): Promise<SettlementOffer> {
  const ledgerDb = await requireAuthoritativeLedgerDb();
  const cryptoCurr = normalizeCurrency(offerData.cryptoSymbol);
  const amountMinor = validatePositiveAmountMinor(offerData.amount, cryptoCurr, "P2P_ESCROW");
  const fiat = String(offerData.fiatCurrency || "USD").toUpperCase();
  let totalMinor: bigint;
  try {
    validatePositiveAmountMinor(offerData.pricePerUnit, fiat);
    totalMinor = notionalMinor(amountMinor, cryptoCurr, offerData.pricePerUnit, fiat, "HALF_UP");
  } catch (e) {
    if (e instanceof MoneyError) throw new FinancialValidationError(e.message, 400, e.code);
    throw e;
  }
  const offerId = `SETTLE-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
  const offer: SettlementOffer = {
    id: offerId,
    ...offerData,
    amount: Number(fromMinor(amountMinor, cryptoCurr)),
    pricePerUnit: Number(offerData.pricePerUnit),
    totalFiat: Number(fromMinor(totalMinor, fiat)),
    status: "OPEN",
    createdAt: new Date().toISOString(),
  };
  if (offer.offerType === "SELL") {
    await registerOperation({ type: "P2P_OFFER_CREATE", referenceId: offerId, userId: offer.creatorId, currency: cryptoCurr, amountMinor, payload: { offer } as any }, ledgerDb);
  }
  await finishOfferCreation(offer, ledgerDb);
  return offer;
}

export async function recoverOfferCreation(offerId: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const op = await db.collection<any>("financial_operations").findOne({ operationId: operationIdFor("P2P_OFFER_CREATE", offerId) });
  if (!op) return;
  await finishOfferCreation(op.payload.offer as SettlementOffer, db);
}

export async function advanceSettlementState(
  offerId: string,
  action: "lock" | "confirm_payment" | "release" | "dispute" | "cancel",
  actorId: string,
  actorName?: string,
  actorRole: string = "user"
): Promise<{ success: boolean; message: string; offer?: SettlementOffer }> {
  const db = await getDatabase();
  if (!db) return { success: false, message: "Database unavailable for settlement operation." };
  let ledgerDb: Db;
  try {
    ledgerDb = await requireAuthoritativeLedgerDb();
  } catch {
    return { success: false, message: "Financial store unavailable." };
  }

  const col = db.collection<any>("settlement_offers");
  const offer = await col.findOne({ id: offerId });
  if (!offer) return { success: false, message: "Settlement trade not found." };

  const isAdmin = ADMIN_ROLES.includes(actorRole);
  const sellerId = offer.offerType === "SELL" ? offer.creatorId : offer.buyerId;
  const buyerId = offer.offerType === "SELL" ? offer.buyerId : offer.creatorId;

  if (action === "lock") {
    if (offer.status !== "OPEN") return { success: false, message: "Trade is not open for settlement lock." };
    if (offer.creatorId === actorId) return { success: false, message: "Offer creator cannot lock their own P2P offer." };
    if (offer.offerType === "BUY") {
      const lockOpKey = `P2P_ESCROW_LOCK:${offerId}`;
      try {
        await debitWalletIdempotent({ userId: actorId, currency: offer.cryptoSymbol, amount: offer.amount, operationKey: lockOpKey, reserveIntoLocked: true, ledgerDb });
        await recordLedgerEntry(
          {
            operationKey: lockOpKey,
            transactionType: "P2P_ESCROW_LOCK",
            debitAccount: `USER_WALLET_${actorId}`,
            creditAccount: `P2P_ESCROW_VAULT_${offerId}`,
            amount: offer.amount,
            currency: offer.cryptoSymbol,
            referenceId: offerId,
            userId: actorId,
            description: `P2P BUY offer ${offerId}: counterparty seller ${actorId} locked ${offer.amount} ${offer.cryptoSymbol} in escrow`,
          },
          ledgerDb
        );
      } catch (err: any) {
        return { success: false, message: err?.message || "Insufficient seller funds to lock P2P offer." };
      }
    }
    const claimed = await col.findOneAndUpdate(
      { id: offerId, status: "OPEN" },
      { $set: { status: "LOCKED", buyerId: actorId, buyerName: actorName || "Counterparty", lockedAt: new Date().toISOString() } },
      { returnDocument: "after" }
    );
    if (!claimed) return { success: false, message: "Offer was already locked by another trader." };
    return { success: true, message: "Trade successfully advanced to LOCKED", offer: claimed };
  }

  if (action === "confirm_payment") {
    if (offer.status !== "LOCKED") return { success: false, message: "Trade is not in locked state." };
    if (actorId !== buyerId && !isAdmin) return { success: false, message: "Forbidden: Only the buyer can confirm fiat payment sent." };
    const updated = await col.findOneAndUpdate({ id: offerId, status: "LOCKED" }, { $set: { status: "PAYMENT_SENT" } }, { returnDocument: "after" });
    if (!updated) return { success: false, message: "Trade state changed concurrently." };
    return { success: true, message: "Trade successfully advanced to PAYMENT_SENT", offer: updated };
  }

  if (action === "release") {
    if (offer.status === "COMPLETED") return { success: true, message: "Trade was already settled and released.", offer };
    if (offer.status !== "PAYMENT_SENT" && offer.status !== "LOCKED" && !(isAdmin && offer.status === "DISPUTED")) {
      return { success: false, message: "Payment must be indicated before escrow release." };
    }
    if (!sellerId || !buyerId) return { success: false, message: "Trade counterparties are incomplete; cannot settle." };
    if (actorId !== sellerId && !isAdmin) return { success: false, message: "Forbidden: Only the escrow seller or dispute administrator can release funds." };

    try {
      const cur = normalizeCurrency(offer.cryptoSymbol);
      const amountMinor = toMinor(Number(offer.amount), cur);
      // Snapshot the fee ONCE so a recovery replay can never compute a different fee.
      let fee = offer.settlementFee;
      if (!fee) {
        const q = await quoteFee("P2P_SETTLEMENT", cur, amountMinor, ledgerDb);
        fee = { feeMinor: Number(q.feeMinor), policyId: q.policyId, policyVersion: q.policyVersion, rateMicros: q.rateMicros };
        await col.updateOne({ id: offerId, settlementFee: { $exists: false } }, { $set: { settlementFee: fee } });
        fee = (await col.findOne({ id: offerId }))!.settlementFee;
      }
      const feeMinor = BigInt(fee.feeMinor);
      const netMinor = amountMinor - feeMinor;
      if (netMinor <= 0n) return { success: false, message: "Net escrow release is not positive after fee." };
      const feeCrypto = Number(fromMinor(feeMinor, cur));
      const netBuyerCrypto = Number(fromMinor(netMinor, cur));

      await registerOperation(
        { type: "P2P_RELEASE", referenceId: offerId, userId: sellerId, currency: cur, amountMinor, payload: { offerId, actorId, actorName, actorRole } },
        ledgerDb
      );

      const consumeKey = `P2P_ESCROW_CONSUME:${offerId}`;
      const buyerCreditKey = `P2P_ESCROW_CREDIT:${offerId}`;
      const feeKey = `P2P_ESCROW_FEE:${offerId}`;
      await resolveLockedFundsIdempotent({ userId: sellerId, currency: cur, amount: offer.amount, operationKey: consumeKey, mode: "SETTLE_OUT", ledgerDb });
      await creditWalletIdempotent({ userId: buyerId, currency: cur, amount: netBuyerCrypto, operationKey: buyerCreditKey, ledgerDb });
      maybeTriggerFailureHook("failAfterWalletMutationBeforeLedger");
      await recordLedgerEntry(
        {
          operationKey: buyerCreditKey,
          transactionType: "P2P_ESCROW_RELEASE",
          debitAccount: `P2P_ESCROW_VAULT_${offerId}`,
          creditAccount: `USER_WALLET_${buyerId}`,
          amount: netBuyerCrypto,
          currency: cur,
          referenceId: offerId,
          userId: buyerId,
          description: `P2P escrow ${offerId} released ${netBuyerCrypto} ${cur} from seller ${sellerId} to buyer ${buyerId}`,
        },
        ledgerDb
      );
      if (feeMinor > 0n) {
        await recordLedgerEntry(
          {
            operationKey: feeKey,
            transactionType: "PLATFORM_FEE",
            debitAccount: `P2P_ESCROW_VAULT_${offerId}`,
            creditAccount: `PLATFORM_FEE_REVENUE_${cur}`,
            amount: feeCrypto,
            currency: cur,
            referenceId: offerId,
            userId: sellerId,
            description: `P2P escrow settlement fee (${feeCrypto} ${cur}) policy ${fee.policyId} v${fee.policyVersion}`,
            metadata: { feePolicyId: fee.policyId, feePolicyVersion: fee.policyVersion, feeRateMicros: fee.rateMicros },
          },
          ledgerDb
        );
      }
      maybeTriggerFailureHook("failAfterLedgerBeforeStatusUpdate");
      const releasedAt = new Date().toISOString();
      await col.updateOne({ id: offerId }, { $set: { status: "COMPLETED", releasedAt } });
      await completeOperation(operationIdFor("P2P_RELEASE", offerId), {}, ledgerDb);
      return {
        success: true,
        message: `Escrow released and settled: ${netBuyerCrypto} ${cur} credited to buyer (Fee: ${feeCrypto} ${cur}).`,
        offer: { ...offer, status: "COMPLETED", releasedAt },
      };
    } catch (err: any) {
      if (err instanceof FeeConfigurationMissingError) return { success: false, message: err.message };
      throw err;
    }
  }

  if (action === "cancel") {
    if (offer.status === "CANCELLED") return { success: true, message: "Offer already cancelled.", offer };
    if (offer.status === "COMPLETED") return { success: false, message: "Completed settlement cannot be cancelled." };
    if (offer.status !== "OPEN" && !isAdmin) return { success: false, message: "Locked or paid P2P trade can only be cancelled by dispute resolution." };
    if (offer.status === "OPEN" && actorId !== offer.creatorId && !isAdmin) return { success: false, message: "Forbidden: Only the offer creator can cancel an open offer." };

    const hadLockedEscrow = offer.offerType === "SELL" || (offer.offerType === "BUY" && offer.status !== "OPEN" && !!sellerId);
    if (hadLockedEscrow && sellerId) {
      const unlockKey = `P2P_ESCROW_UNLOCK:${offerId}`;
      await resolveLockedFundsIdempotent({ userId: sellerId, currency: offer.cryptoSymbol, amount: offer.amount, operationKey: unlockKey, mode: "RELEASE_TO_AVAILABLE", ledgerDb });
      await recordLedgerEntry(
        {
          operationKey: unlockKey,
          transactionType: "P2P_ESCROW_RELEASE",
          debitAccount: `P2P_ESCROW_VAULT_${offerId}`,
          creditAccount: `USER_WALLET_${sellerId}`,
          amount: offer.amount,
          currency: offer.cryptoSymbol,
          referenceId: offerId,
          userId: sellerId,
          description: `P2P escrow ${offerId} cancelled: ${offer.amount} ${offer.cryptoSymbol} returned to seller ${sellerId}`,
        },
        ledgerDb
      );
    }
    await col.updateOne({ id: offerId }, { $set: { status: "CANCELLED" } });
    return { success: true, message: "P2P offer cancelled and any locked escrow returned.", offer: { ...offer, status: "CANCELLED" } };
  }

  if (action === "dispute") {
    if (offer.status === "COMPLETED" || offer.status === "CANCELLED") return { success: false, message: "Cannot dispute a finalized trade." };
    if (actorId !== sellerId && actorId !== buyerId && !isAdmin) return { success: false, message: "Forbidden: Only trade participants can open a dispute." };
    await col.updateOne({ id: offerId }, { $set: { status: "DISPUTED" } });
    return { success: true, message: "Trade placed into DISPUTED state; escrow remains locked.", offer: { ...offer, status: "DISPUTED" } };
  }

  return { success: false, message: "Unsupported settlement action." };
}

export async function recoverP2pRelease(offerId: string, ledgerDb?: Db): Promise<void> {
  const db = await requireAuthoritativeLedgerDb(ledgerDb);
  const op = await db.collection<any>("financial_operations").findOne({ operationId: operationIdFor("P2P_RELEASE", offerId) });
  if (!op) return;
  const p = op.payload;
  const res = await advanceSettlementState(offerId, "release", p.actorId, p.actorName, p.actorRole);
  if (!res.success) throw new FinancialValidationError(res.message, 409);
}
