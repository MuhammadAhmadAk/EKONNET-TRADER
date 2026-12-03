# EKONNET — Phase 1 to Phase 7 Remediation Plan

| ID | Priority | Phase | Issue | Recommended Fix |
|---|---|---|---|---|
| REM-01 | CRITICAL | P1/P6 | Backup encryption key exposed in `chatgpt.md` / `RESTORATION_PROCEDURE.md` | Rotate `/root/.backup_keys/aes256.key` on VPS & scrub from docs |
| REM-02 | MEDIUM | P1/P6 | `src/app/admin/page.tsx` is 2,459 lines | Split into tab-level components |
| REM-03 | BLOCKED | P2–P4 | Live SMTP, SMS OTP, CEX, & 14-provider keys missing | Provision merchant/provider credentials in `.env.local` |
| REM-04 | MEDIUM | P1 | 2nd off-site server `rclone` sync disabled | Configure remote VPS/S3 target in `backup.conf` |
