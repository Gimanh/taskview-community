CREATE SCHEMA IF NOT EXISTS tv_work_time;

CREATE TABLE IF NOT EXISTS tv_work_time.settings (
    organization_id INTEGER PRIMARY KEY REFERENCES tv_auth.organizations(id) ON DELETE CASCADE,
    enabled         BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by      INTEGER REFERENCES tv_auth.users(id) ON DELETE SET NULL,
    updated_at      TIMESTAMP NOT NULL DEFAULT NOW()
);
