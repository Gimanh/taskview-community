ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS comment_events VARCHAR(20);
ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS comments_outbound_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS comments_outbound_default_on BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS repo_visibility VARCHAR(10);
ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS sync_locked_until TIMESTAMP;
ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS comments_sync_state VARCHAR(10);
ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS comments_sync_started_at TIMESTAMP;
ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS comments_sync_heartbeat_at TIMESTAMP;
ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS comments_sync_finished_at TIMESTAMP;
ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS comments_sync_cursor INTEGER;
ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS comments_sync_result JSONB;

ALTER TABLE tasks.integrations DROP CONSTRAINT IF EXISTS integrations_comment_events_check;
ALTER TABLE tasks.integrations ADD CONSTRAINT integrations_comment_events_check CHECK (
    comment_events IS NULL OR comment_events IN ('subscribed', 'missing', 'failed')
);

ALTER TABLE tasks.integrations DROP CONSTRAINT IF EXISTS integrations_repo_visibility_check;
ALTER TABLE tasks.integrations ADD CONSTRAINT integrations_repo_visibility_check CHECK (
    repo_visibility IS NULL OR repo_visibility IN ('public', 'internal', 'private')
);

ALTER TABLE tasks.integrations DROP CONSTRAINT IF EXISTS integrations_comments_sync_state_check;
ALTER TABLE tasks.integrations ADD CONSTRAINT integrations_comments_sync_state_check CHECK (
    comments_sync_state IS NULL OR comments_sync_state IN ('running', 'done', 'partial', 'failed')
);
