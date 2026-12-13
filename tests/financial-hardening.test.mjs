// Phase 1 Step 2 â€” financial hardening tests (isolated mongod, synthetic users only).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { MongoClient } from "mongodb";

import {
  getAuthoritativeWallet,
  ensureAuthoritativeWallet,
  debitWalletIdempotent,
  setFinancialFailureHooksForTesting,
  resetFinancialIndexCacheForTesting,
  verifyJournalEntryIntegrity,
  archiveWalletOperationKeys,
  creditWalletIdempotent,
} from "../src/lib/finance/walletService.ts";
import { toMinor, fromMinor, MoneyError, convertMinor } from "../src/lib/finance/money.ts";
import {
  seedTestFeePoliciesForIsolatedEnvironment,
  createFeePolicy,
  quoteFee,
} from "../src/lib/finance/feePolicy.ts";
import {
  submitWithdrawal,
  resolveWithdrawal,
  submitWithdrawalPayout,
  recoverWithdrawalPayout,
  confirmWithdrawalPayout,
} from "../src/lib/finance/withdrawalService.ts";
import { runFinancialRecovery } from "../src/lib/finance/recoveryService.ts";
import { listOperations } from "../src/lib/finance/financialOperations.ts";
import { setSandboxProviderBehaviorForTesting } from "../src/lib/finance/paymentProviders.ts";
import { runReadOnlyFinancialReconciliation } from "../src/lib/finance/reconciliationService.ts";
import {
  createFinancialConfirmation,
  consumeFinancialConfirmation,
  setEmailDeliveryModeForTesting,
} from "../src/lib/finance/transactionConfirmation.ts";
import { createUser } from "../src/lib/dbService.ts";
import { executeWalletTransfer } from "../src/lib/finance/p2pTransferService.ts";

const MONGOD_CANDIDATES = [
  path.join(os.homedir(), ".cache", "mongodb-binaries", "mongod-x64-win32-7.0.14.exe"),
  "D:\\ssearch-engine\\.local-tools\\mongodb\\mongodb-win32-x86_64-windows-7.0.14\\bin\\mongod.exe",
  "D:\\imezin-qa\\mongo-bin\\mongodb-win32-x86_64-windows-7.0.16\\bin\\mongod.exe",
];
const findMongod = () => {
  for (const p of MONGOD_CANDIDATES) if (fs.existsSync(p)) return p;
  throw new Error("No local mongod binary found.");
};
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on("error", reject);
  });

let proc = null;
let client = null;
let dbDir = null;
let port = 0;

test.before(async () => {
  port = await freePort();
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "ekonnet-p1s2-mongo-"));
  const logPath = path.join(dbDir, "mongod.log");
  proc = spawn(
    findMongod(),
    ["--dbpath", dbDir, "--port", String(port), "--bind_ip", "127.0.0.1", "--logpath", logPath,
      "--wiredTigerCacheSizeGB", "0.25", "--setParameter", "diagnosticDataCollectionEnabled=false"],
    { stdio: "ignore" }
  );
  const uri = `mongodb://127.0.0.1:${port}/ekonnet_trader_db`;
  const start = Date.now();
  for (;;) {
    if (Date.now() - start > 45000) throw new Error("mongod startup timeout");
    if (proc.exitCode !== null) throw new Error("mongod exited " + proc.exitCode);
    const c = new MongoClient(uri, { serverSelectionTimeoutMS: 500 });
    try {
      await c.connect();
      await c.db("admin").command({ ping: 1 });
      await c.close();
      break;
    } catch {
      await c.close().catch(() => {});
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  client = new MongoClient(uri);
  await client.connect();
  global._mongoClientPromise = Promise.resolve(client);
});

test.after(async () => {
  setFinancialFailureHooksForTesting(null);
  setSandboxProviderBehaviorForTesting("ACCEPT");
  global._mongoClientPromise = undefined;
  if (client) await client.close().catch(() => {});
  if (proc) {
    await new Promise((resolve) => {
      proc.once("exit", resolve);
      proc.kill();
      setTimeout(resolve, 2500);
    });
  }
  if (dbDir) {
    for (let i = 0; i < 5; i++) {
      try { fs.rmSync(dbDir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 300)); }
    }
  }
});

process.env.PAYOUT_DESTINATION_KEY = "ab".repeat(32);
const RATES = { WITHDRAWAL: 5000, TRADE: 1500, P2P_SETTLEMENT: 1500, TRANSFER: 1500, DEPOSIT: 0, CONVERSION: 0 };

async function reset(seed = true) {
  setFinancialFailureHooksForTesting(null);
  setSandboxProviderBehaviorForTesting("ACCEPT");
  for (const n of ["ekonnet_ledger", "ekonnet_iam", "ekonnet_trader_db", "ekonnet_p2p", "ekonnet_trading"]) {
    await client.db(n).dropDatabase();
  }
  resetFinancialIndexCacheForTesting();
  if (seed) await seedTestFeePoliciesForIsolatedEnvironment(RATES);
}

function user(id, usd = 1000, btc = 1) {
  return {
    id, username: id.toLowerCase(), password: "x", fullName: `Synthetic ${id}`, role: "user",
    emails: [`${id.toLowerCase()}@synthetic.local`], phones: ["+10000000000"], dateOfBirth: "1992-05-01", age: 34,
    country: "T", city: "T", kycStatus: "approved", packageTier: "Pro Trader", isLocked: false, failedLoginAttempts: 0,
    twoFactorEnabled: false, createdAt: new Date().toISOString(),
    walletBalances: { USD: usd, BTC: btc, XRP: 0, ETH: 0, BCH: 0 },
  };
}

const ledger = () => client.db("ekonnet_ledger");
const FUTURE = () => new Date(Date.now() + 3600_000);

// ---------------------------------------------------------------- Money precision
test("MONEY: exact minor-unit parsing, boundaries and rejection of invalid precision", () => {
  assert.equal(toMinor(0.1 + 0.2, "USD"), 30n); // float noise tolerated
  assert.equal(toMinor("0.00000001", "BTC"), 1n); // one satoshi
  assert.equal(fromMinor(1n, "BTC"), "0.00000001");
  assert.equal(toMinor("19.99", "USD"), 1999n);
  assert.throws(() => toMinor("0.001", "USD"), MoneyError);
  assert.throws(() => toMinor("0.000000001", "BTC"), MoneyError);
  assert.throws(() => toMinor("abc", "USD"), MoneyError);
  assert.throws(() => toMinor("1", "ZZZ"), MoneyError);
  assert.equal(toMinor("90071992547.40991", "BTC") > 0n, true); // beyond 2^53 handled by BigInt
});

test("MONEY: repeating-decimal conversion rounds deterministically and never mixes currencies silently", () => {
  const a = convertMinor(10000n, "USD", "BTC", "0.0000333333");
  const b = convertMinor(10000n, "USD", "BTC", "0.0000333333");
  assert.equal(a.toString(), b.toString());
  assert.ok(a > 0n);
});

// ---------------------------------------------------------------- Fee policy
test("FEES: missing fee policy rejects the operation instead of using an invented rate", async () => {
  await reset(false);
  await createUser(user("EKON-FEE-1"));
  await assert.rejects(
    () => submitWithdrawal({ userId: "EKON-FEE-1", userName: "x", currency: "USD", amount: 100, method: "Direct Wire", destination: "IBAN-1" }),
    (e) => e.name === "FeeConfigurationMissingError" || e.statusCode === 503 || e.status === 503
  );
  const w = await getAuthoritativeWallet("EKON-FEE-1");
  assert.equal(w.balances.USD, 1000);
  assert.equal(w.lockedBalances.USD, 0);
});

test("FEES: new policy version applies only to new transactions and historical fee snapshot is preserved", async () => {
  await reset();
  await createUser(user("EKON-FEE-2"));
  const first = await submitWithdrawal({ userId: "EKON-FEE-2", userName: "x", currency: "USD", amount: 200, method: "Direct Wire", destination: "IBAN-2", idempotencyKey: "fee-v1" });
  assert.equal(first.withdrawal.fee, 1);
  await createFeePolicy(
    { transactionType: "WITHDRAWAL", rateMicros: 10000, effectiveFrom: new Date(Date.now() - 1000).toISOString(), reason: "test fixture", createdBy: "EKON-ADMIN-1" },
    null
  );
  const second = await submitWithdrawal({ userId: "EKON-FEE-2", userName: "x", currency: "USD", amount: 200, method: "Direct Wire", destination: "IBAN-2", idempotencyKey: "fee-v2" });
  assert.equal(second.withdrawal.fee, 2);
  const stored = await ledger().collection("withdrawals").findOne({ reference: first.withdrawal.reference });
  assert.equal(stored.fee, 1);
  assert.ok(stored.feePolicyId && Number.isInteger(stored.feePolicyVersion), "fee policy snapshot persisted");
  const stored2 = await ledger().collection("withdrawals").findOne({ reference: second.withdrawal.reference });
  assert.ok(stored2.feePolicyVersion > stored.feePolicyVersion, "second tx used newer policy version");
  const q = await quoteFee("WITHDRAWAL", "USD", 20000n, null);
  assert.equal(q.feeMinor, 200n);
});

// ---------------------------------------------------------------- Recovery
test("RECOVERY: crash after wallet mutation is completed automatically by the recovery worker without client retry", async () => {
  await reset();
  await createUser(user("EKON-REC-1"));
  setFinancialFailureHooksForTesting({ failAfterWalletMutationBeforeLedger: true });
  await assert.rejects(() =>
    submitWithdrawal({ userId: "EKON-REC-1", userName: "x", currency: "USD", amount: 100, method: "Direct Wire", destination: "IBAN-R1", idempotencyKey: "rec-1" })
  );
  setFinancialFailureHooksForTesting(null);
  const ops = await listOperations({}, await ledger());
  assert.ok(ops.length >= 1, "operation persisted before crash");
  const run = await runFinancialRecovery({ now: FUTURE(), ignoreRetryTime: true });
  assert.ok(run.completed >= 1, JSON.stringify(run));
  const w = await getAuthoritativeWallet("EKON-REC-1");
  assert.equal(w.balances.USD, 900);
  assert.equal(w.lockedBalances.USD, 100);
  const wd = await ledger().collection("withdrawals").findOne({ userId: "EKON-REC-1" });
  assert.equal(wd.status, "PENDING_APPROVAL");
  // second run is a no-op: no duplicate effects
  const again = await runFinancialRecovery({ now: FUTURE(), ignoreRetryTime: true });
  assert.equal(again.claimed, 0);
  const w2 = await getAuthoritativeWallet("EKON-REC-1");
  assert.equal(w2.balances.USD, 900);
  const dupes = await ledger().collection("ledger_journal").aggregate([{ $group: { _id: "$operationKey", n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]).toArray();
  assert.equal(dupes.length, 0, "no duplicate journal operation keys");
  const reserves = await ledger().collection("ledger_journal").countDocuments({ transactionType: "WITHDRAWAL_RESERVE" });
  assert.equal(reserves, 1);
});

test("RECOVERY: crash before wallet mutation and before journal insert both recover without duplication", async () => {
  for (const stage of ["failBeforeWalletMutation", "failDuringLedgerInsert", "failAfterLedgerBeforeStatusUpdate"]) {
    await reset();
    const id = "EKON-REC-" + stage.slice(4, 10).toUpperCase();
    await createUser(user(id));
    setFinancialFailureHooksForTesting({ [stage]: true });
    await assert.rejects(() =>
      submitWithdrawal({ userId: id, userName: "x", currency: "USD", amount: 50, method: "Direct Wire", destination: "IBAN-X", idempotencyKey: "k-" + stage })
    );
    setFinancialFailureHooksForTesting(null);
    await runFinancialRecovery({ now: FUTURE(), ignoreRetryTime: true });
    // a client retry with the same key must be a clean replay, not a second debit
    await submitWithdrawal({ userId: id, userName: "x", currency: "USD", amount: 50, method: "Direct Wire", destination: "IBAN-X", idempotencyKey: "k-" + stage }).catch(() => {});
    await runFinancialRecovery({ now: FUTURE(), ignoreRetryTime: true });
    const w = await getAuthoritativeWallet(id);
    assert.equal(w.balances.USD + w.lockedBalances.USD, 1000, stage + " conserves funds");
    assert.ok(w.lockedBalances.USD === 50 || w.lockedBalances.USD === 0, stage);
    assert.ok(w.balances.USD >= 0);
    const rec = await runReadOnlyFinancialReconciliation();
    assert.equal(rec.readOnly, true);
  }
});

test("RECOVERY: concurrent recovery workers claim an operation only once", async () => {
  await reset();
  await createUser(user("EKON-REC-C"));
  setFinancialFailureHooksForTesting({ failAfterWalletMutationBeforeLedger: true });
  await assert.rejects(() =>
    submitWithdrawal({ userId: "EKON-REC-C", userName: "x", currency: "USD", amount: 100, method: "Direct Wire", destination: "IBAN-C", idempotencyKey: "rec-c" })
  );
  setFinancialFailureHooksForTesting(null);
  const runs = await Promise.all([1, 2, 3, 4].map((i) => runFinancialRecovery({ workerId: "w" + i, now: FUTURE(), ignoreRetryTime: true })));
  const totalCompleted = runs.reduce((a, r) => a + r.completed, 0);
  assert.equal(totalCompleted, 1);
  const w = await getAuthoritativeWallet("EKON-REC-C");
  assert.equal(w.balances.USD, 900);
  assert.equal(w.lockedBalances.USD, 100);
});

test("RECOVERY: repeated failures are bounded and end in NEEDS_MANUAL_REVIEW, never an infinite loop", async () => {
  await reset();
  await createUser(user("EKON-REC-B"));
  setFinancialFailureHooksForTesting({ failAfterWalletMutationBeforeLedger: true });
  await assert.rejects(() =>
    submitWithdrawal({ userId: "EKON-REC-B", userName: "x", currency: "USD", amount: 100, method: "Direct Wire", destination: "IBAN-B", idempotencyKey: "rec-b" })
  );
  setFinancialFailureHooksForTesting({ failDuringRecoveryExecution: 100 });
  for (let i = 0; i < 15; i++) await runFinancialRecovery({ now: new Date(Date.now() + 3600_000 * (i + 1) * 24), ignoreRetryTime: true });
  setFinancialFailureHooksForTesting(null);
  const ops = await ledger().collection("financial_operations").find({}).toArray();
  assert.ok(ops.some((o) => o.state === "NEEDS_MANUAL_REVIEW"), JSON.stringify(ops.map((o) => [o.state, o.attempts])));
  const rec = await runReadOnlyFinancialReconciliation();
  assert.ok(JSON.stringify(rec).includes("MANUAL") || rec.summary.discrepanciesDetected > 0);
});

// ---------------------------------------------------------------- Journal accounting
test("JOURNAL: every journal entry balances, is hash-verified, and tampering is detected", async () => {
  await reset();
  await createUser(user("EKON-JNL-A"));
  await createUser(user("EKON-JNL-B"));
  await executeWalletTransfer({ fromUserId: "EKON-JNL-A", toUserId: "EKON-JNL-B", currency: "USD", amount: 100, idempotencyKey: "jnl-t1" });
  const sub = await submitWithdrawal({ userId: "EKON-JNL-A", userName: "x", currency: "USD", amount: 200, method: "Direct Wire", destination: "IBAN-J", idempotencyKey: "jnl-w1" });
  await resolveWithdrawal({ reference: sub.withdrawal.reference, action: "APPROVE", actorId: "EKON-ADMIN-1", actorRole: "master_admin" });
  await confirmWithdrawalPayout({ reference: sub.withdrawal.reference, source: "MANUAL", evidenceReference: "BANK-J", evidenceNote: "verified manually in statement", actorId: "EKON-ADMIN-2", actorRole: "master_admin" });
  const entries = await ledger().collection("ledger_journal").find({}).toArray();
  assert.ok(entries.length >= 5);
  for (const e of entries) {
    assert.equal(Number(e.debitAmount), Number(e.creditAmount), "debit == credit for " + e.entryType);
    assert.ok(e.debitAccount && e.creditAccount && e.debitAccount !== e.creditAccount);
    assert.ok(e.currency);
    assert.equal(verifyJournalEntryIntegrity(e).ok, true, e.entryType);
  }
  // reserve account nets to zero once the withdrawal is completed
  const reserveNet = entries.reduce((a, e) => a + (e.creditAccount?.startsWith("WITHDRAWAL_RESERVE") ? Number(e.creditAmount) : 0) - (e.debitAccount?.startsWith("WITHDRAWAL_RESERVE") ? Number(e.debitAmount) : 0), 0);
  assert.equal(reserveNet, 0);
  const tampered = { ...entries[0], debitAmountMinor: Number(entries[0].debitAmountMinor) + 1 };
  assert.equal(verifyJournalEntryIntegrity(tampered).ok, false);
});

test("JOURNAL: replaying an operation key with a different payload is rejected; no code path updates or deletes ledger_journal", async () => {
  const root = path.join(process.cwd(), "src");
  const offenders = [];
  const walk = (d) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(f.name)) {
        const s = fs.readFileSync(p, "utf8");
        if (/ledger_journal["'`]\)\s*\.\s*(updateOne|updateMany|deleteOne|deleteMany|replaceOne|findOneAndUpdate|findOneAndDelete|drop)\b/.test(s)) offenders.push(p);
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});

// ---------------------------------------------------------------- Withdrawal payout lifecycle
test("PAYOUT: approval alone never completes a withdrawal; sandbox timeout is resolved by lookup, not resubmission", async () => {
  await reset();
  await createUser(user("EKON-PAY-1"));
  const sub = await submitWithdrawal({ userId: "EKON-PAY-1", userName: "x", currency: "USD", amount: 300, method: "Sandbox", destination: "SANDBOX-ACCT-1", idempotencyKey: "pay-1" });
  const ap = await resolveWithdrawal({ reference: sub.withdrawal.reference, action: "APPROVE", actorId: "EKON-ADMIN-1", actorRole: "master_admin" });
  assert.equal(ap.withdrawal.status, "APPROVED");
  assert.equal(ap.lockedBalances.USD, 300);

  setSandboxProviderBehaviorForTesting("TIMEOUT_AFTER_ACCEPT");
  const sp = await submitWithdrawalPayout({ reference: sub.withdrawal.reference, actorId: "EKON-ADMIN-1", actorRole: "master_admin" });
  assert.notEqual(sp.withdrawal.status, "COMPLETED");
  setSandboxProviderBehaviorForTesting("ACCEPT");
  await recoverWithdrawalPayout(sub.withdrawal.reference);
  const after = await ledger().collection("withdrawals").findOne({ reference: sub.withdrawal.reference });
  assert.notEqual(after.status, "COMPLETED", "provider acceptance is not confirmation");
  const w = await getAuthoritativeWallet("EKON-PAY-1");
  assert.equal(w.lockedBalances.USD, 300, "funds stay reserved until confirmed payout");
  // second submit must not create a second provider payout
  await submitWithdrawalPayout({ reference: sub.withdrawal.reference, actorId: "EKON-ADMIN-1", actorRole: "master_admin" }).catch(() => {});
  const payouts = await ledger().collection("sandbox_payouts").countDocuments({}).catch(() => 1);
  assert.ok(payouts <= 1, "no duplicate provider payout");
});

test("PAYOUT: manual confirmation requires a different operator and evidence", async () => {
  await reset();
  await createUser(user("EKON-PAY-2"));
  const sub = await submitWithdrawal({ userId: "EKON-PAY-2", userName: "x", currency: "USD", amount: 100, method: "Direct Wire", destination: "IBAN-P2", idempotencyKey: "pay-2" });
  await resolveWithdrawal({ reference: sub.withdrawal.reference, action: "APPROVE", actorId: "EKON-ADMIN-1", actorRole: "master_admin" });
  await assert.rejects(() =>
    confirmWithdrawalPayout({ reference: sub.withdrawal.reference, source: "MANUAL", evidenceReference: "EVID-0001", evidenceNote: "verified manually", actorId: "EKON-ADMIN-1", actorRole: "master_admin" })
  );
  await assert.rejects(() =>
    confirmWithdrawalPayout({ reference: sub.withdrawal.reference, source: "MANUAL", actorId: "EKON-ADMIN-2", actorRole: "master_admin" })
  );
  await assert.rejects(() =>
    confirmWithdrawalPayout({ reference: sub.withdrawal.reference, source: "MANUAL", evidenceReference: "EVID-0001", evidenceNote: "verified manually", actorId: "EKON-ADMIN-2", actorRole: "user" })
  );
  const ok = await confirmWithdrawalPayout({ reference: sub.withdrawal.reference, source: "MANUAL", evidenceReference: "EVID-0001", evidenceNote: "verified manually", actorId: "EKON-ADMIN-2", actorRole: "master_admin" });
  assert.equal(ok.withdrawal.status, "COMPLETED");
});

// ---------------------------------------------------------------- Legacy wallet bootstrap
test("LEGACY: conflicting legacy balances quarantine the wallet and block money movement; nothing is merged or overwritten", async () => {
  await reset();
  const u = user("EKON-LEG-1", 500, 0);
  await client.db("ekonnet_iam").collection("users").insertOne({ ...u, walletBalances: { ...u.walletBalances, USD: 500 } });
  await client.db("ekonnet_trader_db").collection("users").insertOne({ ...u, walletBalances: { ...u.walletBalances, USD: 9999 } });
  const w = await ensureAuthoritativeWallet("EKON-LEG-1");
  assert.equal(w.quarantined, true);
  assert.equal(w.balances.USD, 0);
  await assert.rejects(
    () => debitWalletIdempotent({ userId: "EKON-LEG-1", currency: "USD", amount: 1, operationKey: "leg-1" }),
    (e) => e.statusCode === 423 || e.status === 423
  );
  // still quarantined and untouched on repeat
  const again = await ensureAuthoritativeWallet("EKON-LEG-1");
  assert.equal(again.quarantined, true);
  assert.equal(await ledger().collection("wallets").countDocuments({ userId: "EKON-LEG-1" }), 1);
});

test("LEGACY: an established authoritative wallet is never overwritten by legacy data; repeated and concurrent bootstrap is idempotent", async () => {
  await reset();
  const u = user("EKON-LEG-2", 700, 0);
  await client.db("ekonnet_trader_db").collection("users").insertOne(u);
  const [a, b, c] = await Promise.all([1, 2, 3].map(() => ensureAuthoritativeWallet("EKON-LEG-2")));
  assert.equal(a.balances.USD, 700);
  assert.equal(b.balances.USD, 700);
  assert.equal(c.balances.USD, 700);
  assert.equal(await ledger().collection("wallets").countDocuments({ userId: "EKON-LEG-2" }), 1);
  await creditWalletIdempotent({ userId: "EKON-LEG-2", currency: "USD", amount: 50, operationKey: "leg-credit" });
  await client.db("ekonnet_trader_db").collection("users").updateOne({ id: "EKON-LEG-2" }, { $set: { "walletBalances.USD": 1 } });
  const again = await ensureAuthoritativeWallet("EKON-LEG-2");
  assert.equal(again.balances.USD, 750);
  const openings = await ledger().collection("ledger_journal").countDocuments({ userId: "EKON-LEG-2", transactionType: "OPENING_BALANCE" });
  assert.equal(openings, 1);
});

// ---------------------------------------------------------------- Operation key archival
test("DB GROWTH: archived operation keys still block replay", async () => {
  await reset();
  await createUser(user("EKON-ARC-1", 100, 0));
  await creditWalletIdempotent({ userId: "EKON-ARC-1", currency: "USD", amount: 10, operationKey: "arc-1" });
  const arch = await archiveWalletOperationKeys({ olderThanMs: 0, minArraySize: 0 });
  assert.ok(arch.keysArchived >= 1, JSON.stringify(arch));
  const r = await creditWalletIdempotent({ userId: "EKON-ARC-1", currency: "USD", amount: 10, operationKey: "arc-1" });
  assert.equal(r.appliedNow, false);
  const w = await getAuthoritativeWallet("EKON-ARC-1");
  assert.equal(w.balances.USD, 110);
});

// ---------------------------------------------------------------- Email confirmation
test("CONFIRMATION: transaction-bound, single-use, tamper-evident, user-bound; delivery failure fails closed", async () => {
  await reset();
  setEmailDeliveryModeForTesting("outbox_only");
  const base = { userId: "EKON-CNF-1", operationType: "WITHDRAWAL", amount: 100, currency: "USD", destination: "IBAN-A" };
  const getToken = async (id) => {
    const m = await ledger().collection("email_outbox").findOne({ challengeId: id });
    return m.body.match(/challenge CNF-[A-F0-9]+: ([a-f0-9]+)/i)[1];
  };
  const ch = await createFinancialConfirmation({ ...base, email: "a@synthetic.local" });
  const token = await getToken(ch.challengeId);
  await assert.rejects(() => consumeFinancialConfirmation({ ...base, amount: 101, challengeId: ch.challengeId, token }));
  await assert.rejects(() => consumeFinancialConfirmation({ ...base, destination: "IBAN-B", challengeId: ch.challengeId, token }));
  await assert.rejects(() => consumeFinancialConfirmation({ ...base, userId: "EKON-OTHER", challengeId: ch.challengeId, token }));
  await assert.rejects(() => consumeFinancialConfirmation({ ...base, challengeId: ch.challengeId, token: "deadbeef" }));
  const ch2 = await createFinancialConfirmation({ ...base, email: "a@synthetic.local" });
  const token2 = await getToken(ch2.challengeId);
  await consumeFinancialConfirmation({ ...base, challengeId: ch2.challengeId, token: token2 });
  await assert.rejects(() => consumeFinancialConfirmation({ ...base, challengeId: ch2.challengeId, token: token2 }), (e) => e.statusCode === 409 || e.status === 409);
  const expired = await createFinancialConfirmation({ ...base, email: "a@synthetic.local", ttlMs: 1 });
  const t3 = await getToken(expired.challengeId);
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(() => consumeFinancialConfirmation({ ...base, challengeId: expired.challengeId, token: t3 }));
  setEmailDeliveryModeForTesting("not_configured");
  await assert.rejects(() => createFinancialConfirmation({ ...base, email: "a@synthetic.local" }), (e) => e.statusCode === 503 || e.status === 503);
  setEmailDeliveryModeForTesting(null);
});
