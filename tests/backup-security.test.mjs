import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import {
  encryptFileGcm,
  decryptFileGcm,
  NonceUsageTracker,
} from "../src/lib/backupSecurity/cryptoCore.ts";
import {
  SyntheticKeyProvider,
  decryptLegacyCbc,
} from "../src/lib/backupSecurity/keyProvider.ts";
import {
  signManifest,
  verifyManifestSignature,
  validateManifestJson,
  canonicalizeManifest,
} from "../src/lib/backupSecurity/manifestHmac.ts";
import {
  publishStagedArchive,
  cleanupOrphanedStaging,
  LockManager,
  simulateRemoteSync,
  emitAuditEvent,
} from "../src/lib/backupSecurity/publicationAndLock.ts";

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ekonnet-p109-"));
const KEY_V1 = crypto.randomBytes(32);
const KEY_V2 = crypto.randomBytes(32);
const HMAC_KEY = crypto.randomBytes(32);
const provider = new SyntheticKeyProvider({ v1: KEY_V1, v2: KEY_V2, hmacV1: HMAC_KEY });

test.after(() => {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

test("A.1-A.6: AES-256-GCM roundtrip, wrong key, tampered ct/tag/AAD, truncated & cleanup", async () => {
  const src = path.join(TMP_ROOT, "sample.tar");
  const enc = path.join(TMP_ROOT, "sample.tar.enc");
  const dec = path.join(TMP_ROOT, "sample.tar.dec");
  const statePath = path.join(TMP_ROOT, "nonce_state.json");
  fs.writeFileSync(statePath, JSON.stringify({ v2: 0 }));
  fs.writeFileSync(src, "synthetic-ekonnet-backup-payload");

  const meta = {
    archive_id: "arch-001",
    archive_filename: "sample.tar.enc",
    key_version: "v2",
    encryption_format: "aes-256-gcm-v1",
    created_at: "2026-12-04T18:00:00Z",
  };

  const tracker = new NonceUsageTracker(statePath, 2);
  await encryptFileGcm(src, enc, provider.getActiveEncryptionKey().key, meta, tracker);
  await decryptFileGcm(enc, dec, provider.getDecryptionKey("v2"), meta);
  assert.equal(fs.readFileSync(dec, "utf8"), "synthetic-ekonnet-backup-payload");

  // Wrong key -> fails & leaves no plaintext
  const badDec = path.join(TMP_ROOT, "bad.dec");
  await assert.rejects(() => decryptFileGcm(enc, badDec, crypto.randomBytes(32), meta));
  assert.equal(fs.existsSync(badDec), false);

  // Tampered AAD -> fails
  await assert.rejects(() =>
    decryptFileGcm(enc, badDec, KEY_V2, { ...meta, archive_id: "arch-tampered" })
  );

  // Tampered ciphertext -> fails
  const tampered = Buffer.from(fs.readFileSync(enc));
  tampered[30] ^= 0xff;
  const tamperedPath = path.join(TMP_ROOT, "tampered.enc");
  fs.writeFileSync(tamperedPath, tampered);
  await assert.rejects(() => decryptFileGcm(tamperedPath, badDec, KEY_V2, meta));

  // Truncated -> fails
  const truncPath = path.join(TMP_ROOT, "trunc.enc");
  fs.writeFileSync(truncPath, tampered.subarray(0, 20));
  await assert.rejects(() => decryptFileGcm(truncPath, badDec, KEY_V2, meta));

  // Nonce usage limit exhaustion -> fails closed
  await encryptFileGcm(src, enc, KEY_V2, meta, tracker); // 2nd use
  await assert.rejects(() => encryptFileGcm(src, enc, KEY_V2, meta, tracker)); // 3rd exceeds maxLimit=2
});

test("B.1-B.6: Manifest & HMAC validation, duplicate keys, traversal, >64KB, tamper", () => {
  const manifest = {
    metadata_version: 1,
    archive_id: "arch-002",
    archive_filename: "db.tar.enc",
    size: 128,
    sha256: "a".repeat(64),
    key_version: "v2",
    encryption_format: "aes-256-gcm-v1",
    created_at: "2026-12-04T18:00:00Z",
    sidecars: [".sha256", ".manifest.json", ".manifest.sig"],
    status: "PUBLISHED",
    manifest_auth_key_id: "hmac-v1",
  };
  const sig = signManifest(manifest, HMAC_KEY);
  const raw = JSON.stringify(manifest);

  assert.equal(verifyManifestSignature(raw, sig, HMAC_KEY).archive_id, "arch-002");
  assert.throws(() => verifyManifestSignature(raw, "00".repeat(32), HMAC_KEY));
  assert.throws(() => verifyManifestSignature(raw, sig, crypto.randomBytes(32)));
  assert.throws(() => validateManifestJson('{"a":1,"a":2}'));
  assert.throws(() => validateManifestJson(JSON.stringify({ ...manifest, archive_filename: "../evil" })));
  assert.throws(() => validateManifestJson("x".repeat(65 * 1024)));
});

test("C.1-C.3 & F: Immutable publication, duplicate ID, orphan cleanup, and remote sync", () => {
  const tierRoot = path.join(TMP_ROOT, "tier_db");
  const remoteRoot = path.join(TMP_ROOT, "remote_db");
  const auditLog = path.join(TMP_ROOT, "audit.jsonl");
  const encSrc = path.join(TMP_ROOT, "sample.tar.enc");

  const manifest = {
    metadata_version: 1,
    archive_id: "arch-pub-1",
    archive_filename: "sample.tar.enc",
    size: fs.statSync(encSrc).size,
    sha256: "b".repeat(64),
    key_version: "v2",
    encryption_format: "aes-256-gcm-v1",
    created_at: "2026-12-04T18:00:00Z",
    sidecars: [".sha256", ".manifest.json", ".manifest.sig"],
    status: "PUBLISHED",
    manifest_auth_key_id: "hmac-v1",
  };

  const pubDir = publishStagedArchive(tierRoot, "arch-pub-1", encSrc, manifest, HMAC_KEY, auditLog, { canonicalizeManifest, signManifest });
  assert.ok(fs.existsSync(path.join(pubDir, "sample.tar.enc.manifest.sig")));

  // Duplicate archive_id rejected
  assert.throws(() => publishStagedArchive(tierRoot, "arch-pub-1", encSrc, manifest, HMAC_KEY, auditLog, { canonicalizeManifest, signManifest }));

  // Orphan staging cleanup
  const orphan = path.join(tierRoot, ".staging", "orphan-999.tmp");
  fs.mkdirSync(orphan, { recursive: true });
  const cleaned = cleanupOrphanedStaging(tierRoot, auditLog);
  assert.deepEqual(cleaned, ["orphan-999.tmp"]);

  // Remote sync simulation (deletion disabled)
  const remotePub = simulateRemoteSync(pubDir, remoteRoot, "sample.tar.enc", HMAC_KEY, auditLog, verifyManifestSignature);
  assert.ok(fs.existsSync(path.join(remotePub, "sample.tar.enc")));
});

test("D: Locking exclusive/shared contention & deterministic multi-tier acquisition", () => {
  const lm = new LockManager();
  lm.acquire("db_15m", "exclusive");
  assert.throws(() => lm.acquire("db_15m", "exclusive"));
  assert.throws(() => lm.acquire("db_15m", "shared"));
  lm.release("db_15m", "exclusive");

  const held = lm.acquireMultiTier(["plesk_daily", "db_15m", "files_daily"], "shared");
  assert.deepEqual(held, ["db_15m", "files_daily", "plesk_daily"]);
  assert.throws(() => lm.acquire("files_daily", "exclusive"));
  for (const t of held) lm.release(t, "shared");
});

test("E: Legacy CBC explicit v1 authorization vs LEGACY_KEY_UNKNOWN fail-closed", () => {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", KEY_V1, iv);
  const cbcBytes = Buffer.concat([iv, cipher.update("legacy-payload"), cipher.final()]);
  const legacyEnc = path.join(TMP_ROOT, "legacy.enc");
  const legacySha = path.join(TMP_ROOT, "legacy.enc.sha256");
  const legacyDec = path.join(TMP_ROOT, "legacy.dec");
  fs.writeFileSync(legacyEnc, cbcBytes);
  const hex = crypto.createHash("sha256").update(cbcBytes).digest("hex");
  fs.writeFileSync(legacySha, `${hex}  legacy.enc\n`);

  // Missing keyVersion -> LEGACY_KEY_UNKNOWN
  assert.throws(() => decryptLegacyCbc(legacyEnc, legacySha, legacyDec, provider, {}), /LEGACY_KEY_UNKNOWN/);
  // Implicit v1 without authorization -> rejected
  assert.throws(() => decryptLegacyCbc(legacyEnc, legacySha, legacyDec, provider, { keyVersion: "v1" }));
  // Explicit v1 authorization -> succeeds
  decryptLegacyCbc(legacyEnc, legacySha, legacyDec, provider, { keyVersion: "v1", legacyAuthorized: true });
  assert.equal(fs.readFileSync(legacyDec, "utf8"), "legacy-payload");
});

test("Audit log redaction: never logs secret values", () => {
  const logPath = path.join(TMP_ROOT, "redact.jsonl");
  emitAuditEvent(logPath, "KEY_CHECK", "SUCCESS", { key_version: "v2", rawKey: "SUPER_SECRET_VALUE" });
  const content = fs.readFileSync(logPath, "utf8");
  assert.ok(!content.includes("SUPER_SECRET_VALUE"));
  assert.ok(content.includes("[REDACTED]"));
});

test("NONCE-001: Missing or corrupted nonce state fails closed & persists across restarts", () => {
  const missingTracker = new NonceUsageTracker(path.join(TMP_ROOT, "missing_nonce.json"), 10);
  assert.throws(() => missingTracker.allocate("v2"), /missing/i);

  const corruptPath = path.join(TMP_ROOT, "corrupt_nonce.json");
  fs.writeFileSync(corruptPath, "{not-json");
  assert.throws(() => new NonceUsageTracker(corruptPath, 10).allocate("v2"), /corrupted/i);

  const restartPath = path.join(TMP_ROOT, "restart_nonce.json");
  fs.writeFileSync(restartPath, JSON.stringify({ v2: 1 }));
  assert.equal(new NonceUsageTracker(restartPath, 5).allocate("v2"), 2);
  assert.equal(new NonceUsageTracker(restartPath, 5).allocate("v2"), 3);
});

test("GCM-001: Failed decryption preserves existing destination file", async () => {
  const existingDst = path.join(TMP_ROOT, "existing_dst.tar");
  fs.writeFileSync(existingDst, "ORIGINAL_SAFE_DATA");
  const encPath = path.join(TMP_ROOT, "tampered.enc");
  const meta = {
    archive_id: "arch-001",
    archive_filename: "sample.tar.enc",
    key_version: "v2",
    encryption_format: "aes-256-gcm-v1",
    created_at: "2026-12-04T18:00:00Z",
  };
  await assert.rejects(() => decryptFileGcm(encPath, existingDst, KEY_V2, meta));
  assert.equal(fs.readFileSync(existingDst, "utf8"), "ORIGINAL_SAFE_DATA");
});

test("SYNC-001: Remote sync rejects incomplete artifact set", () => {
  const incompleteDir = path.join(TMP_ROOT, "incomplete_pub");
  fs.mkdirSync(incompleteDir, { recursive: true });
  fs.writeFileSync(path.join(incompleteDir, "only.enc"), "data");
  assert.throws(
    () =>
      simulateRemoteSync(
        incompleteDir,
        path.join(TMP_ROOT, "remote_incomplete"),
        "only.enc",
        HMAC_KEY,
        path.join(TMP_ROOT, "audit.jsonl"),
        verifyManifestSignature
      ),
    /Incomplete artifact set/
  );
});

test("NONCE-002: Cross-process concurrent nonce allocation never loses increments or exceeds limit", async () => {
  const mpStatePath = path.join(TMP_ROOT, "mp_nonce.json");
  fs.writeFileSync(mpStatePath, JSON.stringify({ v2: 0 }));

  const workerScript = `
    import { NonceUsageTracker } from ${JSON.stringify(new URL("../src/lib/backupSecurity/cryptoCore.ts", import.meta.url).href)};
    const t = new NonceUsageTracker(${JSON.stringify(mpStatePath)}, 4);
    try {
      const n = t.allocate("v2", 5000);
      console.log("ALLOC:" + n);
    } catch (e) {
      console.error("ERR:" + e.message);
      process.exit(1);
    }
  `;

  const runWorker = () =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", workerScript], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d.toString()));
      child.on("close", (code) => resolve({ code, out: out.trim() }));
    });

  // Launch 6 concurrent child processes with maxLimit = 4
  const results = await Promise.all([
    runWorker(),
    runWorker(),
    runWorker(),
    runWorker(),
    runWorker(),
    runWorker(),
  ]);

  const succeeded = results.filter((r) => r.code === 0);
  const failed = results.filter((r) => r.code !== 0);
  assert.equal(succeeded.length, 4, "Exactly 4 allocations should succeed");
  assert.equal(failed.length, 2, "2 allocations must fail closed at limit=4");

  const finalState = JSON.parse(fs.readFileSync(mpStatePath, "utf8"));
  assert.equal(finalState.v2, 4, "Final persisted counter must equal 4 with zero lost updates");
});
