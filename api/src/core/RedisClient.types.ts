import type { createClient } from 'redis';

export type RedisClient = ReturnType<typeof createClient<Record<never, never>, Record<never, never>, Record<never, never>, 3>>;
