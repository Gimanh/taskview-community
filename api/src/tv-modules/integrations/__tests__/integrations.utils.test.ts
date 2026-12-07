import { describe, expect, it } from 'vitest'
import { isValidRepoFullName, repoApiPath } from '../integrations.utils'

describe('repository full names', () => {
    it.each([
        ['github', 'Gimanh/taskview-community', true],
        ['github', 'o/r.name_1-x', true],
        ['gitea', 'o/r', true],
        ['gitlab', 'group/subgroup/project', true],
        ['github', 'group/subgroup/project', false],
        ['github', 'o/r/pulls/5', false],
        ['github', 'o/r?', false],
        ['github', 'o/r#frag', false],
        ['github', 'o/..', false],
        ['github', './r', false],
        ['github', 'o/', false],
        ['github', 'o r/x', false],
        ['gitlab', 'project', false],
        ['gitlab', 'group/../project', false],
    ] as const)('%s %j is valid: %s', (provider, repoFullName, expected) => {
        expect(isValidRepoFullName({ provider, repoFullName })).toBe(expected)
    })

    it('builds an API path only from an owner and a repository', () => {
        expect(repoApiPath('o/r.name')).toBe('o/r.name')
        expect(() => repoApiPath('o/r/hooks')).toThrow('owner/repository')
        expect(() => repoApiPath('o/..')).toThrow('owner/repository')
    })
})
