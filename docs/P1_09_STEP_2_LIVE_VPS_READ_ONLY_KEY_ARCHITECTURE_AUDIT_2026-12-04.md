# P1-09 STEP 2: LIVE VPS READ-ONLY KEY ARCHITECTURE AUDIT

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**VPS:** `82.165.10.77` (`pensive-robinson`) | **Inspection Type:** STRICTLY READ-ONLY

---

## 1. Executive Summary
- **Key Storage (`/root/.backup_keys/`):** `aes256.key` (`600 root:root`, `65` bytes, `Nov 11 09:35`) is a **regular file**, **not** a symlink. Neither `aes256.key.v1` nor `aes256.key.v2` exists on the VPS.
- **Executable Scripts (`/opt/ekonnet-backup-system/`):** `lib_common.sh`, `backup_plesk_domains.sh`, and `stage_restore_test.sh` all pass `-pass file:"$KEY_FILE"` (single key path). **Multi-key-version selection is NOT implemented in executable scripts.**
- **Impact:** Rotating `aes256.key` in-place without preserving `aes256.key.v1` and adding version-aware key selection to `stage_restore_test.sh` / `lib_common.sh` would break decryption of historical archives.

## 2. Key-File Metadata (`/root/.backup_keys/`)
| Path | Type | Owner:Group | Permissions | Size | Modified | Status |
|---|---|---|---|---|---|---|
| `/root/.backup_keys/aes256.key` | Regular file | `root:root` | `600` | `65 B` | `Nov 11 09:35` | **VERIFIED (Active)** |
| `/root/.backup_keys/aes256.key.v1` | — | — | — | — | — | **MISSING** |
| `/root/.backup_keys/aes256.key.v2` | — | — | — | — | — | **MISSING** |

## 3. Executable Script Inventory (`/opt/ekonnet-backup-system/`)
- `lib_common.sh` (`700 root:root`): `openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt -in "$src" -out "$dst" -pass file:"$KEY_FILE"` + `sha256sum "$dst" > "${dst}.sha256"`.
- `stage_restore_test.sh` (`700 root:root`): Verifies `.sha256` sidecars, then decrypts `LATEST_FILES`, `LATEST_DB`, and `LATEST_PLESK` using `-pass file:"$KEY_FILE"`.
- `backup_plesk_domains.sh` (`700 root:root`), `backup_db_15m.sh`, `backup_files_daily.sh`, `sync_remote.sh`, `verify_and_alert.sh`, `export_status_feed.py`.

## 4. Backup Archive Inventory (`/var/backups/ekonnet/`)
- Active directories: `db_15m`, `files_daily`, `plesk_daily`, `plesk_weekly`, `plesk_monthly`, `deployments`, `deploy_snapshots`, `logs`, `manifests`.
- Key-version metadata: **NOT IMPLEMENTED** (archives do not record which key version encrypted them).

## 5. Security Gaps & Next Steps
1. **Gap:** `aes256.key.v1` / `v2` versioning is documented only, not implemented in `/opt/ekonnet-backup-system/*.sh`.
2. **Next Step (Requires Approval):** Implement `v1`/`v2` key-versioning support in `lib_common.sh` / `stage_restore_test.sh`, preserve `aes256.key.v1`, generate `aes256.key.v2`, and run `/opt/ekonnet-backup-system/stage_restore_test.sh`.
3. **P1-09 Status:** **`BLOCKED — KEY ROTATION & SCRIPT UPDATE APPROVAL REQUIRED`**.
