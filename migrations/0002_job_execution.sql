ALTER TABLE requests
  ADD COLUMN job_queued INTEGER NOT NULL DEFAULT 0 CHECK (job_queued IN (0, 1));

ALTER TABLE requests ADD COLUMN retry_after TEXT;
ALTER TABLE requests ADD COLUMN lease_until TEXT;
