import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function emitAuditEvent(
  auditLogPath: string,
  event: string,
  status: "SUCCESS" | "FAILED" | "BLOCKED",
  details: Record<string, unknown>
): void {
  const safeDetails: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) {
    if (/key|secret|pass|token/i.test(k) && !/key_version|key_id/i.test(k)) {
      safeDetails[k] = "[REDACTED]";
    } else {
      safeDetails[k] = v;
    }
  }
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    event,
    status,
    ...safeDetails,
  });
  fs.mkdirSync(path.dirname(auditLogPath), { recursive: true });
  fs.appendFileSync(auditLogPath, `${line}\n`, { mode: 0o600 });
}

function writeAndFsync(filePath: string, data: string | Buffer, mode: number = 0o600): void {
  const fd = fs.openSync(filePath, "w", mode);
  try {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    fs.writeSync(fd, buf);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function publishStagedArchive(
  tierRoot: string,
  archiveId: string,
  encFilePath: string,
  manifest: Record<string, any>,
  hmacKey: Buffer,
  auditLogPath: string,
  helpers: { canonicalizeManifest: (m: any) => string; signManifest: (m: any, k: Buffer) => string }
): string {
  const stagingRoot = path.join(tierRoot, ".staging");
  const stagingDir = path.join(stagingRoot, `${archiveId}.tmp`);
  const publishedDir = path.join(tierRoot, archiveId);

  if (fs.existsSync(publishedDir)) {
    emitAuditEvent(auditLogPath, "ARCHIVE_PUBLISH", "FAILED", { archiveId, reason: "duplicate_archive_id" });
    throw new Error(`Duplicate archive_id: ${archiveId}`);
  }

  fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
  const tierStat = fs.statSync(tierRoot);
  const stagingStat = fs.statSync(stagingRoot);
  if (tierStat.dev !== stagingStat.dev) {
    throw new Error("Cross-filesystem publication rejected: staging and tierRoot must share filesystem");
  }

  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  try {
    const destEnc = path.join(stagingDir, manifest.archive_filename);
    writeAndFsync(destEnc, fs.readFileSync(encFilePath), 0o600);
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(destEnc)).digest("hex");
    writeAndFsync(path.join(stagingDir, `${manifest.archive_filename}.sha256`), `${sha256}  ${manifest.archive_filename}\n`, 0o600);

    const manifestJson = helpers.canonicalizeManifest({ ...manifest, sha256 });
    writeAndFsync(path.join(stagingDir, `${manifest.archive_filename}.manifest.json`), manifestJson, 0o600);
    const sig = helpers.signManifest({ ...manifest, sha256 }, hmacKey);
    writeAndFsync(path.join(stagingDir, `${manifest.archive_filename}.manifest.sig`), `${sig}\n`, 0o600);

    fs.renameSync(stagingDir, publishedDir);
    emitAuditEvent(auditLogPath, "ARCHIVE_PUBLISH", "SUCCESS", { archiveId, key_version: manifest.key_version });
    return publishedDir;
  } catch (err) {
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
    throw err;
  }
}

export function cleanupOrphanedStaging(tierRoot: string, auditLogPath: string): string[] {
  const stagingRoot = path.join(tierRoot, ".staging");
  if (!fs.existsSync(stagingRoot)) return [];
  const removed: string[] = [];
  for (const entry of fs.readdirSync(stagingRoot)) {
    if (entry.endsWith(".tmp")) {
      fs.rmSync(path.join(stagingRoot, entry), { recursive: true, force: true });
      removed.push(entry);
    }
  }
  if (removed.length > 0) {
    emitAuditEvent(auditLogPath, "ORPHAN_CLEANUP", "SUCCESS", { count: removed.length });
  }
  return removed;
}

/**
 * Platform-compatible in-process lock manager with exclusive/shared modes
 * and deterministic alphabetical multi-tier acquisition.
 */
export class LockManager {
  private locks = new Map<string, { exclusive: boolean; readers: number }>();

  acquire(tier: string, mode: "exclusive" | "shared"): void {
    const cur = this.locks.get(tier);
    if (mode === "exclusive") {
      if (cur && (cur.exclusive || cur.readers > 0)) {
        throw new Error(`LOCK_TIMEOUT: cannot acquire exclusive lock on ${tier}`);
      }
      this.locks.set(tier, { exclusive: true, readers: 0 });
    } else {
      if (cur && cur.exclusive) {
        throw new Error(`LOCK_TIMEOUT: cannot acquire shared lock on ${tier}`);
      }
      this.locks.set(tier, { exclusive: false, readers: (cur?.readers || 0) + 1 });
    }
  }

  release(tier: string, mode: "exclusive" | "shared"): void {
    const cur = this.locks.get(tier);
    if (!cur) return;
    if (mode === "exclusive") {
      this.locks.delete(tier);
    } else {
      const next = cur.readers - 1;
      if (next <= 0) this.locks.delete(tier);
      else this.locks.set(tier, { exclusive: false, readers: next });
    }
  }

  acquireMultiTier(tiers: string[], mode: "exclusive" | "shared"): string[] {
    const ordered = Array.from(new Set(tiers)).sort();
    const acquired: string[] = [];
    try {
      for (const t of ordered) {
        this.acquire(t, mode);
        acquired.push(t);
      }
      return ordered;
    } catch (err) {
      for (const t of acquired.reverse()) {
        this.release(t, mode);
      }
      throw err;
    }
  }
}

export function simulateRemoteSync(
  publishedDir: string,
  remoteRoot: string,
  archiveFilename: string,
  hmacKey: Buffer,
  auditLogPath: string,
  verifyManifestSignature: (raw: string, sig: string, k: Buffer) => any
): string {
  const manifestPath = path.join(publishedDir, `${archiveFilename}.manifest.json`);
  const sigPath = path.join(publishedDir, `${archiveFilename}.manifest.sig`);
  const encPath = path.join(publishedDir, archiveFilename);

  if (!fs.existsSync(manifestPath) || !fs.existsSync(sigPath) || !fs.existsSync(encPath)) {
    emitAuditEvent(auditLogPath, "REMOTE_SYNC", "FAILED", { reason: "incomplete_artifact_set" });
    throw new Error("Incomplete artifact set: refusing remote sync");
  }

  const manifest = verifyManifestSignature(
    fs.readFileSync(manifestPath, "utf8"),
    fs.readFileSync(sigPath, "utf8"),
    hmacKey
  );

  const remoteStaging = path.join(remoteRoot, ".staging", `${manifest.archive_id}.tmp`);
  const remotePublished = path.join(remoteRoot, manifest.archive_id);
  fs.mkdirSync(remoteStaging, { recursive: true });
  for (const file of [
    archiveFilename,
    `${archiveFilename}.sha256`,
    `${archiveFilename}.manifest.json`,
    `${archiveFilename}.manifest.sig`,
  ]) {
    fs.copyFileSync(path.join(publishedDir, file), path.join(remoteStaging, file));
  }
  fs.renameSync(remoteStaging, remotePublished);
  emitAuditEvent(auditLogPath, "REMOTE_SYNC", "SUCCESS", { archiveId: manifest.archive_id, deletion_disabled: true });
  return remotePublished;
}
