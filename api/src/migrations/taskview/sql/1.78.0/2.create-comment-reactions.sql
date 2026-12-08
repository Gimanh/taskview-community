CREATE TABLE IF NOT EXISTS tv_comments.comment_reactions (
    comment_id INTEGER NOT NULL REFERENCES tv_comments.comments(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES tv_auth.users(id) ON DELETE CASCADE,
    emoji      VARCHAR(32) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    PRIMARY KEY (comment_id, user_id, emoji)
);

CREATE INDEX IF NOT EXISTS comment_reactions_user_idx ON tv_comments.comment_reactions(user_id);
