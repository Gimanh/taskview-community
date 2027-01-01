import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RateLimitConfigReader } from '../RateLimitConfig';

describe('RateLimitConfigReader', () => {
    it('enforces generous limits per minute when nothing is configured', () => {
        const config = RateLimitConfigReader.fromEnv({});

        expect(config).toEqual({
            mode: 'enforce',
            limits: { ip: 6000, anonymous: 300, user: 1200, token: 600, feed: 30, email: 10 },
            windows: { ip: 60, anonymous: 60, user: 60, token: 60, feed: 60, email: 3600 },
            keyPrefix: 'tv:rl',
            workers: 2,
            redisUrl: null,
        });
    });

    it('reads the mode, the limits, the Redis address and the key prefix', () => {
        const config = RateLimitConfigReader.fromEnv({
            RATE_LIMIT_MODE: ' Report ',
            RATE_LIMIT_IP_PER_MINUTE: '100',
            RATE_LIMIT_ANONYMOUS_PER_MINUTE: '10',
            RATE_LIMIT_USER_PER_MINUTE: '50',
            RATE_LIMIT_TOKEN_PER_MINUTE: '20',
            RATE_LIMIT_EMAIL_PER_HOUR: '3',
            RATE_LIMIT_KEY_PREFIX: 'custom',
            REDIS_URL: ' redis://redis:6379 ',
        });

        expect(config.mode).toBe('report');
        expect(config.limits).toEqual({ ip: 100, anonymous: 10, user: 50, token: 20, feed: 30, email: 3 });
        expect(config.keyPrefix).toBe('custom');
        expect(config.redisUrl).toBe('redis://redis:6379');
    });

    it.each([
        ['RATE_LIMIT_MODE', 'strict'],
        ['RATE_LIMIT_USER_PER_MINUTE', '0'],
        ['RATE_LIMIT_USER_PER_MINUTE', '-5'],
        ['RATE_LIMIT_TOKEN_PER_MINUTE', '1.5'],
        ['RATE_LIMIT_EMAIL_PER_HOUR', '0'],
        ['RATE_LIMIT_ANONYMOUS_PER_MINUTE', 'many'],
        ['RATE_LIMIT_IP_PER_MINUTE', '10k'],
        ['RATE_LIMIT_FEED_PER_MINUTE', '0'],
        ['RATE_LIMIT_FEED_PER_MINUTE', '-1'],
        ['RATE_LIMIT_FEED_PER_MINUTE', 'abc'],
    ])('refuses to start with %s=%s and names the variable', (name, value) => {
        expect(() => RateLimitConfigReader.fromEnv({ [name]: value })).toThrow(name);
    });

    it('T-41 holds one calendar feed to 30 requests a minute unless RATE_LIMIT_FEED_PER_MINUTE says otherwise', () => {
        expect(RateLimitConfigReader.fromEnv({}).limits.feed).toBe(30);
        expect(RateLimitConfigReader.fromEnv({ RATE_LIMIT_FEED_PER_MINUTE: '5' }).limits.feed).toBe(5);
        expect(RateLimitConfigReader.fromEnv({ RATE_LIMIT_FEED_PER_MINUTE: ' 45 ' }).limits.feed).toBe(45);
        expect(RateLimitConfigReader.fromEnv({ RATE_LIMIT_FEED_PER_MINUTE: '5' }).limits.anonymous).toBe(300);
    });

    it('takes the number of workers from PM2_INSTANCES the way the PM2 config does', () => {
        expect(RateLimitConfigReader.fromEnv({ PM2_INSTANCES: '4' }).workers).toBe(4);
        expect(RateLimitConfigReader.fromEnv({ PM2_INSTANCES: 'max' }).workers).toBe(os.cpus().length);
        expect(RateLimitConfigReader.fromEnv({ PM2_INSTANCES: '0' }).workers).toBe(2);
        expect(RateLimitConfigReader.fromEnv({ PM2_INSTANCES: 'lots' }).workers).toBe(2);
    });

    it.each(['redis:6379', 'http://redis:6379', 'not an address'])('refuses to start with REDIS_URL=%s and names the variable', (value) => {
        expect(() => RateLimitConfigReader.fromEnv({ REDIS_URL: value })).toThrow('REDIS_URL');
    });

    it('accepts a Redis address with TLS and with a password, and does not repeat the password in an error', () => {
        expect(RateLimitConfigReader.fromEnv({ REDIS_URL: 'rediss://:secret@redis.internal:6380/2' }).redisUrl).toBe('rediss://:secret@redis.internal:6380/2');
        let message = '';
        try {
            RateLimitConfigReader.fromEnv({ REDIS_URL: 'http://:secret@redis:6379' });
        } catch (error) {
            message = (error as Error).message;
        }
        expect(message).toContain('REDIS_URL');
        expect(message).not.toContain('secret');
    });

    describe('at startup', () => {
        afterEach(() => {
            vi.unstubAllEnvs();
            vi.restoreAllMocks();
        });

        it('warns that every worker counts for itself when REDIS_URL is not set', () => {
            vi.stubEnv('RATE_LIMIT_MODE', 'enforce');
            vi.stubEnv('REDIS_URL', '');
            vi.stubEnv('PM2_INSTANCES', '4');
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            vi.spyOn(console, 'log').mockImplementation(() => undefined);

            RateLimitConfigReader.validateOnStartup();

            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls[0][0]).toContain('REDIS_URL is not set');
            expect(warn.mock.calls[0][0]).toContain('1/4');
        });

        it('does not warn about Redis when REDIS_URL is set', () => {
            vi.stubEnv('RATE_LIMIT_MODE', 'enforce');
            vi.stubEnv('REDIS_URL', 'redis://redis:6379');
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

            RateLimitConfigReader.validateOnStartup();

            expect(warn).not.toHaveBeenCalled();
            expect(log.mock.calls[0][0]).toContain('[rate-limit] enforce');
        });

        it('says that requests are not limited when the mode is off, and nothing about Redis', () => {
            vi.stubEnv('RATE_LIMIT_MODE', 'off');
            vi.stubEnv('REDIS_URL', '');
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            RateLimitConfigReader.validateOnStartup();

            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls[0][0]).toContain('RATE_LIMIT_MODE=off');
        });

        it('stops the start on a malformed value', () => {
            vi.stubEnv('RATE_LIMIT_USER_PER_MINUTE', 'many');

            expect(() => RateLimitConfigReader.validateOnStartup()).toThrow('RATE_LIMIT_USER_PER_MINUTE');
        });
    });
});
