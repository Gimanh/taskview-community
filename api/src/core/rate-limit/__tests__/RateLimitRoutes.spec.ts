import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import { RateLimitRoutes } from '../RateLimitRoutes';
import type { RateLimitRouteRule } from '../rate-limit.types';
import type { RateLimitRoutesSpecRequest } from './RateLimitRoutes.spec.types';

const request = (args: RateLimitRoutesSpecRequest) => ({ method: args.method, path: args.path, ip: '203.0.113.9', socket: {} }) as unknown as Request;
const scopesOf = (args: RateLimitRoutesSpecRequest) => RateLimitRoutes.matching(request(args)).map((rule) => rule.scope);

describe('RateLimitRoutes', () => {
    describe('the rules of the app', () => {
        it.each(['/module/auth/registration', '/module/auth/send-login-code', '/module/auth/email/recovery'])(
            'count a POST to %s against the emails of the address, on top of the caller',
            async (path) => {
                const [rule] = RateLimitRoutes.matching(request({ method: 'POST', path }));

                expect(rule).toMatchObject({ scope: 'email', counts: 'also' });
                expect(await rule.keyOf({ req: request({ method: 'POST', path }), res: {} as Response })).toBe('203.0.113.9');
            }
        );

        it.each(['/Module/Auth/Registration', '/module/auth/registration/', '/module//auth/send-login-code'])('match %s the way the router does', (path) => {
            expect(scopesOf({ method: 'POST', path })).toEqual(['email']);
        });

        it.each([
            ['GET', '/module/auth/registration'],
            ['POST', '/module/auth/login'],
            ['POST', '/module/auth/registration/extra'],
            ['POST', '/module/auth/login-by-code'],
        ])('leave %s %s to the common limits', (method, path) => {
            expect(scopesOf({ method, path })).toEqual([]);
        });

        it('count a calendar link against its account instead of the address', () => {
            const path = `/module/calendar-feed/ics/tvc_${'a1'.repeat(32)}.ics`;

            expect(RateLimitRoutes.matching(request({ method: 'GET', path }))).toEqual([expect.objectContaining({ scope: 'feed', counts: 'instead' })]);
            expect(scopesOf({ method: 'HEAD', path })).toEqual(['feed']);
            expect(scopesOf({ method: 'POST', path })).toEqual([]);
            expect(scopesOf({ method: 'GET', path: '/module/calendar-feed' })).toEqual([]);
            expect(scopesOf({ method: 'GET', path: '/module/calendar-feed/icsx/file.ics' })).toEqual([]);
        });
    });

    describe('a rule an edition adds', () => {
        const rule: RateLimitRouteRule = { prefix: '/module/spec-edition', scope: 'user', counts: 'instead', keyOf: () => 'spec' };
        RateLimitRoutes.add(rule);
        RateLimitRoutes.add(rule);

        it('applies to every method when it names none, and is there once however often it was added', () => {
            for (const method of ['GET', 'POST', 'DELETE']) {
                expect(RateLimitRoutes.matching(request({ method, path: '/module/spec-edition/things' }))).toEqual([rule]);
            }
        });

        it('covers its prefix itself and what is below it, not a path that only starts the same', () => {
            expect(scopesOf({ method: 'GET', path: '/module/spec-edition' })).toEqual(['user']);
            expect(scopesOf({ method: 'GET', path: '/module/spec-editions' })).toEqual([]);
        });
    });
});
