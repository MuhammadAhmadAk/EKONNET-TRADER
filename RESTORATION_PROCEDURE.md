# EKONNET (ekonnet.com) — DISASTER RECOVERY & RESTORATION SOP
Server: 82.165.10.77 (Ubuntu 22.04 / Plesk Obsidian 18.0.81)

## 1. Key Locations & Master Encryption Key
- **Master Encryption Key (Raw Secret)**:
  ```text
  [REDACTED — Stored root-only at /root/.backup_keys/aes256.key on VPS 82.165.10.77]
  ```
- **Server Key File**: `/root/.backup_keys/aes256.key` (chmod 600 - root-only)
- **Encryption Standard**: AES-256-CBC with PBKDF2 (`-iter 100000`, `-salt`)
- **Encrypted Vault Root**: `/var/backups/ekonnet/`
- **Audit Trail (JSONL)**: `/var/backups/ekonnet/logs/backup_audit.jsonl`
- **Instant Pre/Post-Deploy Snapshot Command**: `ekonnet-backup-now [tag]`

---

## 2. Ekonnet Databases Included in Backups
- **MongoDB (6 DBs)**: `ekonnet_trader_db`, `ekonnet_iam`, `ekonnet_ledger`, `ekonnet_compliance`, `ekonnet_p2p`, `ekonnet_trading`
- **MariaDB (2 DBs)**: `realestate`, `admin_webmail_newmail`

---

## 3. Isolated Staging Verification (ALWAYS TEST BEFORE PRODUCTION RESTORE)
Run the non-destructive staging integrity test on the server:
```bash
/opt/ekonnet-backup-system/stage_restore_test.sh
```

---

## 4. Restoring a Database Recovery Point

### A. On the Production Server (Using Key File):
1. **Verify checksum**:
   ```bash
   sha256sum -c <backup>.tar.gz.enc.sha256
   ```
2. **Decrypt & extract to temporary folder**:
   ```bash
   mkdir -p /tmp/restore_ekonnet_db
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -in <backup>.tar.gz.enc -out /tmp/restore_db.tar.gz -pass file:/root/.backup_keys/aes256.key
   tar -xzf /tmp/restore_db.tar.gz -C /tmp/restore_ekonnet_db
   ```
3. **Restore MongoDB DBs**:
   ```bash
   for db in ekonnet_trader_db ekonnet_iam ekonnet_ledger ekonnet_compliance ekonnet_p2p ekonnet_trading; do
     mongorestore --drop --db "$db" "/tmp/restore_ekonnet_db/mongodb/$db"
   done
   ```
4. **Restore MariaDB DBs**:
   ```bash
   MYSQL_PWD=$(cat /etc/psa/.psa.shadow) mariadb -u admin realestate < /tmp/restore_ekonnet_db/mariadb/realestate.sql
   MYSQL_PWD=$(cat /etc/psa/.psa.shadow) mariadb -u admin admin_webmail_newmail < /tmp/restore_ekonnet_db/mariadb/admin_webmail_newmail.sql
   ```
5. **Cleanup temporary plaintext**:
   ```bash
   rm -rf /tmp/restore_ekonnet_db /tmp/restore_db.tar.gz
   ```

### B. On a Local PC / External Disaster Recovery Machine (Using Raw Key String):
```bash
mkdir -p ./restore_ekonnet_db
openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -in <backup>.tar.gz.enc -pass pass:"<MASTER_KEY_FROM_VAULT>" | tar -xzf - -C ./restore_ekonnet_db
```

---

## 5. Restoring Ekonnet Website Files & Configs
1. **Capture emergency pre-restore safety snapshot**:
   ```bash
   ekonnet-backup-now pre_restore
   ```
2. **Decrypt & extract files**:
   ```bash
   mkdir -p /tmp/restore_files
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -in <files_backup>.tar.gz.enc -pass file:/root/.backup_keys/aes256.key | tar -xzf - -C /tmp/restore_files
   ```
3. **Sync to document root and fix ownership**:
   ```bash
   cp -a /tmp/restore_files/var/www/vhosts/ekonnet.com/httpdocs/* /var/www/vhosts/ekonnet.com/httpdocs/
   chown -R ekonnet.com_cyy2uth4tcs:psacln /var/www/vhosts/ekonnet.com/httpdocs
   su -s /bin/bash ekonnet.com_cyy2uth4tcs -c 'export PATH="/opt/plesk/node/20/bin:$PATH"; pm2 reload ekonnet-trader'
   rm -rf /tmp/restore_files
   ```

---

## 6. Restoring Plesk Domain Archive
1. **Decrypt archive**:
   ```bash
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -in <ekonnet_plesk>.tar.enc -out /tmp/ekonnet_restore.tar -pass file:/root/.backup_keys/aes256.key
   ```
2. **Restore using Plesk CLI**:
   ```bash
   plesk bin pleskrestore --restore /tmp/ekonnet_restore.tar -level domains -filter list:ekonnet.com
   rm -f /tmp/ekonnet_restore.tar
   ```

---

## 7. Key Versioning, Rotation & Historical Recovery (P1-09)
1. **Preserve historical key**: Before rotating, copy `/root/.backup_keys/aes256.key` to `/root/.backup_keys/aes256.key.v1` (`chmod 600`). Never delete `v1` until all `v1`-encrypted archives are expired or re-encrypted.
2. **Generate new active key (`v2`)**:
   ```bash
   openssl rand -base64 48 > /root/.backup_keys/aes256.key.v2
   chmod 600 /root/.backup_keys/aes256.key.v2
   ln -sfn /root/.backup_keys/aes256.key.v2 /root/.backup_keys/aes256.key
   ```
3. **Verify**: Run `ekonnet-backup-now rotation_test` and `/opt/ekonnet-backup-system/stage_restore_test.sh` to confirm new backups decrypt with `aes256.key` (`v2`) and historical backups decrypt with `aes256.key.v1`.

---

## 8. Off-Site Backup Synchronization (P1-14)
- Script: `scripts/offsite-backup-sync.sh` (uses `rclone sync --checksum` + `rclone check --one-way` + JSONL audit logging).
- Requires configuring the authorized `rclone` remote (`ekonnet_offsite`) on the VPS.
