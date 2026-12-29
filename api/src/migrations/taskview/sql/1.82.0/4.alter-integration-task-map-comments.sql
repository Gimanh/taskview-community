ALTER TABLE tasks.integration_task_map ADD COLUMN IF NOT EXISTS comments_synced_at TIMESTAMP;
ALTER TABLE tasks.integration_task_map ADD COLUMN IF NOT EXISTS comments_manual_synced_at TIMESTAMP;
ALTER TABLE tasks.integration_task_map ADD COLUMN IF NOT EXISTS comments_sync_lease_until TIMESTAMP;
