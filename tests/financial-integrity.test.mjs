import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import crypto from "node:crypto";
import { MongoClient } from "mongodb";
import bcrypt from "bcryptjs";

import {
  ensureAuthoritativeWallet,
  getAuthoritativeWallet,
  getAuthoritativeBalancesForUsers,
  setFinancialFailureHooksForTesting,
  FinancialValidationError,
} from "../src/lib/finance/walletService.ts";
import {
  submitWithdrawal,
  resolveWithdrawal,
} from "../src/lib/finance/withdrawalService.ts";
import {
  executeDepositRefund,
} from "../src/lib/finance/refundService.ts";
import {
  executeAndSettleDirectTrade,
  executeBilateralTradeSettlement,
} from "../src/lib/finance/tradeSettlementService.ts";
import {
  runReadOnlyFinancialReconciliation,
} from "../src/lib/finance/reconciliationService.ts";
import {
  submitDepositRequest,
  approveDeposit,
} from "../src/lib/services/ledgerService.ts";
import {
  createUser,
  getUserById,
  getUsers,
} from "../src/lib/dbService.ts";
import {
  executeWalletTransfer,
  createSettlementOffer,
  advanceSettlementState,
} from "../src/lib/finance/p2pTransferService.ts";
import { seedTestFeePoliciesForIsolatedEnvironment } from "../src/lib/finance/feePolicy.ts";
import {
  confirmWithdrawalPayout,
} from "../src/lib/finance/withdrawalService.ts";
import { resetFinancialIndexCacheForTesting } from "../src/lib/finance/walletService.ts";

const MONGOD_CANDIDATES = [
  path.join(os.homedir(), ".cache", "mongodb-binaries", "mongod-x64-win32-7.0.14.exe"),
  "D:\\ssearch-engine\\.local-tools\\mongodb\\mongodb-win32-x86_64-windows-7.0.14\\bin\\mongod.exe",
  "D:\\imezin-qa\\mongo-bin\\mongodb-win32-x86_64-windows-7.0.16\\bin\\mongod.exe",
];

function findMongodBinary() {
  for (const p of MONGOD_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("No local mongod binary found for isolated MongoDB financial integration tests.");
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on("error", reject);
  });
}

async function waitForMongo(uri, proc, logPath, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (proc.exitCode !== null) {
      const logContent = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8").slice(-1200) : "no log";
      throw new Error(`mongod exited prematurely with code ${proc.exitCode}. Log:\n${logContent}`);
    }
    const c = new MongoClient(uri, { serverSelectionTimeoutMS: 500 });
    try {
      await c.connect();
      await c.db("admin").command({ ping: 1 });
      await c.close();
      return;
    } catch {
      await c.close().catch(() => {});
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  const logContent = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8").slice(-1200) : "no log";
  throw new Error(`Timed out waiting for isolated mongod instance. Log:\n${logContent}`);
}

let mongodProc = null;
let mongoClient = null;
let dbDir = null;
let testPort = 0;

test.before(async () => {
  const bin = findMongodBinary();
  testPort = await getFreePort();
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ekonnet-p1s1-mongo-"));
  const logPath = path.join(dbDir, "mongod.log");

  mongodProc = spawn(
    bin,
    [
      "--dbpath",
      dbDir,
      "--port",
      String(testPort),
      "--bind_ip",
      "127.0.0.1",
      "--logpath",
      logPath,
      "--wiredTigerCacheSizeGB",
      "0.25",
      "--setParameter",
      "diagnosticDataCollectionEnabled=false",
    ],
    { stdio: "ignore" }
  );

  const uri = `mongodb://127.0.0.1:${testPort}/ekonnet_trader_db`;
  await waitForMongo(uri, mongodProc, logPath);

  mongoClient = new MongoClient(uri);
  await mongoClient.connect();
  // Wire global._mongoClientPromise so all application services connect exclusively to this isolated MongoDB!
  global._mongoClientPromise = Promise.resolve(mongoClient);
});

test.after(async () => {
  setFinancialFailureHooksForTesting(null);
  global._mongoClientPromise = undefined;
  if (mongoClient) {
    await mongoClient.close().catch(() => {});
  }
  if (mongodProc) {
    await new Promise((resolve) => {
      mongodProc.once("exit", resolve);
      mongodProc.kill();
      setTimeout(resolve, 2500);
    });
  }
  if (dbDir) {
    for (let i = 0; i < 5; i++) {
      try {
        fs.rmSync(dbDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  }
});

async function resetIsolatedDbs() {
  setFinancialFailureHooksForTesting(null);
  const dbNames = ["ekonnet_ledger", "ekonnet_iam", "ekonnet_trader_db", "ekonnet_p2p", "ekonnet_trading"];
  for (const name of dbNames) {
    await mongoClient.db(name).dropDatabase();
  }
  resetFinancialIndexCacheForTesting();
  await seedTestFeePoliciesForIsolatedEnvironment({
    WITHDRAWAL: 5000, TRADE: 1500, P2P_SETTLEMENT: 1500, TRANSFER: 1500, DEPOSIT: 0, CONVERSION: 0,
  });
}

function makeSyntheticUser(id, username, initialUsd = 1000, initialBtc = 1.0) {
  return {
    id,
    username,
    password: "$2b$10$syntheticBcryptHashPlaceholder0000000000000000000000000",
    fullName: `Synthetic ${username}`,
    role: "user",
    emails: [`${username}@synthetic.local`],
    phones: ["+10000000000"],
    dateOfBirth: "1992-05-01",
    age: 34,
    country: "Testland",
    city: "Testville",
    kycStatus: "approved",
    packageTier: "Pro Trader",
    isLocked: false,
    failedLoginAttempts: 0,
    twoFactorEnabled: false,
    createdAt: new Date().toISOString(),
    walletBalances: {
      USD: initialUsd,
      BTC: initialBtc,
      XRP: 100,
      ETH: 2,
      BCH: 5,
    },
  };
}

// ============================================================================
// DEF-004: AUTHORITATIVE WALLET CONSISTENCY TESTS
// ============================================================================

test("DEF-004: Deposit approval credits authoritative wallet and agrees across user, admin, and wallet services", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-SYN-401", "syn_alice", 500, 0.25);
  await createUser(user);

  // Submit deposit
  const dep = await submitDepositRequest({
    userId: user.id,
    userName: user.fullName,
    amount: 250,
    currency: "USD",
    paymentRail: "Direct Wire",
    transactionRef: "REF-SYN-401",
  });

  // Set advisory manual review required so manual confirmation path works cleanly
  await mongoClient
    .db("ekonnet_ledger")
    .collection("deposit_requests")
    .updateOne(
      { id: dep.id },
      { $set: { "cvVerification.status": "MANUAL_REVIEW_REQUIRED" } }
    );

  const approval = await approveDeposit(
    dep.id,
    "Compliance Admin",
    { ip: "127.0.0.1", country: "LO" },
    { confirmed: true, note: "Verified synthetic wire settlement on test bank statement." },
    { approverId: "EKON-ADMIN-1", approverRole: "master_admin" }
  );
  assert.equal(approval.success, true);

  // Read via walletService (authoritative), getUserById (/api/wallet & /api/auth/me), and getUsers (/api/admin/users)
  const authWallet = await getAuthoritativeWallet(user.id);
  const byId = await getUserById(user.id);
  const allUsers = await getUsers();
  const inAdminDir = allUsers.find((u) => u.id === user.id);

  assert.equal(authWallet.balances.USD, 750);
  assert.equal(byId.walletBalances.USD, 750);
  assert.equal(inAdminDir.walletBalances.USD, 750);
  // Currency separation preserved: BTC untouched
  assert.equal(authWallet.balances.BTC, 0.25);
  assert.equal(byId.walletBalances.BTC, 0.25);
});

test("DEF-004: Legacy wallet record automatically bootstraps into ekonnet_ledger.wallets without losing balances", async () => {
  await resetIsolatedDbs();
  const legacyDb = mongoClient.db("ekonnet_trader_db");
  await legacyDb.collection("users").insertOne({
    id: "EKON-LEGACY-99",
    username: "legacy_bob",
    fullName: "Legacy Bob",
    role: "user",
    emails: ["bob@legacy.local"],
    walletBalances: { USD: 3210.55, BTC: 0.125, XRP: 50, ETH: 1.5, BCH: 0 },
  });

  const wallet = await ensureAuthoritativeWallet("EKON-LEGACY-99");
  assert.equal(wallet.balances.USD, 3210.55);
  assert.equal(wallet.balances.BTC, 0.125);

  const persisted = await mongoClient
    .db("ekonnet_ledger")
    .collection("wallets")
    .findOne({ userId: "EKON-LEGACY-99" });
  assert.ok(persisted);
  assert.equal(persisted.balances.USD, 3210.55);

  // Legacy collection was NOT deleted
  const stillInLegacy = await legacyDb.collection("users").findOne({ id: "EKON-LEGACY-99" });
  assert.ok(stillInLegacy);
});

test("DEF-004: Wallet transfer updates authoritative wallets, deducts 0.15% fee, and creates double-entry journals", async () => {
  await resetIsolatedDbs();
  await createUser(makeSyntheticUser("EKON-SND-1", "sender1", 1000, 0));
  await createUser(makeSyntheticUser("EKON-RCV-1", "receiver1", 200, 0));

  const res = await executeWalletTransfer("EKON-SND-1", "EKON-RCV-1", "USD", 400, {
    ip: "127.0.0.1",
    country: "LO",
  }, "idem-transfer-1");
  assert.equal(res.success, true);
  assert.equal(res.feeCharged, 0.6); // 0.15% of 400
  assert.equal(res.netAmount, 399.4);

  const sWallet = await getAuthoritativeWallet("EKON-SND-1");
  const rWallet = await getAuthoritativeWallet("EKON-RCV-1");
  assert.equal(sWallet.balances.USD, 600);
  assert.equal(rWallet.balances.USD, 599.4);
});

// ============================================================================
// DEF-001: WITHDRAWAL LIFECYCLE, CONCURRENCY & IDEMPOTENCY TESTS
// ============================================================================

test("DEF-001: Withdrawal debits spendable balance immediately, reserves locked funds, and settles on approval", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-WDR-1", "wdr_user", 1000, 0.5);
  await createUser(user);

  const sub = await submitWithdrawal({
    userId: user.id,
    userName: user.fullName,
    currency: "USD",
    amount: 200,
    method: "Direct Wire",
    destination: "IBAN-GB9928192019",
    idempotencyKey: "wdr-idem-001",
  });

  assert.equal(sub.withdrawal.status, "PENDING_APPROVAL");
  assert.equal(sub.withdrawal.fee, 1); // 0.5% of 200
  assert.equal(sub.withdrawal.netPayout, 199);
  assert.equal(sub.walletBalances.USD, 800);
  assert.equal(sub.lockedBalances.USD, 200);

  // Admin approves withdrawal -> locked funds consumed, payout + fee journals recorded
  const approved = await resolveWithdrawal({
    reference: sub.withdrawal.reference,
    action: "APPROVE",
    actorId: "EKON-ADMIN-1",
    actorRole: "master_admin",
    payoutReference: "BANK-TX-8812",
  });

  assert.equal(approved.withdrawal.status, "APPROVED");
  assert.equal(approved.lockedBalances.USD, 200); // approval does not consume funds

  const done = await confirmWithdrawalPayout({
    reference: sub.withdrawal.reference,
    source: "MANUAL",
    evidenceReference: "BANK-TX-8812",
    evidenceNote: "Manual wire evidence verified",
    actorId: "EKON-ADMIN-2",
    actorRole: "master_admin",
  });
  assert.equal(done.withdrawal.status, "COMPLETED");
  assert.equal(done.walletBalances.USD, 800);
  assert.equal(done.lockedBalances.USD, 0);

  const journals = await mongoClient
    .db("ekonnet_ledger")
    .collection("ledger_journal")
    .find({ referenceId: sub.withdrawal.reference })
    .toArray();
  // 1 WITHDRAWAL_RESERVE + 1 WITHDRAWAL_COMPLETE + 1 PLATFORM_FEE = 3 entries
  assert.equal(journals.length, 3);
});

test("DEF-001: Withdrawal validation rejects zero, negative, invalid currency, and insufficient funds", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-WDR-VAL", "wdr_val", 100, 0);
  await createUser(user);

  await assert.rejects(
    () =>
      submitWithdrawal({
        userId: user.id,
        currency: "USD",
        amount: 0,
        method: "Bank",
        destination: "ACC-12345",
      }),
    (err) => err instanceof FinancialValidationError && err.statusCode === 400
  );

  await assert.rejects(
    () =>
      submitWithdrawal({
        userId: user.id,
        currency: "USD",
        amount: -50,
        method: "Bank",
        destination: "ACC-12345",
      }),
    (err) => err instanceof FinancialValidationError && err.statusCode === 400
  );

  await assert.rejects(
    () =>
      submitWithdrawal({
        userId: user.id,
        currency: "DOGECOIN_FAKE",
        amount: 10,
        method: "Bank",
        destination: "ACC-12345",
      }),
    (err) => err instanceof FinancialValidationError && err.statusCode === 400
  );

  await assert.rejects(
    () =>
      submitWithdrawal({
        userId: user.id,
        currency: "USD",
        amount: 150,
        method: "Bank",
        destination: "ACC-12345",
      }),
    (err) => err instanceof FinancialValidationError && err.statusCode === 409
  );

  const w = await getAuthoritativeWallet(user.id);
  assert.equal(w.balances.USD, 100);
});

test("DEF-001: Rejected or cancelled withdrawal releases locked funds back to spendable balance exactly once", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-WDR-REJ", "wdr_rej", 500, 0);
  await createUser(user);

  const sub = await submitWithdrawal({
    userId: user.id,
    currency: "USD",
    amount: 300,
    method: "Wise",
    destination: "WISE-991029",
  });
  assert.equal(sub.walletBalances.USD, 200);
  assert.equal(sub.lockedBalances.USD, 300);

  const rejected = await resolveWithdrawal({
    reference: sub.withdrawal.reference,
    action: "REJECT",
    actorId: "EKON-ADMIN-1",
    actorRole: "management",
    reason: "Destination account name mismatch",
  });
  assert.equal(rejected.withdrawal.status, "REJECTED");
  assert.equal(rejected.walletBalances.USD, 500);
  assert.equal(rejected.lockedBalances.USD, 0);

  // Duplicate reject replay does NOT double-credit wallet
  const replay = await resolveWithdrawal({
    reference: sub.withdrawal.reference,
    action: "REJECT",
    actorId: "EKON-ADMIN-1",
    actorRole: "management",
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.walletBalances.USD, 500);
});

test("DEF-001: Concurrent withdrawals against insufficient combined balance allow at most one and never produce negative balance", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-WDR-RACE", "wdr_race", 100, 0);
  await createUser(user);

  // Two simultaneous $80 withdrawal requests against a $100 wallet
  const outcomes = await Promise.allSettled([
    submitWithdrawal({
      userId: user.id,
      currency: "USD",
      amount: 80,
      method: "Wire",
      destination: "DEST-RACE-A1",
    }),
    submitWithdrawal({
      userId: user.id,
      currency: "USD",
      amount: 80,
      method: "Wire",
      destination: "DEST-RACE-B2",
    }),
  ]);

  const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
  const rejected = outcomes.filter((o) => o.status === "rejected");

  assert.equal(fulfilled.length, 1, "Exactly one concurrent withdrawal must succeed");
  assert.equal(rejected.length, 1, "Second concurrent withdrawal must fail with insufficient funds");

  const finalWallet = await getAuthoritativeWallet(user.id);
  assert.equal(finalWallet.balances.USD, 20);
  assert.equal(finalWallet.lockedBalances.USD, 80);
});

test("DEF-001: Duplicate withdrawal with same idempotencyKey executes once and replays cleanly", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-WDR-IDEM", "wdr_idem", 500, 0);
  await createUser(user);

  const first = await submitWithdrawal({
    userId: user.id,
    currency: "USD",
    amount: 120,
    method: "Wire",
    destination: "IBAN-IDEM-111",
    idempotencyKey: "client-op-777",
  });
  const second = await submitWithdrawal({
    userId: user.id,
    currency: "USD",
    amount: 120,
    method: "Wire",
    destination: "IBAN-IDEM-111",
    idempotencyKey: "client-op-777",
  });

  assert.equal(first.idempotentReplay, false);
  assert.equal(second.idempotentReplay, true);
  assert.equal(first.withdrawal.reference, second.withdrawal.reference);

  const w = await getAuthoritativeWallet(user.id);
  assert.equal(w.balances.USD, 380);
  assert.equal(w.lockedBalances.USD, 120);
});

// ============================================================================
// DEF-002: REFUND FINANCIAL REVERSAL, PARTIAL REFUNDS & CONCURRENCY TESTS
// ============================================================================

async function createAndApproveDeposit(userId, amountUsd) {
  const dep = await submitDepositRequest({
    userId,
    userName: userId,
    amount: amountUsd,
    currency: "USD",
    paymentRail: "Direct Wire",
    transactionRef: `WIRE-${Math.random().toString(36).slice(2, 7)}`,
  });
  await mongoClient
    .db("ekonnet_ledger")
    .collection("deposit_requests")
    .updateOne({ id: dep.id }, { $set: { "cvVerification.status": "VERIFIED" } });
  const app = await approveDeposit(
    dep.id,
    "Treasury Officer",
    { ip: "127.0.0.1", country: "LO" },
    {},
    { approverId: "EKON-ADMIN-1", approverRole: "master_admin" }
  );
  assert.equal(app.success, true);
  return dep;
}

test("DEF-002: Full refund debits customer wallet, creates linked reversal journal, and blocks duplicate refund", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-RFD-1", "rfd_user", 100, 0);
  await createUser(user);

  const dep = await createAndApproveDeposit(user.id, 400);
  assert.equal((await getAuthoritativeWallet(user.id)).balances.USD, 500);

  const rfd = await executeDepositRefund({
    depositId: dep.id,
    reason: "Customer requested return to originating wire account",
    actorId: "EKON-ADMIN-1",
    actorRole: "master_admin",
    idempotencyKey: "rfd-idem-1",
  });

  assert.equal(rfd.refund.status, "WALLET_REVERSED");
  assert.equal(rfd.depositStatus, "REFUNDED");
  assert.equal(rfd.remainingRefundableAmount, 0);
  assert.equal(rfd.walletBalances.USD, 100);

  // Verify reversal journal links to original deposit journal
  const revJournal = await mongoClient
    .db("ekonnet_ledger")
    .collection("ledger_journal")
    .findOne({ referenceId: rfd.refund.refundId, transactionType: "REFUND_REVERSAL" });
  assert.ok(revJournal);
  assert.equal(revJournal.amount, 400);
  assert.ok(revJournal.originalEntryId, "Reversal entry must link to original journal entry");

  // Duplicate refund with different key is rejected with 409
  await assert.rejects(
    () =>
      executeDepositRefund({
        depositId: dep.id,
        reason: "Accidental second click",
        actorId: "EKON-ADMIN-1",
        actorRole: "master_admin",
      }),
    (err) => err instanceof FinancialValidationError && err.statusCode === 409
  );
  assert.equal((await getAuthoritativeWallet(user.id)).balances.USD, 100);
});

test("DEF-002: Partial refunds track remaining refundable amount accurately and block over-refunding", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-RFD-PART", "rfd_part", 0, 0);
  await createUser(user);

  const dep = await createAndApproveDeposit(user.id, 300);
  assert.equal((await getAuthoritativeWallet(user.id)).balances.USD, 300);

  // Partial refund 1: $120
  const r1 = await executeDepositRefund({
    depositId: dep.id,
    refundAmount: 120,
    reason: "Partial overpayment adjustment",
    actorId: "EKON-ADMIN-1",
    actorRole: "management",
  });
  assert.equal(r1.depositStatus, "PARTIALLY_REFUNDED");
  assert.equal(r1.remainingRefundableAmount, 180);
  assert.equal(r1.walletBalances.USD, 180);

  // Attempt refund exceeding remaining ($200 > $180) -> fails
  await assert.rejects(
    () =>
      executeDepositRefund({
        depositId: dep.id,
        refundAmount: 200,
        reason: "Exceeds remaining",
        actorId: "EKON-ADMIN-1",
        actorRole: "management",
      }),
    (err) => err instanceof FinancialValidationError && err.statusCode === 409
  );

  // Remaining $180 refund succeeds and transitions deposit to REFUNDED
  const r2 = await executeDepositRefund({
    depositId: dep.id,
    refundAmount: 180,
    reason: "Final balance reimbursement",
    actorId: "EKON-ADMIN-1",
    actorRole: "management",
  });
  assert.equal(r2.depositStatus, "REFUNDED");
  assert.equal(r2.remainingRefundableAmount, 0);
  assert.equal(r2.walletBalances.USD, 0);
});

test("DEF-002: Concurrent refund requests against the same deposit cannot double-refund", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-RFD-RACE", "rfd_race", 500, 0);
  await createUser(user);

  const dep = await createAndApproveDeposit(user.id, 250);
  // User has $750 total, so wallet balance alone wouldn't block two $250 debits â€” the deposit claim guard MUST block the second!
  const results = await Promise.allSettled([
    executeDepositRefund({
      depositId: dep.id,
      reason: "Concurrent refund A",
      actorId: "EKON-ADMIN-1",
      actorRole: "master_admin",
    }),
    executeDepositRefund({
      depositId: dep.id,
      reason: "Concurrent refund B",
      actorId: "EKON-ADMIN-2",
      actorRole: "management",
    }),
  ]);

  const succeeded = results.filter((r) => r.status === "fulfilled");
  const failed = results.filter((r) => r.status === "rejected");

  assert.equal(succeeded.length, 1, "Only one concurrent full refund may succeed");
  assert.equal(failed.length, 1, "Concurrent duplicate refund must be rejected");
  assert.equal((await getAuthoritativeWallet(user.id)).balances.USD, 500);
});

test("DEF-002: Refund fails safely and restores refundable allowance if user already spent the deposited funds", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-RFD-SPENT", "rfd_spent", 0, 0);
  await createUser(user);

  const dep = await createAndApproveDeposit(user.id, 200);
  // User withdraws $150, leaving $50 spendable
  await submitWithdrawal({
    userId: user.id,
    currency: "USD",
    amount: 150,
    method: "Wire",
    destination: "DEST-SPENT-1",
  });

  // Full $200 refund must fail because user only has $50 available
  await assert.rejects(
    () =>
      executeDepositRefund({
        depositId: dep.id,
        reason: "Full refund after withdrawal",
        actorId: "EKON-ADMIN-1",
        actorRole: "master_admin",
      }),
    (err) => err instanceof FinancialValidationError && err.statusCode === 409
  );

  // Deposit remains APPROVED with 0 refundedWalletAmount so a $50 partial refund is still permitted!
  const partial = await executeDepositRefund({
    depositId: dep.id,
    refundAmount: 50,
    reason: "Partial refund of unspent balance",
    actorId: "EKON-ADMIN-1",
    actorRole: "master_admin",
  });
  assert.equal(partial.walletBalances.USD, 0);
  assert.equal(partial.remainingRefundableAmount, 150);
});

// ============================================================================
// DEF-003: TRADE SETTLEMENT (DIRECT INVENTORY, BILATERAL & P2P ESCROW) TESTS
// ============================================================================

test("DEF-003: Direct BUY & SELL trades settle wallet balances, platform inventory, and 0.15% fee journals atomically", async () => {
  await resetIsolatedDbs();
  const trader = makeSyntheticUser("EKON-TRD-1", "spot_trader", 10000, 0);
  await createUser(trader);

  // Seed 2.0 BTC into platform_inventory
  await mongoClient.db("ekonnet_trader_db").collection("platform_inventory").insertOne({
    asset: "BTC",
    assetType: "crypto",
    totalOwned: 2.0,
    available: 2.0,
    reserved: 0,
    updatedAt: new Date().toISOString(),
  });

  // Trader BUYS 0.1 BTC @ $50,000 = $5,000 gross + $7.50 fee = $5,007.50 total debit
  const buyRes = await executeAndSettleDirectTrade({
    userId: trader.id,
    side: "BUY",
    baseAsset: "BTC",
    quoteAsset: "USD",
    quantity: 0.1,
    price: 50000,
    idempotencyKey: "trade-buy-1",
  });

  assert.equal(buyRes.trade.status, "COMPLETED");
  assert.equal(buyRes.trade.fee, 7.5);
  assert.equal(buyRes.trade.netQuote, 5007.5);
  assert.equal(buyRes.walletBalances.USD, 4992.5);
  assert.equal(buyRes.walletBalances.BTC, 0.1);

  const invAfterBuy = await mongoClient
    .db("ekonnet_trader_db")
    .collection("platform_inventory")
    .findOne({ asset: "BTC" });
  assert.equal(invAfterBuy.available, 1.9);

  // Trader SELLS 0.04 BTC @ $55,000 = $2,200 gross - $3.30 fee = $2,196.70 net credit
  const sellRes = await executeAndSettleDirectTrade({
    userId: trader.id,
    side: "SELL",
    baseAsset: "BTC",
    quoteAsset: "USD",
    quantity: 0.04,
    price: 55000,
    idempotencyKey: "trade-sell-1",
  });

  assert.equal(sellRes.trade.status, "COMPLETED");
  assert.equal(sellRes.trade.fee, 3.3);
  assert.equal(sellRes.walletBalances.BTC, 0.06);
  assert.equal(sellRes.walletBalances.USD, 7189.2); // 4992.5 + 2196.7
});

test("DEF-003: Bilateral Buyer <-> Seller trade settlement balances both wallets, records fee, and prevents duplicate/concurrent double-settlement", async () => {
  await resetIsolatedDbs();
  const buyer = makeSyntheticUser("EKON-BUYER-1", "bilat_buyer", 5000, 0);
  const seller = makeSyntheticUser("EKON-SELLER-1", "bilat_seller", 100, 0.5);
  await createUser(buyer);
  await createUser(seller);

  // Concurrent duplicate execution of the exact same tradeId `STL-BILAT-900`
  // 0.05 BTC @ $60,000 = $3,000 gross; 0.15% fee = $4.50; seller net = $2,995.50
  const [r1, r2] = await Promise.all([
    executeBilateralTradeSettlement({
      tradeId: "STL-BILAT-900",
      buyerId: buyer.id,
      sellerId: seller.id,
      baseAsset: "BTC",
      quoteAsset: "USD",
      quantity: 0.05,
      price: 60000,
    }),
    executeBilateralTradeSettlement({
      tradeId: "STL-BILAT-900",
      buyerId: buyer.id,
      sellerId: seller.id,
      baseAsset: "BTC",
      quoteAsset: "USD",
      quantity: 0.05,
      price: 60000,
    }),
  ]);

  assert.equal(r1.settlement.status, "COMPLETED");
  assert.equal(r2.settlement.status, "COMPLETED");

  const bFinal = await getAuthoritativeWallet(buyer.id);
  const sFinal = await getAuthoritativeWallet(seller.id);

  // Buyer paid $3,000 USD once -> left with $2,000 USD and 0.05 BTC
  assert.equal(bFinal.balances.USD, 2000);
  assert.equal(bFinal.balances.BTC, 0.05);

  // Seller delivered 0.05 BTC once -> left with 0.45 BTC and 100 + 2995.50 = $3,095.50 USD
  assert.equal(sFinal.balances.BTC, 0.45);
  assert.equal(sFinal.balances.USD, 3095.5);

  // Financial conservation invariant: Buyer USD delta (-3000) + Seller USD delta (+2995.50) + Platform Fee (+4.50) === 0
  const buyerUsdDelta = bFinal.balances.USD - 5000;
  const sellerUsdDelta = sFinal.balances.USD - 100;
  assert.equal(buyerUsdDelta + sellerUsdDelta + 4.5, 0);
});

test("DEF-003: Bilateral trade settlement automatically compensates buyer if seller has insufficient asset", async () => {
  await resetIsolatedDbs();
  const buyer = makeSyntheticUser("EKON-BUYER-FAIL", "b_fail", 5000, 0);
  const seller = makeSyntheticUser("EKON-SELLER-FAIL", "s_fail", 0, 0.01); // Only 0.01 BTC
  await createUser(buyer);
  await createUser(seller);

  await assert.rejects(
    () =>
      executeBilateralTradeSettlement({
        tradeId: "STL-FAIL-1",
        buyerId: buyer.id,
        sellerId: seller.id,
        baseAsset: "BTC",
        quoteAsset: "USD",
        quantity: 0.05, // Exceeds seller's 0.01 BTC
        price: 50000,
      }),
    (err) => err instanceof FinancialValidationError && err.statusCode === 409
  );

  // Buyer's $2,500 USD must be completely intact!
  const bAfter = await getAuthoritativeWallet(buyer.id);
  const sAfter = await getAuthoritativeWallet(seller.id);
  assert.equal(bAfter.balances.USD, 5000);
  assert.equal(sAfter.balances.BTC, 0.01);
});

test("DEF-003: P2P Escrow locks seller crypto on SELL offer and settles to buyer wallet on release", async () => {
  await resetIsolatedDbs();
  const seller = makeSyntheticUser("EKON-P2P-SEL", "p2p_seller", 0, 1.0);
  const buyer = makeSyntheticUser("EKON-P2P-BUY", "p2p_buyer", 0, 0);
  await createUser(seller);
  await createUser(buyer);

  const offer = await createSettlementOffer({
    offerType: "SELL",
    creatorId: seller.id,
    creatorName: seller.fullName,
    cryptoSymbol: "BTC",
    fiatCurrency: "USD",
    amount: 0.4,
    pricePerUnit: 60000,
    totalFiat: 24000,
    paymentRail: "Wise",
  });

  // Seller's 0.4 BTC is locked in escrow immediately
  const sLocked = await getAuthoritativeWallet(seller.id);
  assert.equal(sLocked.balances.BTC, 0.6);
  assert.equal(sLocked.lockedBalances.BTC, 0.4);

  // Buyer locks offer and marks fiat payment sent
  assert.equal((await advanceSettlementState(offer.id, "lock", buyer.id, buyer.fullName)).success, true);
  assert.equal((await advanceSettlementState(offer.id, "confirm_payment", buyer.id, buyer.fullName)).success, true);

  // Unauthorized buyer attempt to release escrow themselves is blocked!
  const unauthorizedRelease = await advanceSettlementState(offer.id, "release", buyer.id, buyer.fullName, "user");
  assert.equal(unauthorizedRelease.success, false);

  // Seller releases escrow -> 0.4 BTC consumed from locked; 0.15% fee = 0.0006 BTC; Buyer receives 0.3994 BTC
  const released = await advanceSettlementState(offer.id, "release", seller.id, seller.fullName, "user");
  assert.equal(released.success, true);

  const sFinal = await getAuthoritativeWallet(seller.id);
  const bFinal = await getAuthoritativeWallet(buyer.id);
  assert.equal(sFinal.balances.BTC, 0.6);
  assert.equal(sFinal.lockedBalances.BTC, 0);
  assert.equal(bFinal.balances.BTC, 0.3994);
});

// ============================================================================
// SECTION 12 & 13: FAILURE INJECTION, RECOVERY & READ-ONLY RECONCILIATION
// ============================================================================

test("Failure Injection & Recovery: Interrupted withdrawal between wallet debit and ledger write never reports COMPLETED and recovers idempotently on retry", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-FAIL-1", "fail_rec", 1000, 0);
  await createUser(user);

  // Inject failure right after wallet debit, before ledger entry insertion
  setFinancialFailureHooksForTesting({ failAfterWalletMutationBeforeLedger: true });

  await assert.rejects(
    () =>
      submitWithdrawal({
        userId: user.id,
        currency: "USD",
        amount: 250,
        method: "Wire",
        destination: "IBAN-FAIL-999",
        idempotencyKey: "recover-wdr-1",
      }),
    /INJECTED_FAILURE:failAfterWalletMutationBeforeLedger/
  );

  // Verify withdrawal was NOT falsely marked PENDING_APPROVAL or COMPLETED
  const rawWdr = await mongoClient
    .db("ekonnet_ledger")
    .collection("withdrawals")
    .findOne({ userId: user.id });
  assert.equal(rawWdr.status, "RESERVING");

  // Read-only reconciliation detects the interrupted RESERVING operation without mutating it
  const midRecon = await runReadOnlyFinancialReconciliation();
  assert.equal(midRecon.readOnly, true);
  assert.ok(
    midRecon.discrepancies.some((d) => d.code === "ORPHANED_INCOMPLETE_WITHDRAWAL"),
    "Reconciliation must flag interrupted withdrawal"
  );

  // Clear failure hook and retry with the same idempotencyKey -> recovers cleanly WITHOUT double-debiting!
  setFinancialFailureHooksForTesting(null);
  const recovered = await submitWithdrawal({
    userId: user.id,
    currency: "USD",
    amount: 250,
    method: "Wire",
    destination: "IBAN-FAIL-999",
    idempotencyKey: "recover-wdr-1",
  });

  assert.equal(recovered.withdrawal.status, "PENDING_APPROVAL");
  assert.equal(recovered.walletBalances.USD, 750); // Debited ONCE ($1000 - $250 = $750)
  assert.equal(recovered.lockedBalances.USD, 250);

  // Post-recovery reconciliation is 100% healthy (0 discrepancies)
  const postRecon = await runReadOnlyFinancialReconciliation();
  assert.equal(postRecon.summary.discrepanciesDetected, 0);
  assert.equal(postRecon.summary.healthy, true);
});

test("Failure Injection: Pre-wallet mutation failure leaves zero phantom records or balance loss", async () => {
  await resetIsolatedDbs();
  const user = makeSyntheticUser("EKON-FAIL-2", "fail_pre", 600, 0);
  await createUser(user);

  setFinancialFailureHooksForTesting({ failBeforeWalletMutation: true });

  await assert.rejects(
    () =>
      submitWithdrawal({
        userId: user.id,
        currency: "USD",
        amount: 100,
        method: "Wire",
        destination: "IBAN-PRE-1",
      }),
    /INJECTED_FAILURE:failBeforeWalletMutation/
  );

  setFinancialFailureHooksForTesting(null);
  const w = await getAuthoritativeWallet(user.id);
  assert.equal(w.balances.USD, 600);
  assert.equal(w.lockedBalances.USD, 0);

  const failedDoc = await mongoClient
    .db("ekonnet_ledger")
    .collection("withdrawals")
    .findOne({ userId: user.id });
  assert.equal(failedDoc.status, "FAILED");
});

test("Reconciliation detects synthetic tampered ledger gaps in read-only mode without altering records", async () => {
  await resetIsolatedDbs();
  const ledgerDb = mongoClient.db("ekonnet_ledger");

  // Insert an artificially corrupted COMPLETED withdrawal with no wallet debit and no journal
  await ledgerDb.collection("withdrawals").insertOne({
    reference: "WDR-CORRUPT-1",
    userId: "EKON-GHOST",
    currency: "USD",
    amount: 999,
    fee: 5,
    netPayout: 994,
    status: "COMPLETED",
    createdAt: new Date().toISOString(),
  });

  const report = await runReadOnlyFinancialReconciliation();
  assert.equal(report.readOnly, true);
  assert.equal(report.summary.healthy, false);
  assert.ok(report.summary.discrepanciesDetected >= 2);
  assert.ok(report.discrepancies.some((d) => d.code === "WITHDRAWAL_WITHOUT_LEDGER"));
  assert.ok(report.discrepancies.some((d) => d.code === "WITHDRAWAL_WITHOUT_WALLET_DEBIT"));

  // Confirm read-only: corrupted record is untouched
  const untouched = await ledgerDb.collection("withdrawals").findOne({ reference: "WDR-CORRUPT-1" });
  assert.equal(untouched.status, "COMPLETED");
});

// ============================================================================
// SECTION 11: COMPLETE HTTP API E2E FLOWS AGAINST PRODUCTION SERVER + ISOLATED DB
// ============================================================================

function generateTotpCode(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const output = [];
  for (const ch of clean) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const key = Buffer.from(output);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const pos = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[pos] & 0x7f) << 24) |
    ((hmac[pos + 1] & 0xff) << 16) |
    ((hmac[pos + 2] & 0xff) << 8) |
    (hmac[pos + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, "0");
}

function extractCookieHeader(res, cookieName) {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const raw of setCookies) {
    if (raw.startsWith(`${cookieName}=`)) return raw.split(";")[0];
  }
  const single = res.headers.get("set-cookie") || "";
  const match = single.match(new RegExp(`(${cookieName}=[^;]+)`));
  return match ? match[1] : null;
}

async function waitForHttp(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for Next.js server at ${url}`);
}

const hasBuild = fs.existsSync(path.join(process.cwd(), ".next", "BUILD_ID"));

test(
  "Complete HTTP API Financial Flows (Deposit -> Withdrawal -> Refund -> Bilateral Trade -> Auth/IDOR -> Reconcile) against isolated MongoDB & production server",
  { skip: !hasBuild ? "Run npm run build before HTTP API integration test" : false },
  async () => {
    await resetIsolatedDbs();
    const appPort = await getFreePort();
    const mongoUri = `mongodb://127.0.0.1:${testPort}/ekonnet_trader_db`;

    const adminSecret = "JBSWY3DPEHPK3PXP";
    const adminPasswordHash = await bcrypt.hash("AdminPass#2026!", 10);
    const buyerPasswordHash = await bcrypt.hash("BuyerPass#2026!", 10);
    const sellerPasswordHash = await bcrypt.hash("SellerPass#2026!", 10);

    const traderDb = mongoClient.db("ekonnet_trader_db");
    const ledgerDb = mongoClient.db("ekonnet_ledger");

    await traderDb.collection("users").insertMany([
      {
        id: "EKON-ADM-API1",
        username: "api_master_admin",
        password: adminPasswordHash,
        fullName: "API Master Admin",
        role: "master_admin",
        emails: ["admin@api.synthetic"],
        phones: ["+10000000001"],
        kycStatus: "approved",
        packageTier: "Enterprise",
        isLocked: false,
        failedLoginAttempts: 0,
        twoFactorEnabled: true,
        twoFactorSecret: adminSecret,
        walletBalances: { USD: 0, BTC: 0, XRP: 0, ETH: 0, BCH: 0 },
        createdAt: new Date().toISOString(),
      },
      {
        id: "EKON-ADM-API2",
        username: "api_master_admin2",
        password: adminPasswordHash,
        fullName: "API Master Admin Two",
        role: "master_admin",
        emails: ["admin2@api.synthetic"],
        phones: ["+10000000004"],
        kycStatus: "approved",
        packageTier: "Enterprise",
        isLocked: false,
        failedLoginAttempts: 0,
        twoFactorEnabled: true,
        twoFactorSecret: adminSecret,
        walletBalances: { USD: 0, BTC: 0, XRP: 0, ETH: 0, BCH: 0 },
        createdAt: new Date().toISOString(),
      },
      {
        id: "EKON-CUST-BUYER",
        username: "api_buyer",
        password: buyerPasswordHash,
        fullName: "API Synthetic Buyer",
        role: "user",
        emails: ["buyer@api.synthetic"],
        phones: ["+10000000002"],
        kycStatus: "approved",
        packageTier: "Pro Trader",
        isLocked: false,
        failedLoginAttempts: 0,
        twoFactorEnabled: false,
        walletBalances: { USD: 1000, BTC: 0, XRP: 0, ETH: 0, BCH: 0 },
        createdAt: new Date().toISOString(),
      },
      {
        id: "EKON-CUST-SELLER",
        username: "api_seller",
        password: sellerPasswordHash,
        fullName: "API Synthetic Seller",
        role: "user",
        emails: ["seller@api.synthetic"],
        phones: ["+10000000003"],
        kycStatus: "approved",
        packageTier: "Pro Trader",
        isLocked: false,
        failedLoginAttempts: 0,
        twoFactorEnabled: false,
        walletBalances: { USD: 100, BTC: 1.0, XRP: 0, ETH: 0, BCH: 0 },
        createdAt: new Date().toISOString(),
      },
    ]);

    const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
    const nextProc = spawn(
      process.execPath,
      [nextBin, "start", "-p", String(appPort), "-H", "127.0.0.1"],
      {
        env: {
          ...process.env,
          NODE_ENV: "production",
          MONGODB_URI: mongoUri,
          JWT_SECRET: crypto.randomBytes(48).toString("hex"),
          SSO_JWT_SECRET: crypto.randomBytes(48).toString("hex"),
          PYTHON_SERVICE_SECRET: crypto.randomBytes(32).toString("hex"),
          TRUST_PROXY: "true",
          EMAIL_DELIVERY_MODE: "outbox_only",
        },
        stdio: "ignore",
      }
    );

    try {
      const baseUrl = `http://127.0.0.1:${appPort}`;
      await waitForHttp(`${baseUrl}/api/health/live`);

      const buyerLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.11" },
        body: JSON.stringify({ identifier: "api_buyer", password: "BuyerPass#2026!" }),
      });
      assert.equal(buyerLoginRes.status, 200);
      const buyerCookie = extractCookieHeader(buyerLoginRes, "ekonnet_auth_token");

      const sellerLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.12" },
        body: JSON.stringify({ identifier: "api_seller", password: "SellerPass#2026!" }),
      });
      assert.equal(sellerLoginRes.status, 200);
      const sellerCookie = extractCookieHeader(sellerLoginRes, "ekonnet_auth_token");

      const adminLoginRes = await fetch(`${baseUrl}/api/auth/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.13" },
        body: JSON.stringify({
          identifier: "api_master_admin",
          password: "AdminPass#2026!",
          twoFactorCode: generateTotpCode(adminSecret),
        }),
      });
      assert.equal(adminLoginRes.status, 200);
      const adminCookie = extractCookieHeader(adminLoginRes, "ekonnet_admin_token");

      const adminLogin2 = await fetch(`${baseUrl}/api/auth/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.14" },
        body: JSON.stringify({ identifier: "api_master_admin2", password: "AdminPass#2026!", twoFactorCode: generateTotpCode(adminSecret) }),
      });
      assert.equal(adminLogin2.status, 200);
      const admin2Cookie = extractCookieHeader(adminLogin2, "ekonnet_admin_token");

      // Flow 1: Deposit -> Admin Approval -> Authoritative User & Admin Balance Agreement
      const depSubmitRes = await fetch(`${baseUrl}/api/finance/deposit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: buyerCookie, "x-forwarded-for": "198.51.100.11" },
        body: JSON.stringify({
          amount: 2000,
          currency: "USD",
          paymentRail: "Direct Wire",
          transactionRef: "API-WIRE-5001",
        }),
      });
      assert.equal(depSubmitRes.status, 200);
      const depositId = (await depSubmitRes.json()).deposit.id;

      await ledgerDb
        .collection("deposit_requests")
        .updateOne({ id: depositId }, { $set: { "cvVerification.status": "MANUAL_REVIEW_REQUIRED" } });

      const approveRes = await fetch(`${baseUrl}/api/finance/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie, "x-forwarded-for": "198.51.100.13" },
        body: JSON.stringify({
          depositId,
          manualVerificationConfirmed: true,
          manualVerificationNote: "Confirmed wire receipt against bank settlement ledger.",
        }),
      });
      assert.equal(approveRes.status, 200);

      const [userWalletJson, userMeJson, adminWalletJson, adminUsersJson] = await Promise.all([
        fetch(`${baseUrl}/api/wallet?includeHistory=true`, { headers: { Cookie: buyerCookie } }).then((r) => r.json()),
        fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: buyerCookie } }).then((r) => r.json()),
        fetch(`${baseUrl}/api/wallet?userId=EKON-CUST-BUYER`, { headers: { Cookie: adminCookie } }).then((r) => r.json()),
        fetch(`${baseUrl}/api/admin/users`, { headers: { Cookie: adminCookie } }).then((r) => r.json()),
      ]);
      const buyerInAdminList = adminUsersJson.data.find((u) => u.id === "EKON-CUST-BUYER");

      assert.equal(userWalletJson.data.walletBalances.USD, 3000);
      assert.equal(userMeJson.user.walletBalances.USD, 3000);
      assert.equal(adminWalletJson.data.walletBalances.USD, 3000);
      assert.equal(buyerInAdminList.walletBalances.USD, 3000);
      assert.ok(userWalletJson.data.ledgerHistory.length >= 1);

      // Auth & IDOR checks
      assert.equal(
        (await fetch(`${baseUrl}/api/wallet?userId=EKON-CUST-SELLER`, { headers: { Cookie: buyerCookie } })).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/finance/withdraw`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: buyerCookie, "x-forwarded-for": "198.51.100.11" },
            body: JSON.stringify({ userId: "EKON-CUST-SELLER", currency: "USD", amount: 50, method: "Wire", destination: "DEST-SPOOF" }),
          })
        ).status,
        403
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/finance/refund`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: buyerCookie },
            body: JSON.stringify({ depositId, reason: "Customer self-refund attempt" }),
          })
        ).status,
        401
      );

      // Flow 2: Withdrawal -> Debit + Lock -> Admin Approval
      const wdrBody = { currency: "USD", amount: 500, method: "Direct Wire", destination: "IBAN-HTTP-998877" };
      const wdrHeaders = { "Content-Type": "application/json", Cookie: buyerCookie, "Idempotency-Key": "http-wdr-key-1", "x-forwarded-for": "198.51.100.11" };
      const wdrChallenge = await fetch(`${baseUrl}/api/finance/withdraw`, { method: "POST", headers: wdrHeaders, body: JSON.stringify(wdrBody) });
      assert.equal(wdrChallenge.status, 202);
      const challengeJson = await wdrChallenge.json();
      assert.equal(challengeJson.confirmationRequired, true);
      const outbox = await ledgerDb.collection("email_outbox").findOne({ challengeId: challengeJson.challengeId });
      const tokenMatch = outbox.body.match(/challenge CNF-[A-F0-9]+: ([a-f0-9]+)/i);
      assert.ok(tokenMatch, "confirmation token present in email outbox");
      // amount tampering must invalidate the confirmation
      const tampered = await fetch(`${baseUrl}/api/finance/withdraw`, {
        method: "POST", headers: wdrHeaders,
        body: JSON.stringify({ ...wdrBody, amount: 900, confirmation: { challengeId: challengeJson.challengeId, token: tokenMatch[1] } }),
      });
      assert.equal(tampered.status, 409);
      const wdrRes = await fetch(`${baseUrl}/api/finance/withdraw`, {
        method: "POST", headers: wdrHeaders,
        body: JSON.stringify({ ...wdrBody, confirmation: { challengeId: challengeJson.challengeId, token: tokenMatch[1] } }),
      });
      assert.equal(wdrRes.status, 200);
      const wdrJson = await wdrRes.json();
      assert.equal(wdrJson.walletBalances.USD, 2500);
      assert.equal(wdrJson.lockedBalances.USD, 500);
      // replay of the same confirmation is rejected
      const replay = await fetch(`${baseUrl}/api/finance/withdraw`, {
        method: "POST", headers: wdrHeaders,
        body: JSON.stringify({ ...wdrBody, confirmation: { challengeId: challengeJson.challengeId, token: tokenMatch[1] } }),
      });
      assert.equal(replay.status, 409);

      const wdrApproveRes = await fetch(`${baseUrl}/api/finance/withdraw`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: adminCookie, "x-forwarded-for": "198.51.100.13" },
        body: JSON.stringify({ reference: wdrJson.data.reference, action: "APPROVE" }),
      });
      assert.equal(wdrApproveRes.status, 200);
      const wdrApproveJson = await wdrApproveRes.json();
      assert.equal(wdrApproveJson.data.status, "APPROVED");
      assert.equal(wdrApproveJson.lockedBalances.USD, 500);

      // approver cannot also confirm the payout
      const selfConfirm = await fetch(`${baseUrl}/api/finance/withdraw`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: adminCookie, "x-forwarded-for": "198.51.100.13" },
        body: JSON.stringify({ reference: wdrJson.data.reference, action: "CONFIRM_MANUAL_PAYOUT", evidenceReference: "WIRE-OUT-9001", evidenceNote: "Bank statement line verified" }),
      });
      assert.ok([403, 409].includes(selfConfirm.status), "self confirmation blocked, got " + selfConfirm.status);

      const payoutDone = await fetch(`${baseUrl}/api/finance/withdraw`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: admin2Cookie, "x-forwarded-for": "198.51.100.14" },
        body: JSON.stringify({ reference: wdrJson.data.reference, action: "CONFIRM_MANUAL_PAYOUT", evidenceReference: "WIRE-OUT-9001", evidenceNote: "Bank statement line verified" }),
      });
      assert.equal(payoutDone.status, 200);
      const payoutJson = await payoutDone.json();
      assert.equal(payoutJson.data.status, "COMPLETED");
      assert.equal(payoutJson.lockedBalances.USD, 0);

      // Flow 3: Refund Reversal -> Wallet Debit
      const refundRes = await fetch(`${baseUrl}/api/finance/refund`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
          "Idempotency-Key": "http-rfd-key-1",
          "x-forwarded-for": "198.51.100.13",
        },
        body: JSON.stringify({ depositId, amount: 400, reason: "Partial wire adjustment refund" }),
      });
      assert.equal(refundRes.status, 200);
      const refundJson = await refundRes.json();
      assert.equal(refundJson.walletBalances.USD, 2100);

      // Flow 4: Bilateral Trade Settlement -> Both Wallets Settled
      const tradeRes = await fetch(`${baseUrl}/api/finance/trade-execute`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: adminCookie,
          "Idempotency-Key": "http-bilat-trade-1",
          "x-forwarded-for": "198.51.100.13",
        },
        body: JSON.stringify({
          tradeId: "TRD-HTTP-BILAT-1",
          buyerId: "EKON-CUST-BUYER",
          sellerId: "EKON-CUST-SELLER",
          baseAsset: "BTC",
          quoteAsset: "USD",
          quantity: 0.02,
          price: 50000,
        }),
      });
      assert.equal(tradeRes.status, 200);

      const [bReadAfter, sReadAfter] = await Promise.all([
        fetch(`${baseUrl}/api/wallet`, { headers: { Cookie: buyerCookie } }).then((r) => r.json()),
        fetch(`${baseUrl}/api/wallet`, { headers: { Cookie: sellerCookie } }).then((r) => r.json()),
      ]);
      assert.equal(bReadAfter.data.walletBalances.USD, 1100);
      assert.equal(bReadAfter.data.walletBalances.BTC, 0.02);
      assert.equal(sReadAfter.data.walletBalances.BTC, 0.98);
      assert.equal(sReadAfter.data.walletBalances.USD, 1098.5);

      // Read-only Reconciliation HTTP check (0 discrepancies)
      const reconRes = await fetch(`${baseUrl}/api/admin/finance/reconcile`, { headers: { Cookie: adminCookie } });
      assert.equal(reconRes.status, 200);
      const reconJson = await reconRes.json();
      assert.equal(reconJson.readOnly, true);
      assert.equal(reconJson.summary.discrepanciesDetected, 0);
      assert.equal(reconJson.summary.healthy, true);

      // Persisted DB Verification
      const persistedBuyer = await ledgerDb.collection("wallets").findOne({ userId: "EKON-CUST-BUYER" });
      const persistedSeller = await ledgerDb.collection("wallets").findOne({ userId: "EKON-CUST-SELLER" });
      assert.equal(persistedBuyer.balances.USD, 1100);
      assert.equal(persistedBuyer.balances.BTC, 0.02);
      assert.equal(persistedSeller.balances.USD, 1098.5);
      assert.equal(persistedSeller.balances.BTC, 0.98);
    } finally {
      await new Promise((resolve) => {
        nextProc.once("exit", resolve);
        nextProc.kill();
        setTimeout(resolve, 2500);
      });
    }
  }
);
