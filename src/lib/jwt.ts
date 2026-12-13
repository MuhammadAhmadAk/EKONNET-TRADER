// Web Crypto-based Enterprise JWT Engine
// Fully compatible with Next.js Edge Runtime (middleware) and Node.js Server Runtime

// The signing key MUST come from the environment. There is no development
// fallback: a missing, short, or previously published secret disables all
// session signing and verification instead of silently trusting a default.
const MIN_SECRET_LENGTH = 32;
// Fingerprint of the historical published default. The value itself must never
// return to the source tree; comparing a digest blocks accidental reuse.
const LEGACY_DEFAULT_SHA256_B64URL = "ZYqHhK1FcwmtMlZZH6Puz0DsPqdN3CSaT8xwG3w5rtY";

export class JwtConfigError extends Error {
  code = "JWT_CONFIG_INVALID";
  constructor() {
    super("Session signing is not configured with a private secret.");
    this.name = "JwtConfigError";
  }
}

async function resolveSecret(): Promise<string> {
  const secret = (process.env.JWT_SECRET || "").trim();
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new JwtConfigError();
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret)
  );
  if (base64UrlEncode(new Uint8Array(digest)) === LEGACY_DEFAULT_SHA256_B64URL) {
    throw new JwtConfigError();
  }
  return secret;
}

export const AUTH_COOKIE_NAME = "ekonnet_auth_token";
export const AUTH_ADMIN_COOKIE_NAME = "ekonnet_admin_token";
export const AUTH_ADMIN_ENROLLMENT_COOKIE_NAME = "ekonnet_admin_enrollment_token";

export interface AuthTokenPayload {
  userId: string;
  username: string;
  role: "master_admin" | "management" | "staff" | "user" | "visitor";
  fullName?: string;
  email?: string;
  kycStatus?: string;
  packageTier?: string;
  // Enrollment tokens only authorize the 2FA enrollment endpoints. Every other
  // verifier rejects them unless it explicitly opts in.
  enrollmentOnly?: boolean;
  exp?: number;
  iat?: number;
}

function base64UrlEncode(buffer: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < buffer.byteLength; i++) {
    binary += String.fromCharCode(buffer[i]);
  }
  return btoa(binary)
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(str: string): Uint8Array {
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4) {
    base64 += "=";
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function getHmacKey(): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyData = enc.encode(await resolveSecret());
  return await crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

/**
 * Sign a new cryptographically secure JSON Web Token (JWT)
 * Default validity: 7 days
 */
export async function signAuthToken(payload: AuthTokenPayload, expiresInSeconds = 7 * 24 * 60 * 60): Promise<string> {
  const enc = new TextEncoder();
  const now = Math.floor(Date.now() / 1000);
  
  const header = {
    alg: "HS256",
    typ: "JWT"
  };

  const fullPayload: AuthTokenPayload = {
    ...payload,
    iat: now,
    exp: now + expiresInSeconds
  };

  const encodedHeader = base64UrlEncode(enc.encode(JSON.stringify(header)));
  const encodedPayload = base64UrlEncode(enc.encode(JSON.stringify(fullPayload)));
  const message = `${encodedHeader}.${encodedPayload}`;

  const key = await getHmacKey();
  const signatureBuffer = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  const encodedSignature = base64UrlEncode(new Uint8Array(signatureBuffer));

  return `${message}.${encodedSignature}`;
}

/**
 * Cryptographically verify an incoming JWT token
 * Validates HMAC-SHA256 signature and checks expiry time
 */
export async function verifyAuthToken(
  token: string,
  options: { allowEnrollment?: boolean } = {}
): Promise<AuthTokenPayload | null> {
  try {
    if (!token || typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, signatureB64] = parts;
    const enc = new TextEncoder();

    // Pin the algorithm on verification. Without this check a token whose
    // header advertises another algorithm (e.g. "none") would rely only on the
    // signature failing, which is fragile against future refactors.
    let header: { alg?: string };
    try {
      header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)));
    } catch {
      return null;
    }
    if (header.alg !== "HS256") return null;

    const message = `${headerB64}.${payloadB64}`;
    const signatureBytes = base64UrlDecode(signatureB64);

    const key = await getHmacKey();
    const isValid = await crypto.subtle.verify(
      "HMAC",
      key,
      signatureBytes as unknown as BufferSource,
      enc.encode(message)
    );

    if (!isValid) return null;

    const payloadJson = new TextDecoder().decode(base64UrlDecode(payloadB64));
    const payload = JSON.parse(payloadJson) as AuthTokenPayload;

    // Session tokens never carry issuer, audience, or purpose claims. Reject
    // them so an SSO token (even with a misconfigured shared secret) cannot be
    // replayed as a customer or admin session cookie.
    const claims = payload as unknown as Record<string, unknown>;
    if ("iss" in claims || "aud" in claims || "purpose" in claims) {
      return null;
    }

    // Enrollment-only tokens are deliberately unusable as sessions. Only the
    // 2FA enrollment endpoints opt in to accepting them.
    if (payload.enrollmentOnly === true && options.allowEnrollment !== true) {
      return null;
    }

    // Check expiration
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
      return null; // Expired token
    }

    return payload;
  } catch (err) {
    return null;
  }
}

/**
 * Standard cookie configuration for httpOnly secure token delivery
 * Shields token completely from JavaScript document.cookie, eliminating XSS token theft!
 */
export const AUTH_COOKIE_OPTIONS = {
  name: AUTH_COOKIE_NAME,
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: 7 * 24 * 60 * 60, // 7 days in seconds
};

export const AUTH_ADMIN_COOKIE_OPTIONS = {
  name: AUTH_ADMIN_COOKIE_NAME,
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: 7 * 24 * 60 * 60, // 7 days in seconds
};

export const AUTH_ADMIN_ENROLLMENT_COOKIE_OPTIONS = {
  name: AUTH_ADMIN_ENROLLMENT_COOKIE_NAME,
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: 10 * 60, // enrollment must finish within 10 minutes
};
