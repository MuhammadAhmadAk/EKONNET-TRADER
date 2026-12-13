# P1-09 STEP 4: IMPLEMENTATION READINESS & LEGACY KEY CLASSIFICATION AUDIT

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**Defect:** `P1-09` | **Mode:** REPOSITORY INSPECTION & DESIGN VALIDATION ONLY (NO VPS ACCESS)

---

## 1. Executive Summary
- **Repository Scope (`VERIFIED`):** Only `scripts/offsite-backup-sync.sh` and `RESTORATION_PROCEDURE.md` exist in the local repository. The 8 executable scripts under `/opt/ekonnet-backup-system/` reside on VPS `82.165.10.77`.
- **Critical Design Correction (`PROPOSED`):** Historical archives lacking `.keyver` metadata **must NOT** silently default to `aes256.key.v1`. They must be classified as `LEGACY_KEY_UNKNOWN` and fail closed until an operator explicitly authorizes key selection.

## 2. Full Script Inventory & Call Graph
| Script | Location | Encryption / Decryption | Status |
|---|---|---|---|
| `scripts/offsite-backup-sync.sh` | Local Repo | None (`rclone sync` + `rclone check`) | **VERIFIED** |
| `lib_common.sh` | VPS `/opt/ekonnet-backup-system/` | `openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt -pass file:"$KEY_FILE"` + `.sha256` | **VERIFIED** (excerpt in Step 2) |
| `backup_plesk_domains.sh` | VPS `/opt/ekonnet-backup-system/` | Verifies `.sha256` + decrypts with `-pass file:"$KEY_FILE"` | **VERIFIED** (excerpt in Step 2) |
| `stage_restore_test.sh` | VPS `/opt/ekonnet-backup-system/` | Verifies `.sha256` + decrypts `LATEST_*` with `-pass file:"$KEY_FILE"` | **VERIFIED** (excerpt in Step 2) |
| `backup_db_15m.sh`, `backup_files_daily.sh`, `export_status_feed.py` | VPS `/opt/ekonnet-backup-system/` | Presumed to call `lib_common.sh` | **NOT VERIFIED** (full source not inspected) |

## 3. Historical Archive Classification Model (`PROPOSED`)
- **`VERIFIED_V1`:** Archive has verified `.keyver` = `v1` (or verified manifest) and passes `.sha256`.
- **`VERIFIED_V2`:** Archive has verified `.keyver` = `v2` and passes `.sha256`.
- **`LEGACY_KEY_UNKNOWN`:** Pre-rotation archive lacking `.keyver` metadata. **Restore must stop and require explicit operator key-selection approval** (never silently decrypt).
- **`UNENCRYPTED`:** Deployment snapshots (`deployments/`, `deploy_snapshots/`).
- **`CORRUPTED_OR_INCOMPLETE`:** Missing/failed `.sha256` sidecar.

## 4. Key Compromise & Metadata Validation
- **Key Compromise (`VERIFIED`):** `chatgpt.md` in `ec14e15` exposed key material; treat the current key (`v1`) as **compromised**. Retain `v1` (`600 root:root`) **only** for authorized historical decryption; never use `v1` for new backups after cutover.
- **Fail-Closed Metadata (`PROPOSED`):** Reject missing, malformed, or unsupported `.keyver` values; write `.enc`, `.sha256`, and `.keyver` atomically via temp files + `flock` lock to prevent concurrent cron races (`backup_db_15m.sh` runs every 15m).

## 5. Rollback & Concurrency Strategy (`PROPOSED`)
- **Maintenance Window Mandatory:** Pause `backup_db_15m.sh` / daily cron jobs during cutover; acquire `flock` lock.
- **Rollback:** Never delete `v1` or `v2`. If cutover fails, restore `/opt/ekonnet-backup-system/` scripts and retain both `v1` and `v2` keys so any `v2` archive created before rollback remains decryptable.

## 6. Required Test Matrix (`PROPOSED` — Not Executed)
- `v2` synthetic encrypt/decrypt, `v1` authorized historical decrypt, `LEGACY_KEY_UNKNOWN` fail-closed, missing/invalid `.keyver`, missing key file, `600` permission check, `.sha256` mismatch, `flock` concurrency, rollback with both `v1` and `v2` present, secret redaction in logs.

## 7. Next Step & Approvals Required
- **Status:** **`BLOCKED — APPROVAL REQUIRED`**
- **Next Step:** Obtain explicit approval to (1) inspect the remaining `/opt/ekonnet-backup-system/*.sh` scripts on `82.165.10.77`, (2) implement `v1`/`v2` + `.keyver` + `flock` in a staging/maintenance window, and (3) run synthetic tests.
