import { createHash } from 'crypto';
import { safeEqual } from '../../utils/crypto';
import type { HandoffLoginCodeArgs, LoginHandoffState, ParsedLoginCode, VerifierMatchArgs } from '../../types/auth.types';

// base64url of a SHA-256 digest
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * A login code handed over by redirect after SSO or a social sign-in is bound to the browser that started the
 * sign-in: that browser keeps a random verifier and sent only its SHA-256 as the challenge. Whoever opens the
 * redirect link elsewhere has no verifier, so the code does not sign them in (login CSRF).
 */
export function readHandoffChallenge(value: unknown): string | null {
    return typeof value === 'string' && CHALLENGE_PATTERN.test(value) ? value : null;
}

/** platform and challenge carried through the OAuth state or the SSO relay state */
export function readHandoffState(raw: unknown): LoginHandoffState {
    if (typeof raw !== 'string' || raw === '') return { platform: '', challenge: null };
    try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        return {
            platform: typeof parsed.platform === 'string' ? parsed.platform : '',
            challenge: readHandoffChallenge(parsed.challenge),
        };
    } catch {
        return { platform: '', challenge: null };
    }
}

export function handoffLoginCode(args: HandoffLoginCodeArgs): string {
    return `${args.code}:${args.challenge}`;
}

/** remember_token is "code:issuedAt" for a code sent by e-mail and "code:issuedAt:challenge" for a handed-over one */
export function parseLoginCode(stored: string): ParsedLoginCode | null {
    const parts = stored.split(':');
    if (parts.length !== 2 && parts.length !== 3) return null;
    const challenge = parts.length === 3 ? readHandoffChallenge(parts[2]) : null;
    if (parts.length === 3 && !challenge) return null;
    return { code: parts[0], issuedAt: parts[1] ? Number(parts[1]) : null, challenge };
}

export function verifierMatches(args: VerifierMatchArgs): boolean {
    if (typeof args.verifier !== 'string' || args.verifier.length < 43 || args.verifier.length > 128) return false;
    const digest = createHash('sha256').update(args.verifier).digest('base64url');
    return safeEqual(digest, args.challenge);
}
