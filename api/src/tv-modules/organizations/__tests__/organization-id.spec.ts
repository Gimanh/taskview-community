import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { resolveOrganizationId } from '../organization-id';

const request = (parts: Partial<Pick<Request, 'params' | 'body' | 'query'>>) => ({ params: {}, body: undefined, query: {}, ...parts }) as unknown as Request;

describe('resolveOrganizationId', () => {
    it('takes the organization from whichever place names it', () => {
        expect(resolveOrganizationId({ req: request({ params: { orgId: '4' } }), paramName: 'orgId' })).toEqual({ ok: true, organizationId: 4 });
        expect(resolveOrganizationId({ req: request({ body: { organizationId: 5 } }), paramName: 'orgId' })).toEqual({ ok: true, organizationId: 5 });
        expect(resolveOrganizationId({ req: request({ query: { organizationId: '6' } }), paramName: 'orgId' })).toEqual({ ok: true, organizationId: 6 });
    });

    it('accepts the same organization named in several places', () => {
        const req = request({ params: { orgId: '7' }, body: { organizationId: 7 }, query: { organizationId: '7' } });
        expect(resolveOrganizationId({ req, paramName: 'orgId' })).toEqual({ ok: true, organizationId: 7 });
    });

    it('refuses different organizations in different places', () => {
        expect(resolveOrganizationId({ req: request({ body: { organizationId: 3 }, query: { organizationId: '2' } }), paramName: 'orgId' })).toEqual({ ok: false });
        expect(resolveOrganizationId({ req: request({ params: { orgId: '2' }, body: { organizationId: 3 } }), paramName: 'orgId' })).toEqual({ ok: false });
        expect(
            resolveOrganizationId({ req: request({ params: { organizationId: '2' }, query: { organizationId: '3' } }), paramName: 'organizationId' }),
        ).toEqual({ ok: false });
    });

    it('refuses ids that are not positive integers, and a repeated query parameter', () => {
        for (const value of ['abc', '0', '-1', '1.5', ['1', '2']]) {
            expect(resolveOrganizationId({ req: request({ query: { organizationId: value } as Request['query'] }), paramName: 'orgId' })).toEqual({ ok: false });
        }
    });

    it('reports no organization when none is named', () => {
        expect(resolveOrganizationId({ req: request({ body: {} }), paramName: 'orgId' })).toEqual({ ok: true, organizationId: null });
        expect(resolveOrganizationId({ req: request({ query: { organizationId: '' } }), paramName: 'orgId' })).toEqual({ ok: true, organizationId: null });
    });
});
