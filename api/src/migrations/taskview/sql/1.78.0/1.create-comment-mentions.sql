CREATE TABLE IF NOT EXISTS tv_comments.comment_mentions (
    comment_id INTEGER NOT NULL REFERENCES tv_comments.comments(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES tv_auth.users(id) ON DELETE CASCADE,
    PRIMARY KEY (comment_id, user_id)
);

CREATE INDEX IF NOT EXISTS comment_mentions_user_idx ON tv_comments.comment_mentions(user_id, comment_id);
