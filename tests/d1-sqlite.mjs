// A stand-in for a D1 binding on a real SQLite engine (node:sqlite), loaded with the REAL migration files, so the
// counter's actual SQL runs. Each statement is atomic, as in D1; the await before it lets parallel callers interleave.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");
export const migrationFiles = () => readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();

export function applyMigrations(sqlite) {
  for (const f of migrationFiles()) sqlite.exec(readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"));
}

// fail: "all" makes every call throw; "shape" answers with something that is not a D1 result.
export function fakeD1({ fail = null, delayMs = 0 } = {}) {
  // delayMs: wait on a timer before each statement, so parallel callers (whose key hashing finishes at different times) all reach the database together.
  const pause = () => (delayMs ? new Promise((r) => setTimeout(r, delayMs)) : Promise.resolve());
  const sqlite = new DatabaseSync(":memory:");
  applyMigrations(sqlite);
  const stmt = (sql, args = []) => ({
    sql, args,
    bind: (...a) => stmt(sql, a),
    async all() {
      await pause();
      if (fail === "all") throw new Error("d1 down");
      if (fail === "shape") return { nonsense: true };
      return { results: sqlite.prepare(sql).all(...args), success: true };
    },
    async first() { const r = await this.all(); return r.results[0] ?? null; },
    async run() { return this.all(); },
  });
  return {
    sqlite,
    prepare: (sql) => stmt(sql),
    async batch(list) {
      await pause();
      if (fail === "all") throw new Error("d1 down");
      if (fail === "shape") return "nonsense";
      const out = [];
      sqlite.exec("BEGIN");
      try { for (const s of list) out.push({ results: sqlite.prepare(s.sql).all(...s.args), success: true }); sqlite.exec("COMMIT"); }
      catch (e) { sqlite.exec("ROLLBACK"); throw e; }
      return out;
    },
  };
}
