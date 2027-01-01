import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import { startStallingReceiver } from '../../../utils/__tests__/stalling-receiver'
import type { StallingReceiver } from '../../../utils/__tests__/stalling-receiver.types'
import { SsoController } from '../SsoController'
import { checkSsoDomainHttpFile } from '../sso.utils'

// cve-21: an SSO fetch that got a non-OK status returned without reading the body, so a server that never finishes
// it kept the connection open until the timeout.
describe('SSO fetches release the connection on a non-OK status', () => {
    let receiver: StallingReceiver

    beforeEach(async () => {
        process.env.SSO_ALLOW_PRIVATE_URLS = 'true'
        receiver = await startStallingReceiver(404)
    })

    afterEach(async () => {
        delete process.env.SSO_ALLOW_PRIVATE_URLS
        await receiver.close()
    })

    it('SAML metadata import', async () => {
        const res = { status: vi.fn().mockReturnThis(), tvJson: vi.fn().mockReturnThis() }
        const req = { query: { url: receiver.url('/metadata') } }

        await new SsoController().parseMetadata(req as unknown as Request, res as unknown as Response)

        expect(res.status).toHaveBeenCalledWith(400)
        expect(receiver.requests()).toBe(1)
        await expect.poll(() => receiver.openConnections(), { timeout: 1000 }).toBe(0)
    })

    it('domain verification by a file', async () => {
        const domain = new URL(receiver.url('/')).host

        expect(await checkSsoDomainHttpFile({ domain, token: 'token' })).toBe(false)

        expect(receiver.requests()).toBe(1)
        await expect.poll(() => receiver.openConnections(), { timeout: 1000 }).toBe(0)
    })
})
