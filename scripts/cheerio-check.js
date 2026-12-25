#!/usr/bin/env node
// Checks the Nera repos that depend on cheerio against the next cheerio: are there tests
// that only pass with the cheerio of their lockfile, or sites that are built differently?
// "The next one" is the default branch of cheerio (`main`) and cheerio-select (`master`),
// built here, or a published cheerio with the cheerio-select a fresh install of it gets.
//
// Usage: node scripts/cheerio-check.js [--release <version>] [<repo> ...]
//   --release  check this published cheerio instead of building the source
//   <repo>     the repos to check, e.g. nera-plugin-images (default: all of CHECK.repos)
// Needs Node >= 22.19 (cheerio's floor on `main`), git, tar and the network.
//
// How it works, that it never changes a repo, and the exit codes (0 no difference,
// 1 a difference, 2 not checked completely): scripts/downstream/check.js.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildUpstreams, downloadPublished, main } from './downstream/check.js'

const LIBRARY = 'cheerio'

const UPSTREAMS = ['cheerio', 'cheerio-select']
    .map((name) => ({ name, repository: `cheeriojs/${name}`, build: ['npm', 'run', 'build'] }))

/**
 * The packages to switch to: both built from source, or a published cheerio and the
 * cheerio-select its range resolves to. The copies keep their lockfile, so without the
 * second one they would test the release with an older cheerio-select than users get.
 * @param {string|null} release
 * @param {string} dir
 * @returns {Promise<import('./downstream/check.js').NextPackage[]>}
 */
export async function nextPackages(release, dir) {
    if (!release) return buildUpstreams(UPSTREAMS, dir, { library: LIBRARY })
    const cheerio = await downloadPublished('cheerio', release, dir)
    const range = cheerio.dependencies['cheerio-select']
    return range ? [cheerio, await downloadPublished('cheerio-select', range, dir)] : [cheerio]
}

/** @type {import('./downstream/check.js').Check} */
export const CHECK = {
    library: LIBRARY,
    node: '>= 22.19.0',
    // The Nera repos with a cheerio dependency.
    repos: [
        'nera-plugin-code-blocks',
        'nera-plugin-consent',
        'nera-plugin-images',
        'nera-plugin-link-attributes',
        'nera-plugin-one-page',
        'nera-test-utils',
    ],
    nextPackages,
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main(CHECK)
