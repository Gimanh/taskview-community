// Spec files that must not run next to each other or next to the rest of the suite: each starts the whole app
// with its own connection pool and job queue and then loads it heavily, so several of them at once exhaust the
// connections of the test database (Postgres answers 53300, too many connections).
// `pnpm test` leaves them out; `pnpm test:serial` runs them one file at a time, each in a process of its own.
export const SERIAL_SPECS = [
    'src/tv-modules/tasks/__tests__/TaskBulk*.integration.spec.ts',
    'src/core/rate-limit/__tests__/*.integration.spec.ts',
    // drives the real comment job queues, which every other spec process would also consume
    'src/tv-modules/integrations/__tests__/IntegrationsCommentQueue.integration.spec.ts',
];
