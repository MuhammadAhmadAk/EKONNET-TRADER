# P1-09 STEP 5: COMPLETE VPS SCRIPT & ARCHIVE DEPENDENCY AUDIT

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**VPS:** `82.165.10.77` (`pensive-robinson.82-165-10-77.plesk.page`) | **Mode:** STRICTLY READ-ONLY

---

## 1. Previously Verified Script Findings (`VERIFIED`)
- All 8 `/opt/ekonnet-backup-system/*.sh` scripts source `lib_common.sh`.
- 5 direct `openssl enc` invocations (`lib_common.sh` L50 & L68, `backup_plesk_domains.sh` L49, `stage_restore_test.sh` L23, L38, L70) hardcode `-pass file:"$KEY_FILE"`.
- Zero `flock` locking exists in any script.

## 2. Cron & Scheduler Inventory (`VERIFIED`)
- `/etc/cron.d/ekonnet-backups`:
  - `0 2 * * * root` — `backup_files_daily.sh`
  - `15 2 * * * root` — `backup_db_15m.sh`
  - `30 2 * * * root` — `backup_plesk_domains.sh`
  - `45 * * * * root` — `verify_and_alert.sh`
- `/etc/cron.d/platform-remote-sync`:
  - `20 3 * * * root` — `sync_remote.sh`

## 3. Historical Archive Inventory & Classification (`VERIFIED`)
| Tier | `.enc` | `.sha256` | `.keyver` | Oldest | Newest | Classification |
|---|---:|---:|---:|---|---|---|
| `db_15m` | 30 | 30 | 0 | `2026-11-12` | `2026-12-04` | `LEGACY_KEY_UNKNOWN` |
| `files_daily` | 7 | 7 | 0 | `2026-11-28` | `2026-12-04` | `LEGACY_KEY_UNKNOWN` |
| `plesk_daily` | 7 | 7 | 0 | `2026-11-28` | `2026-12-04` | `LEGACY_KEY_UNKNOWN` |
| `plesk_weekly` | 3 | 3 | 0 | `2026-11-15` | `2026-11-29` | `LEGACY_KEY_UNKNOWN` |
| `plesk_monthly` | 1 | 1 | 0 | `2026-12-01` | `2026-12-01` | `LEGACY_KEY_UNKNOWN` |
| `deployments` | 0 | 0 | 0 | `2026-12-04` | `2026-12-04` | `UNENCRYPTED` (`1` `.tar.gz`) |
| `deploy_snapshots` | 2 | 2 | 0 | `2026-11-11` | `2026-11-11` | `LEGACY_KEY_UNKNOWN` |

## 4. Key File Metadata (`/root/.backup_keys/` — `VERIFIED`)
- `/root/.backup_keys/aes256.key`: Regular file, `600 root:root`, `65 B`, `Nov 11 09:35`.
- `aes256.key.v1` and `aes256.key.v2`: **Missing**.

## 5. Remote Synchronization Assessment (`VERIFIED`)
- `sync_remote.sh` runs `rclone sync "$BACKUP_ROOT" "$REMOTE_RCLONE_TARGET" --include "*.enc" --include "*.sha256" --include "*.jsonl"`.
- **Gap:** `--include "*.keyver"` is **missing**; `.keyver` sidecars must be added to `sync_remote.sh` when `v1`/`v2` is implemented.

## 6. Next Step
- **Status:** **`BLOCKED — APPROVAL REQUIRED FOR IMPLEMENTATION & MAINTENANCE WINDOW`**
- **Next Step:** Authorize implementing `v1`/`v2` + `.keyver` + `flock` in `/opt/ekonnet-backup-system/` (including `sync_remote.sh`), running synthetic tests, and executing the controlled key rotation.
