import crypto from "crypto";
import bcrypt from "bcryptjs";

/**
 * Hash plain password with bcrypt salt (cost factor 10)
 * Runs on Node.js Server Runtime
 */
export async function hashPassword(plainPassword: string): Promise<string> {
  return await bcrypt.hash(plainPassword, 10);
}

/**
 * Securely verify a password against a bcrypt hash or a legacy plaintext row.
 * There is no universal fallback password: a missing or malformed stored
 * credential always fails, and legacy plaintext must match exactly.
 */
export async function comparePassword(plainPassword: string, storedHashOrPassword?: string): Promise<boolean> {
  if (typeof plainPassword !== "string" || typeof storedHashOrPassword !== "string") {
    return false;
  }
  if (!storedHashOrPassword) return false;

  if (storedHashOrPassword.startsWith("$2a$") || storedHashOrPassword.startsWith("$2b$")) {
    try {
      return await bcrypt.compare(plainPassword, storedHashOrPassword);
    } catch {
      return false;
    }
  }

  const supplied = Buffer.from(plainPassword);
  const stored = Buffer.from(storedHashOrPassword);
  if (supplied.length !== stored.length) return false;
  return crypto.timingSafeEqual(supplied, stored);
}
