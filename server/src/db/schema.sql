-- Phase 1 schema: users, files, parts, transfer_history, session
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS files (
  id SERIAL PRIMARY KEY,
  owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  size BIGINT NOT NULL,
  mime_type TEXT,
  storage_key TEXT UNIQUE NOT NULL,
  upload_id TEXT,
  part_size INTEGER,
  status TEXT NOT NULL DEFAULT 'uploading',
  share_code TEXT UNIQUE,
  expires_at TIMESTAMPTZ,
  storage_deleted_at TIMESTAMPTZ,
  idempotency_key TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (owner_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS parts (
  file_id INTEGER REFERENCES files(id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL,
  size INTEGER NOT NULL,
  md5 TEXT NOT NULL,
  etag TEXT,
  PRIMARY KEY (file_id, part_number)
);

CREATE TABLE IF NOT EXISTS transfer_history (
  id SERIAL PRIMARY KEY,
  file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS session (
  sid VARCHAR PRIMARY KEY,
  sess JSONB NOT NULL,
  expire TIMESTAMPTZ NOT NULL
);

ALTER TABLE files ADD COLUMN IF NOT EXISTS storage_deleted_at TIMESTAMPTZ;
