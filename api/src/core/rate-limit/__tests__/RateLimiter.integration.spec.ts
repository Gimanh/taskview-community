import net from 'node:net';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import { createClient } from 'redis';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { $logger } from '../../../modules/logget';
import { RateLimiter } from '../RateLimiter';
import type { RedisClient } from '../../RedisClient.types';
import type { RateLimitConfig, RateLimitScope } from '../rate-limit.types';
import { RATE_LIMIT_REDIS_RETRY_AFTER_MS, RATE_LIMIT_REDIS_TIMEOUT_MS, RATE_LIMIT_SCOPES } from '../rate-limit.config';
import type {
    RateLimiterSpecApplication,
    RateLimiterSpecFrozenRedis,
    RateLimiterSpecHitArgs,
    RateLimiterSpecWorkerArgs,
} from './RateLimiter.integration.spec.types';

vi.mock('../../../modules/logget', () => ({ $logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

// Each RateLimiter here stands for one API worker of PM2: its own memory, its own Redis connection, and nothing
// in common with the others but Redis. Needs the Redis of dev-containers-test/docker-compose.redis.yml.

const REDIS_URL = process.env.RATE_LIMIT_TEST_REDIS_URL ?? 'redis://localhost:6380';
const DEAD_REDIS_URL = 'redis://127.0.0.1:6399';
const RUN = `tv:rl:test:${Date.now()}:${Math.random().toString(36).slice(2)}`;
const RECONNECT_DELAY_MS = 500;
const connections: RedisClient[] = [];
let group = 0;

function connect(url: string): RedisClient {
    const redis = createClient({ url, disableOfflineQueue: true, socket: { reconnectStrategy: () => RECONNECT_DELAY_MS } });
    redis.on('error', () => undefined);
    redis.connect().catch(() => undefined);
    connections.push(redis);
    return redis;
}

async function ready(redis: RedisClient): Promise<RedisClient> {
    if (!redis.isReady) await new Promise<void>((resolve) => redis.once('ready', () => resolve()));
    return redis;
}

function everyScope(value: number): Record<RateLimitScope, number> {
    return Object.fromEntries(RATE_LIMIT_SCOPES.map((scope) => [scope, value])) as Record<RateLimitScope, number>;
}

function application(): RateLimiterSpecApplication {
    const keyPrefix = `${RUN}:${group++}`;
    const worker = async (args: RateLimiterSpecWorkerArgs = {}): Promise<RateLimiter> => {
        const limit = args.limit ?? 10;
        const config: RateLimitConfig = {
            mode: args.mode ?? 'enforce',
            limits: everyScope(limit),
            windows: { ...everyScope(args.windowSeconds ?? 60), ...args.windowsOfScopes },
            keyPrefix,
            workers: args.workers ?? 2,
            redisUrl: args.withRedis === false ? null : REDIS_URL,
        };
        if (args.withRedis === false) return new RateLimiter({ config, redis: null });
        return new RateLimiter({ config, redis: args.deadRedis ? connect(DEAD_REDIS_URL) : await ready(connect(args.redisUrl ?? REDIS_URL)) });
    };
    return Object.assign(worker, { keyPrefix });
}

async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

async function frozenRedis(port = 0): Promise<RateLimiterSpecFrozenRedis> {
    const target = new URL(REDIS_URL);
    const sockets: net.Socket[] = [];
    const pairs: [net.Socket, net.Socket][] = [];
    const server = net.createServer((client) => {
        const upstream = net.connect(Number(target.port), target.hostname);
        sockets.push(client, upstream);
        pairs.push([client, upstream]);
        client.pipe(upstream);
        upstream.pipe(client);
        client.on('error', () => undefined);
        upstream.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    return {
        url: `redis://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
        freeze: () => {
            for (const socket of sockets) {
                socket.unpipe();
                socket.pause();
            }
        },
        thaw: () => {
            for (const [client, upstream] of pairs) {
                client.pipe(upstream);
                upstream.pipe(client);
            }
        },
        close: () => {
            for (const socket of sockets) socket.destroy();
            server.close();
        },
    };
}

async function hit(worker: RateLimiter, args: RateLimiterSpecHitArgs): Promise<boolean[]> {
    const allowed: boolean[] = [];
    for (let index = 0; index < args.times; index++) allowed.push((await worker.consume({ scope: 'user', key: args.key, cost: 1 })).allowed);
    return allowed;
}

describe('RateLimiter (integration)', () => {
    afterAll(async () => {
        const [cleaner] = connections.filter((redis) => redis.isReady);
        if (cleaner) {
            const keys = await cleaner.keys(`${RUN}*`);
            if (keys.length > 0) await cleaner.del(keys);
        }
        for (const redis of connections) redis.destroy();
    });

    describe('with Redis', () => {
        it('counts the requests of one caller together, whichever worker they reach', async () => {
            const worker = application();
            const [first, second, third] = [await worker(), await worker(), await worker()];

            expect(await hit(first, { key: 'alice', times: 4 })).toEqual([true, true, true, true]);
            expect(await hit(second, { key: 'alice', times: 4 })).toEqual([true, true, true, true]);
            expect(await hit(third, { key: 'alice', times: 2 })).toEqual([true, true]);

            expect(await hit(first, { key: 'alice', times: 1 })).toEqual([false]);
            expect(await hit(second, { key: 'alice', times: 1 })).toEqual([false]);
            expect(await hit(third, { key: 'alice', times: 1 })).toEqual([false]);
        });

        it('lets exactly the limit through when the workers are hit at the same moment', async () => {
            const worker = application();
            const workers = [await worker({ limit: 30 }), await worker({ limit: 30 }), await worker({ limit: 30 })];

            const decisions = await Promise.all(
                Array.from({ length: 90 }, (_, index) => workers[index % 3].consume({ scope: 'user', key: 'burst', cost: 1 }))
            );

            expect(decisions.filter((decision) => decision.allowed)).toHaveLength(30);
        });

        it('keeps callers and scopes apart', async () => {
            const worker = await application()({ limit: 2 });

            expect(await hit(worker, { key: 'alice', times: 3 })).toEqual([true, true, false]);
            expect(await hit(worker, { key: 'bob', times: 2 })).toEqual([true, true]);
            expect((await worker.consume({ scope: 'token', key: 'alice', cost: 1 })).allowed).toBe(true);
            expect((await worker.consume({ scope: 'anonymous', key: 'alice', cost: 1 })).allowed).toBe(true);
        });

        it('takes the cost of a request off the limit and reports what is left', async () => {
            const worker = await application()({ limit: 20 });

            const heavy = await worker.consume({ scope: 'user', key: 'alice', cost: 11 });
            expect(heavy).toMatchObject({ allowed: true, limit: 20, remaining: 9, firstOverLimit: false });
            expect(heavy.resetSeconds).toBeGreaterThan(0);
            expect(heavy.resetSeconds).toBeLessThanOrEqual(60);

            const tooHeavy = await worker.consume({ scope: 'user', key: 'alice', cost: 11 });
            expect(tooHeavy).toMatchObject({ allowed: false, remaining: 0, firstOverLimit: true });
        });

        it('marks only the request that crossed the limit, not the ones refused after it', async () => {
            const worker = application();
            const [first, second] = [await worker({ limit: 2 }), await worker({ limit: 2 })];
            await hit(first, { key: 'alice', times: 2 });

            const crossing = await first.consume({ scope: 'user', key: 'alice', cost: 1 });
            const later = await first.consume({ scope: 'user', key: 'alice', cost: 1 });
            const elsewhere = await second.consume({ scope: 'user', key: 'alice', cost: 1 });

            expect([crossing.allowed, later.allowed, elsewhere.allowed]).toEqual([false, false, false]);
            expect(crossing.firstOverLimit).toBe(true);
            expect(later.firstOverLimit).toBe(false);
            expect(elsewhere.firstOverLimit).toBe(false);
        });

        it('starts over when the window ends', async () => {
            const worker = await application()({ limit: 2, windowSeconds: 1 });
            expect(await hit(worker, { key: 'alice', times: 3 })).toEqual([true, true, false]);

            await new Promise((resolve) => setTimeout(resolve, 1200));

            expect(await hit(worker, { key: 'alice', times: 1 })).toEqual([true]);
        });

        it.each([true, false])('keeps a scope with a window of its own counting after the common window ends (Redis: %s)', async (withRedis) => {
            const worker = await application()({ withRedis, limit: 2, workers: 1, windowSeconds: 1, windowsOfScopes: { email: 3600 } });
            const take = async (scope: 'anonymous' | 'email') => (await worker.consume({ scope, key: '198.51.100.7', cost: 1 })).allowed;
            expect([await take('anonymous'), await take('anonymous'), await take('anonymous')]).toEqual([true, true, false]);
            expect([await take('email'), await take('email'), await take('email')]).toEqual([true, true, false]);

            await new Promise((resolve) => setTimeout(resolve, 1200));

            expect(await take('anonymous')).toBe(true);
            expect(await take('email')).toBe(false);
            expect((await worker.consume({ scope: 'email', key: '198.51.100.7', cost: 1 })).resetSeconds).toBeGreaterThan(3500);
        });

        it('keeps counting over the limit in report mode, so that nothing is refused from memory', async () => {
            const worker = application();
            const [first, second] = [await worker({ limit: 2, mode: 'report' }), await worker({ limit: 2, mode: 'report' })];

            const decisions = [...(await hit(first, { key: 'alice', times: 4 })), ...(await hit(second, { key: 'alice', times: 2 }))];

            // the limiter says "over the limit"; letting the request through is the decision of the middleware
            expect(decisions).toEqual([true, true, false, false, false, false]);
            expect(await connections[0].get(`${worker.keyPrefix}:user:alice`)).toBe('6');
        });

        it('stops asking Redis about a caller over the limit when it enforces, until the window ends', async () => {
            const worker = application();
            const [first, second] = [await worker({ limit: 2 }), await worker({ limit: 2 })];

            await hit(first, { key: 'alice', times: 6 });
            await hit(second, { key: 'alice', times: 4 });

            // 2 allowed, then one refusal recorded by each worker; the rest were refused from memory
            expect(await connections[0].get(`${worker.keyPrefix}:user:alice`)).toBe('4');
        });

        it('reports the crossing of a limit once for all the workers together', async () => {
            const worker = application();
            const [first, second] = [await worker({ limit: 2 }), await worker({ limit: 2 })];
            await hit(first, { key: 'alice', times: 2 });

            const refusals = [];
            for (const target of [first, first, first, second, second, second]) refusals.push(await target.consume({ scope: 'user', key: 'alice', cost: 1 }));

            expect(refusals.map((refusal) => refusal.allowed)).toEqual(Array(6).fill(false));
            expect(refusals.map((refusal) => refusal.firstOverLimit)).toEqual([true, false, false, false, false, false]);
        });

        it('allows a request that costs exactly what is left, and refuses one that costs more than the whole limit', async () => {
            const worker = await application()({ limit: 20 });
            await worker.consume({ scope: 'user', key: 'alice', cost: 9 });

            expect(await worker.consume({ scope: 'user', key: 'alice', cost: 11 })).toMatchObject({ allowed: true, remaining: 0 });
            expect(await worker.consume({ scope: 'user', key: 'bob', cost: 21 })).toMatchObject({ allowed: false, remaining: 0, firstOverLimit: true });
        });

        it('counts a refused request too: after a refused heavy request the lighter ones wait for the next window', async () => {
            const worker = await application()({ limit: 20 });
            await worker.consume({ scope: 'user', key: 'alice', cost: 15 });

            expect((await worker.consume({ scope: 'user', key: 'alice', cost: 11 })).allowed).toBe(false);
            expect((await worker.consume({ scope: 'user', key: 'alice', cost: 1 })).allowed).toBe(false);
        });

        it('shows the whole limit and what is left of it', async () => {
            const worker = await application()({ limit: 10, workers: 2 });

            expect(await worker.consume({ scope: 'user', key: 'alice', cost: 1 })).toMatchObject({ limit: 10, remaining: 9 });
        });
    });

    describe('without Redis', () => {
        it('gives every worker its share of the limit when REDIS_URL is not set', async () => {
            const worker = application();
            const [first, second] = [await worker({ withRedis: false, limit: 10, workers: 2 }), await worker({ withRedis: false, limit: 10, workers: 2 })];

            expect(await hit(first, { key: 'alice', times: 6 })).toEqual([true, true, true, true, true, false]);
            expect(await hit(second, { key: 'alice', times: 6 })).toEqual([true, true, true, true, true, false]);
        });

        it('falls back to the share in memory when Redis cannot be reached, and never throws', async () => {
            const worker = await application()({ deadRedis: true, limit: 10, workers: 2 });

            expect(await hit(worker, { key: 'alice', times: 6 })).toEqual([true, true, true, true, true, false]);
        });

        it('falls back when the connection is lost in the middle, and returns to the shared count when it is back', async () => {
            const redis = await ready(connect(REDIS_URL));
            const config: RateLimitConfig = {
                mode: 'enforce',
                limits: everyScope(10),
                windows: everyScope(60),
                keyPrefix: `${RUN}:lost`,
                workers: 2,
                redisUrl: REDIS_URL,
            };
            const affected = new RateLimiter({ config, redis });
            const other = await ready(connect(REDIS_URL));
            const healthy = new RateLimiter({ config, redis: other });
            expect(await hit(affected, { key: 'alice', times: 2 })).toEqual([true, true]);

            const dropped = new Promise<void>((resolve) => redis.once('reconnecting', () => resolve()));
            await other.sendCommand(['CLIENT', 'KILL', 'ID', String(await redis.clientId())]);
            await dropped;
            expect(await hit(affected, { key: 'alice', times: 6 })).toEqual([true, true, true, true, true, false]);

            await ready(redis);
            // back on the shared count: 2 were recorded in Redis before the loss and the limit there is 10, while the
            // count in the memory of the affected worker is used up
            expect(await affected.consume({ scope: 'user', key: 'alice', cost: 1 })).toMatchObject({ allowed: true, limit: 10, remaining: 7 });
            expect(await hit(healthy, { key: 'alice', times: 8 })).toEqual([true, true, true, true, true, true, true, false]);
        });

        it('starts counting in Redis without a restart when Redis was down at the start of the worker and came up later', async () => {
            const port = await freePort();
            const redis = connect(`redis://127.0.0.1:${port}`);
            const config: RateLimitConfig = {
                mode: 'enforce',
                limits: everyScope(10),
                windows: everyScope(60),
                keyPrefix: `${RUN}:late`,
                workers: 2,
                redisUrl: REDIS_URL,
            };
            const worker = new RateLimiter({ config, redis });
            expect(await hit(worker, { key: 'alice', times: 6 })).toEqual([true, true, true, true, true, false]);

            const proxy = await frozenRedis(port);
            await ready(redis);
            const shared = await worker.consume({ scope: 'user', key: 'bob', cost: 1 });
            const counted = await (await ready(connect(REDIS_URL))).get(`${RUN}:late:user:bob`);
            proxy.close();

            expect(shared).toMatchObject({ allowed: true, limit: 10, remaining: 9 });
            expect(counted).toBe('1');
        });

        it('does not wait for a Redis that took the request and does not answer', async () => {
            const proxy = await frozenRedis();
            const worker = await application()({ redisUrl: proxy.url, limit: 10, workers: 2 });
            expect(await worker.consume({ scope: 'user', key: 'alice', cost: 1 })).toMatchObject({ allowed: true, limit: 10, remaining: 9 });
            proxy.freeze();

            const startedAt = Date.now();
            const waited = await worker.consume({ scope: 'user', key: 'alice', cost: 1 });
            const waitedMs = Date.now() - startedAt;
            const next = await worker.consume({ scope: 'user', key: 'alice', cost: 1 });
            const nextMs = Date.now() - startedAt - waitedMs;
            proxy.close();

            expect(waited).toMatchObject({ allowed: true, limit: 5, remaining: 4 });
            expect(waitedMs).toBeLessThan(RATE_LIMIT_REDIS_TIMEOUT_MS + 400);
            // the following requests do not pay for the wait again
            expect(next).toMatchObject({ allowed: true, limit: 5, remaining: 3 });
            expect(nextMs).toBeLessThan(100);
        });

        it('makes the requests caught by a frozen Redis wait once, reports it once and then sends a single request to try Redis again', async () => {
            const proxy = await frozenRedis();
            const worker = await application()({ redisUrl: proxy.url, limit: 1000, workers: 2 });
            await worker.consume({ scope: 'user', key: 'warm-up', cost: 1 });
            const failures = vi.mocked($logger.error);
            failures.mockClear();
            proxy.freeze();
            const timed = async (key: string) => {
                const startedAt = Date.now();
                await worker.consume({ scope: 'user', key, cost: 1 });
                return Date.now() - startedAt;
            };

            const caught = await Promise.all(Array.from({ length: 50 }, (_, index) => timed(`caught-${index}`)));
            const realNow = Date.now.bind(Date);
            const later = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + RATE_LIMIT_REDIS_RETRY_AFTER_MS + 1000);
            const afterThePause = await Promise.all(Array.from({ length: 50 }, (_, index) => timed(`later-${index}`))).finally(() => later.mockRestore());
            proxy.close();

            expect(Math.max(...caught)).toBeLessThan(RATE_LIMIT_REDIS_TIMEOUT_MS + 400);
            // of the requests that come when it is time to try Redis again, one tries and the others do not wait for it
            expect(afterThePause.filter((waitedMs) => waitedMs >= RATE_LIMIT_REDIS_TIMEOUT_MS - 100)).toHaveLength(1);
            expect(failures.mock.calls.filter(([message]) => String(message).includes('did not answer'))).toHaveLength(1);
        });

        it('is not taken for answering again by a refusal that never reached it', async () => {
            const proxy = await frozenRedis();
            const worker = await application()({ redisUrl: proxy.url, limit: 4, workers: 2 });
            await hit(worker, { key: 'flooder', times: 6 });
            const messages = vi.mocked($logger.info);
            messages.mockClear();
            proxy.freeze();
            await worker.consume({ scope: 'user', key: 'first-to-wait', cost: 1 });
            const realNow = Date.now.bind(Date);
            const later = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + RATE_LIMIT_REDIS_RETRY_AFTER_MS + 1000);

            await worker.consume({ scope: 'user', key: 'flooder', cost: 1 });
            const startedAt = realNow();
            const bystander = await worker.consume({ scope: 'user', key: 'bystander', cost: 1 });
            const bystanderMs = realNow() - startedAt;
            later.mockRestore();
            proxy.close();

            expect(bystander).toMatchObject({ allowed: true, limit: 2 });
            expect(bystanderMs).toBeLessThan(100);
            expect(messages.mock.calls.filter(([message]) => String(message).includes('answers again'))).toHaveLength(0);
        });

        it('is not taken for answering again by an answer to a request sent before it went silent', async () => {
            const proxy = await frozenRedis();
            const worker = await application()({ redisUrl: proxy.url, limit: 10, workers: 2 });
            await worker.consume({ scope: 'user', key: 'warm-up', cost: 1 });
            const messages = vi.mocked($logger.info);
            messages.mockClear();
            proxy.freeze();

            const early = worker.consume({ scope: 'user', key: 'early', cost: 1 });
            await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_REDIS_TIMEOUT_MS - 200));
            const late = worker.consume({ scope: 'user', key: 'late', cost: 1 });
            await early;
            proxy.thaw();
            const answeredInTime = await late;
            const next = await worker.consume({ scope: 'user', key: 'next', cost: 1 });
            proxy.close();

            expect(answeredInTime).toMatchObject({ allowed: true, limit: 10 });
            expect(next).toMatchObject({ allowed: true, limit: 5 });
            expect(messages.mock.calls.filter(([message]) => String(message).includes('answers again'))).toHaveLength(0);
        });

        it('lets a request of any kind find out that Redis answers again, for all of them', async () => {
            const proxy = await frozenRedis();
            const worker = await application()({ redisUrl: proxy.url, limit: 10, workers: 2 });
            await worker.consume({ scope: 'user', key: 'alice', cost: 1 });
            proxy.freeze();
            await worker.consume({ scope: 'user', key: 'alice', cost: 1 });
            proxy.thaw();
            const realNow = Date.now.bind(Date);
            const later = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + RATE_LIMIT_REDIS_RETRY_AFTER_MS + 1000);

            const byAddress = await worker.consume({ scope: 'ip', key: '203.0.113.1', cost: 1 });
            const byUser = await worker.consume({ scope: 'user', key: 'bob', cost: 1 });
            later.mockRestore();
            proxy.close();

            expect(byAddress).toMatchObject({ allowed: true, limit: 10 });
            expect(byUser).toMatchObject({ allowed: true, limit: 10 });
        });

        it('goes back to the shared count when a Redis that did not answer answers again', async () => {
            const proxy = await frozenRedis();
            const worker = await application()({ redisUrl: proxy.url, limit: 10, workers: 2 });
            await worker.consume({ scope: 'user', key: 'alice', cost: 1 });
            proxy.freeze();
            expect(await worker.consume({ scope: 'user', key: 'alice', cost: 1 })).toMatchObject({ allowed: true, limit: 5 });
            proxy.thaw();
            const realNow = Date.now.bind(Date);
            const later = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + RATE_LIMIT_REDIS_RETRY_AFTER_MS + 1000);

            const back = await worker.consume({ scope: 'user', key: 'alice', cost: 1 });
            const next = await worker.consume({ scope: 'user', key: 'alice', cost: 1 });
            later.mockRestore();
            proxy.close();

            expect(back).toMatchObject({ allowed: true, limit: 10 });
            expect(next).toMatchObject({ allowed: true, limit: 10 });
        });

        it('counts in memory and says so in the log when Redis refuses the command, without repeating it for every request', async () => {
            const worker = application();
            const affected = await worker({ limit: 10, workers: 2 });
            await connections[0].hSet(`${worker.keyPrefix}:user:alice`, 'not', 'a counter');
            const failures = vi.mocked($logger.error);
            failures.mockClear();

            const decisions = [];
            for (let index = 0; index < 4; index++) decisions.push(await affected.consume({ scope: 'user', key: 'alice', cost: 1 }));

            expect(decisions.map((decision) => decision.allowed)).toEqual([true, true, true, true]);
            expect(decisions[0]).toMatchObject({ limit: 5, remaining: 4 });
            expect(failures.mock.calls.filter(([, message]) => String(message).includes('Redis failed'))).toHaveLength(1);
            // one command failed, Redis itself answers: the other callers are still counted there
            expect(await affected.consume({ scope: 'user', key: 'bob', cost: 1 })).toMatchObject({ allowed: true, limit: 10 });
        });

        it('shows the share of the worker as the limit while it counts in memory', async () => {
            const worker = await application()({ withRedis: false, limit: 10, workers: 2 });

            expect(await worker.consume({ scope: 'user', key: 'alice', cost: 1 })).toMatchObject({ allowed: true, limit: 5, remaining: 4 });
        });

        it('leaves every worker at least one request when there are more workers than the limit', async () => {
            const worker = await application()({ withRedis: false, limit: 2, workers: 8 });

            expect(await hit(worker, { key: 'alice', times: 2 })).toEqual([true, false]);
        });

        it('starts over when the window ends, in memory as well', async () => {
            const worker = await application()({ withRedis: false, limit: 4, workers: 2, windowSeconds: 1 });
            expect(await hit(worker, { key: 'alice', times: 3 })).toEqual([true, true, false]);

            await new Promise((resolve) => setTimeout(resolve, 1200));

            expect(await hit(worker, { key: 'alice', times: 1 })).toEqual([true]);
        });

        it('lets the request through when the counter itself fails', async () => {
            const worker = await application()({ withRedis: false, limit: 10, workers: 2 });
            const broken = vi.spyOn(RateLimiterMemory.prototype, 'consume').mockRejectedValueOnce(new Error('counter is broken'));

            const decision = await worker.consume({ scope: 'user', key: 'alice', cost: 1 });
            broken.mockRestore();

            expect(decision).toMatchObject({ allowed: true, firstOverLimit: false });
        });
    });
});
