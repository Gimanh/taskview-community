import axios from 'axios';
import type { MessageHeaders } from 'emailjs';
import type http from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Email } from '../../../core/Email';
import { Database } from '../../../modules/db';
import type { UserDbRecord } from '../../../types/auth.types';
import AuthModel from '../AuthModel';

vi.mock('../../../core/Email', () => ({
    Email: {
        send: vi.fn().mockResolvedValue(true),
    },
}));

const port = 1882;
const PASSWORD = 'user1!#Q';
const INJECTED_LOGIN = '"><a href=//e.co/v>Unlock</a><i x="';

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const authModel = new AuthModel();
const emails: string[] = [];
let server: http.Server;

const newEmail = () => {
    const email = `reg-inject-${Date.now()}-${emails.length}@test.dest`;
    emails.push(email);
    return email;
};

const sentBodies = () => vi.mocked(Email.send).mock.calls.map(([message]) => {
        const attachment = (message as MessageHeaders).attachment;
        return String((Array.isArray(attachment) ? attachment[0] : attachment)?.data ?? '');
    });

const register = (body: Record<string, unknown>) =>
    api.post('/module/auth/registration', { password: PASSWORD, passwordRepeat: PASSWORD, ...body });

// cve-22: registration took any login and put it unescaped into the HTML of the confirmation email, so anyone could
// make the instance send their markup to any address. The password reset email did the same with a stored login.
describe('logins in confirmation and password reset emails (cve-22)', () => {
    beforeAll(() => {
        server = new App(port).listen();
    });

    beforeEach(() => {
        vi.mocked(Email.send).mockClear();
    });

    afterAll(async () => {
        server.close();
        await Database.getInstance().query('delete from tv_auth.users where email = any($1::text[])', [emails]);
    });

    it('refuses a login with markup and sends nothing', async () => {
        const email = newEmail();

        const response = await register({ email, login: INJECTED_LOGIN });

        expect(response.status).toBe(400);
        expect(Email.send).not.toHaveBeenCalled();
        expect(await authModel.getUserByLogin(email, true)).toBeFalsy();
    });

    it.each(['ab', 'a'.repeat(51), 'with space', 'кириллица', 'a/b', 'a%2Fb'])('refuses the login %j', async (login) => {
        const response = await register({ email: newEmail(), login });

        expect(response.status).toBe(400);
        expect(Email.send).not.toHaveBeenCalled();
    });

    it('accepts a plain login, lowercases it and puts it into the confirmation link', async () => {
        const email = newEmail();

        const response = await register({ email, login: 'Alice.Smith_1-x' });

        expect(response.status).toBe(200);
        const user = (await authModel.getUserByLogin(email, true)) as UserDbRecord;
        expect(user.login).toBe('alice.smith_1-x');
        expect(sentBodies().join('\n')).toContain(`/confirm/email/${user.confirm_email_code}/login/alice.smith_1-x`);
    });

    it('generates a login when none is given', async () => {
        const email = newEmail();

        expect((await register({ email })).status).toBe(200);

        expect(((await authModel.getUserByLogin(email, true)) as UserDbRecord).login).toMatch(/^[a-z0-9]{7}$/);
    });

    it.each([
        ['a body that is not an object', 'not json'],
        ['an email that is not a string', { email: ['x@test.dest'] }],
        ['a password shorter than 6', { password: '12345', passwordRepeat: '12345' }],
        ['a login that is not a string', { login: { $ne: '' } }],
    ])('answers 400 to %s', async (_, body) => {
        const response =
            typeof body === 'string'
                ? await api.post('/module/auth/registration', body, { headers: { 'content-type': 'text/plain' } })
                : await register({ email: newEmail(), ...body });

        expect(response.status).toBe(400);
        expect(Email.send).not.toHaveBeenCalled();
    });

    it('escapes a stored login with markup in the password reset link', async () => {
        // A login from an identity provider (SSO preferred_username) is not limited to the registration rules
        const email = newEmail();
        expect((await register({ email })).status).toBe(200);
        await Database.getInstance().query('update tv_auth.users set login = $1 where email = $2', [INJECTED_LOGIN, email]);
        vi.mocked(Email.send).mockClear();

        expect((await api.post('/module/auth/email/recovery', { email })).status).toBe(200);
        await vi.waitFor(() => expect(Email.send).toHaveBeenCalledTimes(1));

        const body = sentBodies()[0];
        expect(body).not.toContain('<a href=//e.co');
        expect(body).not.toContain('"><');
        expect(body).toContain(`&login=${encodeURIComponent(INJECTED_LOGIN)}"`);
    });
});
