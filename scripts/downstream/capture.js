// The preload of scripts/downstream/check.js (`node --import`): keeps the sites a test
// suite builds. test-utils' tempDir() deletes every temp site with fs.rmSync once its test file
// is done, so rmSync is wrapped: right before a folder goes, the `public/` of every Nera
// site in it is copied to $NERA_DOWNSTREAM_CAPTURE/<inputs>/<output>/, two hashes. <inputs>
// names the site by the files it is built from, so the same site has the same name in
// both runs; <output> keeps two different builds of equal inputs apart.
//
// Without NERA_DOWNSTREAM_CAPTURE the module changes nothing, so it can be imported for its
// helpers. A capture that fails is written to $NERA_DOWNSTREAM_CAPTURE/errors.log and never
// breaks the test that triggered it.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { walkFiles } from '@nera-static/plugin-utils/files'
import { escapeRegExp } from '@nera-static/plugin-utils/html'

// Read off the module object: a named import would follow it to the wrapper below.
const realRmSync = fs.rmSync

// The path of a temp folder; mkdtemp ends its name with six random characters.
const TEMP_ROOTS = [...new Set([fs.realpathSync(os.tmpdir()), os.tmpdir()])].map(escapeRegExp)
const TEMP_FOLDER = new RegExp(`((?:${TEMP_ROOTS.join('|')})/[\\w.-]*)[A-Za-z0-9]{6}(?![\\w.-])`, 'g')

/** The file in the capture folder that lists the captures that failed. */
export const ERRORS_FILE = 'errors.log'

// What a site holds besides its inputs: the build's output, its cache, its packages.
const NOT_INPUT = ['public', '.nera-cache', 'node_modules']

// A folder next to `public/` that makes its parent a Nera site.
const SITE_FOLDERS = ['pages', 'config']

/**
 * The files below `dir`, relative to it, without the top-level entries in `skip`.
 * @param {string} dir
 * @param {string[]} [skip]
 * @returns {string[]}
 */
export function filesIn(dir, skip = []) {
    return fs.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => !skip.includes(entry.name))
        .flatMap((entry) => {
            if (entry.isFile()) return [entry.name]
            if (!entry.isDirectory()) return []
            return walkFiles(path.join(dir, entry.name), { dotfiles: true, relative: true, symlinks: false })
                .map((file) => path.join(entry.name, file))
        })
        .sort()
}

/**
 * One hash over the names and contents of `files`. The random end of a temp folder's name
 * is left out of the contents: a site names its own folder and others, such as a local
 * plugin's, and they are called differently in every run.
 * @param {string} dir
 * @param {string[]} files relative to `dir`
 * @returns {string}
 */
export function hashFiles(dir, files) {
    const hash = createHash('sha256')
    for (const file of files) {
        const content = fs.readFileSync(path.join(dir, file), 'latin1').replace(TEMP_FOLDER, '$1')
        hash.update(JSON.stringify([file, content.length])).update(content, 'latin1')
    }
    return hash.digest('hex').slice(0, 16)
}

/** The Nera sites with a built `public/` in `dir`: `dir` itself or folders below it. */
function builtSites(dir) {
    const folders = fs.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    if (folders.includes('public') && SITE_FOLDERS.some((name) => folders.includes(name))) return [dir]
    return folders
        .filter((name) => !NOT_INPUT.includes(name))
        .flatMap((name) => builtSites(path.join(dir, name)))
}

/**
 * Copy the output of every built site in `dir` to `target`.
 * @param {string} dir the folder about to be deleted
 * @param {string} target the capture folder
 */
export function captureSites(dir, target) {
    for (const site of builtSites(dir)) {
        const output = path.join(site, 'public')
        const files = filesIn(output)
        if (!files.length) continue
        const inputs = path.join(target, hashFiles(site, filesIn(site, NOT_INPUT)))
        const name = hashFiles(output, files)
        fs.mkdirSync(inputs, { recursive: true })
        if (fs.existsSync(path.join(inputs, name))) continue
        // Test files run in parallel processes: copy aside, then move into place at once.
        const partial = fs.mkdtempSync(path.join(target, '.partial-'))
        fs.cpSync(output, partial, { recursive: true })
        try {
            fs.renameSync(partial, path.join(inputs, name))
        } catch (error) {
            realRmSync(partial, { recursive: true, force: true })
            if (!fs.existsSync(path.join(inputs, name))) throw error
        }
    }
}

const target = process.env.NERA_DOWNSTREAM_CAPTURE
if (target) {
    fs.rmSync = (dir, options) => {
        try {
            if (options?.recursive && fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
                captureSites(fs.realpathSync(dir), target)
            }
        } catch (error) {
            fs.appendFileSync(path.join(target, ERRORS_FILE), `${dir}: ${error.message}\n`)
        }
        return realRmSync(dir, options)
    }
    // Makes `import { rmSync } from 'node:fs'` see the wrapper too.
    syncBuiltinESMExports()
}
