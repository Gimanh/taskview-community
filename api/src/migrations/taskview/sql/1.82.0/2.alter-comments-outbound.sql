ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS outbound_status VARCHAR(16);
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS outbound_error VARCHAR(20);
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS outbound_integration_id INTEGER REFERENCES tasks.integrations(id) ON DELETE SET NULL;
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS outbound_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS outbound_posted_version INTEGER;
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS outbound_attempt_version INTEGER;
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS outbound_attempts SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS outbound_queued_at TIMESTAMP;
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS outbound_attempted_at TIMESTAMP;
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS outbound_locked_until TIMESTAMP;

ALTER TABLE tv_comments.comments DROP CONSTRAINT IF EXISTS comments_outbound_status_check;
ALTER TABLE tv_comments.comments ADD CONSTRAINT comments_outbound_status_check CHECK (
    (outbound_status IS NULL) = (origin IS DISTINCT FROM 'taskview')
    AND (outbound_status IS NULL OR outbound_status IN ('pending', 'posted', 'failed', 'deleted_remote'))
);

ALTER TABLE tv_comments.comments DROP CONSTRAINT IF EXISTS comments_outbound_error_check;
ALTER TABLE tv_comments.comments ADD CONSTRAINT comments_outbound_error_check CHECK (
    outbound_error IS NULL OR outbound_error IN (
        'no_access', 'rate_limited', 'not_found', 'too_long', 'sending_off', 'not_linked', 'provider_error', 'queue_error'
    )
);

CREATE INDEX IF NOT EXISTS comments_outbound_integration_idx
    ON tv_comments.comments(outbound_integration_id)
    WHERE outbound_integration_id IS NOT NULL;
