-- Counters for the request form's abuse limits (/api/lead). Additive only: nothing here drops or rewrites a table.
-- One row per visitor-hour ("v:<hour>:<hashed address>") and one per day ("d:<day>"); expired rows are deleted by the function.
CREATE TABLE IF NOT EXISTS schema_version (
  migration TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS limit_counts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS limit_counts_expires ON limit_counts (expires_at);
INSERT OR IGNORE INTO schema_version (migration) VALUES ('0001_limits');
