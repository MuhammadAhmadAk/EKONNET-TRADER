import test from "node:test";
import assert from "node:assert/strict";
import { comparePassword, hashPassword } from "../src/lib/password.ts";

test("correct bcrypt password is accepted", async () => {
  const hash = await hashPassword("S3cure-Admin-Passphrase");
  assert.equal(await comparePassword("S3cure-Admin-Passphrase", hash), true);
});

test("wrong bcrypt password is rejected", async () => {
  const hash = await hashPassword("S3cure-Admin-Passphrase");
  assert.equal(await comparePassword("wrong-password", hash), false);
});

test("universal demo passwords cannot bypass a bcrypt account", async () => {
  const hash = await hashPassword("S3cure-Admin-Passphrase");
  assert.equal(await comparePassword("Ekonnet2026!", hash), false);
  assert.equal(await comparePassword("correct123", hash), false);
});

test("missing stored credential fails closed even for demo passwords", async () => {
  assert.equal(await comparePassword("Ekonnet2026!", undefined), false);
  assert.equal(await comparePassword("correct123", ""), false);
  assert.equal(await comparePassword("", ""), false);
});

test("legacy plaintext rows require an exact match", async () => {
  assert.equal(await comparePassword("legacy-password", "legacy-password"), true);
  assert.equal(await comparePassword("legacy-password", "other-password"), false);
  assert.equal(await comparePassword("Ekonnet2026!", "legacy-password"), false);
});

test("malformed bcrypt hashes are rejected without throwing", async () => {
  assert.equal(await comparePassword("anything", "$2b$not-a-real-hash"), false);
});
