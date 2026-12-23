import type { Request } from 'express';
import { isIPv6 } from 'node:net';
import {
    RATE_LIMIT_COST_RULES,
    RATE_LIMIT_IPV4_MAPPED_PREFIX,
    RATE_LIMIT_IPV6_HEXTETS,
    RATE_LIMIT_IPV6_NETWORK_HEXTETS,
    RATE_LIMIT_OWN_AUTH_PREFIXES,
    RATE_LIMIT_REDACTED_PATH_PREFIXES,
    RATE_LIMIT_REDACTED_PATH_SUFFIX,
    RATE_LIMIT_TOKEN_OWNER_KEY_PREFIX,
} from './rate-limit.config';
import type { RateLimitCaller } from './rate-limit.types';

export class RateLimitRules {
    static costOf(req: Request): number {
        const path = RateLimitRules.pathOf(req);
        const rule = RATE_LIMIT_COST_RULES.find((candidate) => candidate.method === req.method && candidate.path === path);
        return rule ? rule.cost(req) : 1;
    }

    static hasOwnAuth(req: Request): boolean {
        const path = RateLimitRules.pathOf(req);
        return RATE_LIMIT_OWN_AUTH_PREFIXES.some((prefix) => path.startsWith(prefix));
    }

    static callerOf(req: Request): RateLimitCaller {
        const user = req.appUser;
        const tokenId = user?.getApiTokenId();
        if (tokenId !== undefined) return { scope: 'token', key: String(tokenId) };

        const userId = user?.getUserData()?.id;
        if (userId !== undefined && user?.getHasActiveToken()) return { scope: 'user', key: String(userId) };

        if (req.rateLimitCaller) return req.rateLimitCaller;

        return { scope: 'anonymous', key: RateLimitRules.addressOf(req) };
    }

    static tokenOwnerOf(req: Request): RateLimitCaller | null {
        const user = req.appUser;
        if (user?.getApiTokenId() === undefined) return null;
        const ownerId = user.getUserData()?.id;
        return ownerId === undefined ? null : { scope: 'user', key: `${RATE_LIMIT_TOKEN_OWNER_KEY_PREFIX}${ownerId}` };
    }

    static pathOf(req: Request): string {
        const path = req.path.toLowerCase().replace(/\/{2,}/g, '/');
        return path.length > 1 ? path.replace(/\/$/, '') : path;
    }

    static loggedPathOf(req: Request): string {
        const path = RateLimitRules.pathOf(req);
        const prefix = RATE_LIMIT_REDACTED_PATH_PREFIXES.find((candidate) => path.startsWith(candidate));
        return prefix ? `${prefix}${RATE_LIMIT_REDACTED_PATH_SUFFIX}` : req.path;
    }

    static addressOf(req: Request): string {
        const address = req.ip ?? req.socket.remoteAddress ?? 'unknown';
        return isIPv6(address) ? RateLimitRules.networkOf(address) : address;
    }

    private static networkOf(address: string): string {
        const [head, tail] = address.split('%')[0].toLowerCase().split('::');
        const before = RateLimitRules.hextetsOf(head);
        const after = tail === undefined ? [] : RateLimitRules.hextetsOf(tail);
        const hextets = [...before, ...Array<number>(RATE_LIMIT_IPV6_HEXTETS - before.length - after.length).fill(0), ...after];

        if (RATE_LIMIT_IPV4_MAPPED_PREFIX.every((hextet, index) => hextets[index] === hextet)) {
            const [high, low] = hextets.slice(RATE_LIMIT_IPV4_MAPPED_PREFIX.length);
            return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
        }
        const network = hextets.slice(0, RATE_LIMIT_IPV6_NETWORK_HEXTETS).map((hextet) => hextet.toString(16));
        return `${network.join(':')}::/${RATE_LIMIT_IPV6_NETWORK_HEXTETS * 16}`;
    }

    private static hextetsOf(part: string): number[] {
        if (part === '') return [];
        return part.split(':').flatMap((group) => {
            if (!group.includes('.')) return [parseInt(group, 16)];
            const [first, second, third, fourth] = group.split('.').map(Number);
            return [(first << 8) | second, (third << 8) | fourth];
        });
    }
}
