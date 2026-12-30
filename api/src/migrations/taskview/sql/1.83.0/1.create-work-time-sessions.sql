CREATE TABLE IF NOT EXISTS tv_work_time.sessions (
    id              INTEGER PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
    organization_id INTEGER NOT NULL REFERENCES tv_auth.organizations(id) ON DELETE CASCADE,
    user_id         INTEGER NOT NULL REFERENCES tv_auth.users(id) ON DELETE CASCADE,
    started_at      TIMESTAMP NOT NULL,
    ended_at        TIMESTAMP,
    source          VARCHAR(10) NOT NULL DEFAULT 'clock',
    note            VARCHAR(500),
    auto_stopped    BOOLEAN NOT NULL DEFAULT FALSE,
    edited_at       TIMESTAMP,
    created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    CONSTRAINT sessions_source_check CHECK (source IN ('clock', 'manual')),
    CONSTRAINT sessions_range_check CHECK (ended_at IS NULL OR ended_at > started_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS sessions_one_open_idx
    ON tv_work_time.sessions(organization_id, user_id)
    WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS sessions_user_started_idx
    ON tv_work_time.sessions(organization_id, user_id, started_at);

CREATE INDEX IF NOT EXISTS sessions_open_started_idx
    ON tv_work_time.sessions(started_at)
    WHERE ended_at IS NULL;
