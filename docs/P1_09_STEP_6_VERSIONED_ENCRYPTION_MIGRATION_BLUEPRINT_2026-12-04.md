# P1-09 STEP 6: VERSIONED BACKUP ENCRYPTION MIGRATION BLUEPRINT & PRODUCTION SAFETY DESIGN

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**VPS:** `82.165.10.77` | **Target:** `/opt/ekonnet-backup-system/` | **Mode:** DESIGN & PLANNING ONLY

---

## 1. Executive Summary
- **Verified Starting State (`VERIFIED`):** Single regular key `/root/.backup_keys/aes256.key` (`600 root:root`, `65 B`), 8 scripts sourcing `lib_common.sh`, 5 direct `openssl enc` invocations, zero `flock` locks, 50 encrypted archives without `.keyver`, `sync_remote.sh` missing `*.keyver`.
- **Target State (`PROPOSED`):** Explicit `v1`/`v2` key separation, `.keyver` + `.commit` atomic publication, `flock` concurrency protection, fail-closed `LEGACY_KEY_UNKNOWN` handling, and rollback preserving both `v1` and `v2`.

## 2. Target Architecture & Legacy Archive Policy (`PROPOSED`)
- **Keys:** `/root/.backup_keys/aes256.key.v1` (legacy, compromised, historical decrypt only), `/root/.backup_keys/aes256.key.v2` (new active key, `600 root:root`), `/root/.backup_keys/aes256.key -> aes256.key.v2`.
- **50 Legacy Archives:** Classified as `LEGACY_KEY_UNKNOWN`. Restore **must stop** and require explicit operator key-selection approval (`--legacy-key v1`); never silently assume `v1`.

## 3. Atomic Metadata Publication & Cryptographic Integrity (`PROPOSED`)
- **Publication Protocol:** Write `${dst}.tmp` -> encrypt -> `${dst}.sha256.tmp` -> `${dst}.keyver.tmp` (`v2`) -> `mv` into place -> create `${dst}.commit` marker last. Restore/sync/pruning only accept archives with `.commit` + `.sha256` + `.keyver`.
- **Cryptographic Integrity:** Current `AES-256-CBC` + `PBKDF2` + `.sha256` is **not** AEAD. Future phase should migrate to `AES-256-GCM` with format tag `v2-gcm` while keeping `v1`/`v2` CBC decryptable.

## 4. Locking & Remote Synchronization (`PROPOSED`)
- **Locking (`flock`):** Per-tier exclusive locks (`/var/lock/ekonnet-backup-<tier>.lock`) for `backup_db_15m.sh`, `backup_files_daily.sh`, `backup_plesk_domains.sh`, `deploy_snapshot.sh`, and shared/wait lock for `sync_remote.sh` and `verify_and_alert.sh`.
- **`sync_remote.sh`:** Add `--include "*.keyver" --include "*.commit"` and pre-sync completeness check so incomplete sets are never mirrored.

## 5. Script-by-Script Migration Matrix (`PROPOSED`)
1. `lib_common.sh`: Add `resolve_key_file()`, `encrypt_file_v2()` (replaces L50), `verify_encrypted_targz()` (replaces L68, reads `.keyver`, fails closed).
2. `backup_db_15m.sh`: Acquire tier `flock`, call `encrypt_file_v2()`, write `.commit`.
3. `backup_files_daily.sh`: Acquire tier `flock`, call `encrypt_file_v2()`, write `.commit`.
4. `deploy_snapshot.sh`: Acquire tier `flock`, call `encrypt_file_v2()`, write `.commit`.
5. `backup_plesk_domains.sh`: Acquire tier `flock`, replace direct `openssl enc -d` (L49) with `verify_encrypted_targz()`.
6. `stage_restore_test.sh`: Replace 3 direct `openssl enc -d` calls (L23, L38, L70) with `decrypt_with_keyver()` (requires `.keyver` or explicit `--legacy-key`).
7. `sync_remote.sh`: Add `*.keyver` + `*.commit` includes and `flock` wait.
8. `verify_and_alert.sh`: Verify `.sha256` + `.keyver` + `.commit` presence.

## 6. Cron & Maintenance-Window Design (`VERIFIED` + `PROPOSED`)
- **Schedule (`VERIFIED`):** `02:00` (`files_daily`), `02:15` (`db_15m` — named `15m` historically, scheduled daily), `02:30` (`plesk_domains`), `:45` hourly (`verify_and_alert`), `03:20` (`sync_remote`). `deploy_snapshot.sh` and `stage_restore_test.sh` are manual.
- **Maintenance Window:** Schedule outside `02:00–03:30` UTC and `:45` hourly mark.

## 7. Rollback & Synthetic Test Matrix (`PROPOSED`)
- **Rollback:** Never delete `v1` or `v2`. Restore backed-up `/opt/ekonnet-backup-system/` scripts; retain both `v1` and `v2` keys so any `v2` archive created before rollback remains decryptable.
- **Synthetic Tests:** `v2` encrypt/decrypt, authorized `v1` decrypt, `LEGACY_KEY_UNKNOWN` fail-closed, missing/invalid `.keyver`, missing key, `600` perms, `.sha256` mismatch, `flock` concurrency, rollback with `v1`+`v2`.

## 8. Implementation Stages & Approval Gates
- Stage 1: Synthetic implementation & local/staging tests -> Stage 2: Preserve `v1` & generate `v2` -> Stage 3: Deploy updated scripts -> Stage 4: Run `stage_restore_test.sh` -> Stage 5: Final P1-09 closure.
- **Status:** **`BLOCKED — EXPLICIT APPROVAL REQUIRED TO BEGIN STAGE 1/2`**.
