ALTER TABLE tasks.integrations ADD COLUMN IF NOT EXISTS installation_id VARCHAR(255);

CREATE INDEX IF NOT EXISTS integrations_installation_id_idx ON tasks.integrations (installation_id) WHERE installation_id IS NOT NULL;
