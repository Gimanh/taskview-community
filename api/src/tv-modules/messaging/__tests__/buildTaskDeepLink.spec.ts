import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALL_TASKS_LIST_ID } from '../../../types/tasks.types'
import { buildTaskDeepLink } from '../utils'

describe('buildTaskDeepLink', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    ['no trailing slash', 'https://tasks.example.com'],
    ['one trailing slash', 'https://tasks.example.com/'],
    ['several trailing slashes', 'https://tasks.example.com///'],
    ['surrounding spaces', '  https://tasks.example.com/  '],
  ])('builds the same link from an APP_URL with %s', (_case, appUrl) => {
    vi.stubEnv('APP_URL', appUrl)

    const link = buildTaskDeepLink('acme', 12, 34, 56)

    expect(link).toBe('https://tasks.example.com/acme/12/56/34')
    expect(link!.slice('https://'.length)).not.toContain('//')
  })

  it('keeps a path prefix of APP_URL and does not double its slash', () => {
    vi.stubEnv('APP_URL', 'https://example.com/taskview/')

    expect(buildTaskDeepLink('acme', 1, 2, 3)).toBe('https://example.com/taskview/acme/1/3/2')
  })

  it('leaves an ordinary slug as it is', () => {
    vi.stubEnv('APP_URL', 'https://tasks.example.com')

    expect(buildTaskDeepLink('my-team_2', 12, 34, 56)).toBe('https://tasks.example.com/my-team_2/12/56/34')
  })

  it.each([
    ['spaces', 'a b', 'a%20b'],
    ['Unicode', 'команда-ü', '%D0%BA%D0%BE%D0%BC%D0%B0%D0%BD%D0%B4%D0%B0-%C3%BC'],
    ['pipe and angle bracket', 'x|y>z', 'x%7Cy%3Ez'],
    ['slash, question mark and hash', 'a/b?c#d', 'a%2Fb%3Fc%23d'],
  ])('percent-encodes a slug with %s as one path segment', (_case, slug, encoded) => {
    vi.stubEnv('APP_URL', 'https://tasks.example.com')

    const link = buildTaskDeepLink(slug, 12, 34, 56)

    expect(link).toBe(`https://tasks.example.com/${encoded}/12/56/34`)
    const parsed = new URL(link!)
    expect(parsed.host).toBe('tasks.example.com')
    expect(parsed.pathname.split('/')).toHaveLength(5)
    expect(parsed.search).toBe('')
    expect(parsed.hash).toBe('')
  })

  it('puts a task with no list into the "All tasks" list', () => {
    vi.stubEnv('APP_URL', 'https://tasks.example.com')

    expect(buildTaskDeepLink('acme', 12, 34, null)).toBe(`https://tasks.example.com/acme/12/${ALL_TASKS_LIST_ID}/34`)
  })

  it.each([
    ['APP_URL is unset', undefined, 'acme'],
    ['APP_URL is blank', '   ', 'acme'],
    ['the organization has no slug', 'https://tasks.example.com', null],
  ])('gives no link when %s', (_case, appUrl, slug) => {
    vi.stubEnv('APP_URL', appUrl)

    expect(buildTaskDeepLink(slug, 12, 34, 56)).toBeUndefined()
  })
})
