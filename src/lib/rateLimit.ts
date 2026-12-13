/**
 * Shared-store fixed-window rate limiting.
 *
 * The limiter is backed by MongoDB so limits hold across server instances.
 * If the store is unavailable the decision fails closed (denied), never open.
 */
import crypto from "crypto";

export interface RateLimitRule {
  type: "ip" | "account" | "global";
  value: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  scope: string;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetAt: number;
  unavailable?: boolean;
}

export interface RateLimitRuleOptions {
  scope: string;
  limit: number;
  windowMs: number;
  account?: string | null;
  accountLimit?: number;
  accountWindowMs?: number;
  globalLimit?: number;
}

/**
 * Builds per-request bucket rules. A scope-wide ceiling is always included so
 * rotating accounts or spoofed identifiers cannot escape metering when no IP
 * can be resolved.
 */
export function buildRateLimitRules(
  options: RateLimitRuleOptions,
  ip: string | null
): RateLimitRule[] {
  const rules: RateLimitRule[] = [];
  if (ip) {
    rules.push({ type: "ip", value: ip, limit: options.limit, windowMs: options.windowMs });
  }
  if (options.account) {
    rules.push({
      type: "account",
      value: options.account,
      limit: options.accountLimit ?? options.limit,
      windowMs: options.accountWindowMs ?? options.windowMs,
    });
  }
  rules.push({
    type: "global",
    value: options.scope,
    limit: options.globalLimit ?? options.limit * 10,
    windowMs: options.windowMs,
  });
  return rules;
}

export interface RateLimitBucketStore {
  increment(
    bucketKey: string,
    windowMs: number,
    now: number
  ): Promise<{ count: number; resetAt: number }>;
}

export function hashRateLimitKey(value: string): string {
  return crypto.createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
}

const IP_PATTERN = /^[0-9a-fA-F:.]+$/;

export function sanitizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim().slice(0, 45);
  return value && IP_PATTERN.test(value) ? value : null;
}

/**
 * Resolves the client IP only when a trusted proxy is declared. Otherwise the
 * caller-supplied headers are ignored and `null` is returned.
 */
export function resolveRateLimitClientIp(
  headers: { get(name: string): string | null },
  trustProxy: boolean
): { ip: string | null; source: "trusted_proxy" | "untrusted_headers_ignored" } {
  if (!trustProxy) {
    return { ip: null, source: "untrusted_headers_ignored" };
  }

  const forwarded = headers.get("x-forwarded-for");
  const firstHop = forwarded ? forwarded.split(",")[0] : null;
  const candidates = [
    headers.get("cf-connecting-ip"),
    firstHop,
    headers.get("x-real-ip"),
    headers.get("true-client-ip"),
  ];

  for (const candidate of candidates) {
    const ip = sanitizeIp(candidate);
    if (ip) return { ip, source: "trusted_proxy" };
  }
  return { ip: null, source: "trusted_proxy" };
}

interface MongoLikeCollection {
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: Record<string, unknown>
  ): Promise<Record<string, unknown> | null>;
  createIndex(
    keys: Record<string, number>,
    options: Record<string, unknown>
  ): Promise<unknown>;
}

export async function ensureRateLimitIndexes(
  collection: MongoLikeCollection
): Promise<void> {
  await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
}

export function createMongoRateLimitStore(
  collection: MongoLikeCollection
): RateLimitBucketStore {
  return {
    async increment(bucketKey, windowMs, now) {
      const bucket = Math.floor(now / windowMs);
      const id = `${bucketKey}:${bucket}`;
      const resetAt = (bucket + 1) * windowMs;

      const run = async () => {
        const doc = await collection.findOneAndUpdate(
          { _id: id },
          {
            $inc: { count: 1 },
            $setOnInsert: {
              expiresAt: new Date(resetAt + windowMs),
              createdAt: new Date(now),
            },
          },
          { upsert: true, returnDocument: "after" }
        );
        const value = (doc as { value?: Record<string, unknown> } | null)?.value ?? doc;
        const count = Number((value as { count?: unknown } | null)?.count ?? 1);
        return { count, resetAt };
      };

      try {
        return await run();
      } catch (error) {
        // Concurrent upserts can race on the bucket _id; retry once so the
        // losing request still increments the same counter.
        if ((error as { code?: number })?.code === 11000) {
          return run();
        }
        throw error;
      }
    },
  };
}

export async function enforceRateLimit(options: {
  scope: string;
  rules: RateLimitRule[];
  store: RateLimitBucketStore;
  now?: number;
}): Promise<RateLimitDecision> {
  const now = options.now ?? Date.now();
  const activeRules = options.rules.filter(
    (rule) => rule.value && rule.limit > 0 && rule.windowMs > 0
  );

  if (activeRules.length === 0) {
    return {
      allowed: true,
      scope: options.scope,
      limit: 0,
      remaining: 0,
      retryAfterSeconds: 0,
      resetAt: now,
    };
  }

  let denied: RateLimitDecision | null = null;
  let strictestLimit = Number.POSITIVE_INFINITY;
  let fewestRemaining = Number.POSITIVE_INFINITY;
  let latestReset = 0;

  for (const rule of activeRules) {
    const bucketKey = `${options.scope}:${rule.type}:${hashRateLimitKey(rule.value)}`;
    let result: { count: number; resetAt: number };

    try {
      result = await options.store.increment(bucketKey, rule.windowMs, now);
    } catch {
      return {
        allowed: false,
        scope: options.scope,
        limit: rule.limit,
        remaining: 0,
        retryAfterSeconds: Math.ceil(rule.windowMs / 1000),
        resetAt: now + rule.windowMs,
        unavailable: true,
      };
    }

    const remaining = Math.max(0, rule.limit - result.count);
    strictestLimit = Math.min(strictestLimit, rule.limit);
    fewestRemaining = Math.min(fewestRemaining, remaining);
    latestReset = Math.max(latestReset, result.resetAt);

    if (result.count > rule.limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((result.resetAt - now) / 1000));
      if (!denied) {
        denied = {
          allowed: false,
          scope: options.scope,
          limit: rule.limit,
          remaining: 0,
          retryAfterSeconds,
          resetAt: result.resetAt,
        };
      }
    }
  }

  if (denied) return denied;

  return {
    allowed: true,
    scope: options.scope,
    limit: strictestLimit,
    remaining: fewestRemaining,
    retryAfterSeconds: 0,
    resetAt: latestReset,
  };
}

export function rateLimitHeaders(decision: RateLimitDecision): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(Math.ceil(decision.resetAt / 1000)),
  };
}
