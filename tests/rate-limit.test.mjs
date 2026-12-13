import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  enforceRateLimit,
  createMongoRateLimitStore,
  hashRateLimitKey,
  sanitizeIp,
  resolveRateLimitClientIp,
  rateLimitHeaders,
} from "../src/lib/rateLimit.ts";

const NOW = 1_700_000_000_000;

function fakeStore({ fail = false } = {}) {
  const buckets = new Map();
  const calls = [];
  return {
    calls,
    buckets,
    async increment(key, windowMs, now) {
      if (fail) throw new Error("store down");
      const bucketedKey = `${key}:${Math.floor(now / windowMs)}`;
      calls.push({ key: bucketedKey, windowMs, now });
      const current = buckets.get(bucketedKey) ?? {
        count: 0,
        resetAt: (Math.floor(now / windowMs) + 1) * windowMs,
      };
      current.count += 1;
      buckets.set(bucketedKey, current);
      return { ...current };
    },
  };
}

test("rate limit keys are hashed and deterministic", () => {
  const a = hashRateLimitKey("Trader@Example.com");
  const b = hashRateLimitKey("trader@example.com ");
  const c = hashRateLimitKey("other@example.com");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.ok(!a.includes("trader"));
});

test("IP resolution ignores untrusted headers unless a proxy is declared", () => {
  const headers = new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" });
  assert.deepEqual(resolveRateLimitClientIp(headers, false), {
    ip: null,
    source: "untrusted_headers_ignored",
  });
  assert.deepEqual(resolveRateLimitClientIp(headers, true), {
    ip: "203.0.113.9",
    source: "trusted_proxy",
  });
});

test("invalid IP header values are ignored", () => {
  assert.equal(sanitizeIp("not-an-ip"), null);
  assert.equal(sanitizeIp("evil;DROP TABLE"), null);
  assert.equal(sanitizeIp(" 198.51.100.7 "), "198.51.100.7");
  assert.equal(sanitizeIp("2001:db8::1"), "2001:db8::1");
});

test("per-IP and per-account rules allow up to their limits", async () => {
  const store = fakeStore();
  const rules = [
    { type: "ip", value: "203.0.113.9", limit: 3, windowMs: 60_000 },
    { type: "account", value: "EKON-1", limit: 2, windowMs: 900_000 },
  ];

  for (let i = 0; i < 2; i++) {
    const decision = await enforceRateLimit({ scope: "auth.login", rules, store, now: NOW });
    assert.equal(decision.allowed, true);
  }
  const third = await enforceRateLimit({ scope: "auth.login", rules, store, now: NOW });
  assert.equal(third.allowed, false);
  assert.equal(third.limit, 2);
  assert.ok(third.retryAfterSeconds > 0);
});

test("a blocked account does not block a different account on the same IP", async () => {
  const store = fakeStore();
  const attempt = (account) =>
    enforceRateLimit({
      scope: "auth.login",
      rules: [{ type: "account", value: account, limit: 1, windowMs: 60_000 }],
      store,
      now: NOW,
    });

  assert.equal((await attempt("EKON-1")).allowed, true);
  assert.equal((await attempt("EKON-1")).allowed, false);
  assert.equal((await attempt("EKON-2")).allowed, true);
});

test("counters reset when the fixed window rolls over", async () => {
  const store = fakeStore();
  const rules = [{ type: "account", value: "EKON-1", limit: 1, windowMs: 60_000 }];
  assert.equal((await enforceRateLimit({ scope: "s", rules, store, now: NOW })).allowed, true);
  assert.equal((await enforceRateLimit({ scope: "s", rules, store, now: NOW })).allowed, false);
  assert.equal(
    (await enforceRateLimit({ scope: "s", rules, store, now: NOW + 61_000 })).allowed,
    true
  );
});

test("concurrent requests cannot exceed the limit", async () => {
  const store = fakeStore();
  const rules = [{ type: "account", value: "EKON-1", limit: 10, windowMs: 60_000 }];
  const results = await Promise.all(
    Array.from({ length: 25 }, () =>
      enforceRateLimit({ scope: "auth.login", rules, store, now: NOW })
    )
  );
  assert.equal(results.filter((r) => r.allowed).length, 10);
  assert.equal(results.filter((r) => !r.allowed).length, 15);
});

test("store failure fails closed, never open", async () => {
  const store = fakeStore({ fail: true });
  const decision = await enforceRateLimit({
    scope: "auth.login",
    rules: [{ type: "account", value: "EKON-1", limit: 5, windowMs: 60_000 }],
    store,
    now: NOW,
  });
  assert.equal(decision.allowed, false);
  assert.equal(decision.unavailable, true);
  assert.ok(decision.retryAfterSeconds >= 1);
});

test("no resolvable rules allows the request (guard supplies a global fallback)", async () => {
  const decision = await enforceRateLimit({ scope: "x", rules: [], store: fakeStore(), now: NOW });
  assert.equal(decision.allowed, true);
});

test("response limit headers reflect the decision", () => {
  const headers = rateLimitHeaders({
    allowed: true,
    scope: "s",
    limit: 10,
    remaining: 7,
    retryAfterSeconds: 0,
    resetAt: NOW + 30_000,
  });
  assert.deepEqual(headers, {
    "X-RateLimit-Limit": "10",
    "X-RateLimit-Remaining": "7",
    "X-RateLimit-Reset": String(Math.ceil((NOW + 30_000) / 1000)),
  });
});

test("Mongo store uses atomic bucketed increments with TTL expiry", async () => {
  const calls = [];
  const collection = {
    async findOneAndUpdate(filter, update, options) {
      calls.push({ filter, update, options });
      return { _id: filter._id, count: calls.length };
    },
    async createIndex() {
      return "ok";
    },
  };
  const store = createMongoRateLimitStore(collection);
  const windowMs = 60_000;
  const result = await store.increment("auth.login:ip:abc", windowMs, NOW);
  const bucket = Math.floor(NOW / windowMs);

  assert.equal(result.count, 1);
  assert.equal(result.resetAt, (bucket + 1) * windowMs);
  assert.equal(calls[0].filter._id, `auth.login:ip:abc:${bucket}`);
  assert.equal(calls[0].update.$inc.count, 1);
  assert.equal(calls[0].options.upsert, true);
  assert.ok(calls[0].update.$setOnInsert.expiresAt instanceof Date);
});

test("Mongo store retries once on a duplicate-key upsert race", async () => {
  let attempts = 0;
  const collection = {
    async findOneAndUpdate(filter) {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error("duplicate key");
        error.code = 11000;
        throw error;
      }
      return { _id: filter._id, count: 2 };
    },
    async createIndex() {},
  };
  const store = createMongoRateLimitStore(collection);
  const result = await store.increment("k", 1000, NOW);
  assert.equal(attempts, 2);
  assert.equal(result.count, 2);
});

test("sensitive routes are wired to the shared limiter", () => {
  const routes = [
    "src/app/api/auth/login/route.ts",
    "src/app/api/auth/admin/login/route.ts",
    "src/app/api/auth/register/route.ts",
    "src/app/api/auth/password-reset/route.ts",
    "src/app/api/finance/deposit/route.ts",
    "src/app/api/contact/route.ts",
    "src/app/api/sso/token/route.ts",
    "src/app/api/market/forex/route.ts",
    "src/app/api/market/rates/route.ts",
    "src/app/api/market/stocks/route.ts",
    "src/app/api/finance/verify-receipt/route.ts",
    "src/app/api/finance/approve/route.ts",
    "src/app/api/finance/withdraw/route.ts",
    "src/app/api/finance/refund/route.ts",
    "src/app/api/finance/trade-execute/route.ts",
    "src/app/api/kyc/analyze/route.ts",
    "src/app/api/kyc/ticket/route.ts",
    "src/app/api/report-abuse/route.ts",
    "src/app/api/p2p/route.ts",
    "src/app/api/admin/tickets/summarize/route.ts",
    "src/app/api/admin/security/scan/route.ts",
  ];

  for (const route of routes) {
    const source = fs.readFileSync(path.resolve(process.cwd(), route), "utf8");
    assert.ok(
      source.includes("enforceRequestRateLimit("),
      `${route} must enforce a rate limit`
    );
  }
});

test("limiter guard fails closed and returns 429 with Retry-After", () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), "src/lib/rateLimitGuard.ts"),
    "utf8"
  );
  assert.ok(source.includes("{ status: 429 }"));
  assert.ok(source.includes('"Retry-After"'));
  assert.ok(source.includes("{ status: 503 }"));
  assert.ok(source.includes('process.env.TRUST_PROXY === "true"'));
  assert.ok(!source.includes("x-forwarded-for") || source.includes("resolveRateLimitClientIp"));
});
