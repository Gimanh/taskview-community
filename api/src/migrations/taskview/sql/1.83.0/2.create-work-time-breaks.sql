CREATE TABLE IF NOT EXISTS tv_work_time.breaks (
    id         INTEGER PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
    session_id INTEGER NOT NULL REFERENCES tv_work_time.sessions(id) ON DELETE CASCADE,
    started_at TIMESTAMP NOT NULL,
    ended_at   TIMESTAMP,
    CONSTRAINT breaks_range_check CHECK (ended_at IS NULL OR ended_at > started_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS breaks_one_open_idx
    ON tv_work_time.breaks(session_id)
    WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS breaks_session_idx ON tv_work_time.breaks(session_id, started_at);
