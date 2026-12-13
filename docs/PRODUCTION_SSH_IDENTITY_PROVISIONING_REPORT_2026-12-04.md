# PRODUCTION SSH IDENTITY PROVISIONING REPORT

**Date:** `2026-12-04`  
**Project:** EKONNET TRADES & PAYMENTS PLATFORM  
**VPS:** `82.165.10.77`

---

## 1. Initial SSH Environment
- **`ssh.exe`:** `C:\WINDOWS\System32\OpenSSH\ssh.exe` (`OpenSSH_for_Windows_9.5p2, LibreSSL 3.8.2`)
- **`ssh-keygen.exe`:** `C:\WINDOWS\System32\OpenSSH\ssh-keygen.exe`
- **`ssh-add.exe`:** `C:\WINDOWS\System32\OpenSSH\ssh-add.exe`
- **Note:** `ssh-agent` is not running, **but `ssh-agent` is not required** to generate or use an Ed25519 key (OpenSSH prompts for the passphrase interactively).

## 2. Key Generation & Public-Key Installation (User Action Required)
Run the following in your **local PowerShell** (not in the sandbox) to generate the passphrase-protected Ed25519 key pair without exposing the private key or passphrase:
```powershell
ssh-keygen -t ed25519 -a 100 -C "ekonnet-production-vps" -f "$env:USERPROFILE\.ssh\ekonnet_production_ed25519"
ssh-keygen -lf "$env:USERPROFILE\.ssh\ekonnet_production_ed25519.pub"
Get-Content "$env:USERPROFILE\.ssh\ekonnet_production_ed25519.pub"
```
Then install **only the `.pub` key** on `82.165.10.77` via Plesk / hosting console for the authorized SSH account, and add to `~/.ssh/config`:
```text
Host ekonnet-production
    HostName 82.165.10.77
    User root
    IdentityFile ~/.ssh/ekonnet_production_ed25519
    IdentitiesOnly yes
    PreferredAuthentications publickey
```

## 3. Status
**`PARTIAL — LOCAL SSH IDENTITY GENERATION & VPS PUBLIC-KEY INSTALLATION PENDING USER INTERACTION`**
