import test from "node:test";
import assert from "node:assert/strict";
import { evaluateHealth } from "../src/lib/healthCheck.ts";

test("Both healthy -> HTTP 200, success true, status healthy", async () => {
  const res = await evaluateHealth({
    checkMongo: async () => "connected",
    checkPython: async () => "online",
  });
  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.status, "healthy");
  assert.deepEqual(res.body.dependencies, { mongodb: "connected", pythonEngine: "online" });
});

test("MongoDB disconnected -> HTTP 503, success false, status unhealthy", async () => {
  const res = await evaluateHealth({
    checkMongo: async () => "disconnected",
    checkPython: async () => "online",
  });
  assert.equal(res.httpStatus, 503);
  assert.equal(res.body.success, false);
  assert.equal(res.body.status, "unhealthy");
  assert.equal(res.body.dependencies.mongodb, "disconnected");
  assert.equal(res.body.dependencies.pythonEngine, "online");
});

test("MongoDB throws exception -> HTTP 503, success false, error captured safely", async () => {
  const res = await evaluateHealth({
    checkMongo: async () => {
      throw new Error("mongodb://secret_user:secret_pass@10.0.0.1:27017");
    },
    checkPython: async () => "online",
  });
  assert.equal(res.httpStatus, 503);
  assert.equal(res.body.success, false);
  assert.equal(res.body.dependencies.mongodb, "error");
  assert.equal(res.body.dependencies.pythonEngine, "online");
  assert.ok(!JSON.stringify(res).includes("secret_pass"), "Must not leak connection string");
});

test("Python unavailable -> HTTP 503, success false", async () => {
  const res = await evaluateHealth({
    checkMongo: async () => "connected",
    checkPython: async () => "offline",
  });
  assert.equal(res.httpStatus, 503);
  assert.equal(res.body.success, false);
  assert.equal(res.body.dependencies.mongodb, "connected");
  assert.equal(res.body.dependencies.pythonEngine, "offline");
});

test("Python timeout/rejection -> HTTP 503, success false", async () => {
  const res = await evaluateHealth({
    checkMongo: async () => "connected",
    checkPython: async () => {
      throw new Error("TimeoutError: signal timed out");
    },
  });
  assert.equal(res.httpStatus, 503);
  assert.equal(res.body.success, false);
  assert.equal(res.body.dependencies.pythonEngine, "unreachable");
});

test("Both unavailable -> HTTP 503, both failures reported", async () => {
  const res = await evaluateHealth({
    checkMongo: async () => "disconnected",
    checkPython: async () => "offline",
  });
  assert.equal(res.httpStatus, 503);
  assert.equal(res.body.success, false);
  assert.deepEqual(res.body.dependencies, { mongodb: "disconnected", pythonEngine: "offline" });
});

test("Both throw exceptions -> HTTP 503, neither hides the other", async () => {
  const res = await evaluateHealth({
    checkMongo: async () => { throw new Error("db fail"); },
    checkPython: async () => { throw new Error("py fail"); },
  });
  assert.equal(res.httpStatus, 503);
  assert.equal(res.body.success, false);
  assert.deepEqual(res.body.dependencies, { mongodb: "error", pythonEngine: "unreachable" });
});

test("Unexpected dependency response -> never falsely healthy", async () => {
  const res = await evaluateHealth({
    // @ts-expect-error testing invalid runtime value
    checkMongo: async () => "unknown_state",
    checkPython: async () => "online",
  });
  assert.equal(res.httpStatus, 503);
  assert.equal(res.body.success, false);
  assert.equal(res.body.dependencies.mongodb, "error");
});
