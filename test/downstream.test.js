import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { listFiles, tempDir, writeFiles } from '@nera-static/test-utils'
import { captureSites, ERRORS_FILE } from '../scripts/downstream/capture.js'
import {
    assertInstalled, buildSite, codeOf, compareBuilds, compareCaptures, compareTests, forcedManifest, gapsOf, readTests,
    renderReport, switchPackages, versionChanges,
} from '../scripts/downstream/check.js'

const CAPTURE = path.resolve(import.meta.dirname, '../scripts/downstream/capture.js')
const LIBRARY = 'demo-lib'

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
    builds: [],
    forced: [],
    regressions: [],
    failingOnBoth: [],
    versions: [],
    gaps: [],
    changed: [],
    diff: '',
    ...overrides,
})

const report = (...results) => renderReport({ library: LIBRARY, node: 'v22.22.0', labels: ['demo-lib main@1'], results, kept: null })

describe('the capture', () => {
    /**
     * Delete `dir` the way test-utils' tempDir() does, in a process with the preload. Only this
     * one: under js-beautify-check the suite itself runs with a preload in NODE_OPTIONS.
     */
    const removeWithPreload = (dir, target, code = 'fs.rmSync(dir, { recursive: true, force: true })') =>
        spawnSync(process.execPath, [
            `--import=${pathToFileURL(CAPTURE).href}`, '--input-type=module', '-e',
            `import fs, { rmSync } from 'node:fs'; const dir = process.argv[1]; ${code}`, dir,
        ], { encoding: 'utf-8', env: { ...process.env, NODE_OPTIONS: '', NERA_DOWNSTREAM_CAPTURE: target } })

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

describe('the sites of a repo', () => {
    const FOLDER = 'test/site'

    /** Build a site whose build script writes `files` into its `public/`, or runs `code`. */
    const build = (files, code = '') => {
        const script = `const fs = require('node:fs')
            for (const [name, content] of Object.entries(${JSON.stringify(files)})) {
                fs.mkdirSync('public', { recursive: true })
                fs.writeFileSync('public/' + name, content)
            }
            ${code}`
        const copy = writeFiles(tempDir('nera-copy-'), {
            [`${FOLDER}/build.cjs`]: script,
            [`${FOLDER}/public/stale.html`]: 'not from this build',
        })
        const site = { folder: FOLDER, command: ['node', 'build.cjs'] }
        return buildSite(site, { copy, dir: tempDir('nera-builds-'), version: 'the next demo-lib' })
    }
    const compare = async (npm, next) => compareBuilds(FOLDER, await build(npm), await build(next))
    const verdict = (...builds) => {
        const checked = result({ npmTests: undefined, nextTests: undefined, sites: undefined, builds })
        return { code: codeOf(checked), markdown: report(checked) }
    }

    it('are identical when every file is, and only what the build wrote counts', async () => {
        const files = { 'index.html': '<p>1</p>', 'about.html': '<p>2</p>', 'main.css': '' }
        const compared = await compare(files, files)
        expect(compared).toEqual({ folder: FOLDER, npm: 2, next: 2, files: [] })
        const { code, markdown } = verdict(compared)
        expect(code).toBe(0)
        expect(markdown).toMatch(/images: no difference/)
        expect(markdown).toContain('- Site `test/site`: HTML pages 2 with npm\'s demo-lib 1.2.0, 2 with the next; identical\n')
        expect(markdown).not.toMatch(/Tests with|Sites captured/)
    })

    it('differ when a file changed or only one side wrote it', async () => {
        const compared = await compare(
            { 'index.html': '<p>1</p>', 'same.html': '=', 'old.html': '' },
            { 'index.html': '<p>2</p>', 'same.html': '=', 'new.css': '' },
        )
        const files = ['index.html', 'new.css (only with the next)', 'old.html (only with npm\'s)']
        expect(compared).toEqual({ folder: FOLDER, npm: 3, next: 2, files })
        const { code, markdown } = verdict(compared)
        expect(code).toBe(1)
        expect(markdown).toContain('; files that differ: 3\n')
        expect(markdown).toContain(`### Sites that differ\n\n- \`test/site\`: ${files.join(', ')}\n`)
    })

    it('are not checked when the build fails or writes no HTML, also next to an old output', async () => {
        const failed = build({ 'index.html': '' }, 'console.error(\'no layout\'); process.exit(1)')
        await expect(failed).rejects.toThrow(/site test\/site does not build with the next demo-lib: `node build/)
        await expect(failed).rejects.toThrow(/\(exit 1\)[\s\S]*no layout/)
        await expect(build({ 'main.css': '' })).rejects.toThrow(/`node build\.cjs` wrote no HTML/)
        await expect(build({})).rejects.toThrow(/wrote no HTML/)
    })

    it('count next to the suite of the same repo', () => {
        const differing = { folder: '.', npm: 1, next: 1, files: ['index.html'] }
        expect(codeOf(result({ builds: [differing] }))).toBe(1)
        expect(codeOf(result({ builds: [{ ...differing, files: [] }], regressions: ['a: failed'] }))).toBe(1)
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

    it('counts a test that only passes with npm\'s version, also one that no longer runs', () => {
        const npm = side({ a: 'passed', b: 'passed', c: 'passed', d: 'skipped' })
        const next = side({ a: 'passed', b: 'failed', d: 'skipped', e: 'failed' }, 1)
        expect(compareTests(npm, next)).toEqual({
            regressions: ['b: failed', 'c: did not run', 'e: failed'],
            failingOnBoth: [],
        })
    })

    it('does not count a failure on both sides, nor one the next version fixes', () => {
        const npm = side({ a: 'failed', b: 'failed', c: 'passed' }, 1)
        const next = side({ a: 'failed', b: 'passed', c: 'passed' }, 1)
        expect(compareTests(npm, next)).toEqual({ regressions: [], failingOnBoth: ['a: failed'] })
    })

    it('counts a run that fails without a failing test', () => {
        const { regressions } = compareTests(side({ a: 'passed' }), side({ a: 'passed' }, 1))
        expect(regressions).toEqual([expect.stringMatching(/exit code 1 although no test fails/)])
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
    const tarball = () => [{ name: 'demo-lib', dir: writeFiles(tempDir('nera-tarball-'), { 'index.js': 'new' }) }]

    it('accepts the tarball\'s files, installed once, next to nested dependencies', () => {
        const copy = copyWith({ 'node_modules/demo-lib': 'new', 'node_modules/demo-lib-extra': 'x' })
        writeFiles(copy, { 'node_modules/demo-lib/node_modules/parse5/index.js': '' })
        expect(() => assertInstalled(copy, tarball())).not.toThrow()
    })

    it('refuses other files, a second copy and a missing package', () => {
        const nested = 'node_modules/@nera-static/test-utils/node_modules/demo-lib'
        expect(() => assertInstalled(copyWith({ 'node_modules/demo-lib': 'old' }), tarball()))
            .toThrow(/does not hold the files of the demo-lib tarball/)
        expect(() => assertInstalled(copyWith({ 'node_modules/demo-lib': 'new', [nested]: 'old' }), tarball()))
            .toThrow(/expected one demo-lib in the tree, found 2/)
        expect(() => assertInstalled(copyWith({}), tarball())).toThrow(/found 0/)
    })

    it('lists changed, added and removed versions', () => {
        const before = { 'node_modules/parse5': '7.3.0', 'node_modules/a': '1.0.0', 'node_modules/b': '1.0.0' }
        const after = { 'node_modules/parse5': '8.0.0', 'node_modules/b': '1.0.0', 'node_modules/c': '1.0.0' }
        expect(versionChanges(before, after)).toEqual(['a 1.0.0 → (none)', 'c (none) → 1.0.0', 'parse5 7.3.0 → 8.0.0'])
    })
})

describe('forcing one copy', () => {
    const next = { name: LIBRARY, tarball: '/tmp/demo-lib-3.0.0.tgz' }
    const spec = 'file:/tmp/demo-lib-3.0.0.tgz'

    it('adds the override and the direct dependency to a manifest without them', () => {
        const manifest = { name: 'site', dependencies: { pug: '^3.0.2' } }
        expect(forcedManifest(manifest, [next])).toEqual({
            name: 'site',
            dependencies: { pug: '^3.0.2', [LIBRARY]: spec },
            overrides: { [LIBRARY]: spec },
        })
        expect(manifest).toEqual({ name: 'site', dependencies: { pug: '^3.0.2' } })
    })

    it('keeps the other overrides, and those for the package\'s own dependencies', () => {
        const own = { glob: '^14.0.2', editorconfig: { minimatch: '^11.0.1' } }
        const { overrides } = forcedManifest({ overrides: { 'shell-quote': '^1.9.0', [LIBRARY]: own } }, [next])
        expect(overrides).toEqual({ 'shell-quote': '^1.9.0', [LIBRARY]: { ...own, '.': spec } })
        expect(forcedManifest({ overrides: { [LIBRARY]: '^2.0.0' } }, [next]).overrides).toEqual({ [LIBRARY]: spec })
    })

    it('changes a direct dependency where it is listed, since npm refuses a contradicting override', () => {
        expect(forcedManifest({ dependencies: { [LIBRARY]: '^2.0.3' } }, [next]).dependencies).toEqual({ [LIBRARY]: spec })
        expect(forcedManifest({ devDependencies: { [LIBRARY]: '^2.0.3', a: '1' } }, [next])).toEqual({
            dependencies: {},
            devDependencies: { [LIBRARY]: spec, a: '1' },
            overrides: { [LIBRARY]: spec },
        })
    })

    const MANIFEST = '{ "name": "site" }\n'
    const NESTED = 'node_modules/@nera-static/core/node_modules/demo-lib'

    /**
     * Switch a copy with a stand-in for npm: it installs the next package on top, and keeps
     * an old one below core when `outside` its range, unless the manifest has the override.
     */
    const switchCopy = async ({ outside, forceOneCopy, ignoresOverride = false }) => {
        const copy = writeFiles(tempDir('nera-copy-'), { 'package.json': MANIFEST, 'package-lock.json': '{}' })
        const packages = [{ ...next, dir: writeFiles(tempDir('nera-tarball-'), { 'index.js': 'new' }) }]
        const installs = []
        const install = async (dir, tarballs) => {
            const { overrides } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'))
            installs.push({ tarballs, overrides })
            fs.rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true })
            const places = { 'node_modules/demo-lib': 'new' }
            if (outside && (!overrides || ignoresOverride)) places[NESTED] = 'old'
            writeFiles(dir, {
                'node_modules/.package-lock.json': JSON.stringify({
                    packages: Object.fromEntries(Object.keys(places).map((place) => [place, { version: '1.0.0' }])),
                }),
                ...Object.fromEntries(Object.entries(places).map(([place, content]) => [`${place}/index.js`, content])),
            })
        }
        const outcome = await switchPackages(copy, packages, { forceOneCopy, install })
            .then((forced) => ({ forced }), (error) => ({ error: error.message }))
        return { ...outcome, installs, manifest: fs.readFileSync(path.join(copy, 'package.json'), 'utf-8') }
    }
    const plain = { tarballs: [next.tarball], overrides: undefined }
    const forcing = { tarballs: [], overrides: { [LIBRARY]: spec } }

    it('installs again with the override when a second copy is left, and restores the manifest', async () => {
        expect(await switchCopy({ outside: true, forceOneCopy: true }))
            .toEqual({ forced: ['@nera-static/core'], installs: [plain, forcing], manifest: MANIFEST })
    })

    it('leaves a version inside the ranges alone', async () => {
        expect(await switchCopy({ outside: false, forceOneCopy: true }))
            .toEqual({ forced: [], installs: [plain], manifest: MANIFEST })
    })

    it('refuses the second copy without the setting, or when npm ignores the override', async () => {
        const error = expect.stringMatching(/expected one demo-lib in the tree, found 2/)
        expect(await switchCopy({ outside: true })).toEqual({ error, installs: [plain], manifest: MANIFEST })
        expect(await switchCopy({ outside: true, forceOneCopy: true, ignoresOverride: true }))
            .toEqual({ error, installs: [plain, forcing], manifest: MANIFEST })
    })

    it('is named in the report, and only then', () => {
        expect(report(result({ forced: ['@nera-static/core'] })))
            .toMatch(/- \*\*Forced:\*\* the range of `@nera-static\/core` excludes the next demo-lib/)
        expect(report(result())).not.toMatch(/forced/i)
    })
})

describe('the verdict', () => {
    it('is 0 without a difference and 1 with a regression or a changed site', () => {
        const differences = [{ site: 'x', npm: 'a', next: 'b', files: ['index.html'] }]
        expect(codeOf(result())).toBe(0)
        expect(codeOf(result({ regressions: ['a: failed'] }))).toBe(1)
        expect(codeOf(result({ sites: { npm: 1, next: 1, differences } }))).toBe(1)
        const markdown = report(result())
        expect(markdown).toMatch(/^# demo-lib check[\s\S]*- The next demo-lib: demo-lib main@1/)
        expect(markdown).toMatch(/images: no difference[\s\S]*Built output: identical/)
    })

    it('is 2, never "no difference", for a run that captured nothing', () => {
        const sites = { npm: 0, next: 0, differences: [] }
        const gaps = gapsOf({ library: LIBRARY, npmTests: side({ a: 'passed' }), sites, captureErrors: [] })
        expect(gaps).toEqual([
            'no site was captured with npm\'s demo-lib',
            'no site was captured with the next demo-lib',
        ])
        const incomplete = result({ sites, gaps })
        expect(codeOf(incomplete)).toBe(2)
        const markdown = report(incomplete)
        expect(markdown).toMatch(/not checked completely[\s\S]*Built output: nothing to compare[\s\S]*### Not checked/)
        expect(markdown).not.toMatch(/no difference|identical/)
    })

    it('is 2 for a suite without a passed test, a file that fails as a whole and a failed capture', () => {
        const npmTests = side({ 'test/a.test.js › (the file itself)': 'failed' }, 1)
        expect(gapsOf({ library: LIBRARY, npmTests, sites: { npm: 1, next: 1 }, captureErrors: ['/tmp/x: disk full'] })).toEqual([
            'no test passed with npm\'s demo-lib',
            'with npm\'s demo-lib, test/a.test.js › (the file itself): failed',
            'a site was not captured: /tmp/x: disk full',
        ])
    })

    it('is 2 when npm\'s run fails without a failing test, which would hide the same on the other side', () => {
        const npmTests = side({ a: 'passed' }, 1)
        expect(gapsOf({ library: LIBRARY, npmTests, sites: { npm: 1, next: 1 }, captureErrors: [] }))
            .toEqual(['with npm\'s demo-lib, the run ends with exit code 1 although no test fails'])
    })

    it('is 2 for a repo that could not be installed or that changed during the run', () => {
        const failed = { repo: 'nera-test-utils', error: '`npm ci` failed (exit 1)', changed: [] }
        expect(codeOf(failed)).toBe(2)
        expect(report(failed)).toMatch(/nera-test-utils: \*\*not checked completely\*\*[\s\S]*`npm ci` failed/)
        expect(codeOf(result({ changed: ['status'] }))).toBe(2)
        expect(report(result({ changed: ['status'] }))).toMatch(/\*\*changed during the run\*\* \(status\)/)
    })
})
