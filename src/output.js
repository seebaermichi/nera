/**
 * Bringing the output folder in line with a finished build. Internal: the
 * package does not export this module.
 *
 * A build that empties `public/` and writes it again leaves every page missing
 * for a while, and a server on that folder answers 404. So the build goes to
 * another folder, and `syncFolder` then changes the output folder file by file:
 * a page that existed before and still exists after it is there at any time, in
 * its old or its new version.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { walkFiles } from '@nera-static/plugin-utils/files'

// Pages are written after everything else, so a new page never points at an
// asset that is not there yet.
const PAGE = /\.html?$/i

// How many bytes of two files are compared at a time.
const CHUNK = 1024 * 1024

// The codes a rename or delete fails with on Windows while another program (a
// virus scanner, an editor, a server) holds the file open.
const BUSY = new Set(['EACCES', 'EBUSY', 'EPERM'])

// The pauses in milliseconds before each new try, a second in total. A real
// permission error has the same codes, so it must not take long to show.
const RETRY_DELAYS = [50, 100, 200, 300, 350]

// Run `change`, again after a pause while something is busy. In the end it
// rejects with the error of the last try, any other error at once. The
// `maxRetries` of `fs.rm` does not cover EACCES, and `fs.rename` has none.
const retryBusy = async (change) => {
    for (const delay of RETRY_DELAYS) {
        try {
            return await change()
        } catch (error) {
            if (!BUSY.has(error.code)) throw error
            await setTimeout(delay)
        }
    }
    return change()
}

const rename = (from, to) => retryBusy(() => fs.rename(from, to))

// Removes a file, a link (never what it points to) or a folder with its content.
const remove = (target) => retryBusy(() => fs.rm(target, { recursive: true, force: true }))

// What is at `target` itself, links not followed; `undefined` when nothing is.
// `bigint`, because an inode number on Windows can exceed what a Number holds.
const statEntry = async (target) => {
    try {
        return await fs.lstat(target, { bigint: true })
    } catch (error) {
        if (error.code === 'ENOENT') return undefined
        throw error
    }
}

/**
 * Copy one file, creating its folder and keeping its mode and timestamps.
 *
 * @param {string} from
 * @param {string} to
 * @returns {Promise<void>}
 */
export async function copyPreserving(from, to) {
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.copyFile(from, to)
    const { atime, mtime, mode } = await fs.stat(from)
    await fs.utimes(to, atime, mtime)
    await fs.chmod(to, mode)
}

// The files to write and, per folder ('' is the root), the names wanted in it.
// All paths are relative; a folder comes before the folders inside it.
const readWanted = (from) => {
    const files = walkFiles(from, { dotfiles: true, relative: true })
    const folders = new Map([['', new Set()]])
    for (const file of files) {
        let folder = ''
        for (const name of file.split(path.sep)) {
            if (!folders.has(folder)) folders.set(folder, new Set())
            folders.get(folder).add(name)
            folder = path.join(folder, name)
        }
    }
    return { files, folders }
}

// Under which of `names` (the entries of `folder`) the file system finds
// `name`: itself, or on a disk that ignores case or Unicode form the entry
// spelled differently. `undefined` when there is none.
const nameOnDisk = async (folder, name, names) => {
    if (names.has(name)) return name
    const wanted = await statEntry(path.join(folder, name))
    if (!wanted) return undefined

    const same = []
    for (const candidate of names) {
        const stat = await statEntry(path.join(folder, candidate))
        if (stat?.ino === wanted.ino && stat.dev === wanted.dev) same.push(candidate)
    }
    // Hard links share an inode, so the spelling decides between them.
    const fold = (value) => value.normalize('NFC').toLowerCase()
    return same.find((candidate) => fold(candidate) === fold(name)) ?? same[0]
}

// Make `target` a real folder. A file or a link in its place is removed, never
// followed: writing through a link would change files outside the output.
const ensureFolder = async (target) => {
    const stat = await statEntry(target)
    if (stat && !stat.isDirectory()) await remove(target)
    await fs.mkdir(target, { recursive: true })
}

// Rename the entries of `folder` that differ from a wanted name in case only.
// Replacing `About.html` by a file called `about.html` would keep the old name.
const alignNames = async (folder, wanted) => {
    const names = new Set(await fs.readdir(folder))
    for (const name of wanted) {
        const found = await nameOnDisk(folder, name, names)
        // Two wanted names that are one entry on this disk: either will do.
        if (found === undefined || wanted.has(found)) continue
        await rename(path.join(folder, found), path.join(folder, name))
        names.delete(found)
        names.add(name)
    }
}

// Whether two files of the same size hold the same bytes, read in parts, so
// a large video is never held in memory.
const sameBytes = async (a, b, size) => {
    const length = Math.min(size, CHUNK)
    const [left, right] = [Buffer.alloc(length), Buffer.alloc(length)]
    const handles = []
    try {
        for (const file of [a, b]) handles.push(await fs.open(file))
        for (let position = 0; position < size;) {
            const [one, two] = await Promise.all([
                handles[0].read(left, 0, length, position),
                handles[1].read(right, 0, length, position),
            ])
            // A file that became shorter while it was read is not the same.
            if (one.bytesRead === 0 || one.bytesRead !== two.bytesRead) return false
            if (left.compare(right, 0, one.bytesRead, 0, one.bytesRead) !== 0) return false
            position += one.bytesRead
        }
        return true
    } finally {
        for (const handle of handles) await handle.close()
    }
}

// Whether `to` already is what `from` would make it. Its mode is brought in
// line on the way, which does not touch the time a watcher looks at.
const isUpToDate = async (from, to) => {
    try {
        const [source, target] = await Promise.all([fs.stat(from), fs.lstat(to)])
        if (!target.isFile() || target.size !== source.size) return false
        if (!await sameBytes(from, to, source.size)) return false
        if (target.mode !== source.mode) await fs.chmod(to, source.mode)
        return true
    } catch {
        // Missing, unreadable or someone else's file: write it anew. What is
        // wrong with `from` shows up there.
        return false
    }
}

// Replace `to` in one go: the copy is written next to it, on the same file
// system, and renamed over it, so nobody reads half a file. A copy that a
// killed build leaves behind is no wanted name, so the next sync deletes it.
const replaceFile = async (from, to) => {
    if (await isUpToDate(from, to)) return
    const temporary = path.join(path.dirname(to), `.nera-${randomBytes(6).toString('hex')}.tmp`)
    try {
        await copyPreserving(from, temporary)
        // A file can be renamed over a file or a link, but not over a folder.
        if ((await statEntry(to))?.isDirectory()) await remove(to)
        await rename(temporary, to)
    } catch (error) {
        // The next sync deletes it if it cannot be removed now; the error to
        // report is the one that stopped the copy.
        await remove(temporary).catch(() => {})
        throw error
    }
}

// The paths of all wanted entries under the names they have on this disk. It
// can spell a name in its own way, and it can hold two wanted folders (`Img/`,
// `img/`) as one: comparing the wanted names would delete what was just written.
const pathsOnDisk = async (to, folders) => {
    const onDisk = new Map([['', '']])
    for (const [folder, wanted] of folders) {
        const parent = onDisk.get(folder)
        const target = path.join(to, parent)
        const names = new Set(await fs.readdir(target))
        for (const name of wanted) {
            const found = await nameOnDisk(target, name, names)
            onDisk.set(path.join(folder, name), path.join(parent, found ?? name))
        }
    }
    return new Set(onDisk.values())
}

// Delete everything below `folder` whose relative path is not in `keep`.
const removeStale = async (to, keep, folder = '') => {
    for (const entry of await fs.readdir(path.join(to, folder), { withFileTypes: true })) {
        const relative = path.join(folder, entry.name)
        if (!keep.has(relative)) await remove(path.join(to, relative))
        else if (entry.isDirectory()) await removeStale(to, keep, relative)
    }
}

/**
 * Make the folder `to` equal to the folder `from`, without a moment in which a
 * file that is in both is missing or half written. A file whose bytes are the
 * same is not written again, so it keeps its timestamp and wakes no watcher.
 * The order is assets, pages, deletions. An empty folder is not carried over.
 *
 * `to` stays the same folder, and is created when it is missing. Links in it
 * are replaced or removed, never followed; that goes for `to` itself too. A file
 * another program holds open is tried again for about a second.
 *
 * @param {string} from the finished build; it must exist and is not changed
 * @param {string} to the output folder; what is not in `from` is deleted there
 * @returns {Promise<void>}
 * @throws when `from` is no readable folder (before `to` is touched) or a file
 *     cannot be written; of the old output, only what stood in the way of a new
 *     file or folder is gone then. Also when a stale entry cannot be deleted,
 *     which is after everything new has been written
 */
export async function syncFolder(from, to) {
    // `walkFiles` takes a missing folder for an empty one, which would delete
    // the whole output.
    await fs.readdir(from)
    const { files, folders } = readWanted(from)

    // Resolved, because a trailing slash would make a linked `to` its target.
    const root = path.resolve(to)
    for (const [folder, wanted] of folders) {
        await ensureFolder(path.join(root, folder))
        await alignNames(path.join(root, folder), wanted)
    }

    const isPage = (file) => PAGE.test(file)
    for (const file of [...files.filter((name) => !isPage(name)), ...files.filter(isPage)]) {
        await replaceFile(path.join(from, file), path.join(root, file))
    }

    await removeStale(root, await pathsOnDisk(root, folders))
}
