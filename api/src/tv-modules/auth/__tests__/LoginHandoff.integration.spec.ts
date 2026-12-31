import axios from 'axios';
import { createHash, randomBytes } from 'crypto';
import { inArray, like } from 'drizzle-orm';
import type { Request, Response } from 'express';
import type http from 'http';
import { OrganizationsSchema, SsoConfigsSchema, UsersSchema, type SsoConfigsSchemaTypeForSelect } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import { SsoController } from '../../sso/SsoController';
import AuthController from '../AuthController';
import AuthModel from '../AuthModel';
import type {
    HandoffSpecBinding,
    HandoffSpecRedirect,
    HandoffSpecSocialArgs,
    HandoffSpecSsoArgs,
    HandoffSpecTokens,
} from './LoginHandoff.integration.spec.types';

// cve-20: the login code handed over by redirect after SSO or a social sign-in worked in any browser, so a link
// sent by someone else signed the victim into the sender's account. The code is now bound to a verifier kept by
// the browser that started the sign-in. Only the identity provider's answer is faked. Needs the vitest PostgreSQL.

const idp = vi.hoisted(() => ({ email: '' }));
vi.mock('../../sso/providers/provider-factory', () => ({
    createSsoProvider: () => ({ handleCallback: async () => ({ email: idp.email, externalId: `idp-${idp.email}` }) }),
}));
vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

const port = 1881;
const run = `${Date.now() % 1e8}${Math.floor(Math.random() * 100)}`;
const DOMAIN = `handoff${run}.example`;
const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const db = () => Database.getInstance().dbDrizzle;
const authModel = new AuthModel();
let server: http.Server;
let seq = 0;
let ownerId = 0;
let orgId = 0;
let config: SsoConfigsSchemaTypeForSelect;

const nextEmail = (label: string) => `${label}-${run}-${seq++}@${DOMAIN}`;

function binding(): HandoffSpecBinding {
    const verifier = randomBytes(32).toString('base64url');
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

const stateFor = (b: HandoffSpecBinding, platform = '') => JSON.stringify({ platform, challenge: b.challenge });

function capture() {
    const result = { location: '' };
    const res = {
        redirect: vi.fn((url: string) => {
            result.location = url;
        }),
        status: vi.fn().mockReturnThis(),
        send: vi.fn(),
        tvJson: vi.fn(),
    };
    return { res: res as unknown as Response, result };
}

function parseRedirect(location: string): HandoffSpecRedirect {
    const url = new URL(location.replace('taskview://', 'http://taskview-app/'));
    const tokens = url.searchParams.get('tokens');
    return {
        location,
        tokens: tokens ? (JSON.parse(tokens) as HandoffSpecTokens) : null,
        error: url.searchParams.get('sso_error'),
    };
}

async function socialSignIn(args: HandoffSpecSocialArgs): Promise<HandoffSpecRedirect> {
    const req = {
        user: { email: args.email, provider: 'github' },
        appUser: { authManager: { repository: authModel } },
        query: args.state !== undefined && !args.stateInBody ? { state: args.state } : {},
        body: args.state !== undefined && args.stateInBody ? { state: args.state } : {},
    } as unknown as Request;
    const { res, result } = capture();
    await new AuthController().loginByProvider(req, res);
    return parseRedirect(result.location);
}

async function ssoSignIn(args: HandoffSpecSsoArgs): Promise<HandoffSpecRedirect> {
    idp.email = args.email;
    const req = {
        params: { configId: String(config.id) },
        body: args.relay !== undefined && !args.viaOidcState ? { RelayState: args.relay } : {},
        query: args.relay !== undefined && args.viaOidcState ? { state: JSON.stringify({ csrf: 'checked-by-provider', relay: args.relay }) } : {},
    };
    const { res, result } = capture();
    await new SsoController().handleCallback(req as unknown as Request, res);
    return parseRedirect(result.location);
}

const redeem = (tokens: HandoffSpecTokens, verifier?: string) =>
    api.post('/module/auth/login-by-code', verifier === undefined ? tokens : { ...tokens, verifier });

describe('login codes handed over by redirect are bound to the browser that started the sign-in (cve-20)', () => {
    beforeAll(async () => {
        server = new App(port).listen();
        const [owner] = await db()
            .insert(UsersSchema)
            .values({ login: `handoff-owner-${run}`, email: `owner-${run}@owner-handoff.example`, password: 'not-used' })
            .returning({ id: UsersSchema.id });
        ownerId = owner.id;
        const [org] = await db().insert(OrganizationsSchema).values({ name: `handoff-${run}`, slug: `handoff-${run}`, ownerId }).returning();
        orgId = org.id;
        [config] = await db()
            .insert(SsoConfigsSchema)
            .values({
                organizationId: orgId,
                protocol: 'saml',
                displayName: `handoff-${run}`,
                emailDomainRestriction: DOMAIN,
                domainVerifiedAt: new Date(),
                scimEnabled: 0,
                defaultOrgRole: 'member',
            })
            .returning();
    });

    afterAll(async () => {
        server?.close();
        await db().delete(OrganizationsSchema).where(inArray(OrganizationsSchema.id, [orgId]));
        await db().delete(UsersSchema).where(like(UsersSchema.email, `%@${DOMAIN}`));
        await db().delete(UsersSchema).where(inArray(UsersSchema.id, [ownerId]));
    });

    describe('social sign-in', () => {
        it('signs in only with the verifier of the browser that started it, and only once', async () => {
            const own = binding();
            const redirect = await socialSignIn({ email: nextEmail('social'), state: stateFor(own) });
            expect(redirect.location.startsWith(`${process.env.APP_URL}/login?tokens=`)).toBe(true);
            const tokens = redirect.tokens as HandoffSpecTokens;

            expect((await redeem(tokens)).status).toBe(400);
            expect((await redeem(tokens, binding().verifier)).status).toBe(400);

            const signedIn = await redeem(tokens, own.verifier);
            expect(signedIn.status).toBe(200);
            expect(signedIn.data.access).toBeTruthy();
            expect((await redeem(tokens, own.verifier)).status).toBe(400);
        });

        it('a link opened by someone else does not sign them in (the reported attack)', async () => {
            const attacker = binding();
            const tokens = (await socialSignIn({ email: nextEmail('attacker'), state: stateFor(attacker) })).tokens as HandoffSpecTokens;

            const victimBrowser = await redeem(tokens);
            expect(victimBrowser.status).toBe(400);
            expect(victimBrowser.data.access).toBeUndefined();
        });

        it('refuses a sign-in that was not bound, before any account is created', async () => {
            const email = nextEmail('unbound');
            for (const state of [undefined, JSON.stringify({ platform: 'web' }), JSON.stringify({ platform: 'web', challenge: 'short' })]) {
                const redirect = await socialSignIn({ email, state });
                expect(redirect.error).toBe('outdated_client');
                expect(redirect.tokens).toBeNull();
            }
            expect(await authModel.getUserByLogin(email, true)).toBe(false);
        });

        it('hands the code to the mobile app, and reads the state Apple posts in the body', async () => {
            const own = binding();
            const mobile = await socialSignIn({ email: nextEmail('mobile'), state: stateFor(own, 'mobile') });
            expect(mobile.location.startsWith('taskview://login?tokens=')).toBe(true);
            expect((await redeem(mobile.tokens as HandoffSpecTokens, own.verifier)).status).toBe(200);

            const apple = binding();
            const posted = await socialSignIn({ email: nextEmail('apple'), state: stateFor(apple), stateInBody: true });
            expect((await redeem(posted.tokens as HandoffSpecTokens, apple.verifier)).status).toBe(200);
        });
    });

    describe('SSO', () => {
        it('binds the code through the SAML relay state', async () => {
            const own = binding();
            const redirect = await ssoSignIn({ email: nextEmail('saml'), relay: stateFor(own) });
            expect(redirect.error).toBeNull();
            const tokens = redirect.tokens as HandoffSpecTokens;

            expect((await redeem(tokens)).status).toBe(400);
            expect((await redeem(tokens, own.verifier)).status).toBe(200);
        });

        it('binds the code through the relay inside the OIDC state, and sends the mobile app its link', async () => {
            const own = binding();
            const redirect = await ssoSignIn({ email: nextEmail('oidc'), relay: stateFor(own, 'mobile'), viaOidcState: true });
            expect(redirect.location.startsWith('taskview://login?tokens=')).toBe(true);
            expect((await redeem(redirect.tokens as HandoffSpecTokens, binding().verifier)).status).toBe(400);
        });

        it('refuses an SSO sign-in that was not bound', async () => {
            const redirect = await ssoSignIn({ email: nextEmail('sso-unbound'), relay: JSON.stringify({ platform: '' }) });
            expect(redirect.error).toBe('outdated_client');
            expect(redirect.tokens).toBeNull();

            expect((await ssoSignIn({ email: nextEmail('sso-none') })).error).toBe('outdated_client');
        });
    });

    describe('code sent by e-mail', () => {
        it('still signs in with the code alone, as typed into the form', async () => {
            const email = nextEmail('magic');
            expect((await api.post('/module/auth/send-login-code', { email })).status).toBe(200);
            const user = await authModel.getUserByLogin(email, true);
            const code = (user && user.remember_token ? user.remember_token : '').split(':')[0];

            const signedIn = await redeem({ code, email });
            expect(signedIn.status).toBe(200);
            expect(signedIn.data.access).toBeTruthy();
        });
    });
});
