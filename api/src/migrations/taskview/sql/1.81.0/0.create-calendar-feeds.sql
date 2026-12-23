CREATE TABLE IF NOT EXISTS tv_auth.calendar_feeds (
    user_id           INTEGER PRIMARY KEY REFERENCES tv_auth.users(id) ON DELETE CASCADE,
    token_hash        VARCHAR(64) UNIQUE,
    token_encrypted   VARCHAR(512),
    token_created_at  TIMESTAMP,
    last_accessed_at  TIMESTAMP,
    scope             VARCHAR(16) NOT NULL DEFAULT 'assigned',
    include_completed BOOLEAN NOT NULL DEFAULT FALSE,
    locale            VARCHAR(8) NOT NULL DEFAULT 'en',
    created_at        TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMP NOT NULL DEFAULT NOW(),
    CONSTRAINT calendar_feeds_scope_check CHECK (scope IN ('assigned', 'visible')),
    CONSTRAINT calendar_feeds_locale_check CHECK (locale IN ('en', 'ru', 'de', 'es', 'pt-BR')),
    CONSTRAINT calendar_feeds_token_check CHECK (
        (token_hash IS NULL) = (token_encrypted IS NULL) AND (token_hash IS NULL) = (token_created_at IS NULL)
    )
);
