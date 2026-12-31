import axios from 'axios';
import { createHash, randomBytes } from 'crypto';
import type { Request, Response } from 'express';
import type http from 'http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Email } from '../../../core/Email';
import { Database } from '../../../modules/db';
import type { UserDbRecord } from '../../../types/auth.types';
import AuthController from '../AuthController';
import AuthModel from '../AuthModel';

vi.mock('../../../core/Email', () => ({
    Email: {
        send: vi.fn().mockResolvedValue(true),
    },
}));

const port = 1877;
const ATTACKER_PASSWORD = 'Attacker-pass-1!';
const OWNER_PASSWORD = 'Owner-pass-1!';

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const authModel = new AuthModel();
const emails: string[] = [];
let server: http.Server;
let emailSeq = 0;

const newEmail = () => {
    const email = `prehijack-${Date.now()}-${emailSeq++}@test.dest`;
    emails.push(email);
    return email;
};

const register = async (email: string) => {
    const response = await api.post('/module/auth/registration', {
        email,
        password: ATTACKER_PASSWORD,
        passwordRepeat: ATTACKER_PASSWORD,
    });
    expect(response.status).toBe(200);
    return (await authModel.getUserByLogin(email, true)) as UserDbRecord;
};

const userOf = async (email: string) => (await authModel.getUserByLogin(email, true)) as UserDbRecord;

const passwordLogin = (email: string, password: string) => api.post('/module/auth/login', { login: email, password });

const signInByCode = async (email: string) => {
    const code = String(100000 + Math.floor(Math.random() * 900000));
    await authModel.updateLoginCode(`${code}:${Date.now()}`, email);
    return api.post('/module/auth/login-by-code', { email, code });
};

const resetPassword = async (email: string, password: string) => {
    expect((await api.post('/module/auth/email/recovery', { email })).status).toBe(200);
    const user = await userOf(email);
    return api.post('/module/auth/password/reset', {
        login: user.login,
        code: user.remind_password_code,
        password,
        passwordRepeat: password,
    });
};

describe('account pre-hijacking (cve-16)', () => {
    beforeAll(() => {
        server = new App(port).listen();
    });

    afterAll(async () => {
        server.close();
        await Database.getInstance().query('delete from tv_auth.users where email = any($1::text[])', [emails]);
    });

    it('a code sign-in confirms the email and drops the password someone else registered', async () => {
        const email = newEmail();
        await register(email);

        const victim = await signInByCode(email);
        expect(victim.status).toBe(200);
        expect(victim.data.access).toBeTruthy();

        const user = await userOf(email);
        expect(user.block).toBe(0);
        expect(user.confirm_email_code).toBeNull();
        expect((await passwordLogin(email, ATTACKER_PASSWORD)).status).toBe(400);
    });

    it('a social sign-in drops the password someone else registered', async () => {
        const email = newEmail();
        await register(email);

        const verifier = randomBytes(32).toString('base64url');
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        const req = {
            user: { email, provider: 'github' },
            appUser: { authManager: { repository: authModel } },
            query: { state: JSON.stringify({ platform: '', challenge }) },
        } as unknown as Request;
        const res = {
            redirect: vi.fn(),
            status: vi.fn().mockReturnThis(),
            send: vi.fn(),
        } as unknown as Response;
        await new AuthController().loginByProvider(req, res);

        const location = vi.mocked(res.redirect).mock.calls[0][0] as unknown as string;
        const tokens = JSON.parse(decodeURIComponent(new URL(location).searchParams.get('tokens') as string));
        expect((await api.post('/module/auth/login-by-code', { ...tokens, verifier })).status).toBe(200);

        expect((await passwordLogin(email, ATTACKER_PASSWORD)).status).toBe(400);
    });

    it('a code sign-in keeps the password of an account that is already confirmed', async () => {
        const email = newEmail();
        const user = await register(email);
        await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`);
        expect((await passwordLogin(email, ATTACKER_PASSWORD)).status).toBe(200);

        expect((await signInByCode(email)).status).toBe(200);
        expect((await passwordLogin(email, ATTACKER_PASSWORD)).status).toBe(200);
    });

    it('a password reset from the mailbox confirms the email and only the new password works', async () => {
        const email = newEmail();
        await register(email);

        const reset = await resetPassword(email, OWNER_PASSWORD);
        expect(reset.status).toBe(200);

        const user = await userOf(email);
        expect(user.block).toBe(0);
        expect(user.confirm_email_code).toBeNull();
        expect((await passwordLogin(email, OWNER_PASSWORD)).status).toBe(200);
        expect((await passwordLogin(email, ATTACKER_PASSWORD)).status).toBe(400);

        expect((await signInByCode(email)).status).toBe(200);
        expect((await passwordLogin(email, OWNER_PASSWORD)).status).toBe(200);
    });

    it('a password reset does not unblock a blocked account', async () => {
        const email = newEmail();
        await register(email);
        await Database.getInstance().query('update tv_auth.users set block = 1, confirm_email_code = null where email = $1', [email]);

        expect((await resetPassword(email, OWNER_PASSWORD)).status).toBe(200);

        expect((await userOf(email)).block).toBe(1);
        expect((await passwordLogin(email, OWNER_PASSWORD)).status).toBe(403);
    });

    it('the confirmation email tells a stranger to ignore it', async () => {
        const email = newEmail();
        const send = vi.mocked(Email.send);

        for (const language of ['ru', 'en', undefined]) {
            send.mockClear();
            const headers = language ? { 'accept-language': language } : {};
            const address = language ? email.replace('@', `-${language}@`) : email;
            if (language) emails.push(address);
            await api.post('/module/auth/registration', { email: address, password: OWNER_PASSWORD, passwordRepeat: OWNER_PASSWORD }, { headers });

            const body = JSON.stringify(send.mock.calls[0][0]);
            expect(body).toMatch(/ignore this email|проигнорируйте это письмо/);
        }
    });
});
