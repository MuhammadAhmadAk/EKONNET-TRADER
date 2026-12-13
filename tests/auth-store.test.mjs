import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  getUserForAuthentication,
  AuthStoreUnavailableError,
} from "../src/lib/dbService.ts";

function fakeDb(docOrDocs, { throwOnFind = false } = {}) {
  const queries = [];
  return {
    queries,
    collection(name) {
      assert.equal(name, "users");
      return {
        async findOne(filter) {
          queries.push(filter);
          if (throwOnFind) throw new Error("connection refused: mongodb://user:pass@host");
          return docOrDocs;
        },
      };
    },
  };
}

test("missing database fails closed instead of using demo users", async () => {
  await assert.rejects(
    () => getUserForAuthentication("ADM-1", null),
    (err) => err instanceof AuthStoreUnavailableError
  );
});

test("database errors fail closed without exposing the connection error", async () => {
  await assert.rejects(
    () => getUserForAuthentication("ADM-1", fakeDb(null, { throwOnFind: true })),
    (err) => err instanceof AuthStoreUnavailableError && !err.message.includes("mongodb://")
  );
});

test("unknown identifier returns null rather than a seeded account", async () => {
  const db = fakeDb(null);
  assert.equal(await getUserForAuthentication("ADM-404", db), null);
  assert.equal(db.queries.length, 1);
});

test("identifier lookup is anchored and case-insensitive", async () => {
  const db = fakeDb({
    id: "ADM-1",
    username: "root",
    password: "$2a$hash",
    role: "master_admin",
    emails: ["root@example.com"],
    twoFactorEnabled: true,
  });
  const user = await getUserForAuthentication("adm-1", db);
  assert.ok(user);
  assert.equal(user.id, "ADM-1");
  assert.equal(user.role, "master_admin");
  assert.equal(user.twoFactorEnabled, true);

  const filter = db.queries[0];
  assert.ok(Array.isArray(filter.$or));
  for (const clause of filter.$or) {
    const pattern = Object.values(clause)[0];
    assert.ok(pattern instanceof RegExp);
    assert.equal(pattern.source, "^adm-1$");
    assert.ok(pattern.flags.includes("i"));
  }
});

test("authentication lookup source never references the in-memory demo store", () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), "src/lib/dbService.ts"),
    "utf8"
  );
  const start = source.indexOf("export async function getUserForAuthentication");
  assert.ok(start > -1);
  const end = source.indexOf("export async function updateUser", start);
  const fn = source.slice(start, end === -1 ? undefined : end);
  assert.ok(!fn.includes("memoryUsers"));
  assert.ok(fn.includes("AuthStoreUnavailableError"));
});
