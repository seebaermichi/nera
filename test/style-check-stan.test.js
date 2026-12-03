import { describe, it, expect, beforeEach } from 'vitest'
import path from 'node:path'
import { tempDir, writeFiles } from '@nera-static/test-utils'
import { findRepos } from '../scripts/style-check/repos.js'
import { checkStan, stanBin } from '../scripts/style-check/stan.js'

let workspace

// A stand-in bin: repos whose folder name contains `dirty` get two findings, `broken`
// an exit 2, every other repo is clean.
const FAKE = [
    'const dir = process.argv[2]',
    'if (dir.includes(\'broken\')) { console.error(\'nera-stan: invalid package.json\'); process.exit(2) }',
    'if (dir.includes(\'dirty\')) {',
    '    console.log(\'README.md:1 structure/readme-badges missing\')',
    '    console.log(\'index.js:2 @stylistic/semi extra\')',
    '    console.log(\'src/a.js:3 @stylistic/semi extra\')',
    '    console.error(\'nera-stan: 3 problems (2 fixable with --fix)\')',
    '    process.exit(1)',
    '}',
    'console.error(\'nera-stan: 0 problems (0 fixable with --fix)\')',
    '',
].join('\n')

const repo = (name) => ({ [`${name}/package.json`]: JSON.stringify({ name }) })

beforeEach(() => {
    workspace = tempDir('.nera-style-check-stan-')
    writeFiles(workspace, {
        'fake-stan.js': FAKE,
        ...repo('nera-plugin-clean'),
        ...repo('nera-plugin-dirty'),
        ...repo('nera-theme-broken'),
        'nera-pro/file-service/package.json': JSON.stringify({ name: 'file-service-dirty', private: true }),
    })
})

describe('nera-stan in each repo', () => {
    it('reports every repo whose run fails, with the summary and the rule ids, never nera-pro', () => {
        const out = checkStan(findRepos(workspace).repos, { stanBin: path.join(workspace, 'fake-stan.js') })
        expect(out.notes).toEqual([])
        expect(out.findings).toEqual([
            {
                check: 'stan',
                repo: 'nera-plugin-dirty',
                item: 'nera-stan',
                detail: 'nera-stan: 3 problems (2 fixable with --fix): 2× @stylistic/semi, 1× structure/readme-badges',
            },
            { check: 'stan', repo: 'nera-theme-broken', item: 'nera-stan', detail: 'could not run (exit 2): nera-stan: invalid package.json' },
        ])
    })

    it('notes once, without a finding, when nera-stan is not installed', () => {
        const out = checkStan(findRepos(workspace).repos, { stanBin: null })
        expect(out.findings).toEqual([])
        expect(out.notes).toEqual([{ check: 'stan', repo: '(all)', detail: expect.stringContaining('not installed in generator/') }])
    })

    it('finds the generator\'s own nera-stan', () => {
        expect(stanBin()).toMatch(/@nera-static[\\/]stan[\\/]bin[\\/]nera-stan\.js$/)
    })
})
