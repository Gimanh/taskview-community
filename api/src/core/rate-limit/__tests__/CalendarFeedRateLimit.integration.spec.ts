import axios from 'axios';
import { randomBytes } from 'crypto';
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
    CalendarFeedRateLimitAccount,
    CalendarFeedRateLimitGetArgs,
    CalendarFeedRateLimitHeaders,
    CalendarFeedRateLimitRepeatArgs,
} from './CalendarFeedRateLimit.integration.spec.types';

// The per-feed limit (scope "feed") as a calendar app meets it, and the anonymous per-address limit that
// malformed, unknown and blocked-owner feed URLs fall under. Needs the vitest PostgreSQL and the Redis of
// dev-containers-test/docker-compose.redis.yml.

const REDIS_URL = process.env.RATE_LIMIT_TEST_REDIS_URL ?? 'redis://localhost:6380';
const ENFORCE = 1876;
const REPORT_ONLY = 1877;
const PASSWORD = 'user1!#Q';
const RUN = `tv:rl:feed:${Date.now()}`;
const LIMITS = { feed: 30, anonymous: 8, user: 200, token: 50, ip: 1000 };
const ICS_PREFIX = '/module/calendar-feed/ics/';
const REDACTED_PATH = '/module/calendar-feed/ics/:token';

const api = axios.create({ validateStatus: () => true, timeout: 10_000 });
const servers: http.Server[] = [];
const emails: string[] = [];
let address = 0;

const from = (): CalendarFeedRateLimitHeaders => {
    address++;
    return { 'X-Forwarded-For': `203.0.${Math.floor(address / 250) + 113}.${(address % 250) + 1}` };
};
const randomFeedPath = () => `${ICS_PREFIX}tvc_${randomBytes(32).toString('hex')}.ics`;

async function get(args: CalendarFeedRateLimitGetArgs) {
    return api.get(`http://localhost:${args.port ?? ENFORCE}${args.path}`, { headers: args.headers });
}

async function repeat(args: CalendarFeedRateLimitRepeatArgs): Promise<number[]> {
    const statuses: number[] = [];
    for (let index = 0; index < args.times; index++) statuses.push((await get(args)).status);
    return statuses;
}

async function account(): Promise<CalendarFeedRateLimitAccount> {
    const headers = from();
    const email = `${Date.now()}-${address}-feed-rl@mail.dest`;
    emails.push(email);
    const base = `http://localhost:${ENFORCE}`;
    const registration = await api.post(`${base}/module/auth/registration`, { email, password: PASSWORD, passwordRepeat: PASSWORD }, { headers });
    expect(registration.status).toBe(200);
    const user = await new AuthModel().getUserByLogin(email, true);
    if (!user) throw new Error('registered user not found');
    await api.get(`${base}/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`, { headers });
    const login = await api.post(`${base}/module/auth/login`, { login: email, password: PASSWORD }, { headers });
    expect(login.status).toBe(200);
    const session = { ...headers, Authorization: `Bearer ${login.data.access}` };
    const created = await api.post(`${base}/module/calendar-feed`, { locale: 'en' }, { headers: session });
    expect(created.status).toBe(200);
    return { email, headers: session, feedPath: new URL(created.data.response.url).pathname };
}

function tokenOf(feedPath: string): string {
    return feedPath.slice(ICS_PREFIX.length).replace(/\.ics$/, '');
}

describe('calendar feed rate limits over HTTP (integration)', () => {
    vi.mock('emailjs', () => ({
        SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
    }));
    vi.mock('../../../core/Email', () => ({
        Email: { send: vi.fn().mockResolvedValue(true) },
    }));

    beforeAll(async () => {
        vi.stubEnv('REDIS_URL', REDIS_URL);
        vi.stubEnv('TRUST_PROXY', 'true');
        vi.stubEnv('RATE_LIMIT_FEED_PER_MINUTE', String(LIMITS.feed));
        vi.stubEnv('RATE_LIMIT_ANONYMOUS_PER_MINUTE', String(LIMITS.anonymous));
        vi.stubEnv('RATE_LIMIT_USER_PER_MINUTE', String(LIMITS.user));
        vi.stubEnv('RATE_LIMIT_TOKEN_PER_MINUTE', String(LIMITS.token));
        vi.stubEnv('RATE_LIMIT_IP_PER_MINUTE', String(LIMITS.ip));

        vi.stubEnv('RATE_LIMIT_MODE', 'enforce');
        vi.stubEnv('RATE_LIMIT_KEY_PREFIX', RUN);
        servers.push(new App(ENFORCE).listen());

        vi.stubEnv('RATE_LIMIT_MODE', 'report');
        vi.stubEnv('RATE_LIMIT_KEY_PREFIX', `${RUN}:report`);
        servers.push(new App(REPORT_ONLY).listen());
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

    describe('one valid feed', () => {
        let owner: CalendarFeedRateLimitAccount;
        const poller = from();

        beforeAll(async () => {
            owner = await account();
        }, 30_000);

        it('T-43 answers 30 requests a minute and refuses the 31st with Retry-After and the feed scope', async () => {
            expect(await repeat({ path: owner.feedPath, headers: poller, times: LIMITS.feed })).toEqual(Array(LIMITS.feed).fill(200));

            const refused = await get({ path: owner.feedPath, headers: poller });

            expect(refused.status).toBe(429);
            expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
            expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(60);
            expect(refused.headers['ratelimit-scope']).toBe('feed');
            expect(refused.headers['ratelimit-limit']).toBe(String(LIMITS.feed));
        });

        it('T-44 does not hold another feed polled from the same address to that limit', async () => {
            const other = await account();

            const answer = await get({ path: other.feedPath, headers: poller });

            expect(answer.status).toBe(200);
            expect(answer.headers['ratelimit-limit']).toBe(String(LIMITS.feed));
            expect(answer.headers['ratelimit-remaining']).toBe(String(LIMITS.feed - 1));
        });

        it('T-45 keeps counting for the owner after a regenerate: the new URL is refused too', async () => {
            const regenerated = await api.post(`http://localhost:${ENFORCE}/module/calendar-feed/regenerate`, {}, { headers: owner.headers });
            expect(regenerated.status).toBe(200);
            const newPath = new URL(regenerated.data.response.url).pathname;
            expect(newPath).not.toBe(owner.feedPath);

            const refused = await get({ path: newPath, headers: from() });

            expect(refused.status).toBe(429);
            expect(refused.headers['ratelimit-scope']).toBe('feed');
        });
    });

    describe('feed URLs that lead nowhere', () => {
        it('T-46 count against the anonymous limit of the address, which does not stop a valid feed from it', async () => {
            const feed = await account();
            const caller = from();
            const statuses: number[] = [];
            for (let index = 0; index < LIMITS.anonymous + 1; index++) {
                statuses.push((await get({ path: `${ICS_PREFIX}tvc_bad${index}.ics`, headers: caller })).status);
            }

            expect(statuses.slice(0, LIMITS.anonymous)).toEqual(Array(LIMITS.anonymous).fill(404));
            expect(statuses[LIMITS.anonymous]).toBe(429);
            const refused = await get({ path: `${ICS_PREFIX}tvc_bad-again.ics`, headers: caller });
            expect(refused.status).toBe(429);
            expect(refused.headers['ratelimit-scope']).toBe('anonymous');

            const valid = await get({ path: feed.feedPath, headers: caller });
            expect(valid.status).toBe(200);
            expect(valid.headers['ratelimit-limit']).toBe(String(LIMITS.feed));
        });

        it('T-47 unknown well-formed tokens are anonymous too: the 9th from one address is refused', async () => {
            const caller = from();
            const statuses: number[] = [];
            for (let index = 0; index < LIMITS.anonymous + 1; index++) statuses.push((await get({ path: randomFeedPath(), headers: caller })).status);

            expect(statuses).toEqual([...Array(LIMITS.anonymous).fill(404), 429]);
        });

        it('T-48 a blocked owner, an unknown token and a malformed one carry the same anonymous limit header; a valid feed carries 30', async () => {
            const blocked = await account();
            await Database.getInstance().query('UPDATE tv_auth.users SET block = 1 WHERE email = $1', [blocked.email]);
            const valid = await account();

            const answers = [
                await get({ path: blocked.feedPath, headers: from() }),
                await get({ path: randomFeedPath(), headers: from() }),
                await get({ path: `${ICS_PREFIX}tvc_xyz.ics`, headers: from() }),
            ];
            const ok = await get({ path: valid.feedPath, headers: from() });

            for (const answer of answers) {
                expect(answer.status).toBe(404);
                expect(answer.headers['ratelimit-limit']).toBe(String(LIMITS.anonymous));
                expect(answer.headers['ratelimit-remaining']).toBe(String(LIMITS.anonymous - 1));
            }
            expect(ok.status).toBe(200);
            expect(ok.headers['ratelimit-limit']).toBe(String(LIMITS.feed));
        });
    });

    describe('the rate-limit log', () => {
        it('T-49 never contains the feed token and names the feed route by a placeholder', async () => {
            const feed = await account();
            const token = tokenOf(feed.feedPath);
            const warn = vi.spyOn($logger, 'warn');
            const info = vi.spyOn($logger, 'info');
            const error = vi.spyOn($logger, 'error');

            await repeat({ path: feed.feedPath, headers: from(), times: LIMITS.feed + 2 });
            const malformedCaller = from();
            await repeat({ path: `${ICS_PREFIX}tvc_${'0'.repeat(10)}.ics`, headers: malformedCaller, times: LIMITS.anonymous + 2 });
            await repeat({ path: randomFeedPath(), headers: from(), times: 1 });

            const logged = [...warn.mock.calls, ...info.mock.calls, ...error.mock.calls].map((call) => JSON.stringify(call));
            for (const line of logged) {
                expect(line).not.toContain(token.slice(4));
                expect(line).not.toContain('tvc_');
            }
            const overLimit = warn.mock.calls.filter(([, message]) => message === '[rate-limit] over the limit').map(([details]) => details);
            expect(overLimit).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({ scope: 'feed', path: REDACTED_PATH, enforced: true }),
                    expect.objectContaining({ scope: 'anonymous', key: malformedCaller['X-Forwarded-For'], path: REDACTED_PATH, enforced: true }),
                ])
            );
            warn.mockRestore();
            info.mockRestore();
            error.mockRestore();
        });

        it('T-50 in report mode lets the feed through over the limit and still writes the redacted path', async () => {
            const feed = await account();
            const token = tokenOf(feed.feedPath);
            const warn = vi.spyOn($logger, 'warn');

            const statuses = await repeat({ port: REPORT_ONLY, path: feed.feedPath, headers: from(), times: LIMITS.feed + 3 });

            expect(statuses).toEqual(Array(LIMITS.feed + 3).fill(200));
            const reported = warn.mock.calls.filter(([, message]) => message === '[rate-limit] over the limit').map(([details]) => details);
            expect(reported).toEqual([expect.objectContaining({ scope: 'feed', path: REDACTED_PATH, enforced: false })]);
            for (const call of warn.mock.calls) expect(JSON.stringify(call)).not.toContain(token.slice(4));
            warn.mockRestore();
        });
    });
});
