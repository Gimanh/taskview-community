import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sha256Hex } from '../../oauth/oauth.utils'
import { CalendarFeedTokens } from '../CalendarFeedTokens'

const MODULE_DIR = path.resolve(__dirname, '..')

function moduleSources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : moduleSources(full)
    return full.endsWith('.ts') ? [full] : []
  })
}

function flipHexDigit(value: string, index: number): string {
  const digit = value[index]
  return `${value.slice(0, index)}${digit === '0' ? '1' : '0'}${value.slice(index + 1)}`
}

describe('CalendarFeedTokens', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('T-35 generates tvc_ plus 64 lowercase hex, and 1,000 calls give 1,000 different tokens (SEC-7)', () => {
    const tokens = Array.from({ length: 1000 }, () => CalendarFeedTokens.generate())

    for (const token of tokens) expect(token).toMatch(/^tvc_[0-9a-f]{64}$/)
    expect(new Set(tokens).size).toBe(1000)
  })

  it('T-36 hashes with SHA-256 hex, the same function OAuth uses (SEC-8)', () => {
    const token = CalendarFeedTokens.generate()

    const hash = CalendarFeedTokens.hash(token)

    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(hash).toBe(sha256Hex(token))
    expect(hash).not.toBe(CalendarFeedTokens.hash(CalendarFeedTokens.generate()))
  })

  it('T-37 reveals a sealed token, and the sealed copy does not contain it (AC-22)', () => {
    const token = CalendarFeedTokens.generate()

    const sealed = CalendarFeedTokens.seal(token)

    expect(sealed).not.toContain(token)
    expect(sealed).not.toContain(token.slice(4))
    expect(CalendarFeedTokens.reveal({ encrypted: sealed, hash: CalendarFeedTokens.hash(token) })).toBe(token)
  })

  describe('T-38 reveal returns null, never the raw input (AC-22)', () => {
    it('when one hex digit of the ciphertext is changed', () => {
      const token = CalendarFeedTokens.generate()
      const sealed = CalendarFeedTokens.seal(token)
      const tampered = flipHexDigit(sealed, sealed.length - 1)

      expect(CalendarFeedTokens.reveal({ encrypted: tampered, hash: CalendarFeedTokens.hash(token) })).toBeNull()
    })

    it('when the key has changed since the token was sealed', () => {
      const token = CalendarFeedTokens.generate()
      const sealed = CalendarFeedTokens.seal(token)
      vi.stubEnv('ENCRYPTION_KEY', 'cd'.repeat(32))

      expect(CalendarFeedTokens.reveal({ encrypted: sealed, hash: CalendarFeedTokens.hash(token) })).toBeNull()
    })

    it('when the hash belongs to another token', () => {
      const token = CalendarFeedTokens.generate()
      const other = CalendarFeedTokens.generate()

      expect(CalendarFeedTokens.reveal({ encrypted: CalendarFeedTokens.seal(token), hash: CalendarFeedTokens.hash(other) })).toBeNull()
    })

    it('when the stored copy is not a ciphertext at all', () => {
      const token = CalendarFeedTokens.generate()

      expect(CalendarFeedTokens.reveal({ encrypted: 'abc', hash: CalendarFeedTokens.hash('abc') })).toBeNull()
      expect(CalendarFeedTokens.reveal({ encrypted: 'aa:bb:cc', hash: CalendarFeedTokens.hash(token) })).toBeNull()
      expect(CalendarFeedTokens.reveal({ encrypted: '', hash: CalendarFeedTokens.hash(token) })).toBeNull()
    })

    it('when the stored copy is the plain token itself (the decryptField trap)', () => {
      const token = CalendarFeedTokens.generate()

      expect(CalendarFeedTokens.reveal({ encrypted: token, hash: CalendarFeedTokens.hash(token) })).toBeNull()
    })

    it('when ENCRYPTION_KEY is missing at reveal time, without throwing', () => {
      const token = CalendarFeedTokens.generate()
      const sealed = CalendarFeedTokens.seal(token)
      vi.stubEnv('ENCRYPTION_KEY', undefined)

      expect(CalendarFeedTokens.reveal({ encrypted: sealed, hash: CalendarFeedTokens.hash(token) })).toBeNull()
    })
  })

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['63 hex', 'a'.repeat(63)],
    ['65 hex', 'a'.repeat(65)],
    ['64 characters that are not hex', 'zz'.repeat(32)],
  ])('T-39 is not usable when ENCRYPTION_KEY is %s (AC-24)', (_case, value) => {
    vi.stubEnv('ENCRYPTION_KEY', value)

    expect(CalendarFeedTokens.usable()).toBe(false)
  })

  it('T-39 is usable with a 64-hex ENCRYPTION_KEY', () => {
    vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32))

    expect(CalendarFeedTokens.usable()).toBe(true)
  })

  it('T-40 the module never touches realtime, the bus, task notes or token-scope auth (SEC-6, SEC-17)', () => {
    const sources = moduleSources(MODULE_DIR)
    expect(sources.map((file) => path.basename(file))).toEqual(expect.arrayContaining([
      'CalendarFeedRenderer.ts',
      'CalendarFeedRepository.ts',
      'CalendarFeedEventMapper.ts',
      'CalendarFeedController.ts',
    ]))

    const forbidden = [
      /CentrifugoClient/,
      /EventBus/,
      /extendTasksWithTagsAndAssignees/,
      /TASK_CAN_WATCH_NOTE/,
      /setApiTokenAuth/,
      /decryptField/,
      /\.note\b/,
    ]
    for (const file of sources) {
      const text = readFileSync(file, 'utf8')
      for (const pattern of forbidden) {
        expect(text, `${path.relative(MODULE_DIR, file)} matches ${pattern}`).not.toMatch(pattern)
      }
    }
  })
})
