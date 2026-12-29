CREATE TABLE IF NOT EXISTS tv_comments.comment_external_actions (
    id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES tv_auth.users(id) ON DELETE CASCADE,
    kind       VARCHAR(10) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    CONSTRAINT comment_external_actions_kind_check CHECK (kind IN ('send', 'sync'))
);

CREATE INDEX IF NOT EXISTS comment_external_actions_user_kind_created_idx
    ON tv_comments.comment_external_actions(user_id, kind, created_at);
