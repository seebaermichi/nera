import { describe, it, expect, beforeEach, vi } from 'vitest'
import path from 'node:path'
import fs from 'node:fs/promises'
import fssync from 'node:fs'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { folders, listFiles, makeSite, tempDir, useSiteCwd, writeFiles } from '@nera-static/test-utils'
import run, * as core from '../src/index.js'
import {
    copyFolder,
    copyPluginAssets,
    createHtmlFiles,
    hashAssetUrls,
    rewriteAssetUrls,
} from '../src/render.js'
import * as engineSubpath from '@nera-static/core/engine'
import pkg from '../package.json' with { type: 'json' }

describe('run()', () => {
    let root

    beforeEach(() => {
        root = makeSite({
            files: {
                'config/app.yaml': 'name: Site\nlang: en',
                'pages/index.md': '---\ntitle: Site\nlayout: layout.pug\n---\n\n# Hello World\n',
                'views/layout.pug': 'doctype html\nhtml\n  head\n    title #{ meta.title }\n  body !{content}\n',
                'assets/style.css': 'body { background: #fff; }',
            },
        })
    })

    it('generates full static site', async () => {
        const { dist } = folders(root)

        await run({ folders: folders(root) })

        expect(fssync.existsSync(path.join(dist, 'index.html'))).toBe(true)
        expect(fssync.existsSync(path.join(dist, 'style.css'))).toBe(true)

        const html = await fs.readFile(path.join(dist, 'index.html'), 'utf-8')
        expect(html).toMatch(/<title>Site<\/title>/)
        expect(html).toMatch(/<h1[^>]*>Hello World<\/h1>/)
    })

    it('builds the site process.cwd() names with the default, relative folders', async () => {
        const site = useSiteCwd({
            'package.json': '{ "name": "cwd-site", "type": "module" }\n',
            'config/app.yaml': 'name: Cwd\nlang: en\n',
            'pages/index.md': '---\ntitle: Cwd\nlayout: layout.pug\n---\n\n# Hi\n',
            'views/layout.pug': 'doctype html\nhtml\n  head\n    title #{ meta.title }\n  body !{content}\n',
            'assets/style.css': 'body {}',
        })

        await run()

        const html = await fs.readFile(path.join(site, 'public/index.html'), 'utf-8')
        expect(html).toMatch(/<title>Cwd<\/title>/)
        expect(html).toMatch(/<h1[^>]*>Hi<\/h1>/)
        expect(fssync.readFileSync(path.join(site, 'public/style.css'), 'utf-8')).toBe('body {}')
    })

    it('fails with folderErrors\' message when a folders.<key> is no string, before touching public/', async () => {
        const site = useSiteCwd({
            'config/app.yaml': 'name: Broken\nfolders:\n  views:\n',
            'pages/index.md': '---\ntitle: Broken\nlayout: layout.pug\n---\n\n# Hi\n',
            'views/layout.pug': 'doctype html\nhtml\n  body !{content}\n',
            'public/keep.html': 'from an earlier build',
        })
        const [expected] = core.folderErrors({ folders: { views: null } })

        await expect(run()).rejects.toMatchObject({
            code: 'ERR_NERA_FOLDER_INVALID',
            message: expected.message,
        })
        expect(expected.message).toContain('`folders.views` in config/app.yaml is empty')
        expect(fssync.readFileSync(path.join(site, 'public/keep.html'), 'utf-8')).toBe('from an earlier build')
    })

    it('names every invalid folders.<key> in one message', async () => {
        useSiteCwd({
            'config/app.yaml': 'name: Broken\nfolders:\n  pages: 3\n  views: [a]\n',
        })

        const error = await run().catch((err) => err)

        expect(error.code).toBe('ERR_NERA_FOLDER_INVALID')
        expect(error.message).toContain('`folders.pages` in config/app.yaml is a number')
        expect(error.message).toContain('`folders.views` in config/app.yaml is a list')
    })
})

describe('run() over an earlier build', () => {
    const LAYOUT = 'doctype html\nhtml\n  body !{content}\n'
    const markdown = (text, layout = 'layout.pug') => `---\nlayout: ${layout}\n---\n\n${text}\n`

    let root, dist, temporary

    // Every file of `dir` with its content, mode and time of change.
    const snapshot = (dir) =>
        Object.fromEntries(listFiles(dir).map((file) => {
            const { mode, mtimeMs } = fssync.statSync(path.join(dir, file))
            return [file, { content: fssync.readFileSync(path.join(dir, file), 'latin1'), mode, mtimeMs }]
        }))
    const withoutTimes = (files) =>
        Object.fromEntries(Object.entries(files).map(([file, { content, mode }]) => [file, { content, mode }]))

    beforeEach(() => {
        root = makeSite({
            files: {
                'pages/index.md': markdown('home one'),
                'views/layout.pug': LAYOUT,
                'assets/css/main.css': 'body { color: red }',
            },
        })
        dist = path.join(root, 'public')
        // `os.tmpdir()` reads the environment on every call, so what a build
        // puts there can be told from what other tests do.
        temporary = tempDir('nera-tmpdir-')
        for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, temporary)
        return () => vi.unstubAllEnvs()
    })

    it('never leaves an existing page missing or empty while it rebuilds', async () => {
        const names = Array.from({ length: 30 }, (_, i) => `page-${i}`)
        const write = (text) =>
            writeFiles(root, Object.fromEntries(names.map((name) => [`pages/${name}.md`, markdown(`${name} ${text}`)])))
        write('one')
        await run({ folders: folders(root) })

        write('two')
        let building = true
        const build = run({ folders: folders(root) }).finally(() => (building = false))
        const seen = new Set()
        let rounds = 0
        while (building) {
            for (const name of names) {
                const file = path.join(dist, `${name}.html`)
                const html = fssync.existsSync(file) ? fssync.readFileSync(file, 'utf-8') : 'missing'
                const version = html.match(new RegExp(`${name} (one|two)</p>[^]*</html>`))
                seen.add(version ? version[1] : `${name}: ${html || 'empty'}`)
            }
            rounds++
            await nextTurn()
        }
        await build

        expect([...seen].sort()).toEqual(['one', 'two'])
        expect(rounds).toBeGreaterThan(10)
    })

    it('leaves the output and the temp folder as they were when rendering fails', async () => {
        writeFiles(root, { 'pages/z.md': markdown('z one') })
        await run({ folders: folders(root) })
        const before = snapshot(dist)

        writeFiles(root, {
            'pages/index.md': markdown('home two'),
            'pages/new.md': markdown('new'),
            'pages/z.md': markdown('z two', 'broken.pug'),
            'views/broken.pug': '- throw new Error("layout is broken")\n',
            'assets/css/main.css': 'body { color: blue }',
        })
        await expect(run({ folders: folders(root) })).rejects.toThrow('layout is broken')

        expect(snapshot(dist)).toEqual(before)
        expect(fssync.readdirSync(temporary)).toEqual([])
    })

    // Root reads every file, so there it cannot fail that way.
    it.skipIf(process.getuid?.() === 0)('leaves the output and the temp folder as they were when an asset cannot be copied', async () => {
        await run({ folders: folders(root) })
        const before = snapshot(dist)

        writeFiles(root, { 'pages/index.md': markdown('home two') })
        const locked = path.join(root, 'assets/css/main.css')
        fssync.chmodSync(locked, 0o000)
        await expect(run({ folders: folders(root) })).rejects.toThrow(`Could not copy site assets: ${locked}`)

        expect(snapshot(dist)).toEqual(before)
        expect(fssync.readdirSync(temporary)).toEqual([])
    })

    it('builds without an assets folder and with a dangling link in it', async () => {
        fssync.rmSync(path.join(root, 'assets'), { recursive: true })
        await run({ folders: folders(root) })
        expect(listFiles(dist)).toEqual(['index.html'])

        fssync.mkdirSync(path.join(root, 'assets'))
        fssync.symlinkSync(path.join(root, 'nowhere'), path.join(root, 'assets/dangling.css'))
        await run({ folders: folders(root) })
        expect(listFiles(dist)).toEqual(['index.html'])
    })

    it('replaces what changed, deletes what is gone, leaves the rest and the temp folder alone', async () => {
        writeFiles(root, { 'pages/blog/gone.md': markdown('gone'), 'assets/gone.css': 'x' })
        await run({ folders: folders(root) })
        writeFiles(root, {
            'pages/index.md': markdown('home two'),
            'pages/blog': null,
            'assets/gone.css': null,
            'public/by-hand.html': 'written into the output',
        })
        const css = fssync.statSync(path.join(dist, 'css/main.css'))

        await run({ folders: folders(root) })

        expect(listFiles(dist)).toEqual(['css/main.css', 'index.html'])
        expect(fssync.existsSync(path.join(dist, 'blog'))).toBe(false)
        expect(fssync.readFileSync(path.join(dist, 'index.html'), 'utf-8')).toContain('home two')
        expect(fssync.statSync(path.join(dist, 'css/main.css')).ino).toBe(css.ino)
        expect(fssync.readdirSync(temporary)).toEqual([])
    })

    it('writes to the folders.dist of config/app.yaml, relative to the working directory', async () => {
        const site = useSiteCwd({
            'config/app.yaml': 'name: Demo\nfolders:\n  dist: ./build/site\n',
            'pages/index.md': markdown('home'),
            'views/layout.pug': LAYOUT,
            'build/other.txt': 'not part of the output',
            'build/site/stale.html': 'stale',
        })

        await run()

        expect(listFiles(path.join(site, 'build'))).toEqual(['other.txt', 'site/index.html'])
        expect(fssync.existsSync(path.join(site, 'public'))).toBe(false)
    })

    it('builds a site outside the working directory and writes nothing into the latter', async () => {
        const cwd = useSiteCwd({ 'public/index.html': 'another site' })
        writeFiles(root, { 'public/stale.html': 'stale' })

        await run({ folders: folders(root) })

        expect(listFiles(dist)).toEqual(['css/main.css', 'index.html'])
        expect(listFiles(cwd)).toEqual(['public/index.html'])
    })

    it('fails as before when the settings name no dist folder', async () => {
        const withoutDist = { ...folders(root), dist: undefined }

        await expect(run({ folders: withoutDist })).rejects.toThrow(TypeError)

        expect(fssync.existsSync(dist)).toBe(false)
        expect(fssync.readdirSync(temporary)).toEqual([])
    })

    it('gives the same files as the render stages writing straight into an empty folder', async () => {
        writeFiles(root, {
            'config/app.yaml': 'name: Demo\nlang: en\ntheme: ./base\nbase_path: /sub\nasset_hashing: true\n',
            'pages/index.md': markdown('[about](/about.html) ![x](/_img/pic.png)'),
            'pages/de/index.md': markdown('Startseite', 'theme.pug'),
            'views/layout.pug': 'doctype html\nhtml\n  head\n    link(rel="stylesheet" href="/css/main.css")\n  body !{content}\n',
            'base/views/theme.pug': 'doctype html\nhtml\n  head\n    link(rel="stylesheet" href="/css/theme.css")\n  body !{content}\n',
            'base/assets/css/theme.css': 'body { background: url(/img/bg.png) }',
            'base/assets/css/main.css': 'theme version',
            'base/assets/img/bg.png': 'PNG background',
            'assets/css/main.css': '@font-face { src: url("../fonts/a.woff2") }',
            'assets/fonts/a.woff2': new Uint8Array([0, 255, 128, 10]),
            'assets/site.webmanifest': '{ "start_url": "/", "icons": [{ "src": "/img/bg.png" }] }',
            'assets/search.json': '[{ "href": "/de/index.html" }]',
            'assets/.well-known/security.txt': 'Contact: x',
            'cache/pic.png': 'PNG picture',
            'plugins/images/index.js':
                `export const getAssets = () => [{ from: ${JSON.stringify(path.join(root, 'cache'))}, to: '_img' }]\n`,
        })
        fssync.chmodSync(path.join(root, 'assets/search.json'), 0o600)

        // `theme: ./base` is looked up from the working directory.
        vi.spyOn(process, 'cwd').mockReturnValue(root)

        // The body of `run()` up to 4.24.0, after it had deleted the output.
        const settings = { folders: folders(root) }
        const expected = tempDir('nera-direct-')
        const direct = core.loadAppData(settings)
        const theme = core.resolveTheme({ app: direct.app })
        direct.app = { ...direct.app, theme: { name: theme.name, package: theme.package, config: theme.config } }
        direct.pagesData = core.getPagesData(direct.pages, settings.folders.pages)
        const data = await core.getPluginsData(direct, settings.folders.plugins)
        await createHtmlFiles(data, settings.folders.views, expected, theme)
        await copyFolder(theme.assetsRoot, expected, null)
        await copyPluginAssets(data.assets, expected)
        await copyFolder(settings.folders.assets, expected, root)
        await rewriteAssetUrls(expected, data.app.basePath)
        await hashAssetUrls(expected, data.app.basePath, true)

        // An output that is in the way in every sense: stale and changed
        // files, a folder where a file goes and a file where a folder goes.
        writeFiles(root, {
            'public/stale/deep/x.html': 'stale',
            'public/index.html': 'old',
            'public/search.json/x': 'a folder',
            'public/de': 'a file',
        })
        await run(settings)

        const built = withoutTimes(snapshot(dist))
        expect(built).toEqual(withoutTimes(snapshot(expected)))
        expect(built['index.html'].content).toMatch(/href="\/sub\/css\/main\.css\?v=\w{10}"/)
        expect(built['index.html'].content).toMatch(/src="\/sub\/_img\/pic\.png\?v=\w{10}"/)
        expect(Object.keys(built)).toHaveLength(10)
    })
})

describe('public API: the template-engine seam', () => {
    it('exports compileLayout and templateExtension from the barrel', () => {
        expect(typeof core.compileLayout).toBe('function')
        expect(core.templateExtension).toBe('.pug')
    })

    it('exports the same bindings as @nera-static/core/engine', () => {
        expect(engineSubpath.compileLayout).toBe(core.compileLayout)
        expect(engineSubpath.templateExtension).toBe(core.templateExtension)
    })

    it('ships the module the ./engine export points at', () => {
        const target = pkg.exports['./engine']
        expect(target).toBe('./src/engine.js')
        expect(pkg.files).toContain(target.replace(/^\.\//, ''))
    })
})
