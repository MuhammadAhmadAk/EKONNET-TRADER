import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MAGIC = Buffer.from("EKGCM1", "ascii"); // 6 bytes
export const FORMAT_VERSION = 1; // 1 byte
export const NONCE_LENGTH = 12;
export const TAG_LENGTH = 16;
export const HEADER_LENGTH = 6 + 1 + 12 + 8; // 27 bytes
export const MAX_ENCRYPTIONS_PER_KEY = 2 ** 32;

export interface AadMetadata {
  archive_id: string;
  archive_filename: string;
  key_version: string;
  encryption_format: string;
  created_at: string;
}

export function buildCanonicalAad(meta: AadMetadata): Buffer {
  const fields = [
    meta.archive_id,
    meta.archive_filename,
    meta.key_version,
    meta.encryption_format,
    meta.created_at,
  ];
  const parts: Buffer[] = [];
  for (const f of fields) {
    if (typeof f !== "string" || f.length === 0) {
      throw new Error("Invalid AAD field: must be non-empty string");
    }
    const buf = Buffer.from(f, "utf8");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(buf.length, 0);
    parts.push(lenBuf, buf);
  }
  return Buffer.concat(parts);
}

export class NonceUsageTracker {
  private statePath: string;
  private maxLimit: number;

  constructor(statePath: string, maxLimit: number = MAX_ENCRYPTIONS_PER_KEY) {
    this.statePath = statePath;
    this.maxLimit = maxLimit;
  }

  allocate(keyVersion: string, timeoutMs: number = 5000): number {
    const lockPath = `${this.statePath}.lock`;
    const deadline = Date.now() + timeoutMs;
    let lockFd: number | null = null;
    while (lockFd === null) {
      try {
        lockFd = fs.openSync(lockPath, "wx", 0o600);
        fs.writeSync(lockFd, `${process.pid}\n`);
      } catch (err: any) {
        if (err?.code !== "EEXIST") throw err;
        if (Date.now() >= deadline) {
          throw new Error(`LOCK_TIMEOUT: could not acquire nonce lock for ${keyVersion}`);
        }
        // Brief synchronous spin-wait
        const until = Date.now() + 10;
        while (Date.now() < until) {}
      }
    }

    try {
      if (!fs.existsSync(this.statePath)) {
        throw new Error(`Nonce usage state missing for ${keyVersion} (fail-closed)`);
      }
      let state: Record<string, number>;
      try {
        state = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
      } catch {
        throw new Error("Nonce usage state corrupted (fail-closed)");
      }
      const current = state[keyVersion];
      if (typeof current !== "number" || !Number.isInteger(current) || current < 0) {
        throw new Error(`Invalid nonce counter for ${keyVersion} (fail-closed)`);
      }
      if (current >= this.maxLimit) {
        throw new Error(`Nonce usage limit reached for ${keyVersion} (${this.maxLimit})`);
      }
      state[keyVersion] = current + 1;
      const tmpState = `${this.statePath}.tmp.${process.pid}`;
      const fd = fs.openSync(tmpState, "w", 0o600);
      try {
        fs.writeSync(fd, JSON.stringify(state));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmpState, this.statePath);
      return state[keyVersion];
    } finally {
      try {
        fs.closeSync(lockFd);
      } catch {}
      try {
        fs.unlinkSync(lockPath);
      } catch {}
    }
  }
}

export async function encryptFileGcm(
  srcPath: string,
  dstPath: string,
  key: Buffer,
  aadMeta: AadMetadata,
  tracker?: NonceUsageTracker
): Promise<{ nonceHex: string; ctLen: number }> {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error("Invalid AES-256-GCM key length (expected 32 bytes)");
  }
  if (tracker) {
    tracker.allocate(aadMeta.key_version);
  }
  const nonce = crypto.randomBytes(NONCE_LENGTH);
  const aad = buildCanonicalAad(aadMeta);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad);

  const plaintext = fs.readFileSync(srcPath);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  const header = Buffer.alloc(HEADER_LENGTH);
  MAGIC.copy(header, 0);
  header.writeUInt8(FORMAT_VERSION, 6);
  nonce.copy(header, 7);
  header.writeBigUInt64BE(BigInt(ct.length), 19);

  const tmpDst = `${dstPath}.tmp`;
  fs.writeFileSync(tmpDst, Buffer.concat([header, ct, tag]), { mode: 0o600 });
  fs.renameSync(tmpDst, dstPath);

  return { nonceHex: nonce.toString("hex"), ctLen: ct.length };
}

export async function decryptFileGcm(
  encPath: string,
  dstPath: string,
  key: Buffer,
  aadMeta: AadMetadata
): Promise<void> {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error("Invalid AES-256-GCM key length (expected 32 bytes)");
  }
  const data = fs.readFileSync(encPath);
  if (data.length < HEADER_LENGTH + TAG_LENGTH) {
    throw new Error("Malformed container: truncated header or tag");
  }
  if (!data.subarray(0, 6).equals(MAGIC)) {
    throw new Error("Malformed container: invalid magic bytes");
  }
  const ver = data.readUInt8(6);
  if (ver !== FORMAT_VERSION) {
    throw new Error(`Unsupported container version: ${ver}`);
  }
  const nonce = data.subarray(7, 19);
  const ctLenBig = data.readBigUInt64BE(19);
  const expectedTotal = BigInt(HEADER_LENGTH) + ctLenBig + BigInt(TAG_LENGTH);
  if (BigInt(data.length) !== expectedTotal) {
    throw new Error("Malformed container: ciphertext length mismatch or trailing bytes");
  }
  const ctLen = Number(ctLenBig);
  const ct = data.subarray(HEADER_LENGTH, HEADER_LENGTH + ctLen);
  const tag = data.subarray(HEADER_LENGTH + ctLen);

  const aad = buildCanonicalAad(aadMeta);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);

  const tmpPlain = `${dstPath}.tmp.${crypto.randomBytes(6).toString("hex")}`;
  try {
    const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
    fs.writeFileSync(tmpPlain, pt, { mode: 0o600 });
    fs.renameSync(tmpPlain, dstPath);
  } catch (err) {
    if (fs.existsSync(tmpPlain)) {
      fs.unlinkSync(tmpPlain);
    }
    throw err;
  }
}
