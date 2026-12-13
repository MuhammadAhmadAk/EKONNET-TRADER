import crypto from "node:crypto";

export const MAX_MANIFEST_BYTES = 64 * 1024; // 64 KB

export interface BackupManifest {
  metadata_version: number;
  archive_id: string;
  archive_filename: string;
  size: number;
  sha256: string;
  key_version: "v1" | "v2";
  encryption_format: "aes-256-cbc-pbkdf2-v1" | "aes-256-gcm-v1";
  created_at: string;
  sidecars: string[];
  status: "PUBLISHED";
  manifest_auth_key_id: string;
}

const ALLOWED_KEYS = new Set([
  "metadata_version",
  "archive_id",
  "archive_filename",
  "size",
  "sha256",
  "key_version",
  "encryption_format",
  "created_at",
  "sidecars",
  "status",
  "manifest_auth_key_id",
]);

function hasDuplicateTopLevelKeys(rawJson: string): boolean {
  const seen = new Set<string>();
  const keyRegex = /"([^"\\]*(?:\\.[^"\\]*)*)"\s*:/g;
  let match: RegExpExecArray | null;
  while ((match = keyRegex.exec(rawJson)) !== null) {
    if (seen.has(match[1])) return true;
    seen.add(match[1]);
  }
  return false;
}

export function validateManifestJson(rawJson: string): BackupManifest {
  if (Buffer.byteLength(rawJson, "utf8") > MAX_MANIFEST_BYTES) {
    throw new Error("Manifest exceeds 64 KB limit");
  }
  if (hasDuplicateTopLevelKeys(rawJson)) {
    throw new Error("Manifest contains duplicate JSON keys");
  }
  const parsed = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Manifest must be a JSON object");
  }
  for (const k of Object.keys(parsed)) {
    if (!ALLOWED_KEYS.has(k)) {
      throw new Error(`Unknown manifest field: ${k}`);
    }
  }
  for (const req of Array.from(ALLOWED_KEYS)) {
    if (!(req in parsed)) {
      throw new Error(`Missing required manifest field: ${req}`);
    }
  }
  if (parsed.metadata_version !== 1) {
    throw new Error(`Unsupported metadata_version: ${parsed.metadata_version}`);
  }
  if (typeof parsed.archive_id !== "string" || !/^[A-Za-z0-9._-]+$/.test(parsed.archive_id)) {
    throw new Error("Invalid archive_id");
  }
  if (
    typeof parsed.archive_filename !== "string" ||
    parsed.archive_filename.includes("..") ||
    parsed.archive_filename.includes("/") ||
    parsed.archive_filename.includes("\\") ||
    !/^[A-Za-z0-9._-]+$/.test(parsed.archive_filename)
  ) {
    throw new Error("Invalid archive_filename or path traversal detected");
  }
  if (typeof parsed.size !== "number" || !Number.isInteger(parsed.size) || parsed.size <= 0) {
    throw new Error("Invalid archive size");
  }
  if (typeof parsed.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(parsed.sha256)) {
    throw new Error("Invalid sha256 format");
  }
  if (parsed.key_version !== "v1" && parsed.key_version !== "v2") {
    throw new Error(`Invalid key_version: ${parsed.key_version}`);
  }
  if (
    parsed.encryption_format !== "aes-256-cbc-pbkdf2-v1" &&
    parsed.encryption_format !== "aes-256-gcm-v1"
  ) {
    throw new Error(`Unsupported encryption_format: ${parsed.encryption_format}`);
  }
  if (parsed.status !== "PUBLISHED") {
    throw new Error(`Invalid manifest status: ${parsed.status}`);
  }
  if (!Array.isArray(parsed.sidecars)) {
    throw new Error("Invalid sidecars array");
  }
  return parsed as BackupManifest;
}

export function canonicalizeManifest(manifest: BackupManifest): string {
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(manifest).sort()) {
    sorted[k] = (manifest as unknown as Record<string, unknown>)[k];
  }
  return JSON.stringify(sorted);
}

export function signManifest(manifest: BackupManifest, hmacKey: Buffer): string {
  const canonical = canonicalizeManifest(manifest);
  return crypto.createHmac("sha256", hmacKey).update(canonical, "utf8").digest("hex");
}

export function verifyManifestSignature(
  rawJson: string,
  sigHex: string,
  hmacKey: Buffer
): BackupManifest {
  const manifest = validateManifestJson(rawJson);
  const expectedHex = signManifest(manifest, hmacKey);
  const a = Buffer.from(sigHex.trim(), "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error("Manifest HMAC signature verification failed");
  }
  return manifest;
}
