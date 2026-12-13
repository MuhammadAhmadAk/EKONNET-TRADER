# P1-09 STEP 6.3: CRYPTOGRAPHIC PROTOCOL HARDENING & DESIGN GAP CLOSURE

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**Repository:** `D:\Abubakar\EKONNET-TRADER` (`main`) | **Mode:** DESIGN VALIDATION ONLY (NO VPS ACCESS)

---

## 1. Executive Summary
This specification closes all remaining cryptographic, publication, locking, and remote-sync design gaps from Step 6.2. **Final Readiness Decision:** **`READY FOR SYNTHETIC IMPLEMENTATION`**.

## 2. Step 6.2 Gap Closure Summary (`DESIGN DECISION`)
1. **HMAC Trust Boundary:** Dedicated `/root/.backup_keys/hmac/manifest_hmac.key.v1` (`600 root:root`), isolated from archive directories and remote storage. If compromised, historical signatures cannot be trusted without external anchoring; rotate to `hmac-v2` while retaining `hmac-v1` only for explicitly audited historical checks.
2. **Crash-Safe Immutable Publication:** Each backup uses an immutable `<archive_id>` directory (`<tier>/.staging/<archive_id>.tmp/`, `700 root:root`). All artifacts (`.enc`, `.sha256`, `.manifest.json`, `.manifest.sig`) are written, `fsync`ed, and atomically published via `mv` of the staging directory to `<tier>/<archive_id>/`, eliminating partial multi-file visibility and stale-signature reuse.
3. **Multi-Tier Snapshot Locking:** `stage_restore_test.sh` acquires shared locks (`flock -s -w 300`) in deterministic alphabetical order (`db_15m` -> `files_daily` -> `plesk_daily`) and **holds all three** until snapshot completion (`trap` releases on exit/signal). `sync_remote.sh` acquires global `/var/lock/ekonnet-remote-sync.lock` (`-x`) plus per-tier shared locks (`-s`).
4. **Remote Sync & Deletion Safety:** Uploads stage to `<remote>/.staging/<archive_id>/`, verify checksums, and promote to `<remote>/<tier>/<archive_id>/`. Remote deletion is **disabled** during migration.
5. **AES-256-GCM Contract (`aes-256-gcm-v1`):**
   - **Container:** `EKGCM1` (6 B) + `ver` (1 B `0x01`) + `nonce` (12 B) + `ct_len` (8 B uint64 BE) + `ciphertext` + `tag` (16 B).
   - **AAD:** Length-prefixed canonical encoding (`uint32be(len) || utf8(field)`) over `archive_id`, `archive_filename`, `key_version`, `encryption_format`, `created_at` (no circular dependency).
   - **Nonce Policy:** 96-bit CSPRNG (`crypto.randomBytes(12)`) capped at `2^32` encryptions per key (well below `2^-32` collision bound).
   - **Decryptor:** `node:crypto` `createDecipheriv('aes-256-gcm', ...)` writes to `.tmp` and deletes `.tmp` on `final()` auth-tag failure before any plaintext is exposed.

## 3. Repository & Historical Evidence (`VERIFIED FROM LOCAL SOURCE` / `HISTORICAL AUDIT EVIDENCE`)
- **Local Repo (`VERIFIED FROM LOCAL SOURCE`):** `scripts/offsite-backup-sync.sh`, `RESTORATION_PROCEDURE.md`, `chatgpt.md` (scrubbed in working tree; `ec14e15` in Git history).
- **VPS Scripts (`HISTORICAL AUDIT EVIDENCE — NOT FRESHLY VERIFIED`):** 8 scripts under `/opt/ekonnet-backup-system/` and 6 `openssl enc` invocations (`lib_common.sh` L50 & L68, `backup_plesk_domains.sh` L49, `stage_restore_test.sh` L23, L38, L70).

## 4. Synthetic Test Matrix (`PROPOSED` — Not Executed)
Covers all 6 categories with explicit exit codes (`0` success, non-zero fail-closed), filesystem/archive states, and JSONL audit events:
- **A. Manifest & HMAC:** Valid/invalid/tampered sig, missing/unknown HMAC key, duplicate JSON keys, unknown fields, path traversal, >64 KB manifest, rotation.
- **B. Publication & Recovery:** Normal `PUBLISHED`, crash at each boundary, stale sig, duplicate `archive_id`, orphan `.staging/*.tmp` cleanup, prior valid archive preservation.
- **C. Locking:** Writer/writer, reader/writer, pruner/reader, sync/sync, sync/pruner, multi-tier snapshot, timeout, `SIGTERM` cleanup.
- **D. Remote Sync:** Complete upload, partial upload, remote unavailable, invalid sig, deletion-disabled migration mode.
- **E. AES-GCM:** Valid roundtrip, wrong key, tampered ciphertext/AAD/tag, truncated container, large-file streaming, auth-failure `.tmp` cleanup.
- **F. Legacy CBC:** Explicit `--legacy-key v1`, `LEGACY_KEY_UNKNOWN` fail-closed, no implicit fallback, `.sha256` mismatch.

## 5. Remaining Blockers & Approval Gates
- **Timezone:** `NOT VERIFIED` (`timedatectl` in future preflight).
- **Gates:** Approval required for (1) isolated synthetic implementation & tests, (2) read-only VPS preflight, (3) key provisioning & script migration, (4) cutover & closure.
- **Final Decision:** **`READY FOR SYNTHETIC IMPLEMENTATION`**.
