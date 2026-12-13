# EKONNET — Phase 1 Step 2: Financial Hardening Report

**Verdict: `PHASE 1 STEP 2 — NOT CLOSED`**

The hardened engine is implemented, type-checks, builds, and 173 tests pass with 0 failures. Several completion-gate items are implemented but **not yet covered by tests** (section 19). Those items cannot be declared verified, so the gate is not met. Nothing here is "production-ready".

Status legend: CLOSED — VERIFIED · PARTIALLY RESOLVED · OPEN · NOT VERIFIED · BLOCKED — APPROVAL REQUIRED.
Evidence legend: **L** implemented locally · **T** verified by isolated-MongoDB tests · **S** verified against the sandbox adapter · **R** not verified with a real provider · **P** requires production approval.

---

## 1. Executive summary

| Area | Status | Evidence |
|---|---|---|
| A. Recovery automation (outbox, leases, retries) | PARTIALLY RESOLVED | L, T (in-process fault injection). Real process-kill test **not written**. |
| B. Journal accounting correctness | CLOSED — VERIFIED (local) | L, T |
| C. Exact money / precision | PARTIALLY RESOLVED | L, T. Inventory still uses doubles; Decimal128 not adopted. |
| D. Fee configuration | CLOSED — VERIFIED (local) | L, T. Management-only route RBAC **not tested**. |
| E. Withdrawal payout lifecycle | PARTIALLY RESOLVED | L, S (partly), R = NOT VERIFIED |
| F. Original-source refund | PARTIALLY RESOLVED | L. External refund flow **not tested**; R = NOT VERIFIED |
| G. Legacy wallet bootstrap safety | CLOSED — VERIFIED (local) | L, T |
| H. Transaction-bound email confirmation | PARTIALLY RESOLVED | L, T, HTTP E2E. No real SMTP exists. Deposit confirmation not wired. |
| I. Segregation of duties | PARTIALLY RESOLVED | L, T (withdrawal payout, HTTP E2E). Refund SoD and route RBAC not tested. |
| Reconciliation extensions | PARTIALLY RESOLVED | L. 0 discrepancies on E2E; new detectors mostly untested. |
| DB growth (`appliedOperations`) | CLOSED — VERIFIED (local) | L, T |
| DEF-008 secret rotation / history purge | BLOCKED — APPROVAL REQUIRED | Out of scope |

## 2. Repository baseline and preservation

- Branch `main`, HEAD `a4c3513ec8bc26f2f4ac9de5cdd1779dc85bd1d1` (unchanged).
- Working tree: Step 1 changes plus Step 2 changes, all **uncommitted**. 17 modified tracked files, 21 untracked paths (list in section 15).
- No `git reset`, `clean`, history rewrite, commit or push was run. No legacy collections were deleted. No production database or credential was touched; the tests use a throw-away `mongod` 7.0.14 on a random loopback port and synthetic users.
- Phase 0 security tests are in the same `npm test` run and pass.

## 3. Step 1 claims independently verified

| Step 1 claim | Finding |
|---|---|
| Withdrawal fee 0.5% | Hardcoded in three places, never approved → replaced by versioned policy. |
| Trade / P2P fee 0.15% | Same → replaced. |
| Withdrawal `COMPLETED` on approval | **Incorrect**: no payout occurred → split into the payout lifecycle (section 8). |
| Refund `COMPLETED` after wallet debit | **Incorrect** for external reimbursement → now `WALLET_REVERSED` (section 9). |
| Float arithmetic with rounding | Replaced with BigInt minor units. |
| `appliedOperations` array | Unbounded → durable `wallet_operation_keys` + archival. |
| Wallet bootstrap | Seeded from caller-supplied balances → now ignored. |
| Registration | Minted a demo balance → disabled unless `ALLOW_DEMO_ONBOARDING_BALANCE=true` outside production. |
| `/api/finance/fees` | Hardcoded rule table → reads the policy store. |
| PKR rate 280 hardcoded | Removed; non-wallet-currency deposits require an explicit recorded `fxQuote`. |

## 4. Recovery architecture — PARTIALLY RESOLVED (L, T)

- `financial_operations` outbox ([financialOperations.ts](file:///d:/Ekonnet/EKONNET-TRADER/src/lib/finance/financialOperations.ts)): operation id, type, reference, user, currency, amount, state, idempotency key, attempts, error class, next-retry time, lease owner/expiry, completion evidence.
- An operation is registered **before** the first wallet mutation, and completed only after the final status transition.
- Atomic lease claim; TRANSIENT vs PERMANENT classification; exponential backoff; bounded attempts → `NEEDS_MANUAL_REVIEW`; `requeueOperationManually`.
- [recoveryService.ts](file:///d:/Ekonnet/EKONNET-TRADER/src/lib/finance/recoveryService.ts) has handlers for all 12 operation types. Handlers are idempotent because wallet and journal writes are keyed by operation key. Recovery is separate from reconciliation, which stays read-only.
- Entry point: `POST /api/finance/recovery`, authenticated with a ≥32-char secret header or an admin permission.
- **Tested** ([financial-hardening.test.mjs](file:///d:/Ekonnet/EKONNET-TRADER/tests/financial-hardening.test.mjs)): crash after wallet mutation, before wallet mutation, during journal insert, and before the status update. Each recovers with no duplicate journal keys and conserved funds. Also tested: 4 concurrent workers (exactly 1 completion), bounded retries → manual review, and a second run being a no-op.
- **Not tested / gaps:**
  - The real process-kill hook (`FINANCE_TEST_CRASH_STAGE`) exists but has no child-process test.
  - Per-type recovery for refund, trade and P2P is only exercised through the withdrawal path.
  - Lease-expiry takeover has no dedicated test.
  - **No scheduler is deployed.** Recovery runs only when `/api/finance/recovery` is called. This is a production requirement (section 20).

## 5. Journal accounting — CLOSED — VERIFIED (local; L, T)

- Schema v2 entries carry `debitAccount`, `creditAccount`, `debitAmount`/`creditAmount` and minor-unit equivalents, `currency`, `transactionType`, `operationKey`, `referenceId`, `transactionGroupId` and `integrityHash`. Reversals reference the original entry.
- `recordLedgerEntry` is the only writer of `ledger_journal`. Replaying an operation key with a different payload is a conflict.
- Tests: every entry across transfer + withdrawal reserve/complete/fee has debit = credit in one currency, valid accounts and a valid hash. `WITHDRAWAL_RESERVE` nets to zero after completion. A tampered amount fails verification. A static scan finds no code that updates or deletes `ledger_journal`.
- Direct trade, bilateral trade, refund, escrow, deposit and wallet transfer are covered by the Step 1 tests, which still pass. They were **not** re-asserted per-entry for balance in new Step 2 tests.

## 6. Currency and precision — PARTIALLY RESOLVED (L, T)

- [money.ts](file:///d:/Ekonnet/EKONNET-TRADER/src/lib/finance/money.ts): BigInt minor units; USD 2 dp; BTC/ETH/XRP/BCH/USDT 8 dp; PKR/EUR/GBP are payment-rail-only. Strict parsing (excess precision rejected except float noise), per-currency limits, explicit rounding policies, rate application in ppm.
- Wallets store exact integer `balancesMinor`/`lockedMinor`, which stay below 2^53, plus derived decimals.
- Tests: `0.1+0.2` → 30 minor units, one satoshi, `0.001 USD` rejected, 9-dp BTC rejected, unknown currency rejected, 17-digit BTC magnitude, deterministic repeating-rate conversion.
- **Gaps:** `platform_inventory` still uses doubles; Decimal128 was not adopted; maximum-amount and fee-rounding boundary tests are thin.

## 7. Fee configuration — CLOSED — VERIFIED (local; L, T)

- Hardcoded `0.005` / `0.0015` / `/280` removed from production paths. `fee_policies` is versioned, effective-dated and asset-specific.
- Missing policy → `FeeConfigurationMissingError` (503) and the operation is rejected. Test: no funds are locked.
- Test: a new policy version applies only to new transactions. Old withdrawals keep `feePolicyId` / `feePolicyVersion` / `fee`.
- `seedTestFeePoliciesForIsolatedEnvironment` refuses to run in production. The test rates are fixtures, **not approved commercial rates**.
- The management-only route is `POST /api/admin/finance/fee-policies` (master_admin / management + `manage_system_status`, audited). **Route-level RBAC is untested.**

## 8. Withdrawal payout lifecycle — PARTIALLY RESOLVED (L, S partial; R = NOT VERIFIED)

States: `RESERVING → PENDING_APPROVAL → APPROVED → PAYOUT_PENDING → PAYOUT_SUBMITTED → PAYOUT_CONFIRMED → COMPLETED` (plus `PAYOUT_FAILED`, `RELEASING`, `REJECTED`, `CANCELLED`, `FAILED`).

- Approval no longer consumes funds. Test: after APPROVE, status is `APPROVED` and the locked balance is unchanged.
- `COMPLETED` requires provider-confirmed evidence (signed webhook) or manual evidence. Manual evidence needs a reference of ≥6 chars, a note of ≥10 chars, an operator who is neither approver nor customer, and an admin role. Tested, including via the HTTP E2E.
- Sandbox adapter: timeout after provider acceptance is resolved by lookup, not resubmission. Tested: status stays non-completed, funds stay reserved, and no second payout is created. Destination details are AES-GCM sealed.
- Real bank, PayPal, Skrill, Neteller and crypto adapters are `NotConfigured` stubs → **NOT VERIFIED**.
- **Untested:** webhook HMAC valid/invalid paths, `PAYOUT_FAILED` → retry/release, and the provider-confirmed completion path.

## 9. Original-source refund lifecycle — PARTIALLY RESOLVED (L; R = NOT VERIFIED)

- Internal debit + reversal journal now sets `status=WALLET_REVERSED`, `accountingStatus=REVERSED`, `reimbursementStatus=PENDING_MANUAL|PENDING_PROVIDER`.
- `COMPLETED` only after `confirmExternalRefund` (provider reference match, or manual evidence from a different operator). Non-master admins cannot refund their own deposit.
- Step 1 partial/concurrent/over-refund tests still pass, with status expectations updated.
- **No tests were written for:** the external refund sandbox flow, provider timeout/rejection, invalid refund callback, or manual-evidence SoD. This implementation is therefore not verified beyond the internal reversal.

## 10. Legacy wallet bootstrap — CLOSED — VERIFIED (local; L, T)

- Caller-supplied seed balances are ignored. The legacy source and evidence are recorded, and an `OPENING_BALANCE` journal is written.
- Conflicting legacy balances (IAM 500 vs trader_db 9999) → wallet `quarantined` with zero balance and mutations blocked (HTTP 423). Nothing is merged or overwritten.
- An established wallet is never overwritten: 3 concurrent bootstraps give 1 wallet and 1 opening journal, and a later legacy edit does not change the authoritative balance.
- `buildLegacyWalletReport()` and `GET /api/admin/finance/legacy-wallets` are read-only. The report route is untested.

## 11. Email confirmation (§29) — PARTIALLY RESOLVED (L, T)

- Challenge bound to user + operation + minor-unit amount + currency + destination, with a hashed single-use token, expiry, and lockout after repeated bad attempts.
- Tested: tampered amount, tampered destination, wrong user, wrong token, replay (409), expiry, and delivery not configured → 503 fail-closed. HTTP E2E: two-phase withdrawal (202 → token from outbox → tampered amount 409 → success → replay 409).
- **No SMTP integration exists.** Delivery is an outbox only. `outbox_only` is allowed in production builds only against a loopback database. Otherwise confirmation fails closed.
- Wired to withdrawals and direct trades. Deposits are **not** wired (§29 partially met).

## 12. Segregation of duties — PARTIALLY RESOLVED (L, T)

- Tested: payout confirmation by the approver is rejected, by a non-admin is rejected, and by a second master admin succeeds. HTTP E2E repeats this.
- Refund own-deposit SoD is implemented but untested.
- The service-level role list includes `staff`. Route-level permission checks (`approve_credit_wallet` etc.) enforce staff rights, and those were not re-tested in Step 2. DEF-027 and the remaining RBAC findings were not re-audited.

## 13. Reconciliation — PARTIALLY RESOLVED (L)

[reconciliationService.ts](file:///d:/Ekonnet/EKONNET-TRADER/src/lib/finance/reconciliationService.ts) is read-only. It adds:

- wallet-vs-journal net
- journal hash integrity
- journal → wallet operation
- payout and refund evidence
- stuck states and outbox stuck/manual review
- duplicate payout/refund references and idempotency keys
- quarantined wallets
- missing opening record
- missing fee policy
- FX consistency
- `appliedOperations` growth

Verified: the HTTP E2E run reports 0 discrepancies, and the Step 1 tamper test is still detected. Most new detector codes have **no dedicated negative test**.

## 14. Database indexes and growth — CLOSED — VERIFIED (local; L, T)

- `wallet_operation_keys` holds durable per-operation keys (unique), so replay protection survives archival. `archiveWalletOperationKeys` trims the wallet array without losing protection. Test: after archiving, a replay is `appliedNow=false` and the balance is unchanged.
- New indexes cover operation keys, withdrawal reference and idempotency key, provider references, outbox claim fields, and fee policies. No index or collection was dropped.

## 15. Files created / modified

Modified: `package.json` (`--test-concurrency=1`), `tsconfig.json` (`target: ES2020` for BigInt), `src/lib/dbService.ts`, `src/lib/services/ledgerService.ts`, `tests/ts-resolve-hook.mjs`, and these routes: admin analytics, admin finance reconcile, auth login, auth register, explorer, finance approve, fees, refund, trade-execute, withdraw, settlement, wallet.

Created, under `src/lib/finance/`: `money`, `feePolicy`, `walletService`, `financialOperations`, `recoveryService`, `paymentProviders`, `transactionConfirmation`, `withdrawalService`, `refundService`, `tradeSettlementService`, `p2pTransferService`, `reconciliationService`, `legacyWalletReport`, `apiErrors`.

Created routes: `api/finance/recovery`, `api/finance/webhooks/provider`, `api/admin/finance/fee-policies`, `api/admin/finance/legacy-wallets`.

Created tests: [financial-integrity.test.mjs](file:///d:/Ekonnet/EKONNET-TRADER/tests/financial-integrity.test.mjs) (extended), [financial-hardening.test.mjs](file:///d:/Ekonnet/EKONNET-TRADER/tests/financial-hardening.test.mjs) (16 new tests).

Created doc: this report.

## 16. Test commands and results

| Command | Result |
|---|---|
| `npm.cmd test` (sequential, `--test-concurrency=1`) | tests 185 · **pass 173 · fail 0 · skipped 12** · cancelled 0 · todo 0 |
| Of these: `financial-hardening.test.mjs` | 16 / 16 pass |
| Of these: `financial-integrity.test.mjs` (incl. HTTP E2E on a production build) | 20 / 20 pass |
| Phase 0 / other suites | pass; 12 skipped (carried over from Step 1, not counted as passed) |

Blocked / not executed: real provider, SMTP and scheduler runs; real process-kill test; the other items in section 19.

## 17. TypeScript and build

- `npx.cmd tsc --noEmit --incremental false` → exit 0.
- `npm.cmd run build` → exit 0. The "Failed to patch lockfile" warning is benign.

## 18. Client requirement traceability

| Requirement | Status |
|---|---|
| Automatic fee deduction | Implemented via policy; no approved rates supplied → configuration required (PARTIALLY RESOLVED) |
| Withdrawals to external rails (bank, PayPal, Skrill, Neteller, crypto) | State model + sandbox only; real adapters NOT VERIFIED |
| §29 email confirmation of deposits, withdrawals and trades | Withdrawals and direct trades only; no SMTP |
| §31 reimbursement to the original payment source | Pending/evidence model implemented; provider path untested; NOT VERIFIED |
| Auditability / traceable journal | CLOSED locally |

## 19. Remaining blockers and gaps

1. No tests for the external refund flow, webhook HMAC, `PAYOUT_FAILED` retry/release, the provider-confirmed payout path, or the real process-kill test.
2. No route-level tests for fee-policy RBAC, recovery-endpoint auth, the legacy report route, or refund SoD.
3. Inventory uses floating-point; Decimal128 not adopted.
4. Deposit confirmation is not wired. No SMTP provider exists.
5. No deployed recovery scheduler.
6. All real payment providers are NOT VERIFIED.
7. DEF-008 (historical secrets) remains BLOCKED — APPROVAL REQUIRED.

## 20. Production approval requirements (not performed)

Deploy a recovery scheduler and monitoring for `NEEDS_MANUAL_REVIEW`. Configure SMTP and delivery workers. Obtain and verify provider credentials and webhook secrets. Set `PAYOUT_DESTINATION_KEY`, `PAYOUT_WEBHOOK_SECRET` and `FINANCIAL_RECOVERY_SECRET`. Have Management define and approve fee policies. Review the legacy-wallet report and resolve quarantined accounts manually. Run the migration and index builds on a production copy first, with rollback. Separately authorise DEF-008 rotation.

**Final: `PHASE 1 STEP 2 — NOT CLOSED`** — core engine implemented and locally tested; the verification gaps in section 19 must be closed before the gate can pass.
