CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('category', 'template')),
  target TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL CHECK (
    status IN (
      'pending',
      'accepted',
      'rejected',
      'notification_failed',
      'running',
      'completed',
      'failed'
    )
  ),
  requester_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  telegram_message_id INTEGER,
  continuation TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  job_queued INTEGER NOT NULL DEFAULT 0 CHECK (job_queued IN (0, 1)),
  retry_after TEXT,
  lease_until TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS requests_unique_pending_target
  ON requests (type, target COLLATE NOCASE)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS requests_by_status_created
  ON requests (status, created_at);

CREATE TABLE IF NOT EXISTS request_rate_limits (
  requester_hash TEXT PRIMARY KEY NOT NULL,
  window_started_at INTEGER NOT NULL,
  request_count INTEGER NOT NULL
) WITHOUT ROWID;
