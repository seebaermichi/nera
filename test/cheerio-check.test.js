import { afterEach, describe, it, expect, onTestFinished, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { listFiles, tempDir, writeFiles } from '@nera-static/test-utils'
import { captureSites, ERRORS_FILE } from '../scripts/cheerio-check/capture.js'
import {
    assertInstalled, assertNode, codeOf, compareCaptures, compareTests, gapsOf, nextPackages, parseArgs, readTests,
    renderReport, REPOS, versionChanges,
} from '../scripts/cheerio-check.js'

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/cheerio-check.js')
const CAPTURE = path.resolve(import.meta.dirname, '../scripts/cheerio-check/capture.js')

const site = (html, title = 'Home') => ({
    'config/app.yaml': 'name: Demo\n',
    'pages/index.md': `# ${title}\n`,
    'public/index.html': html,
})

/** One side's test run, from `{ name: status }`. */
const side = (statuses, code = 0) => ({
    code,
    tests: Object.fromEntries(Object.entries(statuses).map(([name, status]) => [name, { status, message: '' }])),
})

/** A repo's complete result without a difference, with overrides. */
const result = (overrides = {}) => ({
    repo: 'nera-plugin-images',
    commit: 'abc',
    status: '',
    npmVersion: '1.2.0',
    npmTests: side({ a: 'passed' }),
    nextTests: side({ a: 'passed' }),
    sites: { npm: 1, next: 1, differences: [] },
    regressions: [],
    failingOnBoth: [],
    versions: [],
    gaps: [],
    changed: [],
    diff: '',
    ...overrides,
})

const report = (...results) => renderReport({ node: 'v22.22.0', labels: ['cheerio main@1'], results, kept: null })

describe('arguments', () => {
    it('checks all six repos by default, or the named ones once', () => {
        expect(parseArgs([])).toEqual({ release: null, repos: REPOS })
        expect(REPOS).toHaveLength(6)
        expect(parseArgs(['--release', '1.3.0', 'nera-test-utils', 'nera-test-utils']))
            .toEqual({ release: '1.3.0', repos: ['nera-test-utils'] })
    })

    it('refuses an unknown repo or option and a release that is no exact version', () => {
        expect(() => parseArgs(['nera-plugin-tags'])).toThrow(/unknown repo nera-plugin-tags/)
        expect(() => parseArgs(['--fast'])).toThrow(/unknown option --fast/)
        expect(() => parseArgs(['--release'])).toThrow(/exact version.*got nothing/)
        expect(() => parseArgs(['--release', '^1.3.0'])).toThrow(/exact version.*got \^1\.3\.0/)
    })

    it('refuses a Node older than cheerio needs', () => {
        expect(() => assertNode('v22.12.0')).toThrow(/needs Node >= 22\.19\.0, this is v22\.12\.0/)
        expect(() => assertNode('v22.19.0')).not.toThrow()
    })

    it('exits 2 without a report on a usage error', () => {
        const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, 'nope'], { encoding: 'utf-8' })
        expect(status).toBe(2)
        expect(stdout).toBe('')
        expect(stderr).toMatch(/unknown repo nope/)
    })
})

describe('the capture', () => {
    /** Delete `dir` the way test-utils' tempDir() does, in a process with the preload. */
    const removeWithPreload = (dir, target, code = 'fs.rmSync(dir, { recursive: true, force: true })') =>
        spawnSync(process.execPath, [
            `--import=${pathToFileURL(CAPTURE).href}`, '--input-type=module', '-e',
            `import fs, { rmSync } from 'node:fs'; const dir = process.argv[1]; ${code}`, dir,
        ], { encoding: 'utf-8', env: { ...process.env, NERA_CHEERIO_CAPTURE: target } })

    it('copies public/ before a site is deleted, and deletes it', () => {
        const target = tempDir('nera-capture-')
        const dir = writeFiles(tempDir('nera-site-'), site('<p>Hi</p>'))
        expect(removeWithPreload(dir, target)).toMatchObject({ status: 0, stderr: '' })
        expect(fs.existsSync(dir)).toBe(false)
        expect(listFiles(target)).toEqual([expect.stringMatching(/^[0-9a-f]{16}\/[0-9a-f]{16}\/index\.html$/)])
    })

    it('sees the named import of rmSync and a site below the deleted folder', () => {
        const target = tempDir('nera-capture-')
        const dir = tempDir('nera-parent-')
        writeFiles(path.join(dir, 'my-site'), site('<p>Hi</p>'))
        expect(removeWithPreload(dir, target, 'rmSync(dir, { recursive: true })').status).toBe(0)
        expect(listFiles(target)).toHaveLength(1)
    })

    it('logs a capture that fails and still deletes the site', () => {
        const target = tempDir('nera-capture-')
        const dir = writeFiles(tempDir('nera-site-'), site('<p>Hi</p>'))
        const code = 'fs.cpSync = () => { throw new Error(\'disk full\') }; fs.rmSync(dir, { recursive: true })'
        expect(removeWithPreload(dir, target, code).status).toBe(0)
        expect(fs.existsSync(dir)).toBe(false)
        expect(fs.readFileSync(path.join(target, ERRORS_FILE), 'utf-8')).toBe(`${dir}: disk full\n`)
    })

    it('ignores a folder that is no built site', () => {
        const target = tempDir('nera-capture-')
        captureSites(writeFiles(tempDir(), { 'public/index.html': 'no pages/ or config/' }), target)
        captureSites(writeFiles(tempDir(), { 'pages/index.md': 'not built' }), target)
        expect(listFiles(target)).toEqual([])
    })

    it('names a site by its inputs, whatever its output, its cache and its temp folders are called', () => {
        const target = tempDir('nera-capture-')
        const build = (html, extra = {}) => {
            const plugin = `export * from '${tempDir('nera-plugin-')}/index.js'\n`
            const dir = tempDir('nera-site-')
            const files = { ...site(html), 'plugins/a/index.js': plugin, 'config/root.yaml': `root: ${dir}\n`, ...extra }
            captureSites(writeFiles(dir, files), target)
        }
        build('<p>1</p>', { '.nera-cache/a': '1' })
        build('<p>1</p>', { '.nera-cache/a': '2', 'node_modules/a/index.js': '' })
        build('<p>2</p>')
        expect(fs.readdirSync(target)).toHaveLength(1)
        expect(listFiles(target)).toHaveLength(2)
        build('<p>1</p>', { 'pages/index.md': '# Other\n' })
        expect(fs.readdirSync(target)).toHaveLength(2)
    })
})

describe('comparing the captured sites', () => {
    /** The captures of two sides, each a list of sites. */
    const captured = (...sides) => sides.map((sites) => {
        const target = tempDir('nera-capture-')
        for (const files of sites) captureSites(writeFiles(tempDir('nera-site-'), files), target)
        return target
    })

    it('reports equal builds as identical', () => {
        const [npm, next] = captured([site('<p>1</p>')], [site('<p>1</p>')])
        expect(compareCaptures(npm, next)).toEqual({ npm: 1, next: 1, differences: [] })
    })

    it('names the files that changed or that one side did not write', () => {
        const same = { 'public/same.html': '=' }
        const [npm, next] = captured(
            [{ ...site('<p>1</p>'), ...same, 'public/old.html': '' }],
            [{ ...site('<p>2</p>'), ...same, 'public/new.html': '' }],
        )
        const { differences } = compareCaptures(npm, next)
        expect(differences).toHaveLength(1)
        expect(differences[0].files)
            .toEqual(['index.html', 'new.html (only with the next)', 'old.html (only with npm\'s)'])
    })

    it('reports a site only one side built', () => {
        const [npm, next] = captured([site('<p>1</p>'), site('<p>1</p>', 'Second')], [site('<p>1</p>')])
        const { differences, ...counts } = compareCaptures(npm, next)
        expect(counts).toEqual({ npm: 2, next: 1 })
        expect(differences).toEqual([{ site: expect.any(String), npm: expect.any(String), next: undefined, files: ['index.html'] }])
    })
})

describe('comparing the test runs', () => {
    it('reads each test, and a file that fails without a failing test', () => {
        const testResults = [
            {
                name: '/copy/test/a.test.js',
                status: 'failed',
                message: '',
                assertionResults: [
                    { fullName: 'a works', status: 'passed', failureMessages: [] },
                    { fullName: 'a works', status: 'failed', failureMessages: ['Error: no\n    at x'] },
                ],
            },
            { name: '/copy/test/b.test.js', status: 'failed', message: 'does not load', assertionResults: [] },
        ]
        expect(readTests({ testResults }, '/copy')).toEqual({
            'test/a.test.js › a works': { status: 'passed', message: '' },
            'test/a.test.js › a works (2)': { status: 'failed', message: 'Error: no' },
            'test/b.test.js › (the file itself)': { status: 'failed', message: 'does not load' },
        })
    })

    it('counts a test that only passes with npm\'s cheerio, also one that no longer runs', () => {
        const npm = side({ a: 'passed', b: 'passed', c: 'passed', d: 'skipped' })
        const next = side({ a: 'passed', b: 'failed', d: 'skipped', e: 'failed' }, 1)
        expect(compareTests(npm, next)).toEqual({
            regressions: ['b: failed', 'c: did not run', 'e: failed'],
            failingOnBoth: [],
        })
    })

    it('does not count a failure on both sides, nor one the next cheerio fixes', () => {
        const npm = side({ a: 'failed', b: 'failed', c: 'passed' }, 1)
        const next = side({ a: 'failed', b: 'passed', c: 'passed' }, 1)
        expect(compareTests(npm, next)).toEqual({ regressions: [], failingOnBoth: ['a: failed'] })
    })

    it('counts a run that fails without a failing test', () => {
        const { regressions } = compareTests(side({ a: 'passed' }), side({ a: 'passed' }, 1))
        expect(regressions).toEqual([expect.stringMatching(/exit code 1 although no test fails/)])
    })
})

describe('the packages of a release', () => {
    afterEach(() => vi.unstubAllEnvs())

    /**
     * Point npm to a registry on localhost that holds only these packages.
     * @param {Record<string, object[]>} published name → its manifests, the last one tagged `latest`
     */
    const serveRegistry = async (published) => {
        const tarballs = tempDir('nera-registry-')
        const packuments = {}
        const server = http.createServer((request, response) => {
            const name = request.url.slice(1)
            if (packuments[name]) return response.end(JSON.stringify(packuments[name]))
            const file = path.join(tarballs, name)
            if (fs.existsSync(file)) return response.end(fs.readFileSync(file))
            response.writeHead(404).end('{}')
        })
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
        onTestFinished(() => new Promise((resolve) => {
            server.close(resolve)
            server.closeAllConnections()
        }))
        const registry = `http://127.0.0.1:${server.address().port}`
        for (const [name, manifests] of Object.entries(published)) {
            const versions = {}
            for (const manifest of manifests) {
                const { version } = manifest
                const file = `${name}-${version}.tgz`
                const dir = writeFiles(tempDir('nera-package-'), {
                    'package/package.json': JSON.stringify({ name, ...manifest }),
                })
                execFileSync('tar', ['-czf', path.join(tarballs, file), '-C', dir, 'package'])
                versions[version] = { name, ...manifest, dist: { tarball: `${registry}/${file}` } }
            }
            packuments[name] = { name, 'dist-tags': { latest: manifests.at(-1).version }, versions }
        }
        vi.stubEnv('npm_config_registry', registry)
        vi.stubEnv('npm_config_cache', tempDir('nera-npm-cache-'))
    }
    const cheerio = { version: '1.3.0', dependencies: { 'cheerio-select': '^2.1.0' } }
    const select = (...versions) => versions.map((version) => ({ version }))
    const labels = (packages) => packages.map(({ label }) => label)

    it('takes the newest cheerio-select in cheerio\'s range, not one outside it', async () => {
        await serveRegistry({ cheerio: [cheerio], 'cheerio-select': select('2.1.0', '2.2.0', '3.0.0') })
        const packages = await nextPackages('1.3.0', tempDir('nera-next-'))
        expect(labels(packages)).toEqual(['cheerio@1.3.0 from npm', 'cheerio-select@2.2.0 from npm'])
        expect(packages.map(({ name }) => name)).toEqual(['cheerio', 'cheerio-select'])
        for (const { dir, tarball } of packages) {
            expect(listFiles(dir)).toEqual(['package.json'])
            expect(fs.existsSync(tarball)).toBe(true)
        }
    })

    it('takes cheerio alone when the release has no cheerio-select dependency', async () => {
        await serveRegistry({ cheerio: [{ version: '1.3.0' }], 'cheerio-select': select('2.2.0') })
        expect(labels(await nextPackages('1.3.0', tempDir('nera-next-')))).toEqual(['cheerio@1.3.0 from npm'])
    })

    it('fails when no published cheerio-select is in the range', async () => {
        await serveRegistry({ cheerio: [cheerio], 'cheerio-select': select('2.0.0', '3.0.0') })
        await expect(nextPackages('1.3.0', tempDir('nera-next-'))).rejects.toThrow(/npm pack cheerio-select@\^2\.1\.0[\s\S]*ETARGET/)
    })
})

describe('the packages in the tree', () => {
    /** A copy with the given `node_modules` paths installed, each holding `content`. */
    const copyWith = (places) => writeFiles(tempDir('nera-copy-'), {
        'node_modules/.package-lock.json': JSON.stringify({
            packages: Object.fromEntries(Object.keys(places).map((place) => [place, { version: '1.0.0' }])),
        }),
        ...Object.fromEntries(Object.entries(places).map(([place, content]) => [`${place}/index.js`, content])),
    })
    const tarball = () => [{ name: 'cheerio', dir: writeFiles(tempDir('nera-tarball-'), { 'index.js': 'new' }) }]

    it('accepts the tarball\'s files, installed once, next to nested dependencies', () => {
        const copy = copyWith({ 'node_modules/cheerio': 'new', 'node_modules/cheerio-select': 'x' })
        writeFiles(copy, { 'node_modules/cheerio/node_modules/parse5/index.js': '' })
        expect(() => assertInstalled(copy, tarball())).not.toThrow()
    })

    it('refuses other files, a second copy and a missing package', () => {
        const nested = 'node_modules/@nera-static/test-utils/node_modules/cheerio'
        expect(() => assertInstalled(copyWith({ 'node_modules/cheerio': 'old' }), tarball()))
            .toThrow(/does not hold the files of the cheerio tarball/)
        expect(() => assertInstalled(copyWith({ 'node_modules/cheerio': 'new', [nested]: 'old' }), tarball()))
            .toThrow(/expected one cheerio in the tree, found 2/)
        expect(() => assertInstalled(copyWith({}), tarball())).toThrow(/found 0/)
    })

    it('lists changed, added and removed versions', () => {
        const before = { 'node_modules/parse5': '7.3.0', 'node_modules/a': '1.0.0', 'node_modules/b': '1.0.0' }
        const after = { 'node_modules/parse5': '8.0.0', 'node_modules/b': '1.0.0', 'node_modules/c': '1.0.0' }
        expect(versionChanges(before, after)).toEqual(['a 1.0.0 → (none)', 'c (none) → 1.0.0', 'parse5 7.3.0 → 8.0.0'])
    })
})

describe('the verdict', () => {
    it('is 0 without a difference and 1 with a regression or a changed site', () => {
        const differences = [{ site: 'x', npm: 'a', next: 'b', files: ['index.html'] }]
        expect(codeOf(result())).toBe(0)
        expect(codeOf(result({ regressions: ['a: failed'] }))).toBe(1)
        expect(codeOf(result({ sites: { npm: 1, next: 1, differences } }))).toBe(1)
        expect(report(result())).toMatch(/images: no difference[\s\S]*Built output: identical/)
    })

    it('is 2, never "no difference", for a run that captured nothing', () => {
        const sites = { npm: 0, next: 0, differences: [] }
        const gaps = gapsOf({ npmTests: side({ a: 'passed' }), sites, captureErrors: [] })
        expect(gaps).toEqual([
            'no site was captured with npm\'s cheerio',
            'no site was captured with the next cheerio',
        ])
        const incomplete = result({ sites, gaps })
        expect(codeOf(incomplete)).toBe(2)
        const markdown = report(incomplete)
        expect(markdown).toMatch(/not checked completely[\s\S]*Built output: nothing to compare[\s\S]*### Not checked/)
        expect(markdown).not.toMatch(/no difference|identical/)
    })

    it('is 2 for a suite without a passed test, a file that fails as a whole and a failed capture', () => {
        const npmTests = side({ 'test/a.test.js › (the file itself)': 'failed' }, 1)
        expect(gapsOf({ npmTests, sites: { npm: 1, next: 1 }, captureErrors: ['/tmp/x: disk full'] })).toEqual([
            'no test passed with npm\'s cheerio',
            'with npm\'s cheerio, test/a.test.js › (the file itself): failed',
            'a site was not captured: /tmp/x: disk full',
        ])
    })

    it('is 2 when npm\'s run fails without a failing test, which would hide the same on the other side', () => {
        const npmTests = side({ a: 'passed' }, 1)
        expect(gapsOf({ npmTests, sites: { npm: 1, next: 1 }, captureErrors: [] }))
            .toEqual(['with npm\'s cheerio, the run ends with exit code 1 although no test fails'])
    })

    it('is 2 for a repo that could not be installed or that changed during the run', () => {
        const failed = { repo: 'nera-test-utils', error: '`npm ci` failed (exit 1)', changed: [] }
        expect(codeOf(failed)).toBe(2)
        expect(report(failed)).toMatch(/nera-test-utils: \*\*not checked completely\*\*[\s\S]*`npm ci` failed/)
        expect(codeOf(result({ changed: ['status'] }))).toBe(2)
        expect(report(result({ changed: ['status'] }))).toMatch(/\*\*changed during the run\*\* \(status\)/)
    })
})
