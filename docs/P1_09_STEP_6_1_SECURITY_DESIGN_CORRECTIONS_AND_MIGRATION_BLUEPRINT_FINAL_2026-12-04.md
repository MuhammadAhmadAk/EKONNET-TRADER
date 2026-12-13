# P1-09 STEP 6.1: SECURITY DESIGN CORRECTIONS & MIGRATION BLUEPRINT (FINAL)

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**Defect:** `P1-09` | **Mode:** DESIGN REVIEW & VALIDATION ONLY (NO VPS ACCESS)

---

## 1. Executive Summary
This finalizes the Step 6 blueprint by separating `key_version` from `encryption_format`, replacing plain `.commit` markers with an authenticated versioned manifest, enforcing `LEGACY_KEY_UNKNOWN` provenance, adding reader/pruner/sync `flock` coordination, and marking VPS timezone as `NOT VERIFIED` pending `timedatectl`.

## 2. Corrected Versioning Model (Independent Fields)
- **`key_version`:** `v1` (legacy compromised), `v2` (new active).
- **`encryption_format`:** `aes-256-cbc-pbkdf2-v1` (current), `aes-256-gcm-v1` (future AEAD).
- **`metadata_version`:** `1` (manifest schema).
- **Rule:** `key_version = v2` does **not** imply `aes-256-gcm-v1`; unsupported formats fail closed.

## 3. Legacy Archive Provenance Policy (`50` Archives)
- All 50 pre-rotation archives remain `LEGACY_KEY_UNKNOWN` (never silently relabeled `v1`).
- Explicit operator authorization (`--legacy-key v1`) is required for historical restore; original archives are never modified.

## 4. Authenticated Manifest & Publication Protocol
- **Manifest (`${archive}.manifest.json`):** `archive_filename`, `size_bytes`, `sha256`, `key_version`, `encryption_format`, `metadata_version`, `created_at`, `sidecars`, `status: "published"`.
- **Authenticity:** Separate HMAC-SHA256 tag (`.manifest.sig`, using a dedicated auth key) distinguishes accidental corruption (`.sha256`) from metadata tampering.
- **Publication:** Write `.tmp` artifacts -> `mv` `.enc`, `.sha256`, `.manifest.json`, `.manifest.sig` last. Readers/sync/pruning require a valid `.manifest.json` + `.manifest.sig`.

## 5. Lock Matrix (`flock`)
| Operation | Lock Path | Mode | Timeout |
|---|---|---|---|
| `backup_db_15m.sh`, `backup_files_daily.sh`, `backup_plesk_domains.sh`, `deploy_snapshot.sh` | `/var/lock/ekonnet-<tier>.lock` | Exclusive (`-x`) | `300s` |
| `verify_and_alert.sh`, `stage_restore_test.sh`, `sync_remote.sh` | `/var/lock/ekonnet-<tier>.lock` | Shared (`-s`) | `300s` |
| Archive Pruning | `/var/lock/ekonnet-<tier>.lock` | Exclusive (`-x`) | `300s` |

## 6. Remote Sync & AES-256-GCM Future Strategy
- `sync_remote.sh`: Syncs only complete sets (`.enc`, `.sha256`, `.manifest.json`, `.manifest.sig`), excludes `*.tmp`.
- **Future AEAD (`aes-256-gcm-v1`):** Unique 96-bit nonce + 128-bit auth tag + AAD binding manifest fields; fail closed on tag mismatch.

## 7. Maintenance-Window Prerequisites
- **VPS Timezone:** **`NOT VERIFIED`** (must run `timedatectl` read-only before scheduling outside `02:00–03:30` and `:45` hourly).

## 8. Rollback Matrix & 8-Script Migration
- **Rollback:** Never delete `v1` or `v2`. Retain both keys so any `v2` archive created before rollback remains decryptable.
- **8 Scripts & 5 Direct OpenSSL Calls:** `lib_common.sh` (L50, L68), `backup_plesk_domains.sh` (L49), `stage_restore_test.sh` (L23, L38, L70), plus `backup_db_15m.sh`, `backup_files_daily.sh`, `deploy_snapshot.sh`, `sync_remote.sh`, `verify_and_alert.sh`.

## 9. Approval Gates & Final Decision
- **Gates:** (1) Design approval -> (2) Synthetic implementation & tests -> (3) Production script backup -> (4) `v1`/`v2` key provisioning -> (5) Script migration -> (6) Cutover & verification -> (7) P1-09 closure.
- **Decision:** **`READY FOR SYNTHETIC IMPLEMENTATION UPON APPROVAL`**.
