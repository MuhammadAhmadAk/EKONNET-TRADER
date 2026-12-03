# EKONNET — Production Health & Deployment Audit

**Audit Date:** `2026-12-03`  
**VPS:** `82.165.10.77` (Ubuntu 22.04 / Plesk Obsidian / PM2)

## Verified Production State
- **Live Domain:** `https://ekonnet.com` -> `200 OK`
- **PM2 Processes:** `ekonnet-trader` (Next.js 14.2.35, port 3000) & `ekonnet-python-engine` (FastAPI, port 8000) with `@reboot` autostart (`/etc/cron.d/ekonnet-trader-autostart`).
- **Backups:** Automated AES-256-CBC backups in `/var/backups/ekonnet/` (`db_15m`, `files_daily`, `plesk_daily`) with hourly `HEALTH_VERIFY`.
