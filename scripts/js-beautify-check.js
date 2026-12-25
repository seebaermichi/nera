#!/usr/bin/env node
// Checks whether the next js-beautify formats Nera's pages like the one in the lockfiles:
// core runs every page through its `html()`, plugin-stacks every stack. The suites of both
// and three real sites are run and built with each. "The next one" is js-beautify's
// default branch, built here, or a published version.
//
// Usage: node scripts/js-beautify-check.js [--release <version>] [<repo> ...]
//   --release  check this published js-beautify instead of building the source
//   <repo>     the repos to check, e.g. nera-website (default: all of CHECK.repos)
// Needs a Node that js-beautify's default branch supports (CHECK.node), git, tar, bash and
// the network.
//
// A release outside the range of the published core or plugin-stacks (a 3.x while they ask
// for ^2.0.3) is forced on them in the copies, and the report says so: it then shows what
// users get once both are released with the new range, not what they get today.
//
// How it works, that it never changes a repo, and the exit codes (0 no difference,
// 1 a difference, 2 not checked completely): scripts/downstream/check.js.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildUpstreams, downloadPublished, main } from './downstream/check.js'

const LIBRARY = 'js-beautify'

const UPSTREAM = { name: LIBRARY, repository: 'beautifier/js-beautify', build: ['bash', 'tools/build.sh', 'js'] }

/** @type {Record<string, import('./downstream/check.js').Target>} */
const TARGETS = {
    generator: { suite: true, sites: [{ folder: '.', command: ['node', 'index.js'] }] },
    'nera-plugin-stacks': { suite: true, sites: [] },
    'nera-website': { suite: false, sites: [{ folder: '.', command: ['node_modules/.bin/nera', 'build'] }] },
    // Its plugins and the CLI are installed at the root of the repo.
    'nera-theme-business': {
        suite: false,
        sites: [{ folder: 'test/site', command: ['../../node_modules/.bin/nera', 'build'] }],
    },
}

/** @type {import('./downstream/check.js').Check} */
export const CHECK = {
    library: LIBRARY,
    // `engines.node` of js-beautify's default branch.
    node: '^22.22.2 || ^24.15.0 || >=26.0.0',
    repos: Object.keys(TARGETS),
    targets: TARGETS,
    nextPackages: async (release, dir) => release
        ? [await downloadPublished(LIBRARY, release, dir)]
        : buildUpstreams([UPSTREAM], dir, { library: LIBRARY }),
    forceOneCopy: true,
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main(CHECK)
