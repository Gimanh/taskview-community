ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS decided_at TIMESTAMP;
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS decided_by INTEGER REFERENCES tv_auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS comments_task_decided_idx ON tv_comments.comments(task_id, decided_at) WHERE decided_at IS NOT NULL;
