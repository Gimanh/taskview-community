ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS origin VARCHAR(10);
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS provider VARCHAR(20);
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS provider_comment_id VARCHAR(64);
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS provider_updated_at TIMESTAMP;
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS provider_truncated BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE tv_comments.comments DROP CONSTRAINT IF EXISTS comments_origin_check;
ALTER TABLE tv_comments.comments ADD CONSTRAINT comments_origin_check CHECK (COALESCE(
    (origin IS NULL AND provider IS NULL AND provider_comment_id IS NULL)
    OR (origin = 'provider' AND provider IS NOT NULL AND provider_comment_id IS NOT NULL AND author_id IS NULL)
    OR (origin = 'taskview' AND provider IS NOT NULL),
    FALSE
));

ALTER TABLE tv_comments.comments DROP CONSTRAINT IF EXISTS comments_provider_check;
ALTER TABLE tv_comments.comments ADD CONSTRAINT comments_provider_check CHECK (
    provider IS NULL OR provider IN ('github', 'gitlab', 'gitea')
);

CREATE UNIQUE INDEX IF NOT EXISTS comments_task_provider_comment_unique
    ON tv_comments.comments(task_id, provider, provider_comment_id)
    WHERE provider_comment_id IS NOT NULL;
