ALTER TABLE tasks.notifications
    ADD COLUMN IF NOT EXISTS comment_id INTEGER REFERENCES tv_comments.comments(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS notifications_comment_idx ON tasks.notifications(comment_id) WHERE comment_id IS NOT NULL;
