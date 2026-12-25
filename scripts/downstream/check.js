// The engine of the downstream checks, scripts/<library>-check.js: runs the test suites of
// the repos that depend on a library twice, with the version of their lockfile ("npm's")
// and with the next one, and reports as Markdown on stdout what differs: tests that only
// fail with the next one, and the sites the suites build. A repo's own site can be built
// too, or instead. A check describes its library as a `Check` (below) and hands it to
// main(); nothing here is about a single library.
//
// Read-only: each repo's HEAD is unpacked into a temp folder, installed there with
// `npm ci`, tested, switched to the next version and tested again. The real repos are
// only read, and the report says whether they are unchanged. The temp folder is deleted
// at the end; when something differs, the built sites in it are kept and the report names
// them. A killed run leaves its temp folder (<library>-check-…) behind, nothing else.
//
// Exit 0 without a difference; 1 when a test that passes with the lockfile's version does
// not pass with the next one, or a built site differs; 2 on a usage or setup error, also
// when only one repo could not be checked completely (a failed install, no captured site,
// a site that does not build, the wrong files in the tree): a check that did not happen is
// not "no difference". A test that fails on both sides is listed, but is no difference.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import semver from 'semver'
import { ERRORS_FILE, filesIn, hashFiles } from './capture.js'

const run = promisify(execFile)
const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const WORKSPACE = path.resolve(scriptDir, '../../..')
const CAPTURE = pathToFileURL(path.join(scriptDir, 'capture.js')).href

const MANIFESTS = ['package.json', 'package-lock.json']

// Repos checked at the same time and vitest workers per repo: together about the cores of
// a laptop, so that no test runs into its timeout for lack of CPU.
const PARALLEL_REPOS = 3
const WORKERS = Math.max(1, Math.floor(os.availableParallelism() / PARALLEL_REPOS))

const COMMAND_TIMEOUT = 5 * 60 * 1000
const MAX_DIFF_LINES = 120

/**
 * What a downstream check is about.
 * @typedef {object} Check
 * @property {string} library the npm name of the library; the script is `<library>-check`
 * @property {string} node the Node versions the next version supports, a semver range
 * @property {string[]} repos the repos that can be checked, all of them by default
 * @property {Record<string, Target>} [targets] what to check in a repo; without an entry its test suite
 * @property {(release: string|null, dir: string) => Promise<NextPackage[]>} nextPackages
 *   gets the packages to switch to, the published `release` or upstream's source, into `dir`
 * @property {boolean} [forceOneCopy] when a dependency's range excludes the next version and
 *   npm would keep the old one next to it: force the next one on it, and say so in the
 *   report. Without this such a repo is not checked completely.
 */

/**
 * What is checked in a repo.
 * @typedef {object} Target
 * @property {boolean} suite whether its test suite runs
 * @property {Site[]} sites the sites of the repo that are built
 */

/**
 * A site in a repo: its folder, `.` for the repo itself, and the command that builds its
 * `public/`, run in that folder.
 * @typedef {{ folder: string, command: string[] }} Site
 */

/** @type {Target} */
const SUITE_ONLY = { suite: true, sites: [] }

/**
 * A package to switch to: its tarball and the folder that is unpacked in.
 * @typedef {{ name: string, label: string, tarball: string, dir: string }} NextPackage
 */

/**
 * Read the command line.
 * @param {string[]} argv
 * @param {Pick<Check, 'library'|'repos'>} check
 * @returns {{ release: string|null, repos: string[] }}
 */
export function parseArgs(argv, { library, repos: known }) {
    let release = null
    const repos = []
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--release') {
            release = argv[++i]
            if (!semver.valid(release)) {
                throw new Error(`${library}-check: --release needs an exact version such as 1.3.0, got ${release ?? 'nothing'}`)
            }
        } else if (known.includes(arg)) {
            repos.push(arg)
        } else {
            const what = arg.startsWith('-') ? 'option' : 'repo'
            throw new Error(`${library}-check: unknown ${what} ${arg} (use --release <version> or ${known.join(', ')})`)
        }
    }
    return { release, repos: repos.length ? [...new Set(repos)] : known }
}

/**
 * Throw when `version` of Node is not one the check runs on.
 * @param {string} version
 * @param {Pick<Check, 'library'|'node'>} check
 */
export function assertNode(version, { library, node }) {
    if (!semver.satisfies(version, node, { includePrerelease: true })) {
        throw new Error(`${library}-check: needs Node ${node}, this is ${version}`)
    }
}

/**
 * Run a command and return its stdout. The npm and node of the running Node are used,
 * whatever comes first on the PATH.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string, env?: object, okCodes?: number[] }} options
 * @returns {Promise<{ code: number, stdout: string }>}
 */
async function exec(command, args, { cwd, env = {}, okCodes = [0] }) {
    const PATH = [path.dirname(process.execPath), process.env.PATH].join(path.delimiter)
    try {
        const { stdout } = await run(command, args, {
            cwd, env: { ...process.env, PATH, ...env }, timeout: COMMAND_TIMEOUT, maxBuffer: 256 * 1024 * 1024,
        })
        return { code: 0, stdout }
    } catch (error) {
        if (okCodes.includes(error.code)) return { code: error.code, stdout: error.stdout }
        const why = error.killed ? `stopped after ${COMMAND_TIMEOUT / 1000} s` : `exit ${error.code}`
        const output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`.trim().split('\n').slice(-15).join('\n')
        throw new Error(`\`${command} ${args.join(' ')}\` failed (${why})\n${output}`, { cause: error })
    }
}

/** Unpack a package tarball; resolves to the package's folder. */
async function unpack(tarball, dir) {
    fs.mkdirSync(dir, { recursive: true })
    await exec('tar', ['-xf', tarball, '-C', dir], { cwd: dir })
    return path.join(dir, 'package')
}

/** `npm pack` into an empty folder of its own; resolves to the tarball in it. */
async function pack(args, { cwd, dir }) {
    fs.mkdirSync(dir, { recursive: true })
    await exec('npm', ['pack', ...args, '--ignore-scripts', '--pack-destination', dir], { cwd })
    const tarballs = fs.readdirSync(dir).filter((name) => name.endsWith('.tgz'))
    if (tarballs.length !== 1) throw new Error(`npm pack ${args.join(' ')} wrote ${tarballs.length} tarballs, expected 1`)
    return path.join(dir, tarballs[0])
}

/** Clone, build and pack one upstream package from its default branch. */
async function buildUpstream({ name, repository, build: [command, ...args] }, dir) {
    const clone = path.join(dir, `${name}-src`)
    const url = `https://github.com/${repository}.git`
    await exec('git', ['clone', '--quiet', '--depth', '1', url, clone], { cwd: dir })
    const [commit, branch] = (await exec('git', ['rev-parse', 'HEAD', '--abbrev-ref', 'HEAD'], { cwd: clone })).stdout.trim().split('\n')
    await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: clone })
    await exec(command, args, { cwd: clone })
    const tarball = await pack([], { cwd: clone, dir: path.join(dir, `${name}-pack`) })
    const unpacked = await unpack(tarball, path.join(dir, `${name}-package`))
    return { name, label: `${repository} ${branch}@${commit}`, tarball, dir: unpacked }
}

/**
 * Build packages from their source, at the same time.
 * @param {{ name: string, repository: string, build: string[] }[]} upstreams
 *   `repository` on GitHub (`owner/name`); `build`: the command and its arguments, run after `npm ci`
 * @param {string} dir
 * @param {Pick<Check, 'library'>} check
 * @returns {Promise<NextPackage[]>}
 */
export async function buildUpstreams(upstreams, dir, { library }) {
    // All settle before one's failure is reported: the cleanup must not delete the folder
    // a build is still working in.
    const builds = await Promise.allSettled(upstreams.map((upstream) => buildUpstream(upstream, dir)))
    const failed = builds.filter(({ status }) => status === 'rejected')
    if (failed.length) throw new Error(`${library}-check: ${failed.map(({ reason }) => reason.message).join('\n')}`)
    return builds.map(({ value }) => value)
}

/**
 * Download and unpack one published package.
 * @param {string} name
 * @param {string} range an exact version, or a range npm resolves as in a fresh install
 * @param {string} dir
 * @returns {Promise<NextPackage & { dependencies: Record<string, string> }>}
 */
export async function downloadPublished(name, range, dir) {
    const tarball = await pack([`${name}@${range}`], { cwd: dir, dir: path.join(dir, `${name}-pack`) })
    const unpacked = await unpack(tarball, path.join(dir, `${name}-package`))
    const { version, dependencies = {} } = JSON.parse(fs.readFileSync(path.join(unpacked, 'package.json'), 'utf-8'))
    return { name, label: `${name}@${version} from npm`, tarball, dir: unpacked, dependencies }
}

/** Every installed package of a copy, `node_modules/…` path → version. */
function installedVersions(copy) {
    const lock = JSON.parse(fs.readFileSync(path.join(copy, 'node_modules/.package-lock.json'), 'utf-8'))
    return Object.fromEntries(Object.entries(lock.packages).map(([name, { version }]) => [name, version]))
}

/**
 * The packages whose version differs between two `installedVersions`.
 * @param {Record<string, string>} before
 * @param {Record<string, string>} after
 * @returns {string[]} e.g. `parse5 7.3.0 → 8.0.0`
 */
export function versionChanges(before, after) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((name) => before[name] !== after[name])
        .sort()
        .map((name) => `${name.replace('node_modules/', '')} ${before[name] ?? '(none)'} → ${after[name] ?? '(none)'}`)
}

/** Where a package is installed in a copy, as `node_modules/…` paths. */
const placesOf = (copy, name) => Object.keys(installedVersions(copy))
    .filter((place) => `/${place}`.endsWith(`/node_modules/${name}`))

/**
 * Throw unless the copy holds each package exactly once, with the files of its tarball:
 * otherwise the second test run would quietly test the old version.
 * @param {string} copy
 * @param {{ name: string, dir: string }[]} packages `dir`: the unpacked tarball
 */
export function assertInstalled(copy, packages) {
    for (const { name, dir } of packages) {
        const places = placesOf(copy, name)
        if (places.length !== 1) throw new Error(`expected one ${name} in the tree, found ${places.length}: ${places.join(', ')}`)
        const target = path.join(copy, places[0])
        const wanted = hashFiles(dir, filesIn(dir))
        if (hashFiles(target, filesIn(target, ['node_modules'])) !== wanted) {
            throw new Error(`${places[0]} does not hold the files of the ${name} tarball`)
        }
    }
}

/**
 * A manifest that makes npm install each package once, whatever range a dependency asks
 * for. The package is a direct dependency too: npm refuses an override that contradicts
 * one, and without one it would keep a copy per dependent instead of a single one on top.
 * @param {object} manifest a `package.json`
 * @param {Pick<NextPackage, 'name'|'tarball'>[]} packages
 * @returns {object}
 */
export function forcedManifest(manifest, packages) {
    const forced = { ...manifest, dependencies: { ...manifest.dependencies }, overrides: { ...manifest.overrides } }
    for (const { name, tarball } of packages) {
        const spec = `file:${tarball}`
        const listed = ['devDependencies', 'optionalDependencies'].find((field) => manifest[field]?.[name]) ?? 'dependencies'
        forced[listed] = { ...forced[listed], [name]: spec }
        // An object holds overrides for the package's own dependencies; `.` is the package.
        const own = manifest.overrides?.[name]
        forced.overrides[name] = own && typeof own === 'object' ? { ...own, '.': spec } : spec
    }
    return forced
}

/** `npm install` in a copy; --no-save keeps the lockfile, so only what the next version needs changes. */
const npmInstall = (copy, tarballs) =>
    exec('npm', ['install', '--no-save', '--ignore-scripts', '--no-audit', '--no-fund', ...tarballs], { cwd: copy })

/**
 * Switch a copy to the next packages, and prove it. Its manifests are the same afterwards.
 * @param {string} copy
 * @param {NextPackage[]} packages
 * @param {{ forceOneCopy?: boolean, install?: typeof npmInstall }} [options]
 *   `forceOneCopy`: see `Check`; `install` is replaced in the tests
 * @returns {Promise<string[]>} the dependencies the next version was forced on, empty when their ranges allow it
 */
export async function switchPackages(copy, packages, { forceOneCopy = false, install = npmInstall } = {}) {
    const manifests = hashFiles(copy, MANIFESTS)
    await install(copy, packages.map(({ tarball }) => tarball))
    const nested = packages.flatMap(({ name }) => placesOf(copy, name)
        .filter((place) => place !== `node_modules/${name}`)
        .map((place) => place.slice('node_modules/'.length, -`/node_modules/${name}`.length)))
    const forced = forceOneCopy ? [...new Set(nested)].sort() : []
    if (forced.length) {
        const file = path.join(copy, 'package.json')
        const original = fs.readFileSync(file)
        fs.writeFileSync(file, JSON.stringify(forcedManifest(JSON.parse(original), packages), null, 4))
        try {
            await install(copy, [])
        } finally {
            fs.writeFileSync(file, original)
        }
    }
    if (hashFiles(copy, MANIFESTS) !== manifests) throw new Error(`the switch changed ${MANIFESTS.join(' or ')}`)
    assertInstalled(copy, packages)
    return forced
}

// Stands for a test file that fails although none of its tests does: it does not load, or
// a hook throws.
const WHOLE_FILE = '(the file itself)'

/**
 * Every test in a vitest JSON report, `file › test` → its status and the first line of its
 * failure.
 * @param {object} report
 * @param {string} root the folder vitest ran in
 * @returns {Record<string, { status: string, message: string }>}
 */
export function readTests(report, root) {
    const tests = {}
    const add = (key, status, message = '') => {
        let unique = key
        for (let n = 2; unique in tests; n++) unique = `${key} (${n})`
        tests[unique] = { status, message: message.trim().split('\n')[0] }
    }
    for (const { name, status, message, assertionResults } of report.testResults) {
        const file = path.relative(root, name)
        for (const test of assertionResults) add(`${file} › ${test.fullName}`, test.status, test.failureMessages?.[0])
        if (status === 'failed' && !assertionResults.some((test) => test.status === 'failed')) {
            add(`${file} › ${WHOLE_FILE}`, status, message)
        }
    }
    return tests
}

/** `<test>: <status>`, with the failure's first line when there is one. */
const describeTest = (name, test) => `${name}: ${[test?.status ?? 'did not run', test?.message].filter(Boolean).join(', ')}`

/**
 * Compare the test results of the two sides.
 * @param {{ code: number, tests: ReturnType<typeof readTests> }} npm
 * @param {{ code: number, tests: ReturnType<typeof readTests> }} next
 * @returns {{ regressions: string[], failingOnBoth: string[] }}
 */
export function compareTests(npm, next) {
    const regressions = []
    const failingOnBoth = []
    for (const name of new Set([...Object.keys(npm.tests), ...Object.keys(next.tests)])) {
        const [before, after] = [npm.tests[name], next.tests[name]]
        if (before?.status === 'failed') {
            if (after?.status === 'failed') failingOnBoth.push(describeTest(name, after))
        } else if (after?.status === 'failed' || (before?.status === 'passed' && after?.status !== 'passed')) {
            regressions.push(describeTest(name, after))
        }
    }
    // An unhandled error fails the run without failing a test.
    if (!regressions.length && npm.code === 0 && next.code !== 0) {
        regressions.push(`the run ends with exit code ${next.code} although no test fails`)
    }
    return { regressions, failingOnBoth }
}

/** The captured builds of one side, inputs hash → output hashes. */
function capturedBuilds(dir) {
    return Object.fromEntries(fs.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map(({ name }) => [name, fs.readdirSync(path.join(dir, name)).sort()]))
}

/** The files that differ between two folders, each with how. */
function changedFiles(a, b) {
    const [left, right] = [filesIn(a), filesIn(b)]
    return [...new Set([...left, ...right])].sort().flatMap((file) => {
        if (!right.includes(file)) return [`${file} (only with npm's)`]
        if (!left.includes(file)) return [`${file} (only with the next)`]
        const same = fs.readFileSync(path.join(a, file)).equals(fs.readFileSync(path.join(b, file)))
        return same ? [] : [file]
    })
}

/**
 * Compare the captured sites of the two sides.
 * @param {string} npmDir
 * @param {string} nextDir
 * @returns {{ npm: number, next: number, differences: { site: string, npm?: string, next?: string, files: string[] }[] }}
 *   `npm` and `next` of a difference are the output hashes; one is missing for a site only one side built
 */
export function compareCaptures(npmDir, nextDir) {
    const [npm, next] = [capturedBuilds(npmDir), capturedBuilds(nextDir)]
    const count = (builds) => Object.values(builds).flat().length
    const differences = []
    for (const site of [...new Set([...Object.keys(npm), ...Object.keys(next)])].sort()) {
        const [left, right] = [npm[site] ?? [], next[site] ?? []]
        const onlyNpm = left.filter((output) => !right.includes(output))
        const onlyNext = right.filter((output) => !left.includes(output))
        for (let i = 0; i < Math.max(onlyNpm.length, onlyNext.length); i++) {
            const [a, b] = [onlyNpm[i], onlyNext[i]]
            const files = a && b
                ? changedFiles(path.join(npmDir, site, a), path.join(nextDir, site, b))
                : filesIn(a ? path.join(npmDir, site, a) : path.join(nextDir, site, b))
            differences.push({ site, npm: a, next: b, files })
        }
    }
    return { npm: count(npm), next: count(next), differences }
}

const countPages = (dir) => filesIn(dir).filter((file) => file.endsWith('.html')).length

/**
 * Build one site of a copy and move its `public/` to `dir`, so that no build finds the
 * output of the one before. Throws when the build fails or writes no HTML.
 * @param {Site} site
 * @param {{ copy: string, dir: string, version: string }} options `version`: the library it is built with, for the error
 * @returns {Promise<string>} the moved `public/`
 */
export async function buildSite({ folder, command }, { copy, dir, version }) {
    const site = path.join(copy, folder)
    const output = path.join(site, 'public')
    const [program, ...args] = command
    fs.rmSync(output, { recursive: true, force: true })
    try {
        await exec(program, args, { cwd: site })
    } catch (error) {
        throw new Error(`the site ${folder} does not build with ${version}: ${error.message}`, { cause: error })
    }
    if (!fs.existsSync(output) || !countPages(output)) {
        throw new Error(`the site ${folder} does not build with ${version}: \`${command.join(' ')}\` wrote no HTML`)
    }
    const target = path.join(dir, folder, 'public')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.renameSync(output, target)
    return target
}

/**
 * Compare the two builds of a site, every file byte by byte.
 * @param {string} folder the site's folder in its repo
 * @param {string} npmDir its `public/` built with npm's version
 * @param {string} nextDir its `public/` built with the next one
 * @returns {{ folder: string, npm: number, next: number, files: string[] }} the HTML pages
 *   of each side and the files that differ
 */
export function compareBuilds(folder, npmDir, nextDir) {
    return { folder, npm: countPages(npmDir), next: countPages(nextDir), files: changedFiles(npmDir, nextDir) }
}

/** What must not change in a real repo: its commit, `git status` and installed packages. */
async function repoState(dir) {
    const git = async (...args) => (await exec('git', ['-C', dir, ...args], { cwd: dir })).stdout.trim()
    const lock = path.join(dir, 'node_modules/.package-lock.json')
    return {
        commit: await git('rev-parse', 'HEAD'),
        status: await git('--no-optional-locks', 'status', '--porcelain'),
        installed: fs.existsSync(lock) ? createHash('sha256').update(fs.readFileSync(lock)).digest('hex') : 'nothing installed',
    }
}

/** Run a copy's suite with the capture preloaded. */
async function runSuite(copy, capture) {
    fs.mkdirSync(capture, { recursive: true })
    const report = `${capture}.json`
    const args = ['node_modules/vitest/vitest.mjs', 'run', '--reporter=json', `--outputFile=${report}`, `--maxWorkers=${WORKERS}`]
    const env = { NODE_OPTIONS: `--import=${CAPTURE}`, NERA_DOWNSTREAM_CAPTURE: capture }
    const { code } = await exec(process.execPath, args, { cwd: copy, env, okCodes: [0, 1] })
    if (!fs.existsSync(report)) throw new Error('vitest wrote no report')
    return { code, tests: readTests(JSON.parse(fs.readFileSync(report, 'utf-8')), copy) }
}

/**
 * Why a comparison proves nothing, as a list of reasons; empty when it is complete.
 * @param {{ library: string, npmTests: { code: number, tests: ReturnType<typeof readTests> }, sites: { npm: number, next: number }, captureErrors: string[] }} result
 * @returns {string[]}
 */
export function gapsOf({ library, npmTests, sites, captureErrors }) {
    const gaps = []
    const { code, tests } = npmTests
    if (!Object.values(tests).some(({ status }) => status === 'passed')) gaps.push(`no test passed with npm's ${library}`)
    // Its tests may not have run at all, so failing on both sides says nothing about them.
    for (const name of Object.keys(tests).filter((test) => test.endsWith(WHOLE_FILE))) {
        gaps.push(`with npm's ${library}, ${describeTest(name, tests[name])}`)
    }
    // An unhandled error; compareTests() could not tell a new one from it.
    if (code !== 0 && !Object.values(tests).some(({ status }) => status === 'failed')) {
        gaps.push(`with npm's ${library}, the run ends with exit code ${code} although no test fails`)
    }
    if (!sites.npm) gaps.push(`no site was captured with npm's ${library}`)
    if (!sites.next) gaps.push(`no site was captured with the next ${library}`)
    for (const error of captureErrors) gaps.push(`a site was not captured: ${error}`)
    return gaps
}

/** Compare the suite's two runs and the sites they built, below `captures`. */
function compareSuites({ library, captures, npmTests, nextTests }) {
    const sites = compareCaptures(path.join(captures, 'npm'), path.join(captures, 'next'))
    const captureErrors = ['npm', 'next']
        .map((side) => path.join(captures, side, ERRORS_FILE))
        .filter((file) => fs.existsSync(file))
        .flatMap((file) => fs.readFileSync(file, 'utf-8').trim().split('\n'))
    return {
        npmTests, nextTests, sites,
        ...compareTests(npmTests, nextTests),
        gaps: gapsOf({ library, npmTests, sites, captureErrors }),
    }
}

/** Compare one repo on both sides, in a copy below `dir`. */
async function compareRepo(repo, { library, forceOneCopy, target: { suite, sites }, dir, packages }) {
    const copy = path.join(dir, 'copies', repo)
    const captures = path.join(dir, 'captures', repo)
    fs.mkdirSync(copy, { recursive: true })
    fs.mkdirSync(captures, { recursive: true })
    const archive = `${copy}.tar`
    await exec('git', ['-C', path.join(WORKSPACE, repo), 'archive', '--output', archive, 'HEAD'], { cwd: dir })
    await exec('tar', ['-xf', archive, '-C', copy], { cwd: dir })
    await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: copy })

    /** Run the suite and build the sites with the version installed now. */
    const runSide = async (side, version) => {
        const tests = suite ? await runSuite(copy, path.join(captures, side)) : null
        const outputs = []
        for (const site of sites) {
            outputs.push(await buildSite(site, { copy, dir: path.join(captures, `${side}-sites`), version }))
        }
        return { tests, outputs }
    }

    const before = installedVersions(copy)
    const npm = await runSide('npm', `npm's ${library}`)

    const forced = await switchPackages(copy, await packages, { forceOneCopy })
    const next = await runSide('next', `the next ${library}${forced.length ? ` (forced on ${forced.join(', ')})` : ''}`)

    const suites = suite
        ? compareSuites({ library, captures, npmTests: npm.tests, nextTests: next.tests })
        : { regressions: [], failingOnBoth: [], gaps: [] }
    const builds = sites.map(({ folder }, i) => compareBuilds(folder, npm.outputs[i], next.outputs[i]))
    return {
        npmVersion: before[`node_modules/${library}`],
        forced,
        ...suites,
        builds,
        versions: versionChanges(before, installedVersions(copy)),
        diff: await outputDiff(captures, suites.sites?.differences ?? [], builds),
    }
}

/** The text diff of the sites both sides built differently. */
async function outputDiff(captures, differences, builds) {
    const pairs = [
        ...differences.filter(({ npm, next }) => npm && next)
            .map(({ site, npm, next }) => [`npm/${site}/${npm}`, `next/${site}/${next}`]),
        ...builds.filter(({ files }) => files.length)
            .map(({ folder }) => ['npm', 'next'].map((side) => path.join(`${side}-sites`, folder, 'public'))),
    ]
    const diffs = []
    for (const pair of pairs) {
        const args = ['diff', '--no-index', '--no-color', '--no-ext-diff', '-U1', ...pair]
        diffs.push((await exec('git', args, { cwd: captures, okCodes: [0, 1] })).stdout.trimEnd())
    }
    return diffs.join('\n')
}

/** Check one repo; an error becomes part of the result, so the other repos still run. */
async function checkRepo(repo, context) {
    const source = path.join(WORKSPACE, repo)
    let state
    let result
    try {
        state = await repoState(source)
        result = await compareRepo(repo, context)
    } catch (error) {
        result = { error: error.message }
    }
    const after = state && await repoState(source)
    const changed = state ? Object.keys(state).filter((key) => state[key] !== after[key]) : []
    return { repo, ...state, ...result, changed }
}

/** Whether a repo's result holds a site that was built differently, by its suite or itself. */
function sitesDiffer({ sites, builds }) {
    return Boolean(sites?.differences.length || builds?.some(({ files }) => files.length))
}

/**
 * The exit code a repo's result stands for (see the header).
 * @param {object} result
 * @returns {0|1|2}
 */
export function codeOf(result) {
    const { error, gaps, changed, regressions } = result
    if (error || gaps.length || changed.length) return 2
    return regressions.length || sitesDiffer(result) ? 1 : 0
}

const VERDICTS = ['no difference', '**differs**', '**not checked completely**']

const list = (items) => items.map((item) => `- ${item}`)

/** `12 passed, 1 failed` */
function summary({ tests }) {
    const counts = {}
    for (const { status } of Object.values(tests)) counts[status] = (counts[status] ?? 0) + 1
    return Object.entries(counts).map(([status, count]) => `${count} ${status}`).join(', ') || 'no test ran'
}

/** A fenced block that its content cannot close; `max` lines at most, and it says so. */
function fenced(text, language, max = Infinity) {
    const lines = text.split('\n')
    const cut = lines.length > max ? [`… ${lines.length - max} more lines, see the kept sites`] : []
    const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((ticks) => ticks.length))
    const fence = '`'.repeat(longest + 1)
    return [`${fence}${language}`, ...lines.slice(0, max), fence, ...cut]
}

/** One repo's section of the report. */
function renderRepo(library, result) {
    const lines = [`## ${result.repo}: ${VERDICTS[codeOf(result)]}`, '']
    if (result.commit) {
        const local = result.status ? '; its uncommitted changes were not checked' : ''
        const real = result.changed.length
            ? `**changed during the run** (${result.changed.join(', ')})`
            : 'unchanged (`git status`, `node_modules/.package-lock.json`)'
        lines.push(`- Commit: ${result.commit}${local}`, `- The real repo: ${real}`)
    }
    if (result.error) return [...lines, '- Error:', '', ...fenced(result.error, 'text'), '']
    const { forced, sites, builds, regressions, failingOnBoth, gaps, versions, diff } = result
    if (forced.length) {
        const dependents = forced.map((name) => `\`${name}\``).join(', ')
        lines.push(
            `- **Forced:** the range of ${dependents} excludes the next ${library}; it was installed anyway, `
            + 'in the copy only. No user gets this combination from npm yet',
        )
    }
    if (sites) {
        lines.push(
            `- Tests with npm's ${library} ${result.npmVersion}: ${summary(result.npmTests)}`,
            `- Tests with the next ${library}: ${summary(result.nextTests)}`,
            `- Sites captured: ${sites.npm} with npm's, ${sites.next} with the next`,
            `- Built output: ${sites.differences.length ? `${sites.differences.length} sites differ` : sites.npm ? 'identical' : 'nothing to compare'}`,
        )
    }
    for (const { folder, npm, next, files } of builds) {
        const pages = `HTML pages ${npm} with npm's ${library} ${result.npmVersion}, ${next} with the next`
        lines.push(`- Site \`${folder}\`: ${pages}; ${files.length ? `files that differ: ${files.length}` : 'identical'}`)
    }
    lines.push(`- Package versions that differ: ${versions.join(', ') || 'none'}`, '')
    const section = (title, items) => {
        if (items.length) lines.push(`### ${title}`, '', ...list(items), '')
    }
    section('Not checked', gaps)
    section(`Tests that only pass with npm's ${library}`, regressions)
    section('Tests that fail on both sides (no difference)', failingOnBoth)
    const captured = (sites?.differences ?? []).map(({ site, npm, next, files }) => {
        const only = npm && next ? '' : ` (built only with ${npm ? 'npm\'s' : 'the next'})`
        return `${site}${only}: ${files.join(', ')}`
    })
    const built = builds.filter(({ files }) => files.length)
        .map(({ folder, files }) => `\`${folder}\`: ${files.join(', ')}`)
    section('Sites that differ', [...captured, ...built])
    if (diff) lines.push(...fenced(diff, 'diff', MAX_DIFF_LINES), '')
    return lines
}

/**
 * The Markdown report.
 * @param {{ library: string, node: string, labels: string[], results: object[], kept: string|null }} run
 * @returns {string}
 */
export function renderReport({ library, node, labels, results, kept }) {
    return [
        `# ${library} check`, '',
        `- Node ${node}`,
        ...labels.map((label) => `- The next ${library}: ${label}`),
        ...(kept ? [`- The built sites are kept in ${kept}`] : []),
        '',
        ...results.flatMap((result) => renderRepo(library, result)),
    ].join('\n')
}

/** Run `task` over `items`, at most `limit` at a time; resolves to the results in order. */
async function mapLimit(items, limit, task) {
    const results = []
    const queue = [...items.entries()]
    const worker = async () => {
        while (queue.length) {
            const [index, item] = queue.shift()
            results[index] = await task(item)
        }
    }
    await Promise.all(Array.from({ length: limit }, worker))
    return results
}

/**
 * Check the repos and render the report.
 * @param {Check} check
 * @param {{ release: string|null, repos: string[] }} options
 * @returns {Promise<{ code: number, markdown: string }>}
 */
async function runCheck({ library, targets = {}, nextPackages, forceOneCopy }, { release, repos }) {
    const missing = repos.filter((repo) => !fs.existsSync(path.join(WORKSPACE, repo, 'package-lock.json')))
    if (missing.length) throw new Error(`${library}-check: not in ${WORKSPACE}: ${missing.join(', ')}`)

    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${library}-check-`)))
    try {
        // Built while the repos install and run their first suite.
        const packages = nextPackages(release, dir)
        packages.catch(() => {}) // reported below; every repo awaits it too
        const results = await mapLimit(repos, PARALLEL_REPOS, (repo) =>
            checkRepo(repo, { library, forceOneCopy, target: targets[repo] ?? SUITE_ONLY, dir, packages }))
        const labels = (await packages).map(({ label }) => label)
        const code = Math.max(...results.map(codeOf))
        const kept = results.some(sitesDiffer) ? path.join(dir, 'captures') : null
        const markdown = renderReport({ library, node: process.version, labels, results, kept })
        for (const entry of fs.readdirSync(dir)) {
            if (!kept || entry !== 'captures') fs.rmSync(path.join(dir, entry), { recursive: true, force: true })
        }
        if (!kept) fs.rmdirSync(dir)
        return { code, markdown }
    } catch (error) {
        fs.rmSync(dir, { recursive: true, force: true })
        throw error
    }
}

/**
 * The command line of a check: report on stdout, errors on stderr, exit code as above.
 * @param {Check} check
 */
export async function main(check) {
    try {
        const options = parseArgs(process.argv.slice(2), check)
        assertNode(process.version, check)
        const { code, markdown } = await runCheck(check, options)
        console.log(markdown)
        process.exitCode = code
    } catch (error) {
        console.error(error.message)
        process.exitCode = 2
    }
}
