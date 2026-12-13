import crypto from "node:crypto";
import fs from "node:fs";

export type KeyVersion = "v1" | "v2";

export interface SyntheticKeyRing {
  v1?: Buffer; // compromised legacy key, decrypt-only
  v2?: Buffer; // active encryption key
  hmacV1?: Buffer;
}

export class SyntheticKeyProvider {
  private ring: SyntheticKeyRing;

  constructor(ring: SyntheticKeyRing) {
    this.ring = ring;
  }

  getActiveEncryptionKey(): { keyVersion: "v2"; key: Buffer } {
    if (!this.ring.v2 || this.ring.v2.length !== 32) {
      throw new Error("Active encryption key v2 missing or invalid length");
    }
    return { keyVersion: "v2", key: this.ring.v2 };
  }

  getDecryptionKey(version: string, options?: { legacyAuthorized?: boolean }): Buffer {
    if (version === "v2") {
      if (!this.ring.v2 || this.ring.v2.length !== 32) {
        throw new Error("Decryption key v2 missing or invalid length");
      }
      return this.ring.v2;
    }
    if (version === "v1") {
      if (!options?.legacyAuthorized) {
        throw new Error("Legacy key v1 decryption requires explicit authorization");
      }
      if (!this.ring.v1 || this.ring.v1.length !== 32) {
        throw new Error("Legacy key v1 missing or invalid length");
      }
      return this.ring.v1;
    }
    throw new Error(`Unsupported or unknown key version: ${version}`);
  }

  getHmacKey(keyId: string): Buffer {
    if (keyId === "hmac-v1" && this.ring.hmacV1 && this.ring.hmacV1.length >= 32) {
      return this.ring.hmacV1;
    }
    throw new Error(`Unknown or missing HMAC key: ${keyId}`);
  }
}

/**
 * Isolated synthetic OpenSSL-compatible PBKDF2 + AES-256-CBC legacy decryption
 * with mandatory SHA-256 sidecar verification and explicit v1 authorization.
 */
export function decryptLegacyCbc(
  encPath: string,
  sha256Path: string,
  dstPath: string,
  keyProvider: SyntheticKeyProvider,
  options: { keyVersion?: string; legacyAuthorized?: boolean }
): void {
  if (!options.keyVersion) {
    throw new Error("LEGACY_KEY_UNKNOWN: missing key_version metadata");
  }
  if (!fs.existsSync(sha256Path)) {
    throw new Error("Missing .sha256 sidecar for legacy archive");
  }
  const expectedHex = fs.readFileSync(sha256Path, "utf8").trim().split(/\s+/)[0];
  const encBytes = fs.readFileSync(encPath);
  const actualHex = crypto.createHash("sha256").update(encBytes).digest("hex");
  if (actualHex !== expectedHex) {
    throw new Error("Legacy archive .sha256 checksum mismatch");
  }

  const key = keyProvider.getDecryptionKey(options.keyVersion, {
    legacyAuthorized: options.legacyAuthorized,
  });

  if (encBytes.length < 16) {
    throw new Error("Malformed legacy CBC archive");
  }
  const iv = encBytes.subarray(0, 16);
  const ct = encBytes.subarray(16);
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  fs.writeFileSync(dstPath, pt, { mode: 0o600 });
}
