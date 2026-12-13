# P1-09 STEP 6.2: TECHNICAL PROTOCOL FINALIZATION & SYNTHETIC IMPLEMENTATION READINESS

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**Repository:** `D:\Abubakar\EKONNET-TRADER` (`main`) | **Mode:** DESIGN & LOCAL REPO VALIDATION ONLY (NO VPS ACCESS)

---

## 1. Executive Summary
This specification finalizes all remaining technical protocols for **P1-09** so isolated synthetic implementation can be authorized. **Decision:** **`READY FOR SYNTHETIC IMPLEMENTATION`** (pending explicit approval).

## 2. Repository & Historical Evidence Classification
- **`VERIFIED FROM LOCAL SOURCE`:** `scripts/offsite-backup-sync.sh`, `RESTORATION_PROCEDURE.md`, `chatgpt.md` (scrubbed in working tree; `ec14e15` in Git history).
- **`HISTORICAL AUDIT EVIDENCE` (Step 5 VPS Inspection):** `/opt/ekonnet-backup-system/` (`lib_common.sh`, `backup_db_15m.sh`, `backup_files_daily.sh`, `deploy_snapshot.sh`, `backup_plesk_domains.sh`, `stage_restore_test.sh`, `sync_remote.sh`, `verify_and_alert.sh`).

## 3. Direct OpenSSL Invocation Reconciliation (`HISTORICAL AUDIT EVIDENCE`)
Reconciling the earlier "5" vs "6" count: there are **6** total `openssl enc` invocations across `/opt/ekonnet-backup-system/*.sh`:
1. `lib_common.sh` L50 — **Encrypt** (`-aes-256-cbc -pbkdf2 -iter 100000 -salt`)
2. `lib_common.sh` L68 — **Decrypt** (`verify_encrypted_targz`)
3. `backup_plesk_domains.sh` L49 — **Decrypt** (byte-for-byte verification)
4. `stage_restore_test.sh` L23 — **Decrypt** (`LATEST_FILES`)
5. `stage_restore_test.sh` L38 — **Decrypt** (`LATEST_DB`)
6. `stage_restore_test.sh` L70 — **Decrypt** (`LATEST_PLESK`)

All 6 must be routed through shared helpers in `lib_common.sh`.

## 4. Final Manifest Schema & HMAC Protocol (`DESIGN DECISION`)
- **Required Fields:** `metadata_version` (`1`), `archive_id` (UUID/timestamp-slug), `archive_filename` (strict basename `[A-Za-z0-9._-]+`), `archive_size_bytes` (int > 0), `archive_sha256` (64-hex), `key_version` (`v1`|`v2`), `encryption_format` (`aes-256-cbc-pbkdf2-v1`|`aes-256-gcm-v1`), `created_at` (ISO-8601 UTC), `sidecars` (`[".sha256",".manifest.json",".manifest.sig"]`), `status` (`"PUBLISHED"`), `manifest_auth_algorithm` (`"HMAC-SHA256"`), `manifest_auth_key_id` (`"hmac-v1"`).
- **Validation:** Max size `64 KB`; reject duplicate JSON keys, unknown fields, and path traversal.
- **HMAC:** Canonical sorted-key JSON serialized without trailing whitespace, signed with independent `/root/.backup_keys/manifest_hmac.key.v1` (`600 root:root`), stored as hex in `${archive}.manifest.sig`.

## 5. Publication State Machine & Crash Recovery (`DESIGN DECISION`)
- **States:** `PREPARING` -> `ARCHIVE_READY` -> `METADATA_READY` -> `PUBLISHED` (or `INVALID` / `RECOVERY_REQUIRED`).
- **Protocol:** Write `.tmp` files -> `fsync` -> `mv` `.enc.tmp` to `.enc`, `.sha256.tmp` to `.sha256`, `.manifest.json.tmp` to `.manifest.json` -> `mv` `.manifest.sig.tmp` to `.manifest.sig` **last**.
- **Rule:** Readers, `sync_remote.sh`, and pruners only accept archives with valid `.manifest.json` + `.manifest.sig` (`status == "PUBLISHED"`). Interrupted `.tmp` files are cleaned up on next run without touching prior valid archives.

## 6. Locking Model & Deadlock Prevention (`DESIGN DECISION`)
- **Locks:** `/var/lock/ekonnet-<tier>.lock` (`db_15m`, `files_daily`, `plesk_daily`, `deploy_snapshots`).
- **Modes:** Writers & pruners acquire **exclusive (`flock -x -w 300`)**; readers (`verify_and_alert.sh`, `sync_remote.sh`, `stage_restore_test.sh`) acquire **shared (`flock -s -w 300`)**.
- **Deadlock Prevention:** `stage_restore_test.sh` acquires tier locks in fixed alphabetical order (`db_15m` -> `files_daily` -> `plesk_daily`) or releases each tier lock before acquiring the next. Timeout exits non-zero and logs `LOCK_TIMEOUT`.

## 7. Remote Synchronization Safety (`DESIGN DECISION`)
- **Pre-Sync:** Acquire shared tier locks, validate `.enc` + `.sha256` + `.manifest.json` + `.manifest.sig`, exclude `*.tmp`.
- **Destructive `rclone sync` Mitigation:** Use `rclone copy` for incremental artifact-set uploads and only prune expired remote sets after local retention + manifest verification, rather than blind `rclone sync` deletion mirroring.

## 8. `aes-256-gcm-v1` Format Specification (`DESIGN DECISION`)
- **`openssl enc` Limitation:** `openssl enc` does **not** support AEAD (`-aes-256-gcm`). Use Node.js `node:crypto` (`createCipheriv('aes-256-gcm', key, nonce)`) streaming helper.
- **Container:** Magic `EKGCM1` (6 B) + `nonce` (`12 B` CSPRNG `crypto.randomBytes(12)`) + ciphertext + `tag` (`16 B`).
- **AAD:** `${archive_id}|${archive_filename}|${key_version}|${encryption_format}|${created_at}`.

## 9. Key Lifecycle, 8-Script Matrix & Synthetic Test Plan (`PROPOSED`)
- **Keys:** `aes256.key.v1` (compromised, historical decrypt only), `aes256.key.v2` (new active), `manifest_hmac.key.v1` (independent HMAC). Rollback never deletes `v1` or `v2`.
- **8 Scripts:** `lib_common.sh`, `backup_db_15m.sh`, `backup_files_daily.sh`, `deploy_snapshot.sh`, `backup_plesk_domains.sh`, `stage_restore_test.sh`, `sync_remote.sh`, `verify_and_alert.sh`.
- **Synthetic Tests:** Cover `v2` encrypt/decrypt, `LEGACY_KEY_UNKNOWN` rejection, explicit `--legacy-key v1`, HMAC tamper/duplicate-key/size/checksum mismatch, crash after each rename, `flock` writer/reader/pruner contention, `rclone` partial transfer, and GCM tag/AAD/nonce uniqueness.

## 10. Operational Prerequisites & Approval Gates
- **Timezone:** `NOT VERIFIED` (requires `timedatectl` in future preflight).
- **Approval Gates:** (1) Design approval (this spec) -> (2) Isolated synthetic implementation & tests -> (3) Read-only VPS preflight -> (4) Key provisioning & script migration -> (5) Cutover & closure.
- **Final Readiness Decision:** **`READY FOR SYNTHETIC IMPLEMENTATION`**.
