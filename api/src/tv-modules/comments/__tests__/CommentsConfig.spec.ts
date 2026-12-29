import { afterEach, describe, expect, it } from 'vitest';
import { CommentsConfig } from '../CommentsConfig';

const NAMES = ['COMMENTS_MAX_BODY_LENGTH', 'COMMENTS_MAX_FILES', 'COMMENTS_RATE_LIMIT_PER_MINUTE', 'COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR'];

describe('CommentsConfig', () => {
    afterEach(() => {
        for (const name of NAMES) delete process.env[name];
    });

    it('uses the defaults when nothing is set', () => {
        expect(CommentsConfig.fromEnv()).toEqual({ maxBodyLength: 5000, maxFiles: 5, rateLimitPerMinute: 20, externalRateLimitPerHour: 30 });
    });

    it('reads the limits from the environment', () => {
        process.env.COMMENTS_MAX_BODY_LENGTH = '800';
        process.env.COMMENTS_MAX_FILES = '0';
        process.env.COMMENTS_RATE_LIMIT_PER_MINUTE = ' 3 ';
        process.env.COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR = '0';
        expect(CommentsConfig.fromEnv()).toEqual({ maxBodyLength: 800, maxFiles: 0, rateLimitPerMinute: 3, externalRateLimitPerHour: 0 });
    });

    it('treats an empty value as not set', () => {
        process.env.COMMENTS_MAX_FILES = '  ';
        expect(CommentsConfig.fromEnv().maxFiles).toBe(5);
    });

    it.each([
        ['COMMENTS_MAX_BODY_LENGTH', '0'],
        ['COMMENTS_MAX_BODY_LENGTH', 'abc'],
        ['COMMENTS_MAX_BODY_LENGTH', '100001'],
        ['COMMENTS_MAX_FILES', '-1'],
        ['COMMENTS_MAX_FILES', '2.5'],
        ['COMMENTS_MAX_FILES', '51'],
        ['COMMENTS_RATE_LIMIT_PER_MINUTE', 'many'],
        ['COMMENTS_EXTERNAL_RATE_LIMIT_PER_HOUR', '1001'],
    ])('refuses to start with %s=%s', (name, value) => {
        process.env[name] = value;
        expect(() => CommentsConfig.validateOnStartup()).toThrow(name);
    });
});
