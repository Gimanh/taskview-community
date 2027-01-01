import axios from 'axios';
import { inArray } from 'drizzle-orm';
import type http from 'http';
import { createClient } from 'redis';
import { CollaborationUsersSchema, UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { $logger } from '../../../modules/logget';
import AuthModel from '../../../tv-modules/auth/AuthModel';
import type {
    RateLimitHttpSpecAccount,
    RateLimitHttpSpecGetArgs,
    RateLimitHttpSpecHeaders,
    RateLimitHttpSpecRepeatArgs,
    RateLimitHttpSpecSendEmailArgs,
} from './RateLimitMiddleware.integration.spec.types';

// The limits as a caller of the API meets them. Two apps on one Redis stand for two PM2 workers of one
// installation; the others are installations of their own: one in report mode, one with the limits off and one
// that does not trust proxy headers. Needs the vitest PostgreSQL and the Redis of
// dev-containers-test/docker-compose.redis.yml.

const REDIS_URL = process.env.RATE_LIMIT_TEST_REDIS_URL ?? 'redis://localhost:6380';
const WORKER_A = 1855;
const WORKER_B = 1856;
const REPORT_ONLY = 1857;
const LIMITS_OFF = 1858;
const NO_PROXY = 1859;
const WITH_INTERCEPTOR = 1860;
const ONE_PROXY = 1861;
const INTERCEPTED_PATH = '/scim/v2/Users';
const PASSWORD = 'user1!#Q';
const RUN = `tv:rl:http:${Date.now()}`;
const LIMITS = { user: 12, token: 4, anonymous: 8, ip: 40, email: 3 };
const ORIGIN = 'https://app.taskview.tech';
const EMAIL_PATHS = ['/module/auth/registration', '/module/auth/send-login-code', '/module/auth/email/recovery'];

const api = axios.create({ validateStatus: () => true });
const servers: http.Server[] = [];
const emails: string[] = [];
let address = 0;
let intercepted = 0;

class AppWithInterceptor extends App {
    protected extendApp(): void {
        this.app.post(INTERCEPTED_PATH, (_req, _res, next) => {
            intercepted++;
            next();
        });
    }
}

const from = (): RateLimitHttpSpecHeaders => ({ 'X-Forwarded-For': `198.51.100.${++address}` });

async function get(args: RateLimitHttpSpecGetArgs) {
    return api.get(`http://localhost:${args.port ?? WORKER_A}${args.path ?? '/module/goals'}`, { headers: args.headers });
}

async function repeat(args: RateLimitHttpSpecRepeatArgs): Promise<number[]> {
    const statuses: number[] = [];
    for (let index = 0; index < args.times; index++) statuses.push((await get(args)).status);
    return statuses;
}

async function account(): Promise<RateLimitHttpSpecAccount> {
    const headers = from();
    const email = `${Date.now()}-${address}-rate-limit@mail.dest`;
    emails.push(email);
    const base = `http://localhost:${WORKER_A}`;
    const registration = await api.post(`${base}/module/auth/registration`, { email, password: PASSWORD, passwordRepeat: PASSWORD }, { headers });
    expect(registration.status).toBe(200);
    const user = await new AuthModel().getUserByLogin(email, true);
    if (!user) throw new Error('registered user not found');
    await api.get(`${base}/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`, { headers });
    const login = await api.post(`${base}/module/auth/login`, { login: email, password: PASSWORD }, { headers });
    expect(login.status).toBe(200);
    return { email, headers: { ...headers, Authorization: `Bearer ${login.data.access}` } };
}

describe('API rate limits over HTTP (integration)', () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));
    vi.mock('../../../core/Email', () => ({
        Email: { send: vi.fn().mockResolvedValue(true) },
    }));

    beforeAll(async () => {
        vi.stubEnv('REDIS_URL', REDIS_URL);
        vi.stubEnv('TRUST_PROXY', 'true');
        vi.stubEnv('RATE_LIMIT_USER_PER_MINUTE', String(LIMITS.user));
        vi.stubEnv('RATE_LIMIT_TOKEN_PER_MINUTE', String(LIMITS.token));
        vi.stubEnv('RATE_LIMIT_ANONYMOUS_PER_MINUTE', String(LIMITS.anonymous));
        vi.stubEnv('RATE_LIMIT_IP_PER_MINUTE', String(LIMITS.ip));
        vi.stubEnv('RATE_LIMIT_EMAIL_PER_HOUR', String(LIMITS.email));

        vi.stubEnv('RATE_LIMIT_MODE', 'enforce');
        vi.stubEnv('RATE_LIMIT_KEY_PREFIX', RUN);
        servers.push(new App(WORKER_A).listen(), new App(WORKER_B).listen());

        vi.stubEnv('RATE_LIMIT_MODE', 'report');
        vi.stubEnv('RATE_LIMIT_KEY_PREFIX', `${RUN}:report`);
        servers.push(new App(REPORT_ONLY).listen());

        vi.stubEnv('RATE_LIMIT_MODE', 'off');
        vi.stubEnv('RATE_LIMIT_KEY_PREFIX', `${RUN}:off`);
        servers.push(new App(LIMITS_OFF).listen());

        vi.stubEnv('RATE_LIMIT_MODE', 'enforce');
        vi.stubEnv('RATE_LIMIT_KEY_PREFIX', `${RUN}:no-proxy`);
        vi.stubEnv('TRUST_PROXY', '');
        servers.push(new App(NO_PROXY).listen());

        vi.stubEnv('RATE_LIMIT_KEY_PREFIX', `${RUN}:interceptor`);
        vi.stubEnv('TRUST_PROXY', 'true');
        servers.push(new AppWithInterceptor(WITH_INTERCEPTOR).listen());

        vi.stubEnv('RATE_LIMIT_KEY_PREFIX', `${RUN}:one-proxy`);
        vi.stubEnv('TRUST_PROXY', '1');
        servers.push(new App(ONE_PROXY).listen());
    }, 60_000);

    afterAll(async () => {
        vi.unstubAllEnvs();
        const db = Database.getInstance().dbDrizzle;
        if (emails.length > 0) {
            await db.delete(CollaborationUsersSchema).where(inArray(CollaborationUsersSchema.email, emails));
            await db.delete(UsersSchema).where(inArray(UsersSchema.email, emails));
        }
        const redis = createClient({ url: REDIS_URL });
        await redis.connect();
        const keys = await redis.keys(`${RUN}*`);
        if (keys.length > 0) await redis.del(keys);
        redis.destroy();
        for (const server of servers) server.close();
    });

    describe('a signed-in user', () => {
        it('shares one limit between the workers and is told how long to wait once it is used up', async () => {
            const user = await account();

            // an uneven split: workers that counted apart would refuse the tenth request of the first one
            expect(await repeat({ port: WORKER_A, headers: user.headers, times: 9 })).toEqual(Array(9).fill(200));
            expect(await repeat({ port: WORKER_B, headers: user.headers, times: 3 })).toEqual(Array(3).fill(200));

            const refused = await get({ port: WORKER_A, headers: user.headers });
            expect(refused.status).toBe(429);
            expect(refused.data).toBe('Too many requests');
            expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
            expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(60);
            expect(refused.headers['ratelimit-limit']).toBe(String(LIMITS.user));
            expect(refused.headers['ratelimit-remaining']).toBe('0');
            expect(refused.headers['ratelimit-scope']).toBe('user');
            expect((await get({ port: WORKER_B, headers: user.headers })).status).toBe(429);
        });

        it('sees the remaining requests go down in the response headers', async () => {
            const user = await account();

            const first = await get({ headers: user.headers });
            const second = await get({ port: WORKER_B, headers: user.headers });

            expect(first.headers['ratelimit-limit']).toBe(String(LIMITS.user));
            expect(first.headers['ratelimit-remaining']).toBe(String(LIMITS.user - 1));
            expect(second.headers['ratelimit-remaining']).toBe(String(LIMITS.user - 2));
            // the mark of a refusal by the request limit is not put on other answers
            expect(first.headers['ratelimit-scope']).toBeUndefined();
        });

        it('is not slowed down by another user who used up theirs', async () => {
            const greedy = await account();
            const calm = await account();
            await repeat({ headers: greedy.headers, times: LIMITS.user + 1 });

            expect((await get({ headers: greedy.headers })).status).toBe(429);
            expect((await get({ headers: calm.headers })).status).toBe(200);
        });

        it('pays for a bulk operation by the number of tasks in it', async () => {
            const user = await account();
            const taskIds = Array.from({ length: 100 }, (_, index) => 2147480000 + index);

            const bulk = await api.post(
                `http://localhost:${WORKER_A}/module/tasks/bulk`,
                { taskIds, operation: { type: 'priority', priorityId: 3 } },
                { headers: user.headers }
            );

            expect(bulk.status).toBe(200);
            expect(bulk.headers['ratelimit-remaining']).toBe(String(LIMITS.user - 11));
            expect(await repeat({ headers: user.headers, times: 2 })).toEqual([200, 429]);
        });

        it('pays for a bulk operation with more tasks than it accepts no more than for the largest one', async () => {
            const user = await account();
            const taskIds = Array.from({ length: 5000 }, (_, index) => 2147480000 + index);

            const bulk = await api.post(
                `http://localhost:${WORKER_A}/module/tasks/bulk`,
                { taskIds, operation: { type: 'priority', priorityId: 3 } },
                { headers: user.headers }
            );

            expect(bulk.status).toBe(400);
            expect(bulk.headers['ratelimit-remaining']).toBe(String(LIMITS.user - 11));
            expect((await get({ headers: user.headers })).status).toBe(200);
        });

        it('is told about the limit of the address when that one has less left than their own', async () => {
            const user = await account();
            const shared = from();
            const spent = LIMITS.ip - LIMITS.user + 3;
            await repeat({ path: '/module/files/content/not-a-real-token', headers: shared, times: spent });

            const answer = await get({ headers: { ...user.headers, ...shared } });

            expect(answer.status).toBe(200);
            expect(answer.headers['ratelimit-limit']).toBe(String(LIMITS.ip));
            expect(answer.headers['ratelimit-remaining']).toBe(String(LIMITS.ip - spent - 1));
        });

        it.each([
            '/module/tasks/bulk/',
            '/module/tasks/BULK',
            '/module/tasks//bulk',
            '/Module/Tasks//Bulk/',
        ])('pays the same for a bulk operation sent to %s', async (path) => {
            const user = await account();
            const taskIds = Array.from({ length: 100 }, (_, index) => 2147480000 + index);

            const bulk = await api.post(`http://localhost:${WORKER_A}${path}`, { taskIds, operation: { type: 'priority', priorityId: 3 } }, { headers: user.headers });

            expect(bulk.status).toBe(200);
            expect(bulk.headers['ratelimit-remaining']).toBe(String(LIMITS.user - 11));
        });

        it.each(['/module/tasks///bulk', '/module//tasks/bulk', '//module/tasks/bulk', '/module/tasks/bulk//', '/module/tasks/%62ulk', '/module/tasks/bulk;v=1'])(
            'cannot reach the bulk operation through %s, a spelling the router does not take for that route',
            async (path) => {
                const user = await account();

                const bulk = await api.post(`http://localhost:${WORKER_A}${path}`, { taskIds: [2147480000], operation: { type: 'priority', priorityId: 3 } }, { headers: user.headers });

                expect(bulk.status).toBe(404);
            }
        );
    });

    describe('an API token', () => {
        it('has a limit of its own, apart from the session of the user who owns it', async () => {
            const user = await account();
            const created = await api.post(`http://localhost:${WORKER_A}/module/api-tokens`, { name: 'rate limit spec' }, { headers: user.headers });
            expect(created.status).toBe(200);
            const token = { ...from(), Authorization: `Bearer ${created.data.response.token}` };

            expect(await repeat({ headers: token, times: LIMITS.token })).toEqual(Array(LIMITS.token).fill(200));
            const refused = await get({ port: WORKER_B, headers: token });

            expect(refused.status).toBe(429);
            expect(refused.headers['ratelimit-limit']).toBe(String(LIMITS.token));
            expect(refused.headers['ratelimit-scope']).toBe('token');
            expect((await get({ headers: user.headers })).status).toBe(200);
        });

        it('does not spend the limit of the session of its owner, nor of another token of the same user', async () => {
            const user = await account();
            const base = `http://localhost:${WORKER_A}/module/api-tokens`;
            const [first, second] = [
                await api.post(base, { name: 'rate limit spec 1' }, { headers: user.headers }),
                await api.post(base, { name: 'rate limit spec 2' }, { headers: user.headers }),
            ];
            const address = from();
            const before = Number((await get({ headers: user.headers })).headers['ratelimit-remaining']);

            await repeat({ headers: { ...address, Authorization: `Bearer ${first.data.response.token}` }, times: LIMITS.token + 1 });
            const other = await get({ headers: { ...address, Authorization: `Bearer ${second.data.response.token}` } });
            const after = await get({ headers: user.headers });

            expect(other.status).toBe(200);
            expect(other.headers['ratelimit-remaining']).toBe(String(LIMITS.token - 1));
            expect(Number(after.headers['ratelimit-remaining'])).toBe(before - 1);
        });
    });

    describe('the API tokens of one user', () => {
        it('are held together to the limit of a user, however many of them there are, and leave the session alone', async () => {
            const user = await account();
            const base = `http://localhost:${WORKER_A}/module/api-tokens`;
            const tokens: RateLimitHttpSpecHeaders[] = [];
            for (let index = 0; index < LIMITS.user / LIMITS.token + 1; index++) {
                const created = await api.post(base, { name: `rate limit spec ${index}` }, { headers: user.headers });
                tokens.push({ ...from(), Authorization: `Bearer ${created.data.response.token}` });
            }
            const extra = tokens.pop()!;

            for (const token of tokens) expect(await repeat({ headers: token, times: LIMITS.token })).toEqual(Array(LIMITS.token).fill(200));
            const refused = await get({ port: WORKER_B, headers: extra });

            expect(refused.status).toBe(429);
            expect(refused.headers['ratelimit-scope']).toBe('user');
            expect(refused.headers['ratelimit-limit']).toBe(String(LIMITS.user));
            expect((await get({ headers: user.headers })).status).toBe(200);
        });

        it('do not slow down the tokens of another user', async () => {
            const [busy, calm] = [await account(), await account()];
            const base = `http://localhost:${WORKER_A}/module/api-tokens`;
            for (let index = 0; index < LIMITS.user / LIMITS.token; index++) {
                const created = await api.post(base, { name: `rate limit spec ${index}` }, { headers: busy.headers });
                await repeat({ headers: { ...from(), Authorization: `Bearer ${created.data.response.token}` }, times: LIMITS.token });
            }
            const created = await api.post(base, { name: 'rate limit spec' }, { headers: calm.headers });

            expect((await get({ headers: { ...from(), Authorization: `Bearer ${created.data.response.token}` } })).status).toBe(200);
        });
    });

    describe('an IPv6 caller', () => {
        it('is limited by its /64 network: a new address of it for every request gives no new limit', async () => {
            const network = `2001:db8:${(++address).toString(16)}:1`;
            const statuses: number[] = [];
            for (let index = 1; index <= LIMITS.anonymous; index++) statuses.push((await get({ headers: { 'X-Forwarded-For': `${network}::${index.toString(16)}` } })).status);

            expect(statuses).toEqual(Array(LIMITS.anonymous).fill(401));
            expect((await get({ port: WORKER_B, headers: { 'X-Forwarded-For': `${network}:ffff:ffff:ffff:ffff` } })).status).toBe(429);
            expect((await get({ headers: { 'X-Forwarded-For': `2001:db8:${(++address).toString(16)}:2::1` } })).status).toBe(401);
        });

        it('shares the limit of the address in total inside its network as well', async () => {
            const network = `2001:db8:${(++address).toString(16)}:1`;
            const path = '/module/files/content/not-a-real-token';
            for (let index = 1; index <= LIMITS.ip; index++) await get({ path, headers: { 'X-Forwarded-For': `${network}::${index.toString(16)}` } });

            const refused = await get({ path, headers: { 'X-Forwarded-For': `${network}::abcd` } });

            expect(refused.status).toBe(429);
            expect(refused.headers['ratelimit-scope']).toBe('ip');
        });
    });

    describe('a caller without a session', () => {
        it('is limited by address, and another address is not affected', async () => {
            const stranger = from();

            expect(await repeat({ headers: stranger, times: LIMITS.anonymous })).toEqual(Array(LIMITS.anonymous).fill(401));
            expect((await get({ port: WORKER_B, headers: stranger })).status).toBe(429);
            expect((await get({ headers: from() })).status).toBe(401);
        });

        it('counts a request with a made-up token the same way', async () => {
            const forger = { ...from(), Authorization: 'Bearer tvk_0000000000000000000000000000000000000000' };

            expect(await repeat({ headers: forger, times: LIMITS.anonymous })).toEqual(Array(LIMITS.anonymous).fill(401));
            expect((await get({ headers: forger })).status).toBe(429);
        });

        it('counts a request with a session token that cannot be read the same way', async () => {
            const forger = { ...from(), Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJpZCI6MX0.not-a-signature' };

            expect(await repeat({ headers: forger, times: LIMITS.anonymous })).toEqual(Array(LIMITS.anonymous).fill(401));
            expect((await get({ headers: forger })).status).toBe(429);
        });

        it('does not spend the limit on CORS preflight requests', async () => {
            const browser = { ...from(), Origin: ORIGIN, 'Access-Control-Request-Method': 'GET' };
            for (let index = 0; index < LIMITS.anonymous * 2; index++) {
                const preflight = await api.options(`http://localhost:${WORKER_A}/module/goals`, { headers: browser });
                expect(preflight.status).toBe(204);
            }

            expect((await get({ headers: browser })).status).toBe(401);
        });

        it('gets the refusal with the CORS headers a browser needs to read it', async () => {
            const browser = { ...from(), Origin: ORIGIN };
            await repeat({ headers: browser, times: LIMITS.anonymous });

            const refused = await get({ headers: browser });

            expect(refused.status).toBe(429);
            expect(refused.headers['access-control-allow-origin']).toBe(ORIGIN);
            expect(refused.headers['access-control-expose-headers']).toContain('Retry-After');
            expect(refused.headers['access-control-expose-headers']).toContain('RateLimit-Scope');
            expect(refused.headers['ratelimit-scope']).toBe('anonymous');
        });
    });

    describe('a browser from another origin held to the limit of its address', () => {
        const path = '/module/files/content/not-a-real-token';

        it('gets that refusal with the CORS headers it needs to read it', async () => {
            const browser = { ...from(), Origin: ORIGIN };
            await repeat({ path, headers: browser, times: LIMITS.ip });

            const refused = await get({ path, headers: browser });

            expect(refused.status).toBe(429);
            expect(refused.headers['ratelimit-scope']).toBe('ip');
            expect(refused.headers['access-control-allow-origin']).toBe(ORIGIN);
            expect(refused.headers['access-control-expose-headers']).toContain('Retry-After');
            expect(refused.headers['access-control-expose-headers']).toContain('RateLimit-Scope');
        });

        it('does not spend that limit on CORS preflight requests', async () => {
            const browser = { ...from(), Origin: ORIGIN, 'Access-Control-Request-Method': 'GET' };
            for (let index = 0; index < LIMITS.ip + 2; index++) {
                const preflight = await api.options(`http://localhost:${WORKER_A}${path}`, { headers: browser });
                expect(preflight.status).toBe(204);
            }

            const answer = await get({ path, headers: browser });

            expect(answer.status).not.toBe(429);
            expect(answer.headers['ratelimit-remaining']).toBe(String(LIMITS.ip - 1));
        });
    });

    describe('routes that authenticate callers themselves', () => {
        it('are not held to the limit for callers without a session, only to the limit of the address in total', async () => {
            const provider = from();
            const path = '/module/files/content/not-a-real-token';

            const first = await get({ path, headers: provider });
            const statuses = await repeat({ path, headers: provider, times: LIMITS.ip - 1 });
            expect(statuses).not.toContain(429);

            const refused = await get({ port: WORKER_B, path, headers: provider });
            expect(refused.status).toBe(429);
            expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
            // these callers are told about the limit that does apply to them
            expect(first.headers['ratelimit-limit']).toBe(String(LIMITS.ip));
            expect(first.headers['ratelimit-remaining']).toBe(String(LIMITS.ip - 1));
            expect(refused.headers['ratelimit-limit']).toBe(String(LIMITS.ip));
            expect(refused.headers['ratelimit-remaining']).toBe('0');
            expect(refused.headers['ratelimit-scope']).toBe('ip');
        });

        it('still count against the user when they come with a session', async () => {
            const user = await account();
            const before = Number((await get({ headers: user.headers })).headers['ratelimit-remaining']);

            const viaSession = await get({ path: '/module/files/content/not-a-real-token', headers: user.headers });

            expect(viaSession.headers['ratelimit-limit']).toBe(String(LIMITS.user));
            expect(viaSession.headers['ratelimit-remaining']).toBe(String(before - 1));
        });
    });

    describe('report mode', () => {
        it('lets a caller over the limit through and writes one warning about it', async () => {
            const warn = vi.spyOn($logger, 'warn');
            const stranger = from();

            const statuses = await repeat({ port: REPORT_ONLY, headers: stranger, times: LIMITS.anonymous + 4 });
            const over = await get({ port: REPORT_ONLY, headers: stranger });

            expect(statuses).toEqual(Array(LIMITS.anonymous + 4).fill(401));
            expect(over.status).toBe(401);
            expect(over.headers['ratelimit-remaining']).toBe('0');
            expect(over.headers['retry-after']).toBeUndefined();
            const reported = warn.mock.calls.filter(([, message]) => message === '[rate-limit] over the limit').map(([details]) => details);
            expect(reported).toEqual([
                { scope: 'anonymous', key: stranger['X-Forwarded-For'], limit: LIMITS.anonymous, method: 'GET', path: '/module/goals', enforced: false },
            ]);
            warn.mockRestore();
        });
    });

    describe('with the limits off', () => {
        it('refuses nobody and says nothing about limits', async () => {
            const stranger = from();

            const statuses = await repeat({ port: LIMITS_OFF, headers: stranger, times: LIMITS.anonymous + 3 });
            const last = await get({ port: LIMITS_OFF, headers: stranger });

            expect(statuses).toEqual(Array(LIMITS.anonymous + 3).fill(401));
            expect(last.headers['ratelimit-limit']).toBeUndefined();
            expect(last.headers['ratelimit-remaining']).toBeUndefined();
        });
    });

    describe('an installation that does not trust proxy headers', () => {
        it('ignores X-Forwarded-For: a caller cannot get a new limit by naming another address', async () => {
            const statuses = [
                ...(await repeat({ port: NO_PROXY, headers: from(), times: LIMITS.anonymous / 2 })),
                ...(await repeat({ port: NO_PROXY, headers: from(), times: LIMITS.anonymous / 2 })),
            ];

            expect(statuses).toEqual(Array(LIMITS.anonymous).fill(401));
            expect((await get({ port: NO_PROXY, headers: from() })).status).toBe(429);
        });
    });

    describe('an installation behind one proxy', () => {
        it('counts by the address the proxy added, not by the one the caller wrote in front of it', async () => {
            const real = from()['X-Forwarded-For'];
            const statuses: number[] = [];
            for (let index = 0; index < LIMITS.anonymous; index++) {
                statuses.push((await get({ port: ONE_PROXY, headers: { 'X-Forwarded-For': `${from()['X-Forwarded-For']}, ${real}` } })).status);
            }

            expect(statuses).toEqual(Array(LIMITS.anonymous).fill(401));
            expect((await get({ port: ONE_PROXY, headers: { 'X-Forwarded-For': `${from()['X-Forwarded-For']}, ${real}` } })).status).toBe(429);
            expect((await get({ port: ONE_PROXY, headers: { 'X-Forwarded-For': `${real}, ${from()['X-Forwarded-For']}` } })).status).toBe(401);
        });
    });

    describe('what an edition puts ahead of the routes', () => {
        it('is not reached by a request refused for the limit of its address or for its origin', async () => {
            const flood = from();
            const url = `http://localhost:${WITH_INTERCEPTOR}${INTERCEPTED_PATH}`;
            const statuses: number[] = [];
            for (let index = 0; index < LIMITS.ip + 5; index++) statuses.push((await api.post(url, {}, { headers: flood })).status);
            const reachedByFlood = intercepted;

            await api.post(url, {}, { headers: { ...from(), Origin: 'https://not-allowed.example' } });

            expect(statuses.filter((status) => status === 429)).toHaveLength(5);
            expect(reachedByFlood).toBe(LIMITS.ip);
            expect(intercepted).toBe(LIMITS.ip);
        });
    });

    // last in the file: the first request a worker makes may find its Redis connection not ready yet and count in memory
    describe('requests that send an email to the address they name', () => {
        const sendEmail = (args: RateLimitHttpSpecSendEmailArgs) => {
            const email = `${Date.now()}-${emails.length}-rate-limit-mail@mail.dest`;
            emails.push(email);
            const body = args.path === '/module/auth/registration' ? { email, password: PASSWORD, passwordRepeat: PASSWORD } : { email };
            return api.post(`http://localhost:${args.port ?? WORKER_A}${args.path}`, body, { headers: args.headers });
        };

        it('refuses them for an hour once an address sent the limit, whichever of them it used and on any worker', async () => {
            const headers = from();

            expect((await sendEmail({ path: '/module/auth/registration', headers })).status).toBe(200);
            expect((await sendEmail({ path: '/module/auth/send-login-code', headers, port: WORKER_B })).status).toBe(200);
            expect((await sendEmail({ path: '/module/auth/email/recovery', headers })).status).toBe(200);

            for (const path of EMAIL_PATHS) {
                const refused = await sendEmail({ path, headers, port: WORKER_B });
                expect(refused.status).toBe(429);
                expect(refused.headers['ratelimit-scope']).toBe('email');
                expect(Number(refused.headers['retry-after'])).toBeGreaterThan(3000);
            }
        });

        it('does not count them against another address', async () => {
            const greedy = from();
            for (let index = 0; index < LIMITS.email; index++) await sendEmail({ path: '/module/auth/send-login-code', headers: greedy });
            expect((await sendEmail({ path: '/module/auth/send-login-code', headers: greedy })).status).toBe(429);

            expect((await sendEmail({ path: '/module/auth/send-login-code', headers: from() })).status).toBe(200);
        });

        it('leaves the other requests of the address alone', async () => {
            const headers = from();
            for (let index = 0; index <= LIMITS.email; index++) await sendEmail({ path: '/module/auth/send-login-code', headers });

            expect((await api.get(`http://localhost:${WORKER_A}/module/auth/login-options`, { headers })).status).toBe(200);
        });

        it('only logs them in report mode', async () => {
            const headers = from();
            const statuses: number[] = [];
            for (let index = 0; index <= LIMITS.email; index++) {
                statuses.push((await sendEmail({ path: '/module/auth/send-login-code', headers, port: REPORT_ONLY })).status);
            }

            expect(statuses).toEqual(Array(LIMITS.email + 1).fill(200));
        });
    });
});
