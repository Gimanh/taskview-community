import { afterEach, describe, expect, it } from 'vitest';
import App from '../../../App';

const NAMES = ['COMMENTS_MAX_BODY_LENGTH', 'COMMENTS_MAX_FILES', 'COMMENTS_RATE_LIMIT_PER_MINUTE'];

describe('Server startup with comment limits', () => {
    afterEach(() => {
        for (const name of NAMES) delete process.env[name];
    });

    it.each([
        ['COMMENTS_MAX_BODY_LENGTH', 'five thousand'],
        ['COMMENTS_MAX_BODY_LENGTH', '0'],
        ['COMMENTS_MAX_BODY_LENGTH', '5000.5'],
        ['COMMENTS_MAX_BODY_LENGTH', '-5000'],
        ['COMMENTS_MAX_FILES', 'many'],
        ['COMMENTS_MAX_FILES', '-1'],
        ['COMMENTS_MAX_FILES', '1e9'],
        ['COMMENTS_RATE_LIMIT_PER_MINUTE', '-1'],
        ['COMMENTS_RATE_LIMIT_PER_MINUTE', '20 per minute'],
        ['COMMENTS_RATE_LIMIT_PER_MINUTE', '1001'],
    ])('refuses to construct the app with %s=%s and names the variable', (name, value) => {
        process.env[name] = value;
        expect(() => new App(1840)).toThrow(name);
    });
});
