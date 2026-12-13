/**
 * Registered SSO clients and redirect URIs.
 *
 * SSO_ALLOWED_CLIENTS format:
 *   clientId=https://app.example.com/auth/callback,clientId2=ekonnet://auth
 *
 * Exact matching is required. No wildcards, no unregistered redirects: an
 * unbound redirect URI would let an attacker receive another user's code.
 */

const CLIENT_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_REDIRECT_LENGTH = 2048;
const FORBIDDEN_SCHEMES = new Set(["javascript:", "data:", "file:", "blob:", "vbscript:"]);

export class SsoClientConfigError extends Error {
  code = "SSO_CLIENTS_NOT_CONFIGURED";
  constructor() {
    super("SSO clients are not configured.");
    this.name = "SsoClientConfigError";
  }
}

export class SsoClientRejectedError extends Error {
  code = "SSO_CLIENT_REJECTED";
  constructor() {
    super("Unregistered client or redirect URI.");
    this.name = "SsoClientRejectedError";
  }
}

function validateRedirectUri(raw: string): string {
  const uri = raw.trim();
  if (!uri || uri.length > MAX_REDIRECT_LENGTH || uri.includes("*")) {
    throw new SsoClientConfigError();
  }

  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new SsoClientConfigError();
  }

  if (FORBIDDEN_SCHEMES.has(parsed.protocol)) throw new SsoClientConfigError();
  if (parsed.username || parsed.password) throw new SsoClientConfigError();
  if (parsed.hash) throw new SsoClientConfigError();

  if (parsed.protocol === "http:") {
    const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    if (process.env.NODE_ENV === "production" || !isLoopback) {
      throw new SsoClientConfigError();
    }
  }

  return uri;
}

export function parseSsoAllowedClients(
  raw: string | undefined = process.env.SSO_ALLOWED_CLIENTS
): Map<string, string[]> {
  const input = (raw || "").trim();
  if (!input) throw new SsoClientConfigError();

  const clients = new Map<string, string[]>();

  for (const entry of input.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;

    const separator = trimmed.indexOf("=");
    if (separator <= 0) throw new SsoClientConfigError();

    const clientId = trimmed.slice(0, separator).trim();
    if (!CLIENT_ID_PATTERN.test(clientId)) throw new SsoClientConfigError();

    const redirectUri = validateRedirectUri(trimmed.slice(separator + 1));
    const existing = clients.get(clientId) || [];
    if (!existing.includes(redirectUri)) existing.push(redirectUri);
    clients.set(clientId, existing);
  }

  if (clients.size === 0) throw new SsoClientConfigError();
  return clients;
}

export function resolveSsoClientRedirectUri(
  clientId: string,
  redirectUri: string,
  raw: string | undefined = process.env.SSO_ALLOWED_CLIENTS
): string {
  const clients = parseSsoAllowedClients(raw);
  const allowed = clients.get(String(clientId || "").trim());
  if (!allowed) throw new SsoClientRejectedError();

  const requested = String(redirectUri || "").trim();
  if (!allowed.includes(requested)) throw new SsoClientRejectedError();
  return requested;
}
