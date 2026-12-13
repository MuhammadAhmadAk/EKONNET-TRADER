import test from "node:test";
import assert from "node:assert/strict";
import {
  signAuthToken,
  verifyAuthToken,
  JwtConfigError,
} from "../src/lib/jwt.ts";

const VALID_SECRET = "test-session-secret-0123456789abcdef-0123456789";

async function withJwtSecret(secret, fn) {
  const previous = process.env.JWT_SECRET;
  if (secret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = secret;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  }
}

const PAYLOAD = {
  userId: "EKON-1",
  username: "trader",
  role: "user",
  email: "trader@example.com",
};

test("missing session secret fails closed", async () => {
  await withJwtSecret(undefined, async () => {
    await assert.rejects(() => signAuthToken(PAYLOAD), (err) => err instanceof JwtConfigError);
    assert.equal(await verifyAuthToken("a.b.c"), null);
  });
});

test("short session secret is rejected instead of padded", async () => {
  await withJwtSecret("too-short", async () => {
    await assert.rejects(() => signAuthToken(PAYLOAD), (err) => err instanceof JwtConfigError);
  });
});

test("valid secret produces a verifiable session token", async () => {
  await withJwtSecret(VALID_SECRET, async () => {
    const token = await signAuthToken(PAYLOAD);
    const claims = await verifyAuthToken(token);
    assert.ok(claims);
    assert.equal(claims.userId, "EKON-1");
    assert.equal(claims.role, "user");
    assert.ok(claims.exp > claims.iat);
  });
});

test("token signed with a different secret is rejected", async () => {
  let token;
  await withJwtSecret(VALID_SECRET, async () => {
    token = await signAuthToken(PAYLOAD);
  });
  await withJwtSecret("another-private-secret-0123456789abcdef-0123456789", async () => {
    assert.equal(await verifyAuthToken(token), null);
  });
});

test("expired session token is rejected", async () => {
  await withJwtSecret(VALID_SECRET, async () => {
    const token = await signAuthToken(PAYLOAD, -10);
    assert.equal(await verifyAuthToken(token), null);
  });
});

test("tampered signature is rejected", async () => {
  await withJwtSecret(VALID_SECRET, async () => {
    const token = await signAuthToken(PAYLOAD);
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}aa`;
    assert.equal(await verifyAuthToken(tampered), null);
  });
});

test("SSO-shaped claims are rejected even with a valid session signature", async () => {
  await withJwtSecret(VALID_SECRET, async () => {
    const token = await signAuthToken({
      ...PAYLOAD,
      iss: "ekonnet-sso",
      aud: "partner",
      purpose: "sso_access",
    });
    assert.equal(await verifyAuthToken(token), null);
  });
});

test("enrollment-only tokens are rejected as sessions and accepted only for enrollment", async () => {
  await withJwtSecret(VALID_SECRET, async () => {
    const token = await signAuthToken(
      { ...PAYLOAD, role: "staff", enrollmentOnly: true },
      10 * 60
    );
    assert.equal(await verifyAuthToken(token), null);

    const enrollment = await verifyAuthToken(token, { allowEnrollment: true });
    assert.ok(enrollment);
    assert.equal(enrollment.userId, "EKON-1");
    assert.equal(enrollment.enrollmentOnly, true);
    assert.ok(enrollment.exp - enrollment.iat <= 10 * 60);
  });
});

test("algorithm pinning rejects alg=none and header-swapped tokens", async () => {
  await withJwtSecret(VALID_SECRET, async () => {
    const valid = await signAuthToken(PAYLOAD);
    const [, payloadB64, signatureB64] = valid.split(".");

    const none = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${payloadB64}.`;
    assert.equal(await verifyAuthToken(none), null);

    const swapped = `${Buffer.from(JSON.stringify({ alg: "HS512", typ: "JWT" })).toString("base64url")}.${payloadB64}.${signatureB64}`;
    assert.equal(await verifyAuthToken(swapped), null);
  });
});

test("malformed tokens are rejected without throwing", async () => {
  await withJwtSecret(VALID_SECRET, async () => {
    for (const token of ["", "not-a-jwt", "a.b", "a.b.c.d"]) {
      assert.equal(await verifyAuthToken(token), null);
    }
  });
});
