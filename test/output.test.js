import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import path from 'node:path'
import fs from 'node:fs/promises'
import fssync from 'node:fs'
import { listFiles, tempDir, writeFiles } from '@nera-static/test-utils'
import { syncFolder } from '../src/output.js'

const OLD = new Date('2020-01-02T03:04:05Z')

describe('syncFolder', () => {
    let root, from, to

    beforeEach(() => {
        root = tempDir('nera-output-')
        from = path.join(root, 'staging')
        to = path.join(root, 'public')
        fssync.mkdirSync(from)
    })

    afterEach(() => {
        vi.restoreAllMocks()
    })

    const build = (files) => writeFiles(from, files)
    const output = (files) => writeFiles(to, files)
    const read = (file) => fssync.readFileSync(path.join(to, file), 'utf-8')
    const contents = (dir) =>
        Object.fromEntries(listFiles(dir).map((file) => [file, fssync.readFileSync(path.join(dir, file), 'utf-8')]))

    // Every rename and delete the sync does, as `['rename', 'a.html']` with
    // paths relative to the output; `check` runs before and after each one.
    const recordChanges = (check = () => {}) => {
        const changes = []
        const spyOn = (method, target) => {
            const original = fs[method]
            vi.spyOn(fs, method).mockImplementation(async (...args) => {
                check()
                const result = await original(...args)
                check()
                changes.push([method, path.relative(to, target(args))])
                return result
            })
        }
        spyOn('rename', (args) => args[1])
        spyOn('rm', (args) => args[0])
        return changes
    }

    it('creates a missing output folder, its parents and dotfiles', async () => {
        to = path.join(root, 'deep/er/public')
        build({ 'index.html': 'home', 'de/blog/a.html': 'a', '.well-known/security.txt': 'contact', '.htaccess': 'x' })

        await syncFolder(from, to)

        expect(contents(to)).toEqual(contents(from))
        expect(listFiles(to)).toHaveLength(4)
    })

    it('replaces changed files and deletes stale files and folders, the root stays', async () => {
        build({ 'index.html': 'new', 'blog/a.html': 'a' })
        output({
            'index.html': 'old',
            'gone.html': 'gone',
            '.gone': 'gone',
            'blog/gone.html': 'gone',
            'tags/deep/gone.html': 'gone',
        })
        fssync.mkdirSync(path.join(to, 'empty'))
        const { ino } = fssync.statSync(to)

        await syncFolder(from, to)

        expect(contents(to)).toEqual({ 'index.html': 'new', 'blog/a.html': 'a' })
        expect(fssync.readdirSync(to).sort()).toEqual(['blog', 'index.html'])
        expect(fssync.statSync(to).ino).toBe(ino)
    })

    it('empties the output for an empty build', async () => {
        output({ 'index.html': 'old', 'blog/a.html': 'a' })

        await syncFolder(from, to)

        expect(fssync.readdirSync(to)).toEqual([])
    })

    it('does not touch the output when the build folder is missing', async () => {
        output({ 'index.html': 'old' })

        await expect(syncFolder(path.join(root, 'nowhere'), to)).rejects.toThrow('ENOENT')

        expect(contents(to)).toEqual({ 'index.html': 'old' })
    })

    it('leaves a file with the same bytes alone and only aligns its mode', async () => {
        build({ 'index.html': 'same', 'run.sh': 'same' })
        output({ 'index.html': 'same', 'run.sh': 'same' })
        fssync.chmodSync(path.join(from, 'run.sh'), 0o755)
        for (const file of ['index.html', 'run.sh']) fssync.utimesSync(path.join(to, file), OLD, OLD)
        const inodes = () => ['index.html', 'run.sh'].map((file) => fssync.statSync(path.join(to, file)).ino)
        const before = inodes()

        await syncFolder(from, to)

        expect(inodes()).toEqual(before)
        expect(fssync.statSync(path.join(to, 'index.html')).mtime).toEqual(OLD)
        expect(fssync.statSync(path.join(to, 'run.sh')).mtime).toEqual(OLD)
        expect(fssync.statSync(path.join(to, 'run.sh')).mode & 0o777).toBe(0o755)
    })

    it('finds a difference of the same length, also behind the first part it compares', async () => {
        const big = Buffer.alloc(2 * 1024 * 1024 + 10, 'a')
        const changed = Buffer.from(big)
        changed[big.length - 1] = 'b'.charCodeAt(0)
        build({ 'big.bin': changed, 'a.html': 'new' })
        output({ 'big.bin': big, 'a.html': 'old' })

        await syncFolder(from, to)

        expect(fssync.readFileSync(path.join(to, 'big.bin')).equals(changed)).toBe(true)
        expect(read('a.html')).toBe('new')
    })

    it('gives a written file the mode and mtime of the build', async () => {
        build({ 'run.sh': 'new' })
        output({ 'run.sh': 'old' })
        fssync.chmodSync(path.join(from, 'run.sh'), 0o555)
        fssync.utimesSync(path.join(from, 'run.sh'), OLD, OLD)

        await syncFolder(from, to)

        const { mode, mtime } = fssync.statSync(path.join(to, 'run.sh'))
        expect(mode & 0o777).toBe(0o555)
        expect(mtime).toEqual(OLD)
    })

    it('turns a file into a folder and a folder into a file', async () => {
        build({ 'a/index.html': 'a', b: 'b' })
        output({ a: 'file', 'b/index.html': 'folder', 'b/deep/x.html': 'x' })

        await syncFolder(from, to)

        expect(contents(to)).toEqual({ 'a/index.html': 'a', b: 'b' })
    })

    // On a disk that ignores case, the old and the new name are one entry.
    it('follows a file and a folder renamed only in case', async () => {
        build({ 'about.html': 'new', 'same.html': 'same', 'blog/post.html': 'post' })
        output({ 'About.html': 'old', 'Same.html': 'same', 'Blog/Post.html': 'post', 'Blog/gone.html': 'gone' })

        await syncFolder(from, to)

        expect(contents(to)).toEqual({ 'about.html': 'new', 'same.html': 'same', 'blog/post.html': 'post' })
        expect(fssync.readdirSync(to).sort()).toEqual(['about.html', 'blog', 'same.html'])
    })

    it('follows a name that changed only in its Unicode form', async () => {
        const [composed, decomposed] = ['über.html'.normalize('NFC'), 'über.html'.normalize('NFD')]
        build({ [composed]: 'new' })
        output({ [decomposed]: 'old' })

        await syncFolder(from, to)

        expect(fssync.readdirSync(to)).toEqual(fssync.readdirSync(from))
        expect(read(composed)).toBe('new')
    })

    it('takes the right one of two hard links for a name that changed in case', async () => {
        build({ 'about.html': 'same', 'x.html': 'x' })
        output({ 'About.html': 'same' })
        fssync.linkSync(path.join(to, 'About.html'), path.join(to, 'Aaa.html'))

        await syncFolder(from, to)

        expect(contents(to)).toEqual({ 'about.html': 'same', 'x.html': 'x' })
    })

    it('replaces and removes links without touching what they point to', async () => {
        const outside = path.join(root, 'outside')
        writeFiles(outside, { 'page.html': 'mine', 'folder/a.html': 'mine', 'folder/keep.html': 'mine' })
        const before = contents(outside)
        build({ 'page.html': 'new', 'folder/a.html': 'new' })
        fssync.mkdirSync(to)
        fssync.symlinkSync(path.join(outside, 'page.html'), path.join(to, 'page.html'))
        fssync.symlinkSync(path.join(outside, 'folder'), path.join(to, 'folder'))
        fssync.symlinkSync(path.join(outside, 'folder'), path.join(to, 'stale-folder'))
        fssync.symlinkSync(path.join(outside, 'page.html'), path.join(to, 'stale.html'))
        fssync.symlinkSync(path.join(root, 'nowhere'), path.join(to, 'dangling'))

        await syncFolder(from, to)

        expect(contents(to)).toEqual({ 'page.html': 'new', 'folder/a.html': 'new' })
        expect(fssync.lstatSync(path.join(to, 'page.html')).isFile()).toBe(true)
        expect(fssync.lstatSync(path.join(to, 'folder')).isDirectory()).toBe(true)
        expect(fssync.readdirSync(to).sort()).toEqual(['folder', 'page.html'])
        expect(contents(outside)).toEqual(before)
    })

    it.each(['', path.sep])('replaces an output folder that is a link itself (path ending: "%s")', async (ending) => {
        const outside = path.join(root, 'outside')
        writeFiles(outside, { 'index.html': 'mine', 'keep.html': 'mine' })
        fssync.symlinkSync(outside, to)
        build({ 'index.html': 'new' })

        await syncFolder(from, `${to}${ending}`)

        expect(fssync.lstatSync(to).isDirectory()).toBe(true)
        expect(contents(to)).toEqual({ 'index.html': 'new' })
        expect(contents(outside)).toEqual({ 'index.html': 'mine', 'keep.html': 'mine' })
    })

    it('replaces an output folder that is a file', async () => {
        fssync.writeFileSync(to, 'file')
        build({ 'index.html': 'new' })

        await syncFolder(from, to)

        expect(contents(to)).toEqual({ 'index.html': 'new' })
    })

    it('writes assets, then pages, then deletes', async () => {
        build({ 'a.html': 'a', 'b/c.HTM': 'c', 'b/style.css': 'css', 'z.js': 'js' })
        output({ '0.css': 'gone', 'a.html': 'old' })
        const changes = recordChanges()

        await syncFolder(from, to)

        expect(changes).toEqual([
            ['rename', path.join('b', 'style.css')],
            ['rename', 'z.js'],
            ['rename', 'a.html'],
            ['rename', path.join('b', 'c.HTM')],
            ['rm', '0.css'],
        ])
    })

    it('has every surviving page in place, whole, at each change', async () => {
        build({ 'index.html': 'new home', 'about.html': 'same', 'blog/a.html': 'new a', 'app.js': 'new' })
        output({ 'index.html': 'old home', 'about.html': 'same', 'blog/a.html': 'old a', 'blog/gone.html': 'gone' })
        const changes = recordChanges(() => {
            expect(['old home', 'new home']).toContain(read('index.html'))
            expect(['old a', 'new a']).toContain(read('blog/a.html'))
            expect(read('about.html')).toBe('same')
        })

        await syncFolder(from, to)

        expect(changes).toHaveLength(4)
        expect(contents(to)).toEqual(contents(from))
    })

    it('leaves no temporary file and deletes nothing when a file cannot be written', async () => {
        build({ 'index.html': 'new', 'style.css': 'new' })
        output({ 'index.html': 'old', 'gone.html': 'gone' })
        const rename = fs.rename
        vi.spyOn(fs, 'rename').mockImplementation(async (source, target) => {
            if (target.endsWith('index.html')) throw new Error('disk full')
            return rename(source, target)
        })

        await expect(syncFolder(from, to)).rejects.toThrow('disk full')

        expect(contents(to)).toEqual({ 'index.html': 'old', 'gone.html': 'gone', 'style.css': 'new' })
    })

    describe('while another program holds a file open', () => {
        // `method` fails with `code` for the entry `name`, `times` times.
        // Returns the number of tries so far.
        const busy = (method, name, code, times) => {
            const original = fs[method]
            let tries = 0
            vi.spyOn(fs, method).mockImplementation(async (...args) => {
                const target = method === 'rename' ? args[1] : args[0]
                if (path.basename(target) !== name) return original(...args)
                tries++
                if (tries <= times) throw Object.assign(new Error(`${code}: ${name}`), { code })
                return original(...args)
            })
            return () => tries
        }

        beforeEach(() => {
            build({ 'index.html': 'new' })
            output({ 'index.html': 'old', 'gone.html': 'gone' })
        })

        it.each(['EPERM', 'EBUSY', 'EACCES'])('tries a rename and a delete again on %s', async (code) => {
            const renames = busy('rename', 'index.html', code, 2)
            const deletes = busy('rm', 'gone.html', code, 2)

            await syncFolder(from, to)

            expect(contents(to)).toEqual({ 'index.html': 'new' })
            expect([renames(), deletes()]).toEqual([3, 3])
        })

        it('gives up after about a second with the original error and keeps the old file', async () => {
            const renames = busy('rename', 'index.html', 'EPERM', Infinity)
            const start = performance.now()

            await expect(syncFolder(from, to)).rejects.toThrow('EPERM: index.html')

            expect(performance.now() - start).toBeGreaterThan(900)
            expect(renames()).toBe(6)
            expect(contents(to)).toEqual({ 'index.html': 'old', 'gone.html': 'gone' })
        })

        it('does not try again on another error', async () => {
            const renames = busy('rename', 'index.html', 'ENOSPC', Infinity)

            await expect(syncFolder(from, to)).rejects.toThrow('ENOSPC: index.html')

            expect(renames()).toBe(1)
        })
    })

    it('deletes a temporary file an interrupted build left behind', async () => {
        build({ 'index.html': 'new' })
        output({ 'index.html': 'old', '.nera-0123456789ab.tmp': 'half' })

        await syncFolder(from, to)

        expect(contents(to)).toEqual({ 'index.html': 'new' })
    })

    it('changes nothing when it runs again', async () => {
        build({ 'index.html': 'home', 'blog/a.html': 'a', 'style.css': 'css' })
        await syncFolder(from, to)
        const changes = recordChanges()

        await syncFolder(from, to)

        expect(changes).toEqual([])
    })
})
