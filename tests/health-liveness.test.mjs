import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const liveness = readFileSync(
  new URL("../src/app/api/health/live/route.ts", import.meta.url),
  "utf8"
);

test("liveness endpoint performs no dependency checks", () => {
  assert.doesNotMatch(liveness, /getDatabase/);
  assert.doesNotMatch(liveness, /fetch\(/);
  assert.match(liveness, /check:\s*"liveness"/);
});

test("readiness endpoint is explicitly labelled and uncached", () => {
  const readiness = readFileSync(
    new URL("../src/app/api/health/route.ts", import.meta.url),
    "utf8"
  );
  assert.match(readiness, /check:\s*"readiness"/);
  assert.match(readiness, /no-store/);
  assert.match(readiness, /checkMongo/);
  assert.match(readiness, /checkPython/);
});
