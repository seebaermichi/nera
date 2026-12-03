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
