import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSsoAllowedClients,
  resolveSsoClientRedirectUri,
  SsoClientConfigError,
  SsoClientRejectedError,
} from "../src/lib/ssoClients.ts";

const CONFIG =
  "partner=https://partner.example.com/auth/callback,mobile=ekonnet://auth/callback";

test("missing client configuration fails closed", () => {
  assert.throws(() => parseSsoAllowedClients(""), SsoClientConfigError);
  assert.throws(() => parseSsoAllowedClients("   "), SsoClientConfigError);
});

test("malformed entries are rejected", () => {
  for (const raw of [
    "missing-equals",
    "=https://example.com/cb",
    "bad id=https://example.com/cb",
    "client=https://example.com/cb#fragment",
    "client=javascript:alert(1)",
    "client=https://user:pass@example.com/cb",
    "client=https://example.com/*",
  ]) {
    assert.throws(() => parseSsoAllowedClients(raw), SsoClientConfigError, raw);
  }
});

test("https and registered custom schemes are accepted", () => {
  const clients = parseSsoAllowedClients(CONFIG);
  assert.deepEqual(clients.get("partner"), ["https://partner.example.com/auth/callback"]);
  assert.deepEqual(clients.get("mobile"), ["ekonnet://auth/callback"]);
});

test("multiple redirect URIs per client are supported", () => {
  const clients = parseSsoAllowedClients(
    "app=https://app.example.com/cb,app=https://app.example.com/alt-cb"
  );
  assert.deepEqual(clients.get("app"), [
    "https://app.example.com/cb",
    "https://app.example.com/alt-cb",
  ]);
});

test("exact registered redirect is accepted", () => {
  assert.equal(
    resolveSsoClientRedirectUri(
      "partner",
      "https://partner.example.com/auth/callback",
      CONFIG
    ),
    "https://partner.example.com/auth/callback"
  );
});

test("unregistered client, path, origin, or scheme is rejected", () => {
  for (const [clientId, uri] of [
    ["unknown", "https://partner.example.com/auth/callback"],
    ["partner", "https://partner.example.com/evil"],
    ["partner", "https://evil.example.com/auth/callback"],
    ["partner", "http://partner.example.com/auth/callback"],
    ["partner", "https://partner.example.com/auth/callback?extra=1"],
    ["mobile", "https://partner.example.com/auth/callback"],
  ]) {
    assert.throws(
      () => resolveSsoClientRedirectUri(clientId, uri, CONFIG),
      SsoClientRejectedError,
      `${clientId} ${uri}`
    );
  }
});
