-- One row per phone that turned notifications on.
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

-- Upcoming notifications; each is deleted once sent.
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX jobs_at ON jobs(at);
CREATE INDEX jobs_device ON jobs(device_id);
