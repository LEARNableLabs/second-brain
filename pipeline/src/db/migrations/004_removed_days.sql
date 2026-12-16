CREATE TABLE IF NOT EXISTS removed_days (
  date TEXT PRIMARY KEY NOT NULL,
  cleanup_pending INTEGER NOT NULL DEFAULT 1 CHECK(cleanup_pending IN (0, 1))
);

PRAGMA user_version = 4;
