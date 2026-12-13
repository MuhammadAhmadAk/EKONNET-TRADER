#!/usr/bin/env bash
# Ekonnet Off-Site Backup Synchronization & Verification Script (P1-14)
# Status: Ready for activation once remote rclone destination credentials are configured.
set -euo pipefail

BACKUP_ROOT="/var/backups/ekonnet"
AUDIT_LOG="/var/backups/ekonnet/logs/backup_audit.jsonl"
REMOTE_NAME="${EKONNET_RCLONE_REMOTE:-ekonnet_offsite}"
REMOTE_PATH="${EKONNET_RCLONE_PATH:-ekonnet-backups}"
ALERT_WEBHOOK="${EKONNET_BACKUP_ALERT_WEBHOOK:-}"

log_event() {
  local status="$1"
  local message="$2"
  local ts
  ts=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
  mkdir -p "$(dirname "$AUDIT_LOG")"
  printf '{"timestamp":"%s","event":"offsite_sync","status":"%s","message":"%s"}\n' "$ts" "$status" "$message" >> "$AUDIT_LOG"
}

send_alert() {
  local message="$1"
  if [[ -n "$ALERT_WEBHOOK" ]]; then
    curl -fsS -X POST -H "Content-Type: application/json" \
      -d "{\"text\":\"[EKONNET BACKUP ALERT] $message\"}" \
      "$ALERT_WEBHOOK" >/dev/null 2>&1 || true
  fi
}

if ! command -v rclone >/dev/null 2>&1; then
  log_event "ERROR" "rclone binary not installed"
  send_alert "rclone binary not installed on backup host"
  exit 1
fi

if ! rclone listremotes | grep -q "^${REMOTE_NAME}:$"; then
  log_event "BLOCKED" "rclone remote ${REMOTE_NAME} not configured"
  echo "BLOCKED: rclone remote '${REMOTE_NAME}' is not configured. Run 'rclone config' with authorized credentials."
  exit 2
fi

log_event "INFO" "Starting off-site sync to ${REMOTE_NAME}:${REMOTE_PATH}"
if ! rclone sync "$BACKUP_ROOT" "${REMOTE_NAME}:${REMOTE_PATH}" --checksum --transfers 4 --log-level INFO; then
  log_event "FAILED" "rclone sync failed"
  send_alert "Off-site backup sync failed for ${REMOTE_NAME}:${REMOTE_PATH}"
  exit 1
fi

if ! rclone check "$BACKUP_ROOT" "${REMOTE_NAME}:${REMOTE_PATH}" --one-way; then
  log_event "FAILED" "rclone post-sync checksum verification failed"
  send_alert "Off-site backup checksum verification failed"
  exit 1
fi

log_event "SUCCESS" "Off-site sync and checksum verification completed"
echo "SUCCESS: Off-site backup sync verified."
