import axios from 'axios';
import { inArray } from 'drizzle-orm';
import type http from 'http';
import { UsersSchema } from 'taskview-db-schemas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import App from '../../../App';
import { Database } from '../../../modules/db';
import AuthModel from '../../auth/AuthModel';
import type { OrgIdSpecAuth, OrgIdSpecGetArgs, OrgIdSpecUser } from './OrganizationIdSource.integration.spec.types';

vi.mock('emailjs', () => ({
    SMTPClient: vi.fn().mockImplementation(() => ({ sendAsync: vi.fn().mockResolvedValue(true) })),
}));

// cve-19: IsOrgAdmin read the organization from the body before the query, the GET handlers behind it read only
// the query. Your own organization in the body and another one in the query passed the check for yours and
// served the other. Needs the vitest PostgreSQL.

const port = 1880;
const PASSWORD = 'user1!#Q';
const VICTIM_IBAN = 'VICTIM-IBAN-0001';
const VICTIM_CLIENT = 'Victim Client GmbH';
const ADMIN_GET_ROUTES = ['/module/billing/sellers', '/module/billing/counterparties', '/module/invoices', '/module/sso/admin/configs'];

const api = axios.create({ baseURL: `http://localhost:${port}`, validateStatus: () => true });
const bearer = (token: string): OrgIdSpecAuth => ({ headers: { Authorization: `Bearer ${token}` } });

let server: http.Server;
let victim: OrgIdSpecUser;
let mallory: OrgIdSpecUser;
let victimOrgId = 0;
let malloryOrgId = 0;

async function registerUser(name: string): Promise<OrgIdSpecUser> {
    const email = `${Date.now()}-${name}-orgid@mail.dest`;
    expect((await api.post('/module/auth/registration', { email, password: PASSWORD, passwordRepeat: PASSWORD })).status).toBe(200);
    const user = await new AuthModel().getUserByLogin(email, true);
    if (!user) throw new Error(`registered user ${email} not found`);
    expect((await api.get(`/module/auth/confirm/email/${user.confirm_email_code}/login/${user.login}`)).status).toBe(200);
    const login = await api.post('/module/auth/login', { login: email, password: PASSWORD });
    expect(login.status).toBe(200);
    return { email, auth: bearer(login.data.access) };
}

async function createOrganization(user: OrgIdSpecUser): Promise<number> {
    const response = await api.post('/module/organizations', { name: `orgid-${Date.now()}` }, user.auth);
    expect(response.status).toBe(200);
    return response.data.response.id as number;
}

// Express parses a JSON body on GET requests too
const getWithBody = (args: OrgIdSpecGetArgs) =>
    api.request({
        method: 'GET',
        url: args.url,
        params: { organizationId: args.queryOrganizationId },
        data: args.bodyOrganizationId === undefined ? undefined : { organizationId: args.bodyOrganizationId },
        ...args.auth,
    });

describe('one organization per request (cve-19)', () => {
    beforeAll(async () => {
        server = new App(port).listen();
        victim = await registerUser('victim');
        mallory = await registerUser('mallory');
        victimOrgId = await createOrganization(victim);
        malloryOrgId = await createOrganization(mallory);

        const seller = await api.post(
            '/module/billing/sellers',
            {
                organizationId: victimOrgId,
                name: 'Victim Ltd',
                legalName: 'Victim Limited',
                address: '1 Private St',
                email: 'billing@victim.test',
                phone: '+100',
                logoUrl: '',
                currencyCode: 'USD',
                bank: { bankName: 'VBank', accountNumber: 'VICTIM-ACC-0001', iban: VICTIM_IBAN, swift: 'VICTUS00', correspondentAccount: '' },
                requisites: [],
                defaultTerms: '',
                taxNote: '',
            },
            victim.auth,
        );
        expect(seller.status).toBe(200);

        const counterparty = await api.post(
            '/module/billing/counterparties',
            {
                organizationId: victimOrgId,
                kind: 'organization',
                name: 'Victim Client',
                legalName: VICTIM_CLIENT,
                address: '',
                email: 'ap@victim-client.test',
                phone: '',
                contactPerson: 'Anna',
                requisites: [],
            },
            victim.auth,
        );
        expect(counterparty.status).toBe(200);
    }, 60_000);

    afterAll(async () => {
        await api.delete(`/module/organizations/${victimOrgId}`, victim.auth);
        await api.delete(`/module/organizations/${malloryOrgId}`, mallory.auth);
        await Database.getInstance().dbDrizzle.delete(UsersSchema).where(inArray(UsersSchema.email, [victim.email, mallory.email]));
        server?.close();
    });

    it.each(ADMIN_GET_ROUTES)('%s refuses your own organization in the body and another one in the query', async (url) => {
        const response = await getWithBody({ url, auth: mallory.auth, queryOrganizationId: victimOrgId, bodyOrganizationId: malloryOrgId });

        expect(response.status).toBe(400);
        const body = JSON.stringify(response.data ?? '');
        expect(body).not.toContain(VICTIM_IBAN);
        expect(body).not.toContain(VICTIM_CLIENT);
    });

    it.each(ADMIN_GET_ROUTES)('%s still refuses another organization in the query alone', async (url) => {
        expect((await getWithBody({ url, auth: mallory.auth, queryOrganizationId: victimOrgId })).status).toBe(403);
    });

    it('serves an admin who names the organization once, or the same one in body and query', async () => {
        const queryOnly = await getWithBody({ url: '/module/billing/sellers', auth: victim.auth, queryOrganizationId: victimOrgId });
        expect(queryOnly.status).toBe(200);
        expect(JSON.stringify(queryOnly.data)).toContain(VICTIM_IBAN);

        const same = await getWithBody({
            url: '/module/billing/counterparties',
            auth: victim.auth,
            queryOrganizationId: victimOrgId,
            bodyOrganizationId: victimOrgId,
        });
        expect(same.status).toBe(200);
        expect(JSON.stringify(same.data)).toContain(VICTIM_CLIENT);
    });

    it('refuses two organizations on routes that check membership only when one is named', async () => {
        const response = await getWithBody({ url: '/module/goals', auth: mallory.auth, queryOrganizationId: victimOrgId, bodyOrganizationId: malloryOrgId });
        expect(response.status).toBe(400);
    });

    it('refuses an organization in the path that differs from the one in the body', async () => {
        const response = await api.request({
            method: 'GET',
            url: `/module/organizations/${victimOrgId}/members`,
            data: { organizationId: malloryOrgId },
            ...mallory.auth,
        });
        expect(response.status).toBe(400);
    });
});
