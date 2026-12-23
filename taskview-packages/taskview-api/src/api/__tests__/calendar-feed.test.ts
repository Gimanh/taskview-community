import axios from 'axios'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { API_URL, initApi } from './init-api'
import { openTestDb } from './test-db'
import {
  authHeaders,
  decodeJwt,
  setPassword,
  signInWithPassword,
  signJwt,
} from './auth-test-helpers'
import type { AuthTestContext } from './auth-test-helpers.types'
import { clientFor } from './start-test-helpers'
import {
  FEED_ENDPOINTS,
  FEED_STATE_KEYS,
  FEED_TOKEN_RE,
  FEED_URL_RE,
  bearer,
  dbFeed,
  deleteOAuthClients,
  enableFeed,
  feedUser,
  fetchIcs,
  getFeedState,
  manage,
  mintOAuthToken,
  setBlock,
  sha256,
  stateOf,
  updateFeed,
  waitUntil,
} from './calendar-feed-test-helpers'

/**
 * The management endpoints of the calendar subscription feed (A1..A5 of plan §2.3) and the
 * hooks that turn the feed off. Every case makes fresh users; the feed rows go with the users'
 * organization cleanup or stay behind on accounts nobody else uses.
 */
const ctx = {} as AuthTestContext
const oauthClients: string[] = []
const PASSWORD = 'Feed-pass-1!'
const NEW_PASSWORD = 'Feed-pass-2!'
const T = 30_000

beforeAll(async () => {
  const init = await initApi()
  ctx.ownerApi = init.$tvApi
  ctx.db = await openTestDb()
  const org = await ctx.ownerApi.organizations.create({ name: `Calendar feed mgmt org ${Date.now()}` })
  ctx.orgId = org.id
})

afterAll(async () => {
  await deleteOAuthClients({ db: ctx.db, clientIds: oauthClients })
  await ctx.ownerApi.organizations.delete(ctx.orgId).catch(() => {})
  await ctx.db.end()
})

const user = (prefix = 'cfm') => feedUser({ ctx, prefix })

function tokenOf(url: string): string {
  const match = url.match(FEED_TOKEN_RE)
  if (!match) throw new Error(`No feed token in ${url}`)
  return match[0]
}

async function icsStatus(url: string): Promise<number> {
  return (await fetchIcs({ url })).status
}

async function rowSnapshot(userId: number): Promise<string> {
  return JSON.stringify(await dbFeed({ db: ctx.db, userId }))
}

describe('calendar feed management: who may call it', () => {
  it('T-58 refuses every endpoint without a session', async () => {
    for (const endpoint of FEED_ENDPOINTS) {
      const res = await manage({ method: endpoint.method, path: endpoint.path, data: endpoint.data })
      expect(res.status, endpoint.name).toBe(401)
    }
  }, T)

  it('T-59 refuses every endpoint with an unrestricted API token of the same user, and changes nothing', async () => {
    const withoutFeed = await user()
    const withFeed = await user()
    await enableFeed({ user: withFeed })
    const before = await rowSnapshot(withFeed.id)

    for (const owner of [withoutFeed, withFeed]) {
      const created = await owner.api.apiTokens.create({ name: `cf ${Date.now()}`, allowedPermissions: [], allowedGoalIds: [] })
      expect(created?.token).toMatch(/^tvk_/)
      for (const endpoint of FEED_ENDPOINTS) {
        const res = await manage({ method: endpoint.method, path: endpoint.path, data: endpoint.data, authorization: bearer(created!.token) })
        expect(res.status, `${endpoint.name} via tvk_`).toBe(403)
      }
    }

    expect(await dbFeed({ db: ctx.db, userId: withoutFeed.id })).toBeNull()
    expect(await rowSnapshot(withFeed.id)).toBe(before)
  }, T)

  it('T-60 refuses every endpoint with an OAuth (tvo_) token', async () => {
    const owner = await user()
    await enableFeed({ user: owner })
    const before = await rowSnapshot(owner.id)
    const oauth = await mintOAuthToken({ db: ctx.db, user: owner })
    oauthClients.push(oauth.clientId)

    for (const endpoint of FEED_ENDPOINTS) {
      const res = await manage({ method: endpoint.method, path: endpoint.path, data: endpoint.data, authorization: bearer(oauth.accessToken) })
      expect(res.status, `${endpoint.name} via tvo_`).toBe(403)
    }
    expect(await rowSnapshot(owner.id)).toBe(before)
  }, T)

  it('T-61 refuses a blocked user and an expired session token', async () => {
    const blocked = await user()
    await setBlock({ db: ctx.db, userId: blocked.id, block: 1 })
    try {
      expect((await manage({ method: 'get', authorization: bearer(blocked.access) })).status).toBe(401)
      expect((await manage({ method: 'post', authorization: bearer(blocked.access), data: { locale: 'en' } })).status).toBe(401)
      expect(await dbFeed({ db: ctx.db, userId: blocked.id })).toBeNull()
    } finally {
      await setBlock({ db: ctx.db, userId: blocked.id, block: 0 })
    }

    const owner = await user()
    const { id, userData } = decodeJwt(owner.access)
    const expired = signJwt({ payload: { id, userData, typ: 'access' }, expiresIn: -10 })
    expect((await manage({ method: 'get', authorization: bearer(expired) })).status).toBe(401)
  }, T)

  it('T-165 every management answer, allowed or refused, carries Cache-Control: no-store', async () => {
    const owner = await user()
    const created = await owner.api.apiTokens.create({ name: `cf ${Date.now()}`, allowedPermissions: [], allowedGoalIds: [] })
    const callers = [
      { label: 'no session', authorization: undefined },
      { label: 'tvk_', authorization: bearer(created!.token) },
      { label: 'session', authorization: bearer(owner.access) },
    ]
    for (const caller of callers) {
      for (const endpoint of FEED_ENDPOINTS) {
        const res = await manage({ method: endpoint.method, path: endpoint.path, data: endpoint.data, authorization: caller.authorization })
        expect(res.headers['cache-control'], `${endpoint.name} ${caller.label} ${res.status}`).toBe('no-store')
      }
    }
    const invalid = await manage({ method: 'patch', data: { scope: 'nope' }, authorization: bearer(owner.access) })
    expect(invalid.status).toBe(400)
    expect(invalid.headers['cache-control']).toBe('no-store')
  }, T)

  it('T-62 does not accept the refresh cookie in place of the Authorization header', async () => {
    const owner = await user()
    await enableFeed({ user: owner })
    const before = await rowSnapshot(owner.id)
    const cookie = { Cookie: `taskview-refresh=${owner.refresh}` }

    expect((await manage({ method: 'post', data: { locale: 'en' }, headers: cookie })).status).toBe(401)
    expect((await manage({ method: 'delete', headers: cookie })).status).toBe(401)
    expect(await rowSnapshot(owner.id)).toBe(before)
  }, T)

  it('T-63 has no state-changing GET', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })
    const before = await rowSnapshot(owner.id)

    expect((await manage({ method: 'get', path: '/regenerate', authorization: bearer(owner.access) })).status).toBe(404)
    const res = await manage({ method: 'get', authorization: bearer(owner.access), params: { turnOff: '1', scope: 'visible' } })
    expect(stateOf(res)).toEqual(state)
    expect(await rowSnapshot(owner.id)).toBe(before)
    expect(await icsStatus(state.url)).toBe(200)
  }, T)

  it('T-64 does not accept the feed token as a bearer', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })
    const feedToken = tokenOf(state.url)

    const dashboard = await axios.get(`${API_URL}/module/about/dashboard`, authHeaders(feedToken))
    expect(dashboard.status).toBe(401)
    expect((await manage({ method: 'get', authorization: bearer(feedToken) })).status).toBe(401)
  }, T)
})

describe('calendar feed management: response shape', () => {
  it('T-65 answers the defaults when the user never made a feed', async () => {
    const owner = await user()

    const res = await manage({ method: 'get', authorization: bearer(owner.access) })

    expect(res.status).toBe(200)
    expect(res.data).toEqual({
      response: {
        enabled: false,
        url: null,
        scope: 'assigned',
        includeCompleted: false,
        locale: 'en',
        createdAt: null,
        lastAccessedAt: null,
      },
    })
  }, T)

  it('T-66 creates a feed and returns exactly the seven public keys', async () => {
    const owner = await user()

    const state = stateOf(await manage({ method: 'post', authorization: bearer(owner.access), data: { locale: 'en' } }))

    expect(Object.keys(state).sort()).toEqual(FEED_STATE_KEYS)
    expect(state.enabled).toBe(true)
    expect(state.url).toMatch(FEED_URL_RE)
    expect(state.createdAt).not.toBeNull()
    expect(new Date(state.createdAt!).toISOString()).toBeTruthy()
    expect(state.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
    expect(state.lastAccessedAt).toBeNull()
  }, T)

  it('T-67 keeps the same seven keys on regenerate, update and turn off, and never echoes the stored secret', async () => {
    const owner = await user()
    const created = await manage({ method: 'post', authorization: bearer(owner.access), data: { locale: 'en' } })
    const row = (await dbFeed({ db: ctx.db, userId: owner.id }))!

    const regenerated = await manage({ method: 'post', path: '/regenerate', authorization: bearer(owner.access) })
    const rowAfterRegenerate = (await dbFeed({ db: ctx.db, userId: owner.id }))!
    const updated = await manage({ method: 'patch', authorization: bearer(owner.access), data: { scope: 'visible', includeCompleted: true } })
    const turnedOff = await manage({ method: 'delete', authorization: bearer(owner.access) })

    for (const res of [regenerated, updated, turnedOff]) {
      expect(Object.keys(stateOf(res)).sort()).toEqual(FEED_STATE_KEYS)
    }
    expect(stateOf(turnedOff)).toEqual({
      enabled: false,
      url: null,
      scope: 'visible',
      includeCompleted: true,
      locale: 'en',
      createdAt: null,
      lastAccessedAt: null,
    })
    const bodies = [created, regenerated, updated, turnedOff].map((res) => JSON.stringify(res.data)).join('\n')
    for (const secret of [row.token_hash!, row.token_encrypted!, rowAfterRegenerate.token_hash!, rowAfterRegenerate.token_encrypted!]) {
      expect(bodies).not.toContain(secret)
    }
    expect(bodies).not.toContain('tokenHash')
    expect(bodies).not.toContain('tokenEncrypted')
    expect(bodies).not.toContain('userId')
  }, T)
})

describe('calendar feed management: the secret at rest', () => {
  it('T-68 stores the SHA-256 of the token and an encrypted copy, never the token itself', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })
    const token = tokenOf(state.url)

    const row = (await dbFeed({ db: ctx.db, userId: owner.id }))!

    expect(row.token_hash).toBe(sha256(token))
    expect(row.token_encrypted).not.toBe(token)
    expect(row.token_encrypted).not.toContain(token)
    expect(row.token_encrypted).not.toContain(token.slice(4))
    for (const value of Object.values(row)) {
      expect(value).not.toBe(token)
    }
  }, T)

  it('T-69 enforces one feed per user, a unique hash, the cascade and the check constraints in the schema', async () => {
    const constraints = await ctx.db.query<{ conname: string, contype: string, columns: string[], confdeltype: string, foreign_table: string | null }>(
      `select c.conname, c.contype, c.confdeltype,
              array(select a.attname from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any(c.conkey))::text[] as columns,
              c.confrelid::regclass::text as foreign_table
         from pg_constraint c
        where c.conrelid = 'tv_auth.calendar_feeds'::regclass`
    )
    const byType = (type: string) => constraints.rows.filter((row) => row.contype === type)

    expect(byType('p').map((row) => row.columns)).toEqual([['user_id']])
    expect(byType('u').map((row) => row.columns)).toContainEqual(['token_hash'])
    const fk = byType('f')
    expect(fk).toHaveLength(1)
    expect(fk[0].columns).toEqual(['user_id'])
    expect(fk[0].foreign_table).toBe('tv_auth.users')
    expect(fk[0].confdeltype).toBe('c')
    expect(byType('c').map((row) => row.conname)).toEqual(expect.arrayContaining([
      'calendar_feeds_scope_check',
      'calendar_feeds_locale_check',
      'calendar_feeds_token_check',
    ]))

    const owner = await user()
    const insertError = async (sql: string, values: unknown[]) => {
      const error = await ctx.db.query(sql, values).then(() => null, (err: { code?: string }) => err)
      return error?.code
    }
    expect(await insertError('insert into tv_auth.calendar_feeds (user_id, token_hash) values ($1, $2)', [owner.id, 'a'.repeat(64)])).toBe('23514')
    expect(await insertError(`insert into tv_auth.calendar_feeds (user_id, scope) values ($1, 'all')`, [owner.id])).toBe('23514')
    expect(await insertError(`insert into tv_auth.calendar_feeds (user_id, locale) values ($1, 'fr')`, [owner.id])).toBe('23514')
    expect(await dbFeed({ db: ctx.db, userId: owner.id })).toBeNull()
  }, T)

  it('T-70 shows the same link on every read', async () => {
    const owner = await user()
    const created = await enableFeed({ user: owner })

    expect((await getFeedState(owner.access)).url).toBe(created.url)
    expect((await getFeedState(owner.access)).url).toBe(created.url)
  }, T)
})

describe('calendar feed management: input validation', () => {
  const badCreates: Array<[string, unknown, Record<string, string>?]> = [
    ['an empty object', {}],
    ['an unknown locale', { locale: 'fr' }],
    ['a lower-case pt-br', { locale: 'pt-br' }],
    ['an empty locale', { locale: '' }],
    ['a number', { locale: 123 }],
    ['null', { locale: null }],
    ['a 10,000 character locale', { locale: 'x'.repeat(10000) }],
    ['a JSON array', []],
  ]

  it('T-71 refuses a create body that is missing, malformed or of the wrong type with 400', async () => {
    const owner = await user()

    const missing = await manage({ method: 'post', authorization: bearer(owner.access) })
    expect(missing.status, 'no body').toBe(400)

    for (const [name, data] of badCreates) {
      const res = await manage({ method: 'post', authorization: bearer(owner.access), data })
      expect(res.status, name).toBe(400)
      expect(typeof res.data, name).toBe('string')
    }

    const jsonString = await manage({ method: 'post', authorization: bearer(owner.access), data: '"en"', headers: { 'Content-Type': 'application/json' } })
    expect(jsonString.status, 'a JSON string').toBe(400)
    const malformed = await manage({ method: 'post', authorization: bearer(owner.access), data: '{"locale":', headers: { 'Content-Type': 'application/json' } })
    expect(malformed.status, 'malformed JSON').toBe(400)
    const plain = await manage({ method: 'post', authorization: bearer(owner.access), data: '{"locale":"en"}', headers: { 'Content-Type': 'text/plain' } })
    expect(plain.status, 'text/plain').toBe(400)

    expect(await dbFeed({ db: ctx.db, userId: owner.id })).toBeNull()
  }, T)

  it('T-72 ignores every extra key of a create body', async () => {
    const owner = await user()
    const other = await user()

    const res = await manage({
      method: 'post',
      authorization: bearer(owner.access),
      data: { locale: 'en', scope: 'visible', includeCompleted: true, userId: other.id, tokenHash: 'x', enabled: false },
    })

    expect(res.status).toBe(200)
    const row = (await dbFeed({ db: ctx.db, userId: owner.id }))!
    expect(row.user_id).toBe(owner.id)
    expect(row.scope).toBe('assigned')
    expect(row.include_completed).toBe(false)
    expect(row.token_hash).not.toBe('x')
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(await dbFeed({ db: ctx.db, userId: other.id })).toBeNull()
  }, T)

  it('T-73 refuses an update body that is empty, malformed or of the wrong type, and leaves the row as it was', async () => {
    const owner = await user()
    await enableFeed({ user: owner })
    const before = await rowSnapshot(owner.id)
    const bad: Array<[string, unknown]> = [
      ['an empty object', {}],
      ['scope all', { scope: 'all' }],
      ['an empty scope', { scope: '' }],
      ['an upper-case scope', { scope: 'VISIBLE' }],
      ['a null scope', { scope: null }],
      ['includeCompleted as a string', { includeCompleted: 'true' }],
      ['includeCompleted as a number', { includeCompleted: 1 }],
      ['includeCompleted null', { includeCompleted: null }],
      ['an unknown locale', { locale: 'xx' }],
      ['a 10,000 character scope', { scope: 'x'.repeat(10000) }],
    ]

    for (const [name, data] of bad) {
      const res = await manage({ method: 'patch', authorization: bearer(owner.access), data })
      expect(res.status, name).toBe(400)
    }
    const malformed = await manage({ method: 'patch', authorization: bearer(owner.access), data: '{"scope":', headers: { 'Content-Type': 'application/json' } })
    expect(malformed.status, 'malformed JSON').toBe(400)

    expect(await rowSnapshot(owner.id)).toBe(before)
  }, T)

  it('T-74 updates only the settings, whatever else the body carries', async () => {
    const owner = await user()
    const other = await user()
    const state = await enableFeed({ user: owner })
    await enableFeed({ user: other })
    const before = (await dbFeed({ db: ctx.db, userId: owner.id }))!
    const otherBefore = await rowSnapshot(other.id)

    const res = await manage({
      method: 'patch',
      authorization: bearer(owner.access),
      data: {
        scope: 'visible',
        userId: other.id,
        tokenHash: 'x',
        tokenEncrypted: 'y',
        createdAt: '2000-01-01',
        tokenCreatedAt: '2000-01-01',
        lastAccessedAt: '2000-01-01',
        enabled: false,
      },
    })

    expect(stateOf(res).scope).toBe('visible')
    const after = (await dbFeed({ db: ctx.db, userId: owner.id }))!
    expect(after.scope).toBe('visible')
    for (const column of ['user_id', 'token_hash', 'token_encrypted', 'token_created_at', 'last_accessed_at', 'created_at'] as const) {
      expect(JSON.stringify(after[column]), column).toBe(JSON.stringify(before[column]))
    }
    expect(stateOf(res).enabled).toBe(true)
    expect(await icsStatus(state.url)).toBe(200)
    expect(await rowSnapshot(other.id)).toBe(otherBefore)
  }, T)

  it('T-75 makes a new random link on regenerate whatever token the body suggests', async () => {
    const owner = await user()
    const created = await enableFeed({ user: owner })
    const suggested = `tvc_${'0'.repeat(64)}`

    const res = await manage({ method: 'post', path: '/regenerate', authorization: bearer(owner.access), data: { token: suggested } })

    const state = stateOf(res)
    expect(state.url).toMatch(FEED_URL_RE)
    expect(state.url).not.toContain(suggested)
    expect(state.url).not.toBe(created.url)
  }, T)
})

describe('calendar feed management: state transitions', () => {
  it('T-76 serves the link right after it is created', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })

    expect(await icsStatus(state.url)).toBe(200)
  }, T)

  it('T-77 regenerate kills the old URL at once and the new one works', async () => {
    const owner = await user()
    const first = await enableFeed({ user: owner })
    await fetchIcs({ url: first.url })

    const second = stateOf(await manage({ method: 'post', path: '/regenerate', authorization: bearer(owner.access) }))

    expect(second.url).toMatch(FEED_URL_RE)
    expect(second.url).not.toBe(first.url)
    expect(await icsStatus(first.url)).toBe(404)
    expect(await icsStatus(second.url!)).toBe(200)
    expect(second.lastAccessedAt).toBeNull()
    expect(second.createdAt).not.toBeNull()
    expect(new Date(second.createdAt!).getTime()).toBeGreaterThanOrEqual(new Date(first.createdAt!).getTime())
    expect(second.createdAt).not.toBe(first.createdAt)
  }, T)

  it('T-78 turn off kills the URL at once and keeps the row with its settings', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })
    await updateFeed({ access: owner.access, data: { scope: 'visible', includeCompleted: true } })

    stateOf(await manage({ method: 'delete', authorization: bearer(owner.access) }))

    expect(await icsStatus(state.url)).toBe(404)
    const read = await getFeedState(owner.access)
    expect(read.enabled).toBe(false)
    expect(read.url).toBeNull()
    const row = (await dbFeed({ db: ctx.db, userId: owner.id }))!
    expect(row).not.toBeNull()
    expect(row.token_hash).toBeNull()
    expect(row.token_encrypted).toBeNull()
    expect(row.token_created_at).toBeNull()
    expect(row.scope).toBe('visible')
    expect(row.include_completed).toBe(true)
  }, T)

  it('T-79 turn off is idempotent and does not create a row for a user without one', async () => {
    const owner = await user()
    await enableFeed({ user: owner })

    const first = stateOf(await manage({ method: 'delete', authorization: bearer(owner.access) }))
    const second = stateOf(await manage({ method: 'delete', authorization: bearer(owner.access) }))
    expect(second).toEqual(first)

    const fresh = await user()
    const res = stateOf(await manage({ method: 'delete', authorization: bearer(fresh.access) }))
    expect(res).toEqual({
      enabled: false,
      url: null,
      scope: 'assigned',
      includeCompleted: false,
      locale: 'en',
      createdAt: null,
      lastAccessedAt: null,
    })
    expect(await dbFeed({ db: ctx.db, userId: fresh.id })).toBeNull()
  }, T)

  it('T-80 refuses a second create while the feed is on with 409 and an empty body', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })
    const before = (await dbFeed({ db: ctx.db, userId: owner.id }))!

    const res = await manage({ method: 'post', authorization: bearer(owner.access), data: { locale: 'en' } })

    expect(res.status).toBe(409)
    expect(res.data).toBe('')
    expect((await dbFeed({ db: ctx.db, userId: owner.id }))!.token_hash).toBe(before.token_hash)
    expect((await getFeedState(owner.access)).url).toBe(state.url)
    expect(await icsStatus(state.url)).toBe(200)
  }, T)

  it('T-81 creates a new link after turn off and keeps the earlier settings', async () => {
    const owner = await user()
    const first = await enableFeed({ user: owner })
    await updateFeed({ access: owner.access, data: { scope: 'visible', includeCompleted: true } })
    const second = stateOf(await manage({ method: 'post', path: '/regenerate', authorization: bearer(owner.access) }))
    stateOf(await manage({ method: 'delete', authorization: bearer(owner.access) }))

    const third = stateOf(await manage({ method: 'post', authorization: bearer(owner.access), data: { locale: 'ru' } }))

    expect(third.enabled).toBe(true)
    expect(third.url).toMatch(FEED_URL_RE)
    expect([first.url, second.url]).not.toContain(third.url)
    expect(third.scope).toBe('visible')
    expect(third.includeCompleted).toBe(true)
    expect(third.locale).toBe('ru')
  }, T)

  it('T-82 answers 404 with an empty body to regenerate and update while the feed is off or was never made', async () => {
    const off = await user()
    await enableFeed({ user: off })
    stateOf(await manage({ method: 'delete', authorization: bearer(off.access) }))
    const never = await user()

    for (const owner of [off, never]) {
      const regenerate = await manage({ method: 'post', path: '/regenerate', authorization: bearer(owner.access) })
      const update = await manage({ method: 'patch', authorization: bearer(owner.access), data: { scope: 'visible' } })
      expect(regenerate.status).toBe(404)
      expect(regenerate.data).toBe('')
      expect(update.status).toBe(404)
      expect(update.data).toBe('')
    }
    expect(await dbFeed({ db: ctx.db, userId: never.id })).toBeNull()
    expect((await dbFeed({ db: ctx.db, userId: off.id }))!.token_hash).toBeNull()
  }, T)

  it('T-83 keeps the link when a setting changes', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })
    const before = (await dbFeed({ db: ctx.db, userId: owner.id }))!

    const updated = await updateFeed({ access: owner.access, data: { includeCompleted: true } })

    expect(updated.url).toBe(state.url)
    expect(updated.includeCompleted).toBe(true)
    expect((await dbFeed({ db: ctx.db, userId: owner.id }))!.token_hash).toBe(before.token_hash)
  }, T)
})

describe('calendar feed management: concurrency', () => {
  it('T-84 lets exactly one of five parallel creates through', async () => {
    const owner = await user()

    const responses = await Promise.all(Array.from({ length: 5 }, () =>
      manage({ method: 'post', authorization: bearer(owner.access), data: { locale: 'en' } })))

    expect(responses.map((res) => res.status).sort()).toEqual([200, 409, 409, 409, 409])
    const rows = await ctx.db.query('select token_hash from tv_auth.calendar_feeds where user_id = $1', [owner.id])
    expect(rows.rowCount).toBe(1)
    const winner = stateOf(responses.find((res) => res.status === 200)!)
    expect(rows.rows[0].token_hash).toBe(sha256(tokenOf(winner.url!)))
    expect(await icsStatus(winner.url!)).toBe(200)
  }, T)

  it('T-85 leaves exactly one working link after two parallel regenerates', async () => {
    const owner = await user()
    const original = await enableFeed({ user: owner })

    const [a, b] = await Promise.all([
      manage({ method: 'post', path: '/regenerate', authorization: bearer(owner.access) }),
      manage({ method: 'post', path: '/regenerate', authorization: bearer(owner.access) }),
    ])

    const urls = [stateOf(a).url!, stateOf(b).url!]
    expect(urls[0]).not.toBe(urls[1])
    const statuses = await Promise.all(urls.map(icsStatus))
    expect(statuses.sort()).toEqual([200, 404])
    expect(await icsStatus(original.url)).toBe(404)
    const working = urls[(await icsStatus(urls[0])) === 200 ? 0 : 1]
    expect((await dbFeed({ db: ctx.db, userId: owner.id }))!.token_hash).toBe(sha256(tokenOf(working)))
  }, T)

  it('T-86 keeps the row consistent when regenerate and turn off race', async () => {
    const owner = await user()
    const original = await enableFeed({ user: owner })

    const [regenerated] = await Promise.all([
      manage({ method: 'post', path: '/regenerate', authorization: bearer(owner.access) }),
      manage({ method: 'delete', authorization: bearer(owner.access) }),
    ])

    expect(await icsStatus(original.url)).toBe(404)
    const final = await getFeedState(owner.access)
    const candidates = regenerated.status === 200 ? [stateOf(regenerated).url!] : []
    const working = (await Promise.all(candidates.map(icsStatus))).filter((status) => status === 200).length
    expect(working).toBe(final.enabled ? 1 : 0)
    expect([200, 404]).toContain(regenerated.status)
    const row = (await dbFeed({ db: ctx.db, userId: owner.id }))!
    const nulls = [row.token_hash, row.token_encrypted, row.token_created_at].filter((value) => value === null).length
    expect([0, 3]).toContain(nulls)
  }, T)

  it('T-87 keeps both settings when two updates race', async () => {
    const owner = await user()
    await enableFeed({ user: owner })

    await Promise.all([
      updateFeed({ access: owner.access, data: { scope: 'visible' } }),
      updateFeed({ access: owner.access, data: { includeCompleted: true } }),
    ])

    const row = (await dbFeed({ db: ctx.db, userId: owner.id }))!
    expect(row.scope).toBe('visible')
    expect(row.include_completed).toBe(true)
  }, T)
})

describe('calendar feed management: another user', () => {
  it('T-88 never touches the row of a user whose id is put in the body or the query', async () => {
    const a = await user()
    const b = await user()
    const aState = await enableFeed({ user: a })
    await enableFeed({ user: b })
    const aBefore = await rowSnapshot(a.id)

    await updateFeed({ access: b.access, data: { scope: 'visible', userId: a.id } })
    stateOf(await manage({ method: 'patch', authorization: bearer(b.access), params: { userId: String(a.id) }, data: { includeCompleted: true } }))
    stateOf(await manage({ method: 'delete', authorization: bearer(b.access), data: { userId: a.id } }))
    stateOf(await manage({ method: 'delete', authorization: bearer(b.access), params: { userId: String(a.id) } }))

    const bRow = (await dbFeed({ db: ctx.db, userId: b.id }))!
    expect(bRow.scope).toBe('visible')
    expect(bRow.include_completed).toBe(true)
    expect(bRow.token_hash).toBeNull()
    expect(await rowSnapshot(a.id)).toBe(aBefore)
    expect(await icsStatus(aState.url)).toBe(200)
  }, T)
})

describe('calendar feed management: what turns the feed off', () => {
  it('T-89 a password reset turns the feed off and keeps the settings', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })
    await updateFeed({ access: owner.access, data: { scope: 'visible', includeCompleted: true } })

    await setPassword({ ctx, user: owner, password: PASSWORD })

    expect(await icsStatus(state.url)).toBe(404)
    const signIn = await signInWithPassword(owner.email, PASSWORD)
    expect(signIn.status).toBe(200)
    const read = await getFeedState(signIn.data.access)
    expect(read.enabled).toBe(false)
    expect(read.url).toBeNull()
    expect(read.scope).toBe('visible')
    expect(read.includeCompleted).toBe(true)
  }, T)

  it('T-90 changing your own password turns the feed off', async () => {
    const created = await user()
    await setPassword({ ctx, user: created, password: PASSWORD })
    const signIn = await signInWithPassword(created.email, PASSWORD)
    expect(signIn.status).toBe(200)
    const owner = { ...created, access: signIn.data.access, refresh: signIn.data.refresh }
    const state = await enableFeed({ user: owner })
    expect(await icsStatus(state.url)).toBe(200)

    const sent = await axios.post(`${API_URL}/module/auth/password/change/code`, {}, authHeaders(owner.access))
    expect(sent.status).toBe(200)
    const row = await ctx.db.query<{ remind_password_code: string }>('select remind_password_code from tv_auth.users where id = $1', [owner.id])
    const changed = await axios.post(
      `${API_URL}/module/auth/password/change`,
      { code: row.rows[0].remind_password_code, password: NEW_PASSWORD, passwordRepeat: NEW_PASSWORD },
      authHeaders(owner.access)
    )
    expect(changed.status).toBe(200)

    expect(await icsStatus(state.url)).toBe(404)
    expect((await getFeedState(owner.access)).enabled).toBe(false)
  }, T)

  it('T-91 ending all other sessions turns the feed off; a new link keeps the settings', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })
    await updateFeed({ access: owner.access, data: { scope: 'visible', includeCompleted: true } })

    await owner.api.sessions.deleteAll()

    expect(await icsStatus(state.url)).toBe(404)
    expect((await getFeedState(owner.access)).enabled).toBe(false)
    const again = await enableFeed({ user: owner })
    expect(again.scope).toBe('visible')
    expect(again.includeCompleted).toBe(true)
    expect(await icsStatus(again.url)).toBe(200)
  }, T)

  it('T-92 ending one other session or signing out keeps the feed', async () => {
    const created = await user()
    await setPassword({ ctx, user: created, password: PASSWORD })
    const sessions = await Promise.all([1, 2, 3].map(() => signInWithPassword(created.email, PASSWORD)))
    for (const session of sessions) expect(session.status).toBe(200)
    const [current, , leaving] = sessions.map((session) => session.data.access as string)
    const owner = { ...created, access: current }
    const state = await enableFeed({ user: owner })

    const api = clientFor(current)
    const leavingId = (await clientFor(leaving).sessions.fetch()).find((session) => session.isCurrent)?.id
    expect(leavingId).toBeDefined()
    const other = (await api.sessions.fetch()).find((session) => !session.isCurrent && session.id !== leavingId)
    expect(other).toBeDefined()
    expect(await api.sessions.delete(other!.id)).toBe(true)
    expect(await icsStatus(state.url)).toBe(200)

    const logout = await axios.post(`${API_URL}/module/auth/logout`, {}, authHeaders(leaving))
    expect(logout.status).toBe(204)
    expect(await icsStatus(state.url)).toBe(200)
    expect((await getFeedState(current)).enabled).toBe(true)
  }, T)

  it('T-93 deleting the account removes the feed row and kills the link', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })

    const sent = await axios.post(`${API_URL}/module/auth/delete/account/code`, {}, authHeaders(owner.access))
    expect(sent.status).toBe(200)
    const code = await ctx.db.query<{ code: string }>('select code from tv_auth.account_deletion where user_id = $1', [owner.id])
    const deleted = await axios.post(`${API_URL}/module/auth/delete/account`, { code: code.rows[0].code }, authHeaders(owner.access))
    expect(deleted.status).toBe(200)

    expect(await dbFeed({ db: ctx.db, userId: owner.id })).toBeNull()
    expect(await icsStatus(state.url)).toBe(404)
  }, T)
})

describe('calendar feed management: last checked by a calendar app', () => {
  it('T-94 records the first successful fetch, throttles later ones and resets on regenerate', async () => {
    const owner = await user()
    const state = await enableFeed({ user: owner })
    expect(state.lastAccessedAt).toBeNull()

    await fetchIcs({ url: '/module/calendar-feed/ics/tvc_' + '1'.repeat(64) + '.ics' })
    expect((await getFeedState(owner.access)).lastAccessedAt).toBeNull()

    expect(await icsStatus(state.url)).toBe(200)
    const recorded = await waitUntil({ check: async () => (await getFeedState(owner.access)).lastAccessedAt !== null })
    expect(recorded).toBe(true)
    const first = (await dbFeed({ db: ctx.db, userId: owner.id }))!.last_accessed_at
    expect(first).not.toBeNull()

    expect(await icsStatus(state.url)).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect((await dbFeed({ db: ctx.db, userId: owner.id }))!.last_accessed_at).toEqual(first)

    const regenerated = stateOf(await manage({ method: 'post', path: '/regenerate', authorization: bearer(owner.access) }))
    expect(regenerated.lastAccessedAt).toBeNull()
    expect(await icsStatus(state.url)).toBe(404)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect((await getFeedState(owner.access)).lastAccessedAt).toBeNull()
    expect((await dbFeed({ db: ctx.db, userId: owner.id }))!.last_accessed_at).toBeNull()
  }, T)
})

describe('calendar feed management: a stored copy that cannot be read back', () => {
  it('T-95 shows no link when the encrypted copy is corrupt or belongs to another token, and the feed keeps working', async () => {
    const owner = await user()
    const other = await user()
    const state = await enableFeed({ user: owner })
    await enableFeed({ user: other })
    const otherSealed = (await dbFeed({ db: ctx.db, userId: other.id }))!.token_encrypted

    await ctx.db.query(`update tv_auth.calendar_feeds set token_encrypted = 'aa:bb:cc' where user_id = $1`, [owner.id])
    const corrupt = await getFeedState(owner.access)
    expect(corrupt.enabled).toBe(true)
    expect(corrupt.url).toBeNull()
    expect(JSON.stringify(corrupt)).not.toContain('aa:bb:cc')
    expect(await icsStatus(state.url)).toBe(200)

    await ctx.db.query('update tv_auth.calendar_feeds set token_encrypted = $1 where user_id = $2', [otherSealed, owner.id])
    const foreign = await getFeedState(owner.access)
    expect(foreign.enabled).toBe(true)
    expect(foreign.url).toBeNull()
    expect(await icsStatus(state.url)).toBe(200)

    const regenerated = stateOf(await manage({ method: 'post', path: '/regenerate', authorization: bearer(owner.access) }))
    expect(regenerated.url).toMatch(FEED_URL_RE)
    expect(await icsStatus(regenerated.url!)).toBe(200)
    expect((await getFeedState(owner.access)).url).toBe(regenerated.url)
  }, T)
})
