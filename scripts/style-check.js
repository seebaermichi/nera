#!/usr/bin/env node
// Reads every Nera repo in the workspace and reports, as Markdown on stdout, the
// handwriting drift no single repo can see (roadmap "One handwriting", D3 in
// audit/consistency/README.md), and fails on any gap. Read-only: it never changes a repo.
//
// Usage: node scripts/style-check.js [--workspace <dir>] [--allow <file>] [--stan <file>]
//   --workspace  the folder holding the repos side by side (default: the parent of generator/)
//   --allow      the allow-list (default: scripts/style-check.allow.yaml)
//   --stan       the nera-stan bin to run in each repo (default: the generator's devDependency)
//
// What is a gap (exit 1) and what is information (stage 4 of the roadmap "One
// handwriting"): a gap is an open finding about a fleet repo, i.e. every repo
// findRepos() checks except nera-pro/file-service, or a broken or stale allow-list
// entry. The findings are a copy of a @nera-static/plugin-utils export in a fleet repo;
// a file that must be identical and differs or is missing (a variant declared under
// `nera-stan.variants` is nera-stan's to check); a repo template that differs from the
// fleet; a copied plugin view or script that differs from the installed plugin; a
// failing nera-stan run; and the hygiene gaps (LICENSE, husky, a missing engines.node,
// CHANGELOG.md or a plugin's config not shipped, a missing canonical .gitignore line,
// and a .gitignore line beyond the canonical file, the kind's additions and the repo's
// named ones, since nera-stan skips whatever the .gitignore ignores).
// Information never fails the run: candidates for plugin-utils (a name two repos
// define), copies found only in nera-pro/file-service, "could not check" notes (a
// fresh CI clone lacks an input) and the context tables. A deliberate deviation is an
// allow-list entry with its reason (scripts/style-check.allow.yaml), and only one the
// style guide or nera-stan's README names, or one with a filed follow-up.
//
// Exit 0 without a gap, 1 with one, 2 when the workspace is missing or holds no Nera
// repo, when nera-stan is not installed in generator/ or --stan names no file
// (checking nothing is not "all fine"), or on a usage error. In GitHub Actions the
// report is also appended to $GITHUB_STEP_SUMMARY.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { findRepos } from './style-check/repos.js'
import { HYGIENE_CHECKS } from './style-check/hygiene.js'
import { checkHelpers, HELPER_COLUMNS } from './style-check/helpers.js'
import { checkIdentical } from './style-check/identical.js'
import { checkCopies } from './style-check/copies.js'
import { checkTemplates } from './style-check/templates.js'
import { checkStan, stanBin } from './style-check/stan.js'
import { loadAllowList, applyAllowList, renderReport } from './style-check/report.js'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))

// The cross-repo sections, before the per-repo hygiene ones. `templates` compares the
// repo templates of scripts/new-repo.js with the fleet; `stan` runs the generator's
// nera-stan over every repo, so a repo that skipped its own lint still shows.
const DUPLICATION_CHECKS = [
    { id: 'helpers', title: 'Helpers defined in 2+ repos', run: checkHelpers, columns: HELPER_COLUMNS },
    { id: 'identical', title: 'Files that must be identical', run: checkIdentical },
    { id: 'templates', title: 'Templates', run: checkTemplates },
    { id: 'copies', title: 'Copied plugin files', run: checkCopies },
    { id: 'stan', title: 'nera-stan in each repo', run: checkStan },
]

const DEFAULTS = {
    workspace: path.resolve(scriptDir, '../..'),
    allow: path.join(scriptDir, 'style-check.allow.yaml'),
    stan: stanBin(),
}

/**
 * Run every check over a workspace and render the report.
 * @param {{ workspace: string, allow: string, stan?: string|null }} options
 * @returns {{ code: number, markdown?: string, error?: string }}
 */
export function styleCheck({ workspace, allow, stan = stanBin() }) {
    if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) {
        return { code: 2, error: `style-check: workspace ${workspace} is not a folder` }
    }
    const { repos, skipped } = findRepos(workspace)
    if (!repos.length) {
        return { code: 2, error: `style-check: workspace ${workspace} contains no Nera repo` }
    }
    // Without nera-stan no repo is linted and every declared variant goes unchecked,
    // so a missing bin is a setup error, never a note.
    if (!stan || !fs.existsSync(stan)) {
        const what = stan ? `nera-stan bin ${stan} not found` : '@nera-static/stan is not installed in generator/ (run npm ci there)'
        return { code: 2, error: `style-check: ${what}` }
    }
    const allowList = loadAllowList(allow)
    const used = new Set()
    // `check/repo` pairs a check could not look at ('(all)' = every repo): an allow-list
    // entry there matched nothing because nothing was compared, so it is not stale
    // (a workspace without generator/ has no canonical .gitignore, for one).
    const unchecked = new Set()
    const sections = [...DUPLICATION_CHECKS, ...HYGIENE_CHECKS].map((check) => {
        const { findings, notes, tables } = check.run(repos, { workspace, stanBin: stan })
        const { open, allowed, used: matched } = applyAllowList(findings, allowList.entries)
        for (const entry of matched) used.add(entry)
        for (const note of notes) unchecked.add(`${check.id}/${note.repo}`)
        return { title: check.title, open, allowed, notes, tables, columns: check.columns }
    })
    const isUnchecked = (entry) =>
        unchecked.has(`${entry.check}/(all)`) || unchecked.has(`${entry.check}/${entry.repo}`)
    const unused = allowList.entries.filter((entry) => !used.has(entry) && !isUnchecked(entry))
    const { markdown, gaps } = renderReport({
        workspace, repos, skipped, sections, allow: { invalid: allowList.invalid, unused },
    })
    return { code: gaps ? 1 : 0, markdown }
}

function parseArgs(argv) {
    const options = { ...DEFAULTS }
    for (let i = 0; i < argv.length; i++) {
        const key = argv[i].replace(/^--/, '')
        if (!(key in DEFAULTS) || argv[i + 1] === undefined) {
            const usage = '--workspace <dir>, --allow <file>, --stan <file>'
            throw new Error(`style-check: unknown or incomplete option ${argv[i]} (use ${usage})`)
        }
        options[key] = path.resolve(argv[++i])
    }
    return options
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    let result
    try {
        result = styleCheck(parseArgs(process.argv.slice(2)))
    } catch (error) {
        result = { code: 2, error: error.message }
    }
    if (result.error) console.error(result.error)
    if (result.markdown) {
        process.stdout.write(result.markdown)
        if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, result.markdown)
    }
    process.exitCode = result.code
}
