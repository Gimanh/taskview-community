CREATE SCHEMA IF NOT EXISTS tv_comments;

CREATE TABLE IF NOT EXISTS tv_comments.comments (
    id         INTEGER PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
    task_id    INTEGER NOT NULL REFERENCES tasks.tasks(id) ON DELETE CASCADE,
    author_id  INTEGER REFERENCES tv_auth.users(id) ON DELETE SET NULL,
    parent_id  INTEGER REFERENCES tv_comments.comments(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    edited_at  TIMESTAMP,
    deleted_at TIMESTAMP
);

CREATE INDEX IF NOT EXISTS comments_task_id_idx ON tv_comments.comments(task_id, id);
CREATE INDEX IF NOT EXISTS comments_parent_idx ON tv_comments.comments(parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS comments_author_created_idx ON tv_comments.comments(author_id, created_at) WHERE author_id IS NOT NULL;
