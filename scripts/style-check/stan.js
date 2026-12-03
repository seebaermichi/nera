// nera-stan, the handwriting check of one repo, run from the generator's own
// devDependency over any repo of the workspace (scripts/style-check.js, and the test
// that holds the repo templates to it). nera-stan builds its configuration itself and
// needs nothing installed in the repo it checks, so it runs on a fresh CI clone too.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'

/**
 * The path of the installed nera-stan bin, or null when the generator's
 * node_modules lack @nera-static/stan (no `npm ci` yet).
 * @returns {string|null}
 */
export function stanBin() {
    try {
        // '.' resolves to <package>/src/index.js; the bin lies at <package>/bin/.
        const entry = createRequire(import.meta.url).resolve('@nera-static/stan')
        const bin = path.resolve(path.dirname(entry), '../bin/nera-stan.js')
        return fs.existsSync(bin) ? bin : null
    } catch {
        return null
    }
}

/**
 * Run nera-stan over one repo.
 * @param {string} bin the path stanBin() returned
 * @param {string} dir the repo
 * @returns {{ status: number|null, lines: string[], summary: string }} the exit code, the
 *   finding lines of stdout and the summary line of stderr
 */
export function runStan(bin, dir) {
    const result = spawnSync(process.execPath, [bin, dir], { encoding: 'utf8' })
    const lines = (result.stdout || '').split('\n').filter(Boolean)
    const summary = (result.stderr || result.error?.message || '').trim().split('\n').at(-1) || ''
    return { status: result.status, lines, summary }
}

/** `n× rule` for every rule id the finding lines name, the most frequent first. */
function ruleCounts(lines) {
    const counts = new Map()
    for (const line of lines) {
        const rule = line.split(' ')[1] || '(unparsed line)'
        counts.set(rule, (counts.get(rule) || 0) + 1)
    }
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([rule, n]) => `${n}× ${rule}`)
}

/**
 * nera-stan over every fleet repo (D3: "fails on any failing nera-stan"): a repo
 * whose run exits non-zero is one finding, with nera-stan's summary and the rule ids
 * it reported. Without the generator's nera-stan (no `npm ci` in generator/) the
 * check is skipped with one note.
 * @param {Array} repos the repos of findRepos()
 * @param {{ stanBin?: string|null }} [ctx] tests pass their own bin
 */
export function checkStan(repos, ctx = {}) {
    const out = { findings: [], notes: [], tables: [] }
    const bin = 'stanBin' in ctx ? ctx.stanBin : stanBin()
    if (!bin) {
        out.notes.push({ check: 'stan', repo: '(all)', detail: '@nera-static/stan is not installed in generator/ (run npm ci there), so no repo was checked' })
        return out
    }
    for (const repo of repos.filter((r) => r.hygiene)) {
        const { status, lines, summary } = runStan(bin, repo.dir)
        if (status === 0) continue
        const rules = ruleCounts(lines)
        const detail = status === 1
            ? `${summary}${rules.length ? `: ${rules.join(', ')}` : ''}`
            : `could not run (exit ${status}): ${summary}`
        out.findings.push({ check: 'stan', repo: repo.name, item: 'nera-stan', detail })
    }
    return out
}
