# EKONNET — PHASE 1 RUNTIME VERIFICATION PREPARATION & P1-09 SECURITY PLAN

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**Repository:** `https://github.com/MuhammadAhmadAk/EKONNET-TRADER.git` (`main`)  
**Production:** `https://ekonnet.com` | **VPS:** `82.165.10.77`

---

## A. Executive Summary
- **Current Verified PASS Count:** `17 / 26` (`65.38%`)
- **Seven `NOT VERIFIED` Criteria:** `P1-04`, `P1-07`, `P1-10`, `P1-11`, `P1-12`, `P1-15`, `P1-16`
- **P1-09 Status:** `BLOCKED — APPROVAL REQUIRED` (also `NOT VERIFIED — VPS EXECUTABLE SCRIPTS REQUIRED` for executable key-versioning compatibility)
- **P1-14 Status:** `BLOCKED — EXTERNAL DEPENDENCY` (remote `rclone` credentials required)
- **Current Phase Closure Decision:** **`PHASE 1 BLOCKED — external dependency or approval prevents closure.`**

---

## B. Seven-Criterion Verification Plan

### 1. P1-04 — MongoDB Connectivity & Pooling
- **Implementation:** `src/lib/mongodb.ts` (`maxPoolSize: 50`, `minPoolSize: 5`, `serverSelectionTimeoutMS: 2000`, `connectTimeoutMS: 2000`, `global._mongoClientPromise` singleton; `getDatabase()` catches errors and returns `null`).
- **Proposed Command (`LOCAL TEST` / `STAGING — APPROVAL REQUIRED` / `READ-ONLY`):**
  ```bash
  node -e 'const { MongoClient } = require("mongodb"); MongoClient.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 2000 }).then(c => c.db().command({ ping: 1 }).then(() => { console.log("PING_OK"); return c.close(); }))'
  ```
- **Expected Success:** `PING_OK` without printing `MONGODB_URI`.
- **Expected Failure:** Timeout/connection error caught cleanly; `getDatabase()` returns `null`.

### 2. P1-07 — Health Endpoint Runtime Behavior
- **Implementation:** `src/app/api/health/route.ts` checks MongoDB (`db.command({ ping: 1 })`) and Python FastAPI (`GET ${PYTHON_ENGINE_URL}/docs`).
- **Defect / Observation:** Currently returns HTTP `200` and `success: true` even when `dependencies.mongodb` is `"disconnected"` or `"error"`. No secrets or connection strings are exposed.
- **Proposed Command (`LOCAL TEST` / `STAGING — APPROVAL REQUIRED` / `READ-ONLY`):**
  ```bash
  curl -fsS http://127.0.0.1:3000/api/health
  ```
- **Expected Success:** JSON with `dependencies.mongodb: "connected"` and `latencyMs`.

### 3. P1-10 — Backup Encryption & Decryption
- **Implementation:** Documented in `RESTORATION_PROCEDURE.md` (`openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt -pass file:/root/.backup_keys/aes256.key` + `.sha256` checksums). Executable scripts reside on VPS `82.165.10.77`, not in this repository.
- **Note:** AES-CBC + separate `.sha256` is **not** authenticated encryption (AEAD).
- **Proposed Command (`LOCAL TEST` / `READ-ONLY` disposable sample):**
  ```bash
  echo "sample" > /tmp/ek_test.txt && openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt -in /tmp/ek_test.txt -out /tmp/ek_test.enc -pass pass:temp_test_only && openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -in /tmp/ek_test.enc -pass pass:temp_test_only && rm -f /tmp/ek_test.txt /tmp/ek_test.enc
  ```

### 4. P1-11 — Backup Retention & JSONL Audit Logging
- **Implementation:** `src/app/api/admin/backups/route.ts` reads `/var/backups/ekonnet/logs/backup_audit.jsonl` on the VPS.
- **Proposed Command (`PRODUCTION — EXPLICIT AUTHORIZATION REQUIRED` / `READ-ONLY`):**
  ```bash
  tail -n 20 /var/backups/ekonnet/logs/backup_audit.jsonl
  ```

### 5. P1-12 — Isolated Staging Restore
- **Implementation:** `/opt/ekonnet-backup-system/stage_restore_test.sh` on VPS `82.165.10.77`.
- **Proposed Command (`STAGING — APPROVAL REQUIRED` / `STATE-CHANGING` to `/tmp` staging):**
  ```bash
  /opt/ekonnet-backup-system/stage_restore_test.sh
  ```

### 6. P1-15 — VPS Deployment & PM2 Process
- **Proposed Command (`PRODUCTION — EXPLICIT AUTHORIZATION REQUIRED` / `READ-ONLY`):**
  ```bash
  pm2 status ekonnet-trader
  ```

### 7. P1-16 — HTTPS & SSL Termination
- **Proposed Command (`LOCAL TEST` / `READ-ONLY` public endpoint):**
  ```bash
  curl -I https://ekonnet.com
  ```

---

## C. P1-09 Security Investigation
- **Historical Exposure & Git History:** `chatgpt.md` was committed in `ec14e15`. Although scrubbed in the working tree, the historical commit remains in Git history. **Key rotation is mandatory**, and a coordinated Git history cleanup (`git filter-repo` + force-push after backup) is recommended.
- **Key-Loading & Executable Versioning:** `RESTORATION_PROCEDURE.md` documents `aes256.key.v1` / `aes256.key.v2` and `aes256.key` symlink, but **no executable backup/restore scripts exist in this repository**; they reside on VPS `82.165.10.77`.

---

## D. P1-09 Rotation Readiness Decision
**`NOT VERIFIED — VPS EXECUTABLE SCRIPTS REQUIRED.`**  
The repository contains only documentation (`RESTORATION_PROCEDURE.md`), not the executable VPS backup/restore scripts. Before executing live rotation, an authorized read-only inspection of `/opt/ekonnet-backup-system/` on `82.165.10.77` is required to confirm multi-key-version compatibility.

---

## E. P1-14 Test Plan (`scripts/offsite-backup-sync.sh`)
- **Isolated Local Test Cases:**
  1. Missing `rclone` binary -> exits `1`, logs `ERROR`.
  2. Missing `ekonnet_offsite` remote -> exits `2`, logs `BLOCKED`.
  3. Dry-run with temporary local `rclone` remote -> `rclone sync --dry-run` + `rclone check --one-way`.
- **Live Status:** `BLOCKED — EXTERNAL DEPENDENCY` (remote `rclone` credentials required).

---

## F. User Approval Matrix
1. **VPS Read-Only Inspection** (`P1-09`, `P1-10`, `P1-11`, `P1-15`) — Explicit authorization required.
2. **Staging Restore Test** (`P1-12`) — Separate approval required.
3. **Live Key Rotation & Git History Cleanup** (`P1-09`) — Maintenance window + explicit approval required.
4. **Off-Site `rclone` Remote Activation** (`P1-14`) — External credentials required.

---

## G. Phase 1 Status
- **PASS:** `17 / 26` (`65.38%`)
- **NOT VERIFIED:** `7` (`P1-04`, `P1-07`, `P1-10`, `P1-11`, `P1-12`, `P1-15`, `P1-16`)
- **BLOCKED — APPROVAL REQUIRED:** `1` (`P1-09`)
- **BLOCKED — EXTERNAL DEPENDENCY:** `1` (`P1-14`)
- **Total:** `26 / 26`
