import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  verifyAdminSecondFactor,
  isPrivilegedAdminRole,
  adminRequiresTwoFactorEnrollment,
  PRIVILEGED_ADMIN_ROLES,
} from "../src/lib/adminTwoFactor.ts";
import { hashRecoveryCode } from "../src/lib/totp.ts";

const SECRET = "JBSWY3DPEHPK3PXP";
const RECOVERY = "ABCD-EFGH-IJKL";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(input) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of input.toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totpCode(secret, windowOffset = 0) {
  const counter = Math.floor(Date.now() / 1000 / 30) + windowOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const pos = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[pos] & 0x7f) << 24) |
    ((hmac[pos + 1] & 0xff) << 16) |
    ((hmac[pos + 2] & 0xff) << 8) |
    (hmac[pos + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, "0");
}

function makeDb({ enabled = true, secret = SECRET, recoveryHashes = [] } = {}) {
  const state = { enabled, secret, hashes: [...recoveryHashes] };
  const db = {
    state,
    collection(name) {
      assert.equal(name, "users");
      return {
        async findOne() {
          return {
            id: "ADM-1",
            twoFactorEnabled: state.enabled,
            twoFactorSecret: state.secret,
            twoFactorRecoveryHashes: [...state.hashes],
          };
        },
        async findOneAndUpdate(filter) {
          const hash = filter.twoFactorRecoveryHashes;
          const index = state.hashes.indexOf(hash);
          if (index === -1) return null;
          state.hashes.splice(index, 1);
          return { id: "ADM-1" };
        },
      };
    },
  };
  return db;
}

test("store unavailable fails closed (no bypass, no token path)", async () => {
  const result = await verifyAdminSecondFactor({ userId: "ADM-1", code: "123456", db: null });
  assert.deepEqual(result, { ok: false, outcome: "STORE_UNAVAILABLE" });
});

test("missing admin document fails closed", async () => {
  const result = await verifyAdminSecondFactor({ userId: "ADM-1", code: "123456", userDoc: null, db: makeDb() });
  assert.deepEqual(result, { ok: false, outcome: "STORE_UNAVAILABLE" });
});

test("account without 2FA enrolled is reported as NOT_ENABLED", async () => {
  const result = await verifyAdminSecondFactor({
    userId: "ADM-1",
    code: undefined,
    db: makeDb({ enabled: false }),
  });
  assert.deepEqual(result, { ok: true, outcome: "NOT_ENABLED" });
});

test("missing or blank code is rejected when 2FA is enabled", async () => {
  const db = makeDb();
  assert.deepEqual(await verifyAdminSecondFactor({ userId: "ADM-1", code: "", db }), {
    ok: false,
    outcome: "MISSING",
  });
  assert.deepEqual(await verifyAdminSecondFactor({ userId: "ADM-1", code: "   ", db }), {
    ok: false,
    outcome: "MISSING",
  });
});

test("invalid TOTP and unknown recovery code are rejected", async () => {
  const db = makeDb({ recoveryHashes: [hashRecoveryCode(RECOVERY)] });
  assert.deepEqual(await verifyAdminSecondFactor({ userId: "ADM-1", code: "000000", db }), {
    ok: false,
    outcome: "INVALID",
  });
  assert.deepEqual(await verifyAdminSecondFactor({ userId: "ADM-1", code: "ZZZZ-ZZZZ", db }), {
    ok: false,
    outcome: "INVALID",
  });
  assert.equal(db.state.hashes.length, 1, "failed attempts must not consume recovery codes");
});

test("expired TOTP outside the tolerance window is rejected", async () => {
  const db = makeDb();
  const result = await verifyAdminSecondFactor({
    userId: "ADM-1",
    code: totpCode(SECRET, -3),
    db,
  });
  assert.deepEqual(result, { ok: false, outcome: "INVALID" });
});

test("valid TOTP is accepted", async () => {
  const db = makeDb();
  const result = await verifyAdminSecondFactor({ userId: "ADM-1", code: totpCode(SECRET), db });
  assert.deepEqual(result, { ok: true, outcome: "VERIFIED_TOTP" });
  assert.equal(db.state.hashes.length, 0);
});

test("recovery code is consumed exactly once", async () => {
  const db = makeDb({ recoveryHashes: [hashRecoveryCode(RECOVERY)] });
  const first = await verifyAdminSecondFactor({ userId: "ADM-1", code: RECOVERY, db });
  assert.deepEqual(first, { ok: true, outcome: "VERIFIED_RECOVERY" });
  assert.equal(db.state.hashes.length, 0);

  const second = await verifyAdminSecondFactor({ userId: "ADM-1", code: RECOVERY, db });
  assert.deepEqual(second, { ok: false, outcome: "INVALID" });
});

test("concurrent redemption of one recovery code yields a single success", async () => {
  const db = makeDb({ recoveryHashes: [hashRecoveryCode(RECOVERY)] });
  const [a, b] = await Promise.all([
    verifyAdminSecondFactor({ userId: "ADM-1", code: RECOVERY, db }),
    verifyAdminSecondFactor({ userId: "ADM-1", code: RECOVERY, db }),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  assert.equal(db.state.hashes.length, 0);
});

test("administrative roles require 2FA enrollment with no environment opt-out", () => {
  assert.deepEqual([...PRIVILEGED_ADMIN_ROLES], ["master_admin", "management", "staff"]);
  assert.equal(isPrivilegedAdminRole("master_admin"), true);
  assert.equal(isPrivilegedAdminRole("management"), true);
  assert.equal(isPrivilegedAdminRole("staff"), true);
  assert.equal(isPrivilegedAdminRole("user"), false);

  assert.equal(adminRequiresTwoFactorEnrollment("master_admin", false), true);
  assert.equal(adminRequiresTwoFactorEnrollment("management", false), true);
  assert.equal(adminRequiresTwoFactorEnrollment("staff", false), true);
  assert.equal(adminRequiresTwoFactorEnrollment("user", false), false);
  assert.equal(adminRequiresTwoFactorEnrollment("master_admin", true), false);
});

test("admin login route issues only a restricted enrollment token before 2FA", () => {
  const routePath = path.resolve(
    process.cwd(),
    "src/app/api/auth/admin/login/route.ts"
  );
  const source = fs.readFileSync(routePath, "utf8");

  assert.ok(
    source.includes("adminRequiresTwoFactorEnrollment("),
    "route must gate every admin role on 2FA enrollment"
  );
  assert.ok(
    !source.includes("ENFORCE_ADMIN_2FA_ENROLLMENT"),
    "2FA enrollment must not be disableable by environment flag"
  );
  assert.ok(
    source.includes("enrollmentOnly: true"),
    "password-only admin login must issue an enrollment-only token"
  );
  assert.ok(
    source.includes("AUTH_ADMIN_ENROLLMENT_COOKIE_OPTIONS"),
    "enrollment-only token must use the dedicated enrollment cookie"
  );

  const enrollmentIndex = source.indexOf("enrollmentOnly: true");
  const adminCookieIndex = source.indexOf("AUTH_ADMIN_COOKIE_OPTIONS", enrollmentIndex);
  assert.ok(
    adminCookieIndex > enrollmentIndex,
    "the full admin session cookie must not be issued on the enrollment branch"
  );
});

test("admin login verifies 2FA before signing or setting the admin session", () => {
  const routePath = path.resolve(
    process.cwd(),
    "src/app/api/auth/admin/login/route.ts"
  );
  const source = fs.readFileSync(routePath, "utf8");

  const verifyIndex = source.indexOf("await verifyAdminSecondFactor(");
  const signIndex = source.indexOf("await signAuthToken(", verifyIndex);
  const cookieIndex = source.indexOf("AUTH_ADMIN_COOKIE_OPTIONS", verifyIndex);

  assert.ok(verifyIndex > -1, "route must call verifyAdminSecondFactor");
  assert.ok(signIndex > -1, "route must sign the admin token");
  assert.ok(verifyIndex < signIndex, "2FA verification must run before admin session signing");
  assert.ok(verifyIndex < cookieIndex, "2FA verification must run before admin cookie issuance");
  assert.ok(
    source.includes("requires2FA: true"),
    "failed second factor must return an explicit requires2FA challenge"
  );
  assert.ok(
    !source.includes("Optional 2FA"),
    "2FA must not remain optional in the admin login route"
  );
});
