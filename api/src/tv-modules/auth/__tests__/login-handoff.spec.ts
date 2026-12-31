import { createHash, randomBytes } from 'crypto';
import { describe, expect, it } from 'vitest';
import { handoffLoginCode, parseLoginCode, readHandoffChallenge, readHandoffState, verifierMatches } from '../login-handoff';

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');

describe('login handoff', () => {
    it('accepts only a SHA-256 in base64url as the challenge', () => {
        expect(readHandoffChallenge(challenge)).toBe(challenge);
        for (const value of [undefined, null, '', 'short', `${challenge}x`, `${challenge.slice(0, 42)}=`, 42]) {
            expect(readHandoffChallenge(value)).toBeNull();
        }
    });

    it('reads platform and challenge from a state, and nothing from a broken one', () => {
        expect(readHandoffState(JSON.stringify({ platform: 'mobile', challenge }))).toEqual({ platform: 'mobile', challenge });
        expect(readHandoffState(JSON.stringify({ platform: 'web' }))).toEqual({ platform: 'web', challenge: null });
        expect(readHandoffState('{not json')).toEqual({ platform: '', challenge: null });
        expect(readHandoffState(undefined)).toEqual({ platform: '', challenge: null });
    });

    it('tells a code sent by e-mail from a handed-over one', () => {
        expect(parseLoginCode('abc123:1700000000000')).toEqual({ code: 'abc123', issuedAt: 1700000000000, challenge: null });
        expect(parseLoginCode(handoffLoginCode({ code: 'abc123:1700000000000', challenge }))).toEqual({
            code: 'abc123',
            issuedAt: 1700000000000,
            challenge,
        });
        expect(parseLoginCode('abc123')).toBeNull();
        expect(parseLoginCode('abc123:1:not-a-challenge')).toBeNull();
        expect(parseLoginCode(`abc123:1:${challenge}:x`)).toBeNull();
    });

    it('matches only the verifier whose SHA-256 is the challenge', () => {
        expect(verifierMatches({ challenge, verifier })).toBe(true);
        expect(verifierMatches({ challenge, verifier: randomBytes(32).toString('base64url') })).toBe(false);
        expect(verifierMatches({ challenge, verifier: challenge })).toBe(false);
        expect(verifierMatches({ challenge, verifier: undefined })).toBe(false);
        expect(verifierMatches({ challenge, verifier: 'x'.repeat(200) })).toBe(false);
    });
});
