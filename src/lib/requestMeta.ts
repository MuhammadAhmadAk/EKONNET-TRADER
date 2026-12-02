// Real client IP / region extraction for audit trails.
// Header values are untrusted input, so every value is sanitized before storage.

export interface ClientMeta {
  ip: string;
  country: string;
}

function sanitize(value: string | null | undefined, allowed: RegExp, maxLen: number): string | null {
  if (!value) return null;
  const trimmed = value.trim().slice(0, maxLen);
  return allowed.test(trimmed) ? trimmed : null;
}

export function getClientIp(request?: Request): string {
  if (!request) return "Unknown";

  const forwarded = request.headers.get("x-forwarded-for");
  const firstHop = forwarded ? forwarded.split(",")[0] : null;

  const candidates = [
    request.headers.get("cf-connecting-ip"),
    firstHop,
    request.headers.get("x-real-ip"),
    request.headers.get("true-client-ip"),
  ];

  for (const candidate of candidates) {
    const clean = sanitize(candidate, /^[0-9a-fA-F:.]+$/, 45);
    if (clean) return clean;
  }
  return "Unknown";
}

export function getCountryCode(request?: Request): string {
  if (!request) return "Unknown";

  const candidates = [
    request.headers.get("cf-ipcountry"),
    request.headers.get("x-vercel-ip-country"),
    request.headers.get("x-country-code"),
  ];

  for (const candidate of candidates) {
    const clean = sanitize(candidate, /^[A-Za-z]{2,32}$/, 32);
    if (clean) return clean.toUpperCase();
  }
  return "Unknown";
}

export function getClientMeta(request?: Request): ClientMeta {
  return {
    ip: getClientIp(request),
    country: getCountryCode(request),
  };
}

export function formatAuditLocation(region: string, defaultLabel = "Verified Node"): string {
  return region && region !== "Unknown" ? `${defaultLabel} · ${region}` : defaultLabel;
}
