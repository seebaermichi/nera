// Files that must be identical across the repos of a kind, for scripts/style-check.js.
// The majority's content is the reference: a repo whose file differs is a deviant, a
// repo without the file is missing it. No canonical copy is assumed, so the check works
// on a CI clone of the public fleet as well as on the local workspace. A repo that
// declares a named variant of a file under `nera-stan.variants` in its package.json
// (nera-stan's README lists them) is left out of that file's vote: nera-stan checks the
// variant inside the repo, and the exception lives in one place.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/**
 * The groups, in report order:
 *   file       the path inside each repo
 *   kinds      only repos of these kinds (default: every checked repo)
 *   perKind    compare within each kind separately (themes and plugins lint differently)
 *   published  only packages that publish (a package.json without `private`)
 *   noSite     leave the site out, as nera-stan's canonical hooks do
 *   missing    false: do not report the file missing (the husky check already does)
 */
export const IDENTICAL_GROUPS = [
    { file: 'eslint.config.js', perKind: true },
    { file: '.github/workflows/publish.yml', published: true },
    { file: '.github/dependabot.yml' },
    { file: '.github/FUNDING.yml' },
    { file: '.husky/pre-commit', missing: false, noSite: true },
    { file: '.husky/pre-push', missing: false, noSite: true },
    { file: 'test/helpers/html.js', kinds: ['theme'] },
]

/** A content hash that ignores line endings and trailing whitespace at the end of the file. */
export function contentHash(text) {
    return crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n').replace(/\s+$/, '')).digest('hex')
}

/** The nera-stan variant a repo declares for a file, or undefined. */
export function declaredVariant(repo, file) {
    const variant = repo.pkg?.['nera-stan']?.variants?.[file]
    return typeof variant === 'string' && variant.trim() ? variant : undefined
}

/**
 * The repos a group compares: those with hygiene checks, narrowed by `kinds`,
 * `published` and `noSite`, without the ones that declare a variant of the file.
 */
export function groupMembers(repos, group) {
    return repos.filter((repo) => {
        if (!repo.hygiene) return false
        if (group.kinds && !group.kinds.includes(repo.kind)) return false
        if (group.published && (!repo.pkg || repo.pkg.private)) return false
        if (group.noSite && repo.kind === 'site') return false
        return !declaredVariant(repo, group.file)
    })
}

/**
 * The contents of one file across a set of repos, most common first.
 *   sorted    `[hash, repo names]` per variant, the largest group first
 *   missing   the repos without the file
 *   majority  the hash two or more repos agree on and no other variant ties, else null
 * @param {string} rel the path inside each repo
 * @param {Array} repos
 */
export function fileVariants(rel, repos) {
    const variants = new Map()
    const missing = []
    for (const repo of repos) {
        const file = path.join(repo.dir, rel)
        if (!fs.existsSync(file)) {
            missing.push(repo.name)
            continue
        }
        const hash = contentHash(fs.readFileSync(file, 'utf8'))
        if (!variants.has(hash)) variants.set(hash, [])
        variants.get(hash).push(repo.name)
    }
    const present = repos.length - missing.length
    const sorted = [...variants].sort((a, b) => b[1].length - a[1].length)
    const tie = sorted.length > 1 && sorted[0][1].length === sorted[1][1].length
    const majority = present >= 2 && !tie ? sorted[0][0] : null
    return { sorted, missing, present, majority }
}

/** The scope a group's findings name: `<kind> repos` per kind, its `kinds`, or every repo. */
export const groupScope = (group, kind) => (kind ? `${kind} repos` : group.kinds ? `${group.kinds.join('/')} repos` : 'repos')

/**
 * Compare one file across one set of repos and push its findings. With fewer than two
 * repos holding the file there is nothing to compare. A tie for the most common
 * content is no majority: every holder is reported, none is assumed right.
 */
function compare(group, scope, repos, out) {
    const { sorted: variants, missing, present, majority } = fileVariants(group.file, repos)
    if (present < 2) return

    const sorted = variants.map(([, names]) => names)
    const tie = !majority
    const add = (repo, detail) => out.findings.push({ check: 'identical', repo, item: group.file, detail })
    if (tie) {
        const note = `no majority: ${sorted.length} variants among ${present} ${scope}`
        for (const names of sorted) for (const repo of names) add(repo, note)
    } else {
        const note = `differs from the ${sorted[0].length} of ${present} ${scope} that agree`
        for (const names of sorted.slice(1)) for (const repo of names) add(repo, note)
    }
    if (group.missing !== false) {
        for (const repo of missing) add(repo, `missing (${present} of ${repos.length} ${scope} have it)`)
    }
    out.tables[0].rows.push([`\`${group.file}\``, scope, String(repos.length), String(sorted.length), tie ? 'none (tie)' : `${sorted[0].length} of ${present}`])
}

/**
 * Every IDENTICAL_GROUPS file across its repos: deviants from the majority, missing
 * files, a context table of how many variants each group has, and one of the
 * declared nera-stan variants left out of the vote.
 * @param {Array} repos the repos of findRepos()
 * @param {object} [ctx]
 * @param {Array} [groups] defaults to IDENTICAL_GROUPS (tests pass their own)
 */
export function checkIdentical(repos, ctx, groups = IDENTICAL_GROUPS) {
    const out = { findings: [], notes: [], tables: [{ caption: 'Groups compared', header: ['file', 'scope', 'repos', 'variants', 'majority'], rows: [] }] }
    const declared = { caption: 'Declared nera-stan variants (checked by nera-stan in the repo)', header: ['repo', 'file', 'variant'], rows: [] }
    for (const group of groups) {
        for (const repo of repos.filter((r) => r.hygiene && declaredVariant(r, group.file))) {
            declared.rows.push([repo.name, `\`${group.file}\``, declaredVariant(repo, group.file)])
        }
        const set = groupMembers(repos, group)
        if (!group.perKind) {
            compare(group, groupScope(group), set, out)
            continue
        }
        const kinds = [...new Set(set.map((repo) => repo.kind))].sort()
        for (const kind of kinds) compare(group, groupScope(group, kind), set.filter((repo) => repo.kind === kind), out)
    }
    out.tables.push(declared)
    return out
}
