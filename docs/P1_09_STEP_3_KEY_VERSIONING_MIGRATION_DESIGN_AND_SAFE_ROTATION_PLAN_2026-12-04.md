# P1-09 STEP 3: KEY VERSIONING MIGRATION DESIGN, HISTORICAL ARCHIVE COMPATIBILITY & SAFE ROTATION PLAN

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**VPS:** `82.165.10.77` | **Mode:** DESIGN AND ANALYSIS ONLY — NO PRODUCTION MODIFICATIONS

---

## 1. Executive Summary
- **Confirmed Current State (`VERIFIED`):** `/root/.backup_keys/aes256.key` is a regular `65`-byte file (`600 root:root`). Neither `aes256.key.v1` nor `aes256.key.v2` exists. `/opt/ekonnet-backup-system/` scripts (`lib_common.sh`, `backup_plesk_domains.sh`, `stage_restore_test.sh`) use a single `-pass file:"$KEY_FILE"` path with no key-version metadata.
- **Objective (`PROPOSED`):** Introduce explicit `v1`/`v2` key-versioning in `lib_common.sh` and `stage_restore_test.sh` before rotating `aes256.key` to `v2`, preserving `aes256.key.v1` for historical decryption.

## 2. Complete Encryption & Decryption Flow
- **`lib_common.sh` (`VERIFIED`):** Encrypts with `openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt -in "$src" -out "$dst" -pass file:"$KEY_FILE"` and writes `${dst}.sha256`.
- **`backup_plesk_domains.sh` (`VERIFIED`):** Verifies `.sha256` and decrypts with `-pass file:"$KEY_FILE"`.
- **`stage_restore_test.sh` (`VERIFIED`):** Verifies `.sha256` sidecars and decrypts `LATEST_FILES`, `LATEST_DB`, `LATEST_PLESK` using `-pass file:"$KEY_FILE"`.
- **`backup_db_15m.sh`, `backup_files_daily.sh` (`NOT VERIFIED`):** Source bodies not yet inspected line-by-line; presumed to call `lib_common.sh`.

## 3. Historical Archive Compatibility Matrix
| Category | Encryption & Checksum | Key-Version Metadata | Compatibility Strategy (`PROPOSED`) |
|---|---|---|---|
| `db_15m`, `files_daily`, `plesk_daily`, `plesk_weekly`, `plesk_monthly` | `VERIFIED` (`.enc` + `.sha256` tiers present) | `NOT VERIFIED` (absent) | Legacy archives without `.keyver` sidecar map to `aes256.key.v1` |
| `deployments`, `deploy_snapshots` | `VERIFIED` (`p1-07-predeploy-20261204.tar.gz` unencrypted `600 root:root` + `.sha256`) | N/A | Unencrypted deployment snapshots |

## 4. Proposed `v1`/`v2` Architecture & Script Modifications (`PROPOSED`)
1. **Key Files:** `/root/.backup_keys/aes256.key.v1` (legacy, `600 root:root`), `/root/.backup_keys/aes256.key.v2` (new active, `600 root:root`), `/root/.backup_keys/aes256.key -> aes256.key.v2`.
2. **Sidecar Metadata (`${dst}.keyver`):** Store `v2` (plain version tag, never key material) alongside `${dst}.sha256`.
3. **Decryption Selection (`lib_common.sh` & `stage_restore_test.sh`):** Read `${enc_file}.keyver` (defaulting to `v1` if absent for legacy archives), resolve `/root/.backup_keys/aes256.key.<ver>`, fail closed if missing/invalid (no silent fallback).

## 5. Migration Stages (`PROPOSED` — Not Executed)
- **Stage A:** Pre-migration inventory & confirm `v1` decrypts representative archives.
- **Stage B:** Preserve `/root/.backup_keys/aes256.key` as `/root/.backup_keys/aes256.key.v1` (`600 root:root`).
- **Stage C:** Generate `/root/.backup_keys/aes256.key.v2` (`openssl rand -base64 48`, `600 root:root`).
- **Stage D:** Update `lib_common.sh` & `stage_restore_test.sh` for `.keyver` metadata and explicit key selection.
- **Stage E:** Synthetic test: encrypt/decrypt with `v2`, decrypt legacy with `v1`, verify invalid version & checksum failures.
- **Stage F:** Maintenance-window cutover (`aes256.key -> aes256.key.v2`) + `stage_restore_test.sh`.

## 6. Rollback Strategy (`PROPOSED`)
- **Never delete `aes256.key.v1`.**
- If cutover fails: `ln -sfn /root/.backup_keys/aes256.key.v1 /root/.backup_keys/aes256.key` and restore backed-up `/opt/ekonnet-backup-system/` scripts.

## 7. Security Assessment
- `AES-256-CBC` + `PBKDF2` + separate `.sha256` provides confidentiality + corruption detection, **not** AEAD. Future migration to `AES-256-GCM` is recommended as a separate phase after `v1`/`v2` rotation.

## 8. Approval Requirements
- Explicit approval required for: (1) `/opt/ekonnet-backup-system/` script updates, (2) `v1`/`v2` key generation & symlink cutover, (3) `stage_restore_test.sh` execution.
- **Status:** **`BLOCKED — APPROVAL REQUIRED FOR IMPLEMENTATION & MAINTENANCE WINDOW`**.
