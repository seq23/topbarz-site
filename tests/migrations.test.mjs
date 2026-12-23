// The repo-conventions pair for a migrations folder: the newest schema_version row equals the newest file, and re-applying is a no-op.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS_DIR, migrationFiles, applyMigrations } from "./d1-sqlite.mjs";

test("migrations: there is at least one, and each ends by recording itself in schema_version", () => {
  const files = migrationFiles();
  assert.ok(files.length >= 1);
  for (const f of files) {
    const stem = f.replace(/\.sql$/, "");
    assert.match(readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"), new RegExp(`INSERT OR IGNORE INTO schema_version \\(migration\\) VALUES \\('${stem}'\\);\\s*$`), f);
  }
});

test("migrations: the newest schema_version row equals the newest migration file", () => {
  const db = new DatabaseSync(":memory:");
  applyMigrations(db);
  const newest = migrationFiles().at(-1).replace(/\.sql$/, "");
  const rows = db.prepare("SELECT migration FROM schema_version ORDER BY migration").all().map((r) => r.migration);
  assert.equal(rows.at(-1), newest);
});

test("migrations: applying everything twice changes nothing and loses no rows", () => {
  const db = new DatabaseSync(":memory:");
  applyMigrations(db);
  db.prepare("INSERT INTO limit_counts (key, count, expires_at) VALUES ('keep', 3, 99999999999)").run();
  const before = db.prepare("SELECT migration FROM schema_version").all().length;
  applyMigrations(db);
  assert.equal(db.prepare("SELECT migration FROM schema_version").all().length, before);
  assert.equal(db.prepare("SELECT count FROM limit_counts WHERE key = 'keep'").get().count, 3);
});

test("migrations: additive only, no DROP or DELETE", () => {
  for (const f of migrationFiles()) assert.equal(/\bDROP\b|\bDELETE\b/i.test(readFileSync(path.join(MIGRATIONS_DIR, f), "utf8").replace(/--.*$/gm, "")), false, f);
});
