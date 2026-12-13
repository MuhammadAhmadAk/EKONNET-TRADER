import test from "node:test";
import assert from "node:assert/strict";
import nextConfig from "../next.config.mjs";

async function collectHeaders() {
  const rules = await nextConfig.headers();
  const global = rules.find((rule) => rule.source === "/(.*)");
  assert.ok(global, "a global header rule must exist");
  return {
    rules,
    headers: Object.fromEntries(global.headers.map((h) => [h.key, h.value])),
  };
}

test("security headers are applied globally", async () => {
  const { headers } = await collectHeaders();

  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["X-Frame-Options"], "DENY");
  assert.equal(headers["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.ok(headers["Permissions-Policy"].includes("camera=(self)"));
  assert.ok(headers["Permissions-Policy"].includes("microphone=()"));
  assert.ok(headers["Permissions-Policy"].includes("geolocation=()"));
  assert.equal(headers["Cross-Origin-Opener-Policy"], "same-origin");
  assert.equal(headers["Cross-Origin-Resource-Policy"], "same-origin");
});

test("HSTS is long-lived and includes subdomains", async () => {
  const { headers } = await collectHeaders();
  const hsts = headers["Strict-Transport-Security"];
  assert.match(hsts, /max-age=\d{7,}/);
  assert.ok(hsts.includes("includeSubDomains"));
});

test("CSP is present and constrains frames, objects, base and form targets", async () => {
  const { headers } = await collectHeaders();
  const csp =
    headers["Content-Security-Policy-Report-Only"] ?? headers["Content-Security-Policy"];
  assert.ok(csp, "CSP must be defined (report-only is acceptable)");
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(csp.includes("base-uri 'self'"));
  assert.ok(csp.includes("form-action 'self'"));
  assert.ok(!csp.includes("*"), "CSP must not use wildcard sources");
});

test("cache headers for static assets remain intact", async () => {
  const { rules } = await collectHeaders();
  for (const source of ["/images/:path*", "/_next/static/:path*"]) {
    const rule = rules.find((r) => r.source === source);
    assert.ok(rule, `${source} cache rule must exist`);
    assert.deepEqual(rule.headers, [
      { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
    ]);
  }
});

test("Next.js build config keeps powered-by disabled", () => {
  assert.equal(nextConfig.poweredByHeader, false);
});
