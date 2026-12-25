import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { CHECK } from '../scripts/js-beautify-check.js'
import { assertNode, parseArgs } from '../scripts/downstream/check.js'

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/js-beautify-check.js')

describe('arguments', () => {
    it('checks all four repos by default, or the named ones', () => {
        const repos = ['generator', 'nera-plugin-stacks', 'nera-website', 'nera-theme-business']
        expect(parseArgs([], CHECK)).toEqual({ release: null, repos })
        expect(parseArgs(['--release', '2.0.4', 'nera-website'], CHECK)).toEqual({ release: '2.0.4', repos: ['nera-website'] })
    })

    it('exits 2 without a report on a usage error', () => {
        const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, 'nera-plugin-tags'], { encoding: 'utf-8' })
        expect({ status, stdout }).toEqual({ status: 2, stdout: '' })
        expect(stderr).toMatch(/js-beautify-check: unknown repo nera-plugin-tags/)
    })
})

describe('the Node range', () => {
    it.each(['v22.22.2', 'v24.15.0', 'v24.21.0', 'v26.0.0'])('accepts %s', (version) => {
        expect(() => assertNode(version, CHECK)).not.toThrow()
    })

    it.each(['v22.12.0', 'v22.22.1', 'v23.11.0', 'v24.14.0', 'v25.0.0'])('refuses %s', (version) => {
        expect(() => assertNode(version, CHECK)).toThrow(/js-beautify-check: needs Node .*, this is v/)
    })
})

describe('the targets', () => {
    it('run two suites and build three sites', () => {
        const targets = Object.entries(CHECK.targets)
        expect(targets.filter(([, { suite }]) => suite).map(([repo]) => repo)).toEqual(['generator', 'nera-plugin-stacks'])
        expect(targets.flatMap(([repo, { sites }]) => sites.map(({ folder }) => path.join(repo, folder))))
            .toEqual(['generator', 'nera-website', 'nera-theme-business/test/site'])
    })

    it('get one js-beautify, also one outside the ranges of core and plugin-stacks', () => {
        expect(CHECK.forceOneCopy).toBe(true)
    })
})
