-- subscribed: NULL = the user never chose, TRUE = follows the task, FALSE = unfollowed on purpose
CREATE TABLE IF NOT EXISTS tv_comments.comment_task_states (
    task_id              INTEGER NOT NULL REFERENCES tasks.tasks(id) ON DELETE CASCADE,
    user_id              INTEGER NOT NULL REFERENCES tv_auth.users(id) ON DELETE CASCADE,
    subscribed           BOOLEAN,
    last_read_comment_id INTEGER,
    updated_at           TIMESTAMP NOT NULL DEFAULT NOW(),
    PRIMARY KEY (task_id, user_id)
);

CREATE INDEX IF NOT EXISTS comment_task_states_user_idx ON tv_comments.comment_task_states(user_id);
