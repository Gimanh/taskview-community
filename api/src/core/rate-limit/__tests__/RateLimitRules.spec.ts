import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { RateLimitRules } from '../RateLimitRules';
import type { RateLimitRulesSpecRequest } from './RateLimitRules.spec.types';

function request(args: RateLimitRulesSpecRequest): Request {
    return {
        method: args.method ?? 'GET',
        path: args.path ?? '/module/goals',
        body: args.body,
        ip: args.ip === null ? undefined : (args.ip ?? '203.0.113.7'),
        socket: { remoteAddress: args.socketAddress === null ? undefined : (args.socketAddress ?? '203.0.113.7') },
        rateLimitCaller: args.namedByEdition,
        appUser:
            args.identified === false
                ? undefined
                : {
                      getApiTokenId: () => args.tokenId,
                      getUserData: () => (args.userId === undefined ? undefined : { id: args.userId }),
                      getHasActiveToken: () => args.sessionActive ?? false,
                  },
    } as unknown as Request;
}

describe('RateLimitRules', () => {
    describe('cost of a request', () => {
        it('is 1 for an ordinary request', () => {
            expect(RateLimitRules.costOf(request({}))).toBe(1);
            expect(RateLimitRules.costOf(request({ method: 'PATCH', path: '/module/tasks', body: { id: 1 } }))).toBe(1);
        });

        it('grows with the number of tasks of a bulk operation: one more for every ten', () => {
            const bulk = (count: number) =>
                request({ method: 'POST', path: '/module/tasks/bulk', body: { taskIds: Array.from({ length: count }, (_, index) => index + 1) } });

            expect(RateLimitRules.costOf(bulk(1))).toBe(2);
            expect(RateLimitRules.costOf(bulk(10))).toBe(2);
            expect(RateLimitRules.costOf(bulk(11))).toBe(3);
            expect(RateLimitRules.costOf(bulk(100))).toBe(11);
        });

        it('stays 1 for a bulk request without a list of tasks and for another method on that path', () => {
            expect(RateLimitRules.costOf(request({ method: 'POST', path: '/module/tasks/bulk', body: { taskIds: 'all' } }))).toBe(1);
            expect(RateLimitRules.costOf(request({ method: 'POST', path: '/module/tasks/bulk' }))).toBe(1);
            expect(RateLimitRules.costOf(request({ method: 'GET', path: '/module/tasks/bulk', body: { taskIds: [1, 2, 3] } }))).toBe(1);
        });
        it.each(['/module/tasks/bulk/', '/module/tasks/BULK', '/module/tasks//bulk', '/Module/Tasks///Bulk/'])('is the same for %s, whatever the case and the number of slashes', (path) => {
            const taskIds = Array.from({ length: 100 }, (_, index) => index + 1);

            expect(RateLimitRules.costOf(request({ method: 'POST', path, body: { taskIds } }))).toBe(11);
        });

        it('is no more for a list longer than the operation accepts than for the longest valid one', () => {
            const bulk = (count: number) => request({ method: 'POST', path: '/module/tasks/bulk', body: { taskIds: Array(count).fill(1) } });

            expect(RateLimitRules.costOf(bulk(101))).toBe(11);
            expect(RateLimitRules.costOf(bulk(20_000))).toBe(11);
        });

        it('stays 1 for an empty list of tasks and for a body that is not an object', () => {
            expect(RateLimitRules.costOf(request({ method: 'POST', path: '/module/tasks/bulk', body: { taskIds: [] } }))).toBe(1);
            expect(RateLimitRules.costOf(request({ method: 'POST', path: '/module/tasks/bulk', body: 'taskIds' }))).toBe(1);
            expect(RateLimitRules.costOf(request({ method: 'POST', path: '/module/tasks/bulk', body: null }))).toBe(1);
        });
    });

    describe('the address of a request', () => {
        it('is the one the proxy settings resolved, else the one of the connection, else a common placeholder', () => {
            expect(RateLimitRules.addressOf(request({ ip: '198.51.100.9', socketAddress: '10.0.0.1' }))).toBe('198.51.100.9');
            expect(RateLimitRules.addressOf(request({ ip: null, socketAddress: '10.0.0.1' }))).toBe('10.0.0.1');
            expect(RateLimitRules.addressOf(request({ ip: null, socketAddress: null }))).toBe('unknown');
        });
    });

    describe('the address of an IPv6 request', () => {
        it.each([
            ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
            ['2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
            ['2001:0DB8:0001:0002::1', '2001:db8:1:2::/64'],
            ['2001:db8:1:2::', '2001:db8:1:2::/64'],
            ['2001:db8::1', '2001:db8:0:0::/64'],
            ['::1', '0:0:0:0::/64'],
            ['fe80::1%eth0', 'fe80:0:0:0::/64'],
            ['64:ff9b::192.0.2.33', '64:ff9b:0:0::/64'],
        ])('%s is its /64 network, %s: every address of it is one caller', (ip, network) => {
            expect(RateLimitRules.addressOf(request({ ip }))).toBe(network);
        });

        it('keeps the networks of different clients apart', () => {
            expect(RateLimitRules.addressOf(request({ ip: '2001:db8:1:2::1' }))).not.toBe(RateLimitRules.addressOf(request({ ip: '2001:db8:1:3::1' })));
        });

        it.each([
            ['::ffff:198.51.100.9', '198.51.100.9'],
            ['::FFFF:c633:6409', '198.51.100.9'],
            ['0:0:0:0:0:ffff:198.51.100.9', '198.51.100.9'],
        ])('%s is the IPv4 address %s it stands for', (ip, address) => {
            expect(RateLimitRules.addressOf(request({ ip }))).toBe(address);
        });

        it('is used for a caller without a session as well', () => {
            expect(RateLimitRules.callerOf(request({ ip: '2001:db8:1:2:3:4:5:6', identified: false }))).toEqual({ scope: 'anonymous', key: '2001:db8:1:2::/64' });
        });
    });

    describe('the owner of an API token', () => {
        it('is counted as well, apart from the sessions of that user', () => {
            expect(RateLimitRules.tokenOwnerOf(request({ tokenId: 17, userId: 5, sessionActive: true }))).toEqual({ scope: 'user', key: 'tokens:5' });
            expect(RateLimitRules.tokenOwnerOf(request({ tokenId: 18, userId: 5, sessionActive: true }))).toEqual({ scope: 'user', key: 'tokens:5' });
        });

        it('is nobody for a request without a token', () => {
            expect(RateLimitRules.tokenOwnerOf(request({ userId: 5, sessionActive: true }))).toBeNull();
            expect(RateLimitRules.tokenOwnerOf(request({ identified: false }))).toBeNull();
            expect(RateLimitRules.tokenOwnerOf(request({ tokenId: 17 }))).toBeNull();
        });
    });

    describe('who a request counts against', () => {
        it('is the caller an edition identified by a session of its own, when the app itself knows none', () => {
            const customer = { scope: 'user', key: 'portal:9' } as const;

            expect(RateLimitRules.callerOf(request({ namedByEdition: customer }))).toEqual(customer);
            expect(RateLimitRules.callerOf(request({ namedByEdition: customer, userId: 5, sessionActive: true }))).toEqual({ scope: 'user', key: '5' });
            expect(RateLimitRules.callerOf(request({ namedByEdition: customer, tokenId: 17 }))).toEqual({ scope: 'token', key: '17' });
        });

        it('is the address when the caller was not identified at all', () => {
            expect(RateLimitRules.callerOf(request({ ip: '198.51.100.3', identified: false }))).toEqual({ scope: 'anonymous', key: '198.51.100.3' });
        });

        it('is the API token when the request came with one, not the user who owns it', () => {
            expect(RateLimitRules.callerOf(request({ tokenId: 17, userId: 5, sessionActive: true }))).toEqual({ scope: 'token', key: '17' });
        });

        it('is the user of an active session', () => {
            expect(RateLimitRules.callerOf(request({ userId: 5, sessionActive: true }))).toEqual({ scope: 'user', key: '5' });
        });

        it('is the address when there is no session, or the session is no longer active', () => {
            expect(RateLimitRules.callerOf(request({ ip: '198.51.100.1' }))).toEqual({ scope: 'anonymous', key: '198.51.100.1' });
            expect(RateLimitRules.callerOf(request({ ip: '198.51.100.2', userId: 5, sessionActive: false }))).toEqual({
                scope: 'anonymous',
                key: '198.51.100.2',
            });
        });
    });

    describe('routes with authentication of their own', () => {
        it.each([
            '/module/integrations/webhook/github',
            '/module/integrations/webhook/gitlab',
            '/module/messaging/telegram/webhook',
            '/module/messaging/slack/commands',
            '/module/files/content/some-signed-token',
            '/scim/v2/Users',
        ])('%s is one', (path) => {
            expect(RateLimitRules.hasOwnAuth(request({ path }))).toBe(true);
        });

        it.each(['/SCIM/v2/Users', '/module/files/Content/some-signed-token', '/Module/Integrations/Webhook/github'])('%s is one too: the router ignores the case', (path) => {
            expect(RateLimitRules.hasOwnAuth(request({ path }))).toBe(true);
        });

        it.each(['/module/auth/login', '/module/files/goal/5', '/module/integrations', '/module/messaging/slack/oauth/start'])('%s is not', (path) => {
            expect(RateLimitRules.hasOwnAuth(request({ path }))).toBe(false);
        });
    });

    describe('T-42 the path written to the log (SEC-25)', () => {
        const token = `tvc_${'a1'.repeat(32)}`;
        const redacted = '/module/calendar-feed/ics/:token';

        it.each([
            `/module/calendar-feed/ics/${token}.ics`,
            `/MODULE/Calendar-Feed/ICS/${token}.ics`,
            `/module/calendar-feed/ics/${token}.ics/`,
            '/module/calendar-feed/ics/tvc_xyz.ics',
            `/module/calendar-feed/ics/${'f'.repeat(10_000)}`,
        ])('hides the feed token of %s', (path) => {
            expect(RateLimitRules.loggedPathOf(request({ path }))).toBe(redacted);
        });

        it.each([`/module//calendar-feed/ics/${token}.ics`, `/module/calendar-feed//ics/${token}.ics`, `/module/calendar-feed/ics//${token}.ics`])(
            'never writes the token of a spelling the router does not take either: %s',
            (path) => {
                const logged = RateLimitRules.loggedPathOf(request({ path }));
                expect(logged).not.toContain(token.slice(4));
                expect(logged).not.toContain('tvc_');
            }
        );

        it.each(['/module/calendar-feed', '/module/calendar-feed/regenerate', '/module/goals', '/module/tasks/bulk'])('leaves %s as it is', (path) => {
            expect(RateLimitRules.loggedPathOf(request({ path }))).toBe(path);
        });
    });
});
