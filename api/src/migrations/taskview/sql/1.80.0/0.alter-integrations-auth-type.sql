ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS auth_type VARCHAR(20) NOT NULL DEFAULT 'oauth';

ALTER TABLE tasks.integrations DROP CONSTRAINT IF EXISTS integrations_auth_type_check;
ALTER TABLE tasks.integrations ADD CONSTRAINT integrations_auth_type_check CHECK (auth_type IN ('oauth', 'github_app'));
