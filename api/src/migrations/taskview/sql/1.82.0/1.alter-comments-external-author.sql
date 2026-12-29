ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS external_login VARCHAR(255);
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS external_avatar_url VARCHAR(2048);
ALTER TABLE tv_comments.comments ADD COLUMN IF NOT EXISTS external_url VARCHAR(2048);
