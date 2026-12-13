import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { getMongoClient, getDatabase } from "../src/lib/mongodb.ts";

test("DB-03/04: getMongoClient reuses singleton global._mongoClientPromise", async () => {
  const fakeClient = { db: (name) => ({ databaseName: name }) };
  global._mongoClientPromise = Promise.resolve(fakeClient);
  try {
    const [c1, c2] = await Promise.all([getMongoClient(), getMongoClient()]);
    assert.strictEqual(c1, fakeClient);
    assert.strictEqual(c2, fakeClient);
  } finally {
    global._mongoClientPromise = undefined;
  }
});

test("DB-05/07/09: getDatabase returns null safely when MongoDB is unavailable", async () => {
  global._mongoClientPromise = Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:27017"));
  try {
    const db = await getDatabase("ekonnet_test_db");
    assert.equal(db, null);
  } finally {
    global._mongoClientPromise = undefined;
  }
});

test("DB-02: getDatabase returns named Db handle when client is connected", async () => {
  const fakeDb = { databaseName: "ekonnet_test_db" };
  global._mongoClientPromise = Promise.resolve({
    db: (name) => (name === "ekonnet_test_db" ? fakeDb : null),
  });
  try {
    const db = await getDatabase("ekonnet_test_db");
    assert.strictEqual(db, fakeDb);
  } finally {
    global._mongoClientPromise = undefined;
  }
});

test("DB-01/06/08: mongodb.ts configures pool, timeouts, and resets rejected singleton", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "src/lib/mongodb.ts"), "utf8");
  assert.ok(src.includes("maxPoolSize: 50"), "maxPoolSize: 50 must be configured");
  assert.ok(src.includes("minPoolSize: 5"), "minPoolSize: 5 must be configured");
  assert.ok(src.includes("serverSelectionTimeoutMS: 2000"), "serverSelectionTimeoutMS: 2000 must be configured");
  assert.ok(src.includes("connectTimeoutMS: 2000"), "connectTimeoutMS: 2000 must be configured");
  assert.ok(src.includes("global._mongoClientPromise = undefined"), "rejected promise must be cleared for retry");
});
