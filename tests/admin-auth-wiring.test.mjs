import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (file) => fs.readFileSync(path.resolve(process.cwd(), file), "utf8");

test("admin session helper accepts only the dedicated admin cookie", () => {
  const source = read("src/lib/session.ts");
  const start = source.indexOf("export async function getAdminSessionPayload");
  const end = source.indexOf("export async function requireAdminSession", start);
  const fn = source.slice(start, end);
  assert.ok(fn.includes("AUTH_ADMIN_COOKIE_NAME"));
  assert.ok(!fn.includes("AUTH_COOKIE_NAME"), "customer cookie must not be an admin fallback");
});

test("middleware protects admin pages and APIs with the admin cookie only", () => {
  const source = read("src/middleware.ts");
  assert.ok(
    !source.includes("AUTH_ADMIN_COOKIE_NAME)?.value || request.cookies.get(AUTH_COOKIE_NAME)"),
    "no admin fallback to the customer cookie"
  );
  const adminApiStart = source.indexOf('startsWith("/api/admin/")');
  const adminApiEnd = source.indexOf("Protect Customer Dashboard", adminApiStart);
  const adminApi = source.slice(adminApiStart, adminApiEnd);
  assert.ok(adminApi.includes('request.cookies.get(AUTH_ADMIN_COOKIE_NAME)?.value'));
  assert.ok(!adminApi.includes("AUTH_COOKIE_NAME"));
});

test("admin /me endpoint does not fall back to the customer cookie", () => {
  const source = read("src/app/api/auth/admin/me/route.ts");
  assert.ok(source.includes("AUTH_ADMIN_COOKIE_NAME"));
  assert.ok(!source.includes("AUTH_COOKIE_NAME"));
});

test("admin login verifies the second factor before signing the admin session", () => {
  const source = read("src/app/api/auth/admin/login/route.ts");
  const gate = source.indexOf("verifyAdminSecondFactor(");
  const cookie = source.indexOf("AUTH_ADMIN_COOKIE_OPTIONS", gate + 1);
  assert.ok(gate > -1, "second-factor verification must be present");
  assert.ok(cookie > gate, "cookie/token issuance must come after 2FA");
});

test("login routes use the fail-closed authentication lookup", () => {
  for (const file of [
    "src/app/api/auth/admin/login/route.ts",
    "src/app/api/auth/login/route.ts",
  ]) {
    const source = read(file);
    assert.ok(source.includes("getUserForAuthentication("), `${file} must use DB-only auth lookup`);
    assert.ok(source.includes("AuthStoreUnavailableError"), `${file} must handle store outages`);
    assert.ok(!source.includes("getUserById("), `${file} must not use the demo-fallback lookup`);
  }
});

test("admin login UI can submit a 2FA code", () => {
  const source = read("src/app/admin/login/page.tsx");
  assert.ok(source.includes("twoFactorCode"));
  assert.ok(source.includes("requires2FA"));
  assert.ok(source.includes("/api/auth/admin/login"));
});

test("admin login UI can complete mandatory 2FA enrollment", () => {
  const source = read("src/app/admin/login/page.tsx");
  assert.ok(source.includes("requires2FAEnrollment"));
  assert.ok(source.includes('fetch("/api/auth/2fa"'));
  assert.ok(source.includes("recoveryCodes"));
});

test("enrollment tokens are confined to the 2FA enrollment endpoints", () => {
  const middleware = read("src/middleware.ts");
  assert.ok(
    !middleware.includes("AUTH_ADMIN_ENROLLMENT_COOKIE_NAME"),
    "middleware must not accept the enrollment token as a session"
  );

  const route = read("src/app/api/auth/2fa/route.ts");
  assert.ok(route.includes("AUTH_ADMIN_ENROLLMENT_COOKIE_NAME"));
  assert.ok(route.includes("allowEnrollment"));
  assert.ok(route.includes("enrollmentOnly === true"));
  assert.ok(route.includes("isPrivilegedAdminRole"));
});

test("2FA enrollment accepts the dedicated admin cookie for privileged enrollment", () => {
  const source = read("src/app/api/auth/2fa/route.ts");
  assert.ok(source.includes("AUTH_ADMIN_COOKIE_NAME"));
  assert.ok(source.includes("enforceRequestRateLimit("));
});
