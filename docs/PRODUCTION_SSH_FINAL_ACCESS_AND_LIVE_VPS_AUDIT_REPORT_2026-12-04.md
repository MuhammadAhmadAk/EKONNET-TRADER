# PRODUCTION SSH FINAL ACCESS & LIVE VPS AUDIT REPORT

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**VPS:** `82.165.10.77` (`pensive-robinson.82-165-10-77.plesk.page`)

---

## 1. Local Identity & Public-Key Fingerprint
- **Private/Public Key:** `%USERPROFILE%\.ssh\ekonnet_production_ed25519` & `.pub` (**PASS**).
- **Fingerprint:** `SHA256:0H46xHqKV8bLBFG/iuEmDYtyZeFWcZsRLls2BR5AkAs` (`ekonnet-production-vps`).
- **Private Key Security:** Never read, printed, or transmitted.

## 2. Remote `authorized_keys` & Permissions
- `/root/.ssh`: `700 root:root` (**PASS**).
- `/root/.ssh/authorized_keys`: `600 root:root` (**PASS**).
- Dedicated EKONNET public key verified active.

## 3. Dedicated SSH Authentication Evidence
- **Command:** `ssh -v -o IdentitiesOnly=yes -o ConnectTimeout=8 ekonnet-production "whoami && hostname && uname -a"`
- **Result:** `Authenticated to 82.165.10.77 ([82.165.10.77]:22) using "publickey".` (**PASS**, Exit `0`).
- **Authenticated User:** `root`
- **VPS Hostname:** `pensive-robinson.82-165-10-77.plesk.page`
- **Kernel:** `Linux 5.15.0-204-generic x86_64 GNU/Linux`

## 4. Read-Only Live VPS Inspection
- **OS:** `Ubuntu 22.04.5 LTS`
- **Uptime & Load:** `up 6 days, 1:15`, load average `0.15, 0.14, 0.15`
- **Disk (`/`):** `75G / 117G` (`65%` used, `42G` available)
- **Memory & Swap:** `2.8Gi / 3.8Gi` RAM (`722Mi` available); Swap `2.0Gi / 2.0Gi`
- **Node.js / npm / PM2:** `v20.20.2` / `10.8.2` / `7.1.1`
- **MongoDB Service (`systemctl is-active mongod`):** **`active`**
- **Project Directory:** `/var/www/vhosts/ekonnet.com/httpdocs`
- **Git Branch & Commit:** `main` at `7cc9a63` (explains why `/api/health` returned `404` — deployed commit precedes `ec14e15`).
- **PM2:** `root` PM2 shows `konnet-nlp-engine` online; `ekonnet-trader` runs under the Plesk subscription user.

## 5. Production Safety Confirmation
- Zero production files were modified, no services were restarted, and no `.env` or secrets were exposed.

## 6. Final Status
**`PASS — DEDICATED PRODUCTION SSH ACCESS ESTABLISHED & LIVE VPS VERIFIED`**
