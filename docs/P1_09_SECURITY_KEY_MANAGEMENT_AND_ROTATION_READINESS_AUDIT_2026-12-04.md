# P1-09 SECURITY KEY MANAGEMENT, HISTORICAL EXPOSURE & ROTATION READINESS AUDIT

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**Criterion:** `P1-09` (READ-ONLY AUDIT)

---

## A. Executive Summary
- **Exposure:** `chatgpt.md` was committed in `ec14e15` with plaintext backup key references. The working tree was scrubbed, **but `ec14e15` remains in Git history**. The exposed key must be treated as **compromised**.
- **Key-Management State:** `RESTORATION_PROCEDURE.md` documents `aes256.key.v1`, `aes256.key.v2`, and `aes256.key` symlink, **but no executable backup/restore scripts exist in this repository** (they reside on VPS `82.165.10.77`).
- **Rotation Readiness:** **`NOT VERIFIED`** / **`BLOCKED — EXPLICIT VPS INSPECTION APPROVAL REQUIRED`**.

## B. Historical Exposure Assessment
- **Affected File:** `chatgpt.md`
- **Relevant Commit:** `ec14e15` (`2026-12-03`)
- **Classification:** Confirmed secret-like exposure committed to Git history; current working tree is scrubbed, but `ec14e15` remains reachable.
- **Required Remediation:** (1) Rotate the production backup key on `82.165.10.77` (treat old key as compromised for new encryption); (2) Coordinate Git history cleanup (`git filter-repo` + force-push after backup).

## C. Key Architecture Inventory
- **Documented Only (`RESTORATION_PROCEDURE.md`):** `/root/.backup_keys/aes256.key` (`chmod 600`), `aes256.key.v1` (legacy), `aes256.key.v2` (new).
- **Executable Code in Repo:** None. All backup/restore scripts live on VPS `82.165.10.77` and are uninspected.

## D. Encryption Design Assessment
- **Cipher & KDF:** OpenSSL `aes-256-cbc` with `PBKDF2`, `100000` iterations, `-salt`, `-pass file:/root/.backup_keys/aes256.key`.
- **Integrity Limitation:** `AES-CBC` + separate `.sha256` file is **not** authenticated encryption (AEAD). Future migration to `AES-256-GCM` (or `age`) is recommended after key rotation.

## E. Rotation Readiness Matrix

| Requirement | Evidence | Result |
|---|---|---|
| Historical key identified | `chatgpt.md` in `ec14e15` | **PASS** |
| Current key usage established | VPS scripts not in repo | **NOT VERIFIED** |
| Multiple key versions supported | Documented only (`RESTORATION_PROCEDURE.md`) | **NOT VERIFIED** |
| Historical backup compatibility | No VPS restore test | **NOT VERIFIED** |
| New key installation readiness | Runbook prepared | **NOT VERIFIED** |
| Compromised key isolation | Pending rotation | **NOT VERIFIED** |
| Rotation rollback | Documented (`v2` -> `v1` symlink) | **NOT VERIFIED** |

## F. Failure Scenario Analysis (Key Risks)
- Deleting `v1` before migrating/verifying historical archives -> permanent data loss (Prevent: retain `v1` read-only until all `v1` archives expire).
- Symlink `aes256.key` pointing to missing file -> backup/restore failure (Prevent: verify `test -r /root/.backup_keys/aes256.key` before cutover).
- Reusing compromised `v1` for new backups -> continued exposure (Prevent: cutover `aes256.key -> aes256.key.v2` immediately).

## G. Required VPS Evidence (Read-Only Inspection — Requires Approval)
- `ls -la /opt/ekonnet-backup-system/ /root/.backup_keys/`
- `stat -c '%a %U:%G %n' /root/.backup_keys/aes256.key*`
- `grep -n "aes256.key" /opt/ekonnet-backup-system/*.sh`

## H. Proposed Rotation Runbook (Not Executed)
1. Inventory existing `/var/backups/ekonnet/` archives and verify `.sha256` checksums.
2. Preserve `/root/.backup_keys/aes256.key.v1` (`chmod 600`).
3. Generate `/root/.backup_keys/aes256.key.v2` (`openssl rand -base64 48`, `chmod 600`) and symlink `aes256.key -> aes256.key.v2`.
4. Test synthetic backup + decrypt with `v2`, and verify historical `v1` decrypt with `v1`.
5. Rollback if needed: `ln -sfn /root/.backup_keys/aes256.key.v1 /root/.backup_keys/aes256.key`.

## I. Git History Remediation Plan (Not Executed)
- After rotating the VPS key, back up the repo, coordinate with collaborators, run `git filter-repo` to purge `chatgpt.md` from `ec14e15`, and force-push `main`.

## J. Approval Requirements
- Separate explicit approvals required for: (1) Read-only VPS script inspection, (2) Key generation & rotation maintenance window, (3) Production script updates, (4) Git history rewrite & force-push.

## K. Final P1-09 Status
**`BLOCKED — EXPLICIT VPS INSPECTION APPROVAL REQUIRED`** (and `NOT VERIFIED` for executable multi-key-version compatibility).
