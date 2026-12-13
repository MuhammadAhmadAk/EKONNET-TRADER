import crypto from "crypto";
import { SignJWT, jwtVerify } from "jose";

export const SSO_ISSUER = "ekonnet-sso";
export const SSO_PURPOSE = "sso_access";
export const SSO_TOKEN_TTL_SECONDS = 2 * 60 * 60;
const MIN_SECRET_LENGTH = 32;
const LEGACY_DEFAULT_SHA256_B64URL = "ZYqHhK1FcwmtMlZZH6Puz0DsPqdN3CSaT8xwG3w5rtY";

export class SsoConfigError extends Error {
  code = "SSO_CONFIG_INVALID";
  constructor() {
    super("SSO signing is not configured");
    this.name = "SsoConfigError";
  }
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of Array.from(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function resolveSsoSecret(): Promise<Uint8Array> {
  const raw = (process.env.SSO_JWT_SECRET || "").trim();
  if (raw.length < MIN_SECRET_LENGTH) {
    throw new SsoConfigError();
  }

  // SSO tokens must not be verifiable with the session secret, otherwise an
  // SSO token could be replayed as an admin/customer cookie.
  if (raw === (process.env.JWT_SECRET || "").trim()) {
    throw new SsoConfigError();
  }

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  if (toBase64Url(new Uint8Array(digest)) === LEGACY_DEFAULT_SHA256_B64URL) {
    throw new SsoConfigError();
  }

  return new TextEncoder().encode(raw);
}

export interface SsoTokenClaims {
  userId: string;
  email?: string | null;
  role?: string;
  clientId: string;
}

export interface SsoSignOptions {
  issuedAt?: number;
  expiresInSeconds?: number;
}

export async function signSsoToken(
  claims: SsoTokenClaims,
  options: SsoSignOptions = {}
): Promise<string> {
  const key = await resolveSsoSecret();
  const issuedAt = options.issuedAt ?? Math.floor(Date.now() / 1000);
  const expiresIn = options.expiresInSeconds ?? SSO_TOKEN_TTL_SECONDS;

  return new SignJWT({
    email: claims.email ?? null,
    role: claims.role ?? "user",
    purpose: SSO_PURPOSE,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(SSO_ISSUER)
    .setAudience(claims.clientId)
    .setSubject(claims.userId)
    .setJti(crypto.randomUUID())
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + expiresIn)
    .sign(key);
}

export interface VerifiedSsoClaims {
  sub: string;
  email?: string | null;
  role?: string;
  purpose: typeof SSO_PURPOSE;
  iss: string;
  aud: string;
  exp: number;
  iat: number;
  jti?: string;
}

export async function verifySsoToken(
  token: string,
  expectedAudience: string,
  options: { clockToleranceSeconds?: number } = {}
): Promise<VerifiedSsoClaims | null> {
  if (!token || !expectedAudience) return null;
  try {
    const key = await resolveSsoSecret();
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      issuer: SSO_ISSUER,
      audience: expectedAudience,
      requiredClaims: ["sub", "aud", "iss", "exp", "iat", "purpose"],
      clockTolerance: options.clockToleranceSeconds ?? 5,
    });
    if (payload.purpose !== SSO_PURPOSE) return null;
    return payload as unknown as VerifiedSsoClaims;
  } catch {
    return null;
  }
}
