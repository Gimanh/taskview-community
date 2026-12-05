ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMP;
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS pinned_by INTEGER REFERENCES tv_auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS comments_task_pinned_idx ON tv_comments.comments(task_id, pinned_at) WHERE pinned_at IS NOT NULL;
