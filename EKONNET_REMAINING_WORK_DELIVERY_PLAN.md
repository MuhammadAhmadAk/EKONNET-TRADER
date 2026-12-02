# EKONNET — Remaining Work & Delivery Plan

**Prepared:** 2 December 2026
**Basis:** Requirements Document (65 sections) vs live codebase audit + runtime testing
**Status of this document:** Planning only. No implementation starts until management approves a phase.

---

## 1. Current Baseline (what exists today)

| Area | Status |
|---|---|
| Next.js 14 + React 18 frontend, 12 pages | Ready |
| JWT httpOnly auth (customer + admin cookies), 3-attempt lockout | Working |
| KYC 4-step flow + live selfie + Python CV scan | Working (fallback-safe) |
| Deposit request, slip upload, admin approval | Working, **credit bug open** |
| Wallet transfer with 0.15% fee | Working |
| P2P offers (live Binance feed), settlement offers | Working (display/listing only) |
| Admin RBAC tick-box matrix, staff creation | UI-complete, **server enforcement missing** |
| Audit log, internal notes, read-only backup monitor | Working |
| Trading (direct / P2P / third-party / forex / shares) | UI + external charts only — **no execution engine** |
| Requirements fully met | ~40% |
| Requirements partial (UI-only or simulated) | ~30% |
| Requirements missing | ~30% |

**Critical defects confirmed during testing** (Phase 0 scope):
1. Staff can grant itself all permissions, lock users, approve deposits/KYC via API — server-side RBAC absent.
2. `/api/admin/users` returns bcrypt password hashes.
3. JWT can be forged if `JWT_SECRET` env is not set (hardcoded default secret).
4. 2FA accepts any 6-character code (no TOTP verification).
5. Deposit approval says "credited" but balance does not change (cross-database mismatch).
6. KYC receipt/selfie endpoints are public and always return PASS when the Python engine is offline.
7. Terms & Conditions checkbox is pre-checked; only 1 email/1 phone; no security questions.

---

## 2. Delivery Phases

Estimates are working days (1 developer). External dependencies can extend a phase; they do not change scope.

### Phase 0 — Security & Compliance Hardening  *(3–4 days)*

**Docs:** Sec 16, 25, 27, 27.2, 29, 35
**Depends on:** Nothing

| # | Task | Acceptance criteria |
|---|---|---|
| 0.1 | Central `requirePermission(section, box)` helper; apply to every mutating admin API (users, permissions, kyc, finance/approve, notes, settings) | Staff with unticked box receives 403; master admin always passes |
| 0.2 | Sanitize API responses — remove `password`, `kycDetails` internals | No hash ever appears in any response |
| 0.3 | Force `JWT_SECRET` from env; fail startup if missing; rotate secrets | Forged token rejected |
| 0.4 | Lock down `/api/kyc/analyze` and `/api/finance/verify-receipt` (session + role) | Anonymous call → 401 |
| 0.5 | Terms checkbox starts unchecked; API rejects missing consent (already enforced) | UI + API pass |
| 0.6 | Server-side audit fields: real client IP + region instead of hardcoded IP | Audit rows show actual request IP |

**Exit test:** attempted privilege escalation, hash leak, anonymous AI call — all blocked.

---

### Phase 1 — Core Money Flows & Account Integrity  *(7–10 days)*

**Docs:** Sec 20, 21, 25, 29, 30, 31, 60
**Depends on:** Phase 0; management-supplied email/SMTP credentials

| # | Task | Acceptance criteria |
|---|---|---|
| 1.1 | Fix deposit credit: single source of truth for user wallets; approval atomically credits same collection the dashboard reads | Approve → balance + amount instantly in UI and DB |
| 1.2 | Withdrawal module: request → review → approve → payout record; fee deduction | Full happy path + rejection + insufficient balance |
| 1.3 | Transaction ledger: every deposit, withdrawal, transfer, trade recorded with IP, time, actor | Ledger view + export |
| 1.4 | Email service integration (SMTP): verification links, login alerts, change confirmations | Reset/verify flow works end-to-end in staging |
| 1.5 | Real 2FA: TOTP secret generation, QR display, 6-digit verify on login | Wrong code rejected; lost-key recovery path |
| 1.6 | Account detail form expansion: 3 emails, 2 phones, 5 security questions (min 3 answered) | Registration stores and enforces minimums |
| 1.7 | Reimbursement execution (permission-gated) | `execute_reimbursements` box required |
| 1.8 | User-facing action history in dashboard | Last 50 actions visible, read-only |

**Exit test:** deposit → approve → withdraw → email confirm → 2FA login, all in one run.

---

### Phase 2 — Trading Execution & Fee Engine  *(10–14 days)*

**Docs:** Sec 11, 13, 14, 18, 19, 22, 23, 24
**Depends on:** Phase 1; liquidity/market-data provider accounts from management; legal VASP note (Sec 18)

| # | Task | Acceptance criteria |
|---|---|---|
| 2.1 | Internal order model: pair, side, price, amount, status, fills | Orders persist and appear in admin |
| 2.2 | Fee engine for trade/deposit/withdraw (configurable per market) | Fee shown before confirm; charged exactly once |
| 2.3 | Crypto direct execution against internal inventory; low-inventory flag | Insufficient inventory blocks order cleanly |
| 2.4 | P2P trade lifecycle: lock → payment mark → release → dispute (settlement API extended) | Both parties + dispute path tested |
| 2.5 | Forex + Shares rates integration (chosen provider) | 168+ FX pairs live; shares quotes live |
| 2.6 | Coin catalog expansion strategy (provider-backed; target 1,500–3,000+) | Catalog page + search |
| 2.7 | Inventory management screen for management | Stock levels, auto-buy toggle, audit trail |

**Exit test:** place order (crypto/FX/share), fee deducted, position/history visible, admin can inspect.

---

### Phase 3 — Support, Reporting & Governance  *(6–8 days)*

**Docs:** Sec 33, 34, 42, 43, 46, 47, 49, 50, 59
**Depends on:** Phase 1

| # | Task | Acceptance criteria |
|---|---|---|
| 3.1 | User-side ticket creation + threads (staff routing, status, attachments) | User can open/continue/close ticket |
| 3.2 | Live chat upgrade: real operator queue, transcript storage, 0–10 rating, staff reply only | Transcript downloadable; ratings visible to staff/admin only |
| 3.3 | Admin reports: signups, active/cancelled, revenue, per-package filters + date ranges | Charts + CSV export |
| 3.4 | Traffic/performance analytics panel | Graphs + comparison + print/export |
| 3.5 | Newsletter / message board (all, groups, individual) | Delivery record + download/print |
| 3.6 | Platform-wide profanity/abuse scan (server-side, applies to chat, tickets, notes) | Blocked words rejected server-side |
| 3.7 | Public search (users/profiles per doc filters) | Filterable results |
| 3.8 | Suspension lifecycle + 3-year auto-purge job | Scheduled job with dry-run log |

---

### Phase 4 — Public Pages, SEO & Growth  *(5–7 days)*

**Docs:** Sec 15, 39, 40, 52, 53, 54

| # | Task | Acceptance criteria |
|---|---|---|
| 4.1 | Contact, FAQ, About, Disclaimer, Legal pages | Linked in footer + sitemap |
| 4.2 | Report Abuse page (text + evidence upload) | Ticket created for compliance |
| 4.3 | Support Services page (comments + uploads) | Routes into ticket system |
| 4.4 | Information/tools catalog page | All features listed with guides |
| 4.5 | SEO: sitemap.xml, robots.txt, schema.org, OG images, canonical tags | Lighthouse SEO ≥ 90 |
| 4.6 | Blockchain transaction viewer (BTC + major assets via public explorer APIs) | Live feed of incoming/outgoing tx |

---

### Phase 5 — Advanced & Mobile  *(15–20 days)*

**Docs:** Sec 16, 26, 51, 61, 65
**Depends on:** Separate budget approval; management cloud accounts

| # | Task |
|---|---|
| 5.1 | Hardware-key / WebAuthn login (fingerprint, face, security keys) |
| 5.2 | SSO API + SDK for partner platforms (login-with-Ekonnet) |
| 5.3 | Blockchain security codes + vault encryption handover package |
| 5.4 | Mobile apps (Android + iOS): auth, wallet, KYC, deposits, support |
| 5.5 | Threat scanning + auto-block/notify engine (Sec 44, 45) |

---

## 3. Timeline Summary

| Phase | Scope | Days | Cumulative |
|---|---|---|---|
| 0 | Security & compliance hardening | 3–4 | ~1 week |
| 1 | Money flows & account integrity | 7–10 | ~3 weeks |
| 2 | Trading execution & fees | 10–14 | ~6 weeks |
| 3 | Support, reporting, governance | 6–8 | ~7.5 weeks |
| 4 | Public pages, SEO, explorer | 5–7 | ~9 weeks |
| 5 | Advanced & mobile | 15–20 | ~13–14 weeks |

Each phase ends with a **milestone gate** per Requirements Sec 1: bug-free, deployed to the assigned VPS, credentials handed over, and a written acceptance test report.

---

## 4. External Dependencies (management must provide)

1. SMTP / transactional email account (SendGrid, Mailgun, or company SMTP).
2. Payment gateway or acquiring bank credentials (cards/SEPA) if real deposits are required.
3. Forex and shares market-data provider subscription.
4. Liquidity provider / CEX API keys (e.g., MEXC, Bitget) for inventory and catalog.
5. KYC provider account if automated identity checks beyond the current CV engine are required.
6. Mobile app store accounts (Apple Developer, Google Play) for Phase 5.
7. Legal confirmation of VASP/licensing position before live crypto custody.

---

## 5. Definition of Done (every phase)

- All acceptance criteria pass in staging and on the assigned VPS.
- Automated checks: `npm run build` clean; permission matrix test suite for every mutating endpoint.
- No hardcoded secrets, no password hashes in responses, no fallback that silently approves money/KYC.
- Audit entry created for every state-changing action.
- Client-facing handover note: what changed, how to test, known limitations.

---

## 6. Plain-Language Status Summary (paste-ready for management)

> The platform's screens are complete and look professional. The account system, identity verification, deposits and wallet transfers work. What is not yet complete is the part that moves money automatically and enforces staff restrictions: trading orders do not execute yet, withdrawals are not built, and staff permission limits are only applied on screen, not on the server. We have identified these clearly and prepared a phased plan. Phase 0 (about one week) fixes the security items first, then Phase 1 completes deposits, withdrawals, email verification and two-factor login. Trading execution follows after that. Each phase will be delivered fully tested on your server before the next one starts.
