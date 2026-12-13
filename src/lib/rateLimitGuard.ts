import { NextResponse } from "next/server";
import { getDatabase } from "./mongodb";
import {
  buildRateLimitRules,
  createMongoRateLimitStore,
  enforceRateLimit,
  ensureRateLimitIndexes,
  rateLimitHeaders,
  resolveRateLimitClientIp,
  type RateLimitBucketStore,
  type RateLimitDecision,
  type RateLimitRuleOptions,
} from "./rateLimit";

let sharedStore: Promise<RateLimitBucketStore> | null = null;

async function getSharedStore(): Promise<RateLimitBucketStore | null> {
  const db = await getDatabase();
  if (!db) return null;

  if (!sharedStore) {
    sharedStore = (async () => {
      const collection = db.collection("rate_limit_buckets");
      await ensureRateLimitIndexes(collection as never);
      return createMongoRateLimitStore(collection as never);
    })().catch((error) => {
      sharedStore = null;
      throw error;
    });
  }

  return sharedStore;
}

export type RequestRateLimitOptions = RateLimitRuleOptions;

export interface RequestRateLimitResult {
  decision: RateLimitDecision;
  response: NextResponse | null;
}

function tooManyRequests(decision: RateLimitDecision): NextResponse {
  const response = NextResponse.json(
    {
      error: "Too many requests. Please try again later.",
      retryAfterSeconds: decision.retryAfterSeconds,
    },
    { status: 429 }
  );
  response.headers.set("Retry-After", String(decision.retryAfterSeconds));
  for (const [key, value] of Object.entries(rateLimitHeaders(decision))) {
    response.headers.set(key, value);
  }
  return response;
}

function limiterUnavailable(decision: RateLimitDecision): NextResponse {
  const response = NextResponse.json(
    { error: "Security rate limiting is temporarily unavailable. Try again later." },
    { status: 503 }
  );
  response.headers.set("Retry-After", String(decision.retryAfterSeconds));
  return response;
}

/**
 * Applies per-IP and per-account limits backed by the shared MongoDB store.
 * A missing store is a fail-closed condition (HTTP 503), never an open bypass.
 */
export async function enforceRequestRateLimit(
  request: Request,
  options: RequestRateLimitOptions
): Promise<RequestRateLimitResult> {
  const trustProxy = process.env.TRUST_PROXY === "true";
  const { ip } = resolveRateLimitClientIp(request.headers, trustProxy);

  const rules = buildRateLimitRules(options, ip);

  let store: RateLimitBucketStore | null = null;
  try {
    store = await getSharedStore();
  } catch {
    store = null;
  }

  if (!store) {
    const unavailable: RateLimitDecision = {
      allowed: false,
      scope: options.scope,
      limit: options.limit,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil(options.windowMs / 1000)),
      resetAt: Date.now() + options.windowMs,
      unavailable: true,
    };
    return { decision: unavailable, response: limiterUnavailable(unavailable) };
  }

  const decision = await enforceRateLimit({ scope: options.scope, rules, store });

  if (decision.unavailable) {
    return { decision, response: limiterUnavailable(decision) };
  }
  if (!decision.allowed) {
    return { decision, response: tooManyRequests(decision) };
  }
  return { decision, response: null };
}

export function withRateLimitHeaders(
  response: NextResponse,
  decision: RateLimitDecision
): NextResponse {
  for (const [key, value] of Object.entries(rateLimitHeaders(decision))) {
    response.headers.set(key, value);
  }
  return response;
}
