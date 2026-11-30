CREATE TABLE IF NOT EXISTS tv_comments.comment_files (
    comment_id INTEGER NOT NULL REFERENCES tv_comments.comments(id) ON DELETE CASCADE,
    file_id    UUID NOT NULL REFERENCES tv_files.files(id) ON DELETE CASCADE,
    PRIMARY KEY (comment_id, file_id)
);

CREATE INDEX IF NOT EXISTS comment_files_file_idx ON tv_comments.comment_files(file_id);
