import test from "node:test";
import assert from "node:assert/strict";
import { buildRateLimitRules } from "../src/lib/rateLimit.ts";

test("global ceiling is always present so rotating accounts cannot bypass limits", () => {
  const rules = buildRateLimitRules(
    { scope: "auth.login", limit: 10, windowMs: 60_000, account: "user-a" },
    null
  );
  const global = rules.find((r) => r.type === "global");
  assert.ok(global, "global rule must exist");
  assert.equal(global.value, "auth.login");
  assert.equal(global.limit, 100);
});

test("changing the account does not change the global bucket identity", () => {
  const a = buildRateLimitRules(
    { scope: "auth.login", limit: 10, windowMs: 60_000, account: "user-a" },
    null
  ).find((r) => r.type === "global");
  const b = buildRateLimitRules(
    { scope: "auth.login", limit: 10, windowMs: 60_000, account: "user-b" },
    null
  ).find((r) => r.type === "global");
  assert.equal(a.value, b.value);
});

test("IP, account and global rules are combined when an IP is resolvable", () => {
  const rules = buildRateLimitRules(
    {
      scope: "finance.withdraw",
      limit: 10,
      windowMs: 60_000,
      account: "EKON-1",
      accountLimit: 5,
      accountWindowMs: 600_000,
    },
    "203.0.113.9"
  );
  assert.deepEqual(
    rules.map((r) => r.type),
    ["ip", "account", "global"]
  );
  assert.equal(rules[1].limit, 5);
  assert.equal(rules[1].windowMs, 600_000);
});

test("custom global ceiling is respected", () => {
  const rules = buildRateLimitRules(
    { scope: "public.search", limit: 40, windowMs: 60_000, globalLimit: 200 },
    null
  );
  assert.equal(rules.find((r) => r.type === "global").limit, 200);
});
