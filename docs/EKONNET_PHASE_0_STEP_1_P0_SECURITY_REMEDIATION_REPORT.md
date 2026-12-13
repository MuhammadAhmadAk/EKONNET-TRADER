# EKONNET — Phase 0, Step 1: P0 Security Remediation Report

**Date:** 2026-12-11  
**Repository:** `D:\Abubakar\EKONNET-TRADER`  
**Branch:** `main`  
**Head at execution:** `ec14e15` (no commits created)  
**Scope:** Local implementation, isolated tests, production build. No production access, no credential rotation, no history rewrite.

**Status vocabulary used:** `CLOSED — VERIFIED`, `PARTIALLY RESOLVED`, `OPEN`, `NOT VERIFIED`, `BLOCKED — APPROVAL REQUIRED`.

---

## 1. Repository State Before and After

### Before

- Branch `main`; session snapshot reported HEAD `516b392`, while the verified working HEAD was `ec14e15` (12 commits ahead of `origin/main`). No commit was made during this step.
- Pre-existing modified files were preserved: `RESTORATION_PROCEDURE.md`, `scripts/seed.js`, `src/app/admin/page.tsx` (not touched by this task).
- Pre-existing untracked documentation, admin components, backup-security helpers, and earlier test suites were preserved.
- Existing audit reports under `docs/` were not overwritten.
- No `git reset`, `git clean`, history rewrite, commit, or push was performed.

### After

- HEAD remains `ec14e15`; branch remains `main`; working tree contains this step's changes only as uncommitted modifications/new files.
- `git status --short` reports 92 entries (the majority are pre-existing untracked docs/components and earlier test files).
- Locally generated Python `__pycache__` directories were removed after test runs.

### New files created in this step

- `src/lib/ssoJwt.ts`
- `src/lib/adminTwoFactor.ts`
- `src/lib/rateLimit.ts`
- `src/lib/rateLimitGuard.ts`
- `tests/sso-jwt.test.mjs`
- `tests/admin-two-factor.test.mjs`
- `tests/receipt-verification.test.mjs`
- `tests/rate-limit.test.mjs`
- `tests/security-headers.test.mjs`
- `tests/python-integration.test.mjs`
- `tests/register-ts-resolver.mjs`
- `tests/ts-resolve-hook.mjs`
- `services/python-engine/tests/test_service_security.py`
- `docs/EKONNET_PHASE_0_STEP_1_P0_SECURITY_REMEDIATION_REPORT.md` (this report)

### Modified files in this step

- `src/app/api/sso/token/route.ts`
- `src/app/api/auth/admin/login/route.ts`
- `src/app/api/auth/login/route.ts`
- `src/app/api/auth/register/route.ts`
- `src/app/api/auth/password-reset/route.ts`
- `src/app/api/finance/deposit/route.ts`
- `src/app/api/contact/route.ts`
- `src/app/api/market/forex/route.ts`
- `src/app/api/market/rates/route.ts`
- `src/app/api/market/stocks/route.ts`
- `src/app/api/health/route.ts`
- `src/app/api/kyc/analyze/route.ts`
- `src/app/api/admin/tickets/summarize/route.ts`
- `src/lib/pythonBridge.ts`
- `src/lib/services/ledgerService.ts`
- `src/lib/database/schema.ts`
- `src/app/payments/page.tsx`
- `src/components/admin/DepositsPanel.tsx`
- `next.config.mjs`
- `package.json` (added the `test` script)
- `.env.example`
- `services/python-engine/main.py`

---

## 2. Defect-by-Defect Inspection and Status

| Defect | Finding confirmed | Status |
|---|---|---|
| DEF-005 — Hardcoded SSO JWT fallback | Confirmed: signing fell back to a hardcoded secret when `JWT_SECRET` was absent. | `CLOSED — VERIFIED` |
| DEF-006 — Admin 2FA bypass | Confirmed: admin login described 2FA as “optional” and issued a token without a second factor. | `CLOSED — VERIFIED` (bypass). Privileged enrollment policy is implemented but gated by an explicit environment flag. |
| DEF-007 — Receipt verification fail-open | Confirmed: bridge returned `PASS` on missing slip/unknown states, and Python emitted `AUTO_APPROVE_ELIGIBLE`. | `CLOSED — VERIFIED` |
| DEF-020 — Missing security headers | Confirmed: only cache headers existed. | `CLOSED — VERIFIED` locally. HSTS at the production edge is `NOT VERIFIED`. |
| DEF-021 — Missing rate limiting | Confirmed: no rate limiting existed. | `PARTIALLY RESOLVED` — implementation and unit tests complete; live MongoDB/distributed behavior not executed. |
| DEF-023 — Unauthenticated Python service | Confirmed: wildcard CORS with credentials, no service auth, `0.0.0.0` bind. | `CLOSED — VERIFIED` |
| DEF-042 — False Python compliance/liveness claims | Confirmed: deterministic `PASS`, “Live Human Biometric Verified”, `compliance_ready: true` fallbacks. | `CLOSED — VERIFIED` |
| DEF-008 — Credential/backup-key exposure | Investigated read-only; no values reproduced. | `BLOCKED — APPROVAL REQUIRED` |

No financial approval, payout, or settlement action was executed.

---

## 3. Implementation Details

### DEF-005 — SSO signing and verification

- New `src/lib/ssoJwt.ts`:
  - Reads only `SSO_JWT_SECRET`; requires at least 32 characters.
  - Throws `SsoConfigError` when unset/short; no fallback to `JWT_SECRET` or any literal.
  - Signs HS256 with issuer `ekonnet-sso`, audience = `clientId`, subject = `userId`, `purpose = sso_access`, a random `jti`, and a 2-hour TTL.
  - Verification enforces algorithm, issuer, audience, required claims (`sub`, `aud`, `iss`, `exp`, `iat`, `purpose`), expiry (5 s tolerance), and the SSO purpose.
  - Purpose/issuer/audience separation prevents SSO tokens from being accepted as customer/admin tokens.
- `src/app/api/sso/token/route.ts` now calls the helper and returns HTTP 503 on `SsoConfigError`; no secret is echoed.
- `src/app/api/sso/authorize/route.ts` was inspected: it issues a one-time authorization code and contains no signing secret or hardcoded fallback.

### DEF-006 — Admin 2FA

- New `src/lib/adminTwoFactor.ts`:
  - Queries the raw user document (the standard `getUsers()` mapping strips 2FA fields).
  - Outcomes: `NOT_ENABLED`, `VERIFIED_TOTP`, `VERIFIED_RECOVERY`, `MISSING`, `INVALID`, `STORE_UNAVAILABLE`.
  - Recovery codes are consumed with an atomic `findOneAndUpdate({ id, twoFactorRecoveryHashes: hash }, { $pull: … })`, making reuse impossible and concurrent redemption single-success.
  - Store/database outage fails closed.
- Admin login route:
  - When `twoFactorEnabled` is true, a missing or invalid code returns 401 with `requires2FA: true`; store outage returns 503.
  - Token signing and cookie issuance occur only after the second-factor block succeeds.
  - Client input can only supply a code; it cannot disable the requirement.
- Privileged enrollment: `ENFORCE_ADMIN_2FA_ENROLLMENT=true` blocks `master_admin`/`management` logins without enrollment (403, `requires2FAEnrollment`). Default is `false` pending an approved rollout plan.
- Customer login 2FA logic was not weakened.

### DEF-007 — Receipt verification contract

- `src/lib/pythonBridge.ts` rewritten:
  - Statuses: `VERIFIED | REJECTED | UNVERIFIED | ERROR | MANUAL_REVIEW_REQUIRED`.
  - Missing/short `PYTHON_SERVICE_SECRET` → `ERROR` / `unconfigured`, without calling the engine.
  - Timeout/network failure → `UNVERIFIED`.
  - HTTP 400 → `invalid_image`; 401/403 → `service_authentication_failed`; 413 → `request_too_large`.
  - Malformed JSON/shape → `UNVERIFIED`.
  - Any heuristic `VERIFIED` is downgraded to `MANUAL_REVIEW_REQUIRED`; unknown states become `UNVERIFIED`.
  - Every result has `advisory: true`, `recommendation: MANUAL_REVIEW_REQUIRED`, and a source.
- `ledgerService.ts` and `database/schema.ts` use the new union; the memory seed no longer claims `PASS`.
- Reconciliation fallback now returns `UNVERIFIED` with `audit_passed: false` and `source: local_fallback`.
- UI labels in `payments/page.tsx` and `DepositsPanel.tsx` now read “Advisory …” and never imply a verified payment.
- Financial approval remains a separate staff action; no approval was executed.

### DEF-020 — Security headers

`next.config.mjs` applies to `/(.*)`:

- `Content-Security-Policy-Report-Only` with `default-src 'self'`, `base-uri 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `form-action 'self'`, explicit image/connect sources, no wildcards.
- `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy` disabling camera, microphone, geolocation, payment, USB.
- `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`.
- Existing static-asset cache rules retained.

CSP is report-only because the app uses inline bootstrap scripts/styles; enforcing it requires report collection and a separate approval.

### DEF-021 — Rate limiting

- `src/lib/rateLimit.ts`: fixed-window enforcement, SHA-256 hashed identifiers, per-IP/per-account/global rules, `X-RateLimit-*` headers, and fail-closed behavior when the store throws.
- `src/lib/rateLimitGuard.ts`: MongoDB-backed store (`rate_limit_buckets`, TTL index on `expiresAt`), atomic `$inc` + upsert with one duplicate-key retry, HTTP 429 + `Retry-After`, HTTP 503 when the store is unavailable.
- Trusted proxy: `X-Forwarded-For`/`CF-Connecting-IP`/`X-Real-IP` are honored only when `TRUST_PROXY=true`; otherwise they are ignored.
- Unresolvable identity falls back to a conservative global scope bucket (no unmetered anonymous path).
- Applied limits:
  - Customer login: 20/min per IP, 5/15 min per account.
  - Admin login: 10/min per IP, 5/15 min per account.
  - Registration: 10/hour per IP, 5/hour per account.
  - Password reset: 10/15 min per IP, 5/hour per account.
  - Deposit: 10/10 min per IP, 5/hour per account.
  - Contact: 20/hour per IP, 5/hour per email.
  - SSO token: 30/min per IP, 10/min per client.
  - Market proxies (`forex`, `rates`, `stocks`): 120/min per IP.
- No request bodies or credentials are logged.

### DEF-023 and DEF-042 — Python service

`services/python-engine/main.py`:

- Protected endpoints require `X-Ekonnet-Service-Key`, compared with `hmac.compare_digest`.
- `PYTHON_SERVICE_SECRET` must be at least 32 characters; unconfigured → 503, invalid → 401.
- CORS middleware is added only when `ALLOWED_ORIGINS` lists explicit origins; wildcard origins are filtered out; credentials are never combined with a wildcard.
- API docs/OpenAPI are disabled unless `ENABLE_API_DOCS=true`.
- Request-size middleware rejects declared bodies over `MAX_REQUEST_BYTES` (413); base64 fields and decoded image bytes have separate caps.
- Uvicorn binds `PYTHON_ENGINE_HOST` (default `127.0.0.1`), not `0.0.0.0`.
- Health returns only `{"status": "ok"}`; no dependency or stack details.
- Receipt analysis always returns `MANUAL_REVIEW_REQUIRED` (or `UNVERIFIED` when no engine/decode), never `PASS` or `AUTO_APPROVE_ELIGIBLE`.
- Document analysis returns advisory metrics with `compliance_ready: false`; fallbacks are `UNVERIFIED`, with fabricated scores removed.
- Selfie analysis reports actual face counts, `liveness_check: "NOT_PERFORMED"`, `compliance_ready: false`; no “Live Human Biometric Verified” claim.
- Ledger reconciliation is labeled as arithmetic over supplied totals.
- Node callers send the service key: `pythonBridge.ts`, `api/kyc/analyze`, `api/admin/tickets/summarize`.
- KYC analyze route no longer returns fabricated `PASS` or “verified” fallbacks; it fails with `UNVERIFIED`/503 when the engine or secret is unavailable.
- Health check now calls `/health` and requires `status === "ok"` instead of probing `/docs`.

---

## 4. Regression Tests

| File | Coverage |
|---|---|
| `tests/sso-jwt.test.mjs` | Missing/short secret, no `JWT_SECRET` fallback, round-trip claims, wrong audience, forged secret, expiry, wrong purpose, empty inputs. |
| `tests/admin-two-factor.test.mjs` | Store missing, user missing, disabled 2FA, missing/blank code, invalid TOTP/recovery, valid TOTP, single-use recovery, concurrent redemption, privileged-role policy, route ordering (2FA before token/cookie). |
| `tests/receipt-verification.test.mjs` | Missing/short secret, timeout, 400/401/403/413/500, malformed JSON, missing status, VERIFIED downgrade, explicit statuses, legacy `PASS`, header/body secret handling, KYC and summarizer wiring, reconciliation fallback. |
| `tests/rate-limit.test.mjs` | Key hashing, IP sanitization, trusted vs untrusted headers, per-IP/per-account limits, account isolation, window reset, concurrency, store failure, headers, Mongo bucket/TTL shape, duplicate-key retry, route wiring, fail-closed responses. |
| `tests/security-headers.test.mjs` | Global rule, HSTS, CSP directives, frame/object/base/form restrictions, static cache rules. |
| `tests/python-integration.test.mjs` | Real Node→Python HTTP: valid key advisory result, wrong key rejected, minimal health, docs disabled. Gated on test URL/secret. |
| `services/python-engine/tests/test_service_security.py` | Minimal health, docs off, missing/short/wrong key, protected endpoints, no PASS/auto-approval, no liveness claim, invalid base64 without echo, oversized body, CORS header absence, arithmetic reconciliation. |

---

## 5. Exact Test Execution Evidence

Environment: Node `v25.9.0`, Next.js `v14.2.35`, TypeScript `5.9.3`, Python `3.15.0`, FastAPI `0.167.0`, Uvicorn `0.56.0`, httpx `0.29.0`, Pydantic `2.14.4`.

Commands executed from the repository root unless noted:

1. `npx tsc --noEmit` → exit `0`, no diagnostics.
2. `npm test` (Node test runner with TS resolve hook) → **86 tests, 83 passed, 0 failed, 3 skipped**. The 3 skipped are the gated real-HTTP integration tests.
3. Python unit tests, from `services/python-engine`:
   `"$TEMP/ekonnet-py-venv/Scripts/python.exe" -m unittest discover -s tests` → **Ran 14 tests, OK**.
4. Node→Python integration, with a local Uvicorn instance bound to `127.0.0.1:8765` and a synthetic test secret:
   `PYTHON_ENGINE_TEST_URL=http://127.0.0.1:8765 PYTHON_SERVICE_TEST_SECRET=<synthetic> node --import ./tests/register-ts-resolver.mjs --test tests/python-integration.test.mjs` → **3 tests, 3 passed, 0 failed**.
5. `npm run build` → `BUILD_EXIT=0`; production build completed with 52 API routes and expected static/dynamic split.
6. Live local header check: `next start -p 3100`, `curl -sI http://127.0.0.1:3100/` → HTTP `200` with CSP report-only, HSTS, nosniff, `X-Frame-Options: DENY`, Referrer-Policy, Permissions-Policy, COOP, CORP. Server stopped afterward and port confirmed closed.
7. No production-targeting smoke test was run.

### Limitations

- Rate limiting was unit-tested with an in-memory fake store and a fake Mongo collection. A live MongoDB instance was not available, so distributed multi-instance behavior, index creation permissions, and real upsert contention were **not executed** (`PARTIALLY RESOLVED`).
- The Python image-heuristic branches requiring OpenCV/Pillow were **not executed**; only the `UNVERIFIED` paths were exercised in this environment. The code paths are guarded and return explicit uncertainty.
- Security headers were verified locally over HTTP; HSTS behavior at a production TLS edge is **NOT VERIFIED**.
- Node's TS runner emitted module-type warnings; they are informational and do not affect results.
- UI changes were textual/status-label changes; no browser end-to-end UI test was run.

---

## 6. Secret Exposure Findings (Values Redacted)

No secret values were read into this report. Inventory used filenames, tracking status, blob/commit references, and pattern classes only.

| Path | Secret type | Tracking | Classification | Action |
|---|---|---|---|---|
| `SERVER_SSH_ROOT_CREDENTIALS.txt` | SSH root credentials (filename indication) | Untracked, ignored by `.gitignore` | Potentially active; not inspected | External rotation after approval; keep out of Git |
| `ftp_cred.txt` | FTP credentials | Untracked, ignored by `.gitignore` | Potentially active; not inspected | External rotation after approval |
| `chatgpt.md` | Operational notes with backup/key/token terminology (`backup` 24, `key` 15, `token` 4 keyword lines) | **Tracked in HEAD** (blob `90e90eb…`, introduced in commit `ec14e15`) | Possible historical backup-key exposure; no private-key/AWS/GitHub token patterns detected; values not reproduced | Owner review, rotate any live backup key, then remove from tree/history under separate approval |
| `.env` | Runtime configuration | Absent locally; ignored | Placeholder/none | Never commit |
| `.env.example` | Configuration template | Tracked | Placeholders only | Keep values empty |
| `scripts/offsite-backup-sync.sh` | Backup automation | Untracked local file | May reference destinations; no private-key patterns found | Review before committing |
| Credential files in Git history | SSH/FTP filenames | No history entries found for `SERVER_SSH_ROOT_CREDENTIALS.txt`, `ftp_cred.txt`, `.env` | Not tracked historically | No history action required for these paths |

- `git grep` over HEAD for private-key blocks, AWS keys, GitHub tokens, and credentialed Mongo URIs returned no matching tracked files.
- No production key material was read, no production connection was made, and no rotation or history rewrite occurred.

### Proposed containment and rotation sequence (approval-gated)

1. Confirm which referenced credentials/backup keys are live (owner-only, outside this repository).
2. Rotate the backup key and any live SSH/FTP credentials through their providers.
3. Verify backups remain restorable with the new key before revocation.
4. Remove committed operational notes from the working tree and add ignore rules.
5. Separately approve and plan Git history removal (`git filter-repo`) plus coordinated force-push and clone re-sync.
6. Re-scan the repository and CI after rotation.

---

## 7. Remaining Production-Only Actions

- Provision `SSO_JWT_SECRET` and `PYTHON_SERVICE_SECRET` (≥32 random characters, distinct values) in the production environment; never expose to browser code.
- Keep `TRUST_PROXY=false` unless a controlled reverse proxy overwrites client-IP headers.
- Ensure the MongoDB role can create the `rate_limit_buckets` TTL index; verify multi-instance enforcement under load.
- Keep the Python service bound to loopback (or a private network) and firewall port 8000; do not expose it publicly.
- Collect CSP report-only violations, then enforce the policy through a separate change.
- Confirm HSTS at the production TLS edge.
- Decide and schedule `ENFORCE_ADMIN_2FA_ENROLLMENT=true` after privileged users enroll.
- Deploy with a supervised process for the Python engine and verify the Node→Python service key handshake in staging.
- Execute the approved credential rotation/containment sequence; no step was performed here.

## 8. Remaining Approval Gates

- `BLOCKED — APPROVAL REQUIRED`: rotation/revocation of any exposed SSH, FTP, or backup key.
- `BLOCKED — APPROVAL REQUIRED`: removal of tracked credential-adjacent notes and Git history rewrite/force-push.
- `BLOCKED — APPROVAL REQUIRED`: enabling mandatory privileged-admin 2FA enrollment in production.
- `BLOCKED — APPROVAL REQUIRED`: enforcing CSP (currently report-only).
- `BLOCKED — APPROVAL REQUIRED`: production deployment and any production smoke testing.

## 9. Updated Defect Status

| Defect | Status | Notes |
|---|---|---|
| DEF-005 | `CLOSED — VERIFIED` | Dedicated fail-closed SSO secret; no fallback; tests pass. |
| DEF-006 | `CLOSED — VERIFIED` | 2FA mandatory when enabled; no token before success; atomic recovery codes; enrollment policy implemented behind an approval flag. |
| DEF-007 | `CLOSED — VERIFIED` | Explicit advisory contract; timeout/error/malformed cannot verify; auto-approval wording removed; manual approval unchanged. |
| DEF-008 | `BLOCKED — APPROVAL REQUIRED` | Inventory complete; containment/rotation plan documented; no values exposed or rotated. |
| DEF-020 | `CLOSED — VERIFIED` | Headers implemented and verified on a local production build; CSP report-only; edge HSTS `NOT VERIFIED`. |
| DEF-021 | `PARTIALLY RESOLVED` | Shared-store limiter with per-IP/per-account rules, trusted proxy handling, 429/503 and tests; live MongoDB/distributed verification pending. |
| DEF-023 | `CLOSED — VERIFIED` | Service key required and constant-time compared; CORS allowlist; loopback bind; size limits; minimal health. |
| DEF-042 | `CLOSED — VERIFIED` | Fabricated PASS/liveness/compliance claims removed; explicit uncertainty returned. |

**Acceptance criteria:** local code defects fixed, regression tests pass, TypeScript and production build pass, headers locally verified, no production access or rotation performed. Remaining items are production configuration, live-store verification, and approval-gated containment.
