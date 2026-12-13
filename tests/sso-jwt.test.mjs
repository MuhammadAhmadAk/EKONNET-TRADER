import test from "node:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import {
  signSsoToken,
  verifySsoToken,
  SsoConfigError,
  SSO_ISSUER,
  SSO_PURPOSE,
} from "../src/lib/ssoJwt.ts";

const VALID_SECRET = "test-sso-secret-0123456789abcdef-0123456789";
const CLIENT = "ekonnet-partner-app";

async function withSsoEnv(secret, fn) {
  const previous = {
    SSO_JWT_SECRET: process.env.SSO_JWT_SECRET,
    JWT_SECRET: process.env.JWT_SECRET,
  };
  if (secret === undefined) delete process.env.SSO_JWT_SECRET;
  else process.env.SSO_JWT_SECRET = secret;
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("missing SSO secret fails closed with SsoConfigError", async () => {
  await withSsoEnv(undefined, async () => {
    process.env.JWT_SECRET = "legacy-fallback-secret-that-must-not-be-used";
    await assert.rejects(
      signSsoToken({ userId: "EKON-1", clientId: CLIENT }),
      (err) => err instanceof SsoConfigError
    );
    assert.equal(await verifySsoToken("any.token.value", CLIENT), null);
  });
});

test("short SSO secret is rejected, never padded or reused", async () => {
  await withSsoEnv("too-short", async () => {
    await assert.rejects(
      signSsoToken({ userId: "EKON-1", clientId: CLIENT }),
      (err) => err instanceof SsoConfigError
    );
  });
});

test("SSO secret equal to the session secret is rejected (token confusion)", async () => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = VALID_SECRET;
  try {
    await withSsoEnv(VALID_SECRET, async () => {
      await assert.rejects(
        signSsoToken({ userId: "EKON-1", clientId: CLIENT }),
        (err) => err instanceof SsoConfigError
      );
      assert.equal(await verifySsoToken("any.token.value", CLIENT), null);
    });
  } finally {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  }
});

test("sign and verify round trip carries issuer, audience, purpose, subject", async () => {
  await withSsoEnv(VALID_SECRET, async () => {
    const token = await signSsoToken({
      userId: "EKON-948210",
      email: "trader@example.com",
      role: "user",
      clientId: CLIENT,
    });
    const claims = await verifySsoToken(token, CLIENT);
    assert.ok(claims);
    assert.equal(claims.sub, "EKON-948210");
    assert.equal(claims.aud, CLIENT);
    assert.equal(claims.iss, SSO_ISSUER);
    assert.equal(claims.purpose, SSO_PURPOSE);
    assert.equal(claims.email, "trader@example.com");
    assert.ok(claims.exp > claims.iat);
    assert.ok(claims.jti);
  });
});

test("token for another audience is rejected", async () => {
  await withSsoEnv(VALID_SECRET, async () => {
    const token = await signSsoToken({ userId: "EKON-1", clientId: CLIENT });
    assert.equal(await verifySsoToken(token, "some-other-client"), null);
  });
});

test("token signed with a different secret is rejected", async () => {
  await withSsoEnv(VALID_SECRET, async () => {
    const token = await signSsoToken({ userId: "EKON-1", clientId: CLIENT });
    const forged = await new SignJWT({ purpose: SSO_PURPOSE })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(SSO_ISSUER)
      .setAudience(CLIENT)
      .setSubject("EKON-1")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("attacker-controlled-secret-0123456789"));
    assert.equal(await verifySsoToken(forged, CLIENT), null);
    assert.ok(await verifySsoToken(token, CLIENT));
  });
});

test("expired SSO token is rejected", async () => {
  await withSsoEnv(VALID_SECRET, async () => {
    const issuedAt = Math.floor(Date.now() / 1000) - 7200;
    const token = await signSsoToken(
      { userId: "EKON-1", clientId: CLIENT },
      { issuedAt, expiresInSeconds: 60 }
    );
    assert.equal(await verifySsoToken(token, CLIENT, { clockToleranceSeconds: 0 }), null);
  });
});

test("token without the SSO purpose is rejected (admin/customer confusion)", async () => {
  await withSsoEnv(VALID_SECRET, async () => {
    const token = await new SignJWT({ purpose: "admin_access" })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(SSO_ISSUER)
      .setAudience(CLIENT)
      .setSubject("EKON-1")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode(VALID_SECRET));
    assert.equal(await verifySsoToken(token, CLIENT), null);
  });
});

test("empty token or empty expected audience returns null", async () => {
  await withSsoEnv(VALID_SECRET, async () => {
    assert.equal(await verifySsoToken("", CLIENT), null);
    const token = await signSsoToken({ userId: "EKON-1", clientId: CLIENT });
    assert.equal(await verifySsoToken(token, ""), null);
  });
});
