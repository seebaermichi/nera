import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs/promises'
import fssync from 'node:fs'
import { listFiles, tempDir } from '@nera-static/test-utils'
import {
    copyFolder,
    copyPluginAssets,
    createHtmlFiles,
    deleteFolder,
    ignoreFiles,
    rewriteHtmlUrls,
    rewriteAssetUrls,
} from '../src/render.js'

describe('copyFolder', () => {
    let srcDir, publicDir, tmpRoot

    beforeEach(async () => {
        tmpRoot = tempDir('nera-render-')
        srcDir = path.join(tmpRoot, 'src', 'assets')
        publicDir = path.join(tmpRoot, 'public')

        await fs.mkdir(srcDir, { recursive: true })

        await fs.writeFile(path.join(srcDir, 'include.txt'), 'Include me')
        await fs.writeFile(path.join(srcDir, 'ignore.txt'), 'Ignore me')

        const cssIgnorePath = path.join(srcDir, 'css/ignore.css')
        await fs.mkdir(path.dirname(cssIgnorePath), { recursive: true })
        await fs.writeFile(cssIgnorePath, '/* CSS comment */')

        const ignoreFile = path.join(tmpRoot, 'src', '.neraignore')
        await fs.mkdir(path.dirname(ignoreFile), { recursive: true })
        await fs.writeFile(ignoreFile, 'ignore.txt\ncss/ignore.css\n')

    })

    it('copies files excluding ignored ones', async () => {
        await copyFolder(srcDir, publicDir)

        const exists = fssync.existsSync(publicDir)
        expect(exists).toBe(true)

        const files = exists ? listFiles(publicDir) : []

        expect(files).toContain('include.txt')
        expect(files).not.toContain('ignore.txt')
        expect(files).not.toContain(path.join('css', 'ignore.css'))
    })

    // Server config such as .htaccess must reach public/; the glob skips
    // dotfiles unless told otherwise.
    it('copies dotfiles and dot-directories', async () => {
        await fs.writeFile(path.join(srcDir, '.htaccess'), 'Options -Indexes')
        await fs.mkdir(path.join(srcDir, '.well-known'), { recursive: true })
        await fs.writeFile(
            path.join(srcDir, '.well-known', 'security.txt'),
            'Contact: mailto:x@example.com',
        )

        await copyFolder(srcDir, publicDir)

        const files = listFiles(publicDir)

        expect(files).toContain('.htaccess')
        expect(files).toContain(path.join('.well-known', 'security.txt'))
    })

    it('filters dotfiles listed in .neraignore', async () => {
        await fs.writeFile(path.join(srcDir, '.DS_Store'), '')
        await fs.writeFile(
            path.join(tmpRoot, 'src', '.neraignore'),
            'ignore.txt\n.DS_Store\n',
        )

        await copyFolder(srcDir, publicDir)

        const files = listFiles(publicDir)

        expect(files).not.toContain('.DS_Store')
    })

    // cpy skipped OS/editor clutter by default; the in-house copy keeps that.
    it('skips junk files even without a .neraignore entry', async () => {
        for (const junk of ['.DS_Store', 'Thumbs.db', 'notes.txt~', '._image.png', '.gitkeep', '.keep']) {
            await fs.writeFile(path.join(srcDir, junk), '')
        }

        await copyFolder(srcDir, publicDir)

        const files = listFiles(publicDir)

        expect(files).toEqual(['include.txt'])
    })

    it('copies only files, so an empty directory does not reach public/', async () => {
        await fs.mkdir(path.join(srcDir, 'empty'), { recursive: true })

        await copyFolder(srcDir, publicDir)

        expect(fssync.existsSync(path.join(publicDir, 'empty'))).toBe(false)
    })

    it('keeps the source file mtime', async () => {
        const past = new Date('2020-01-02T03:04:05Z')
        await fs.utimes(path.join(srcDir, 'include.txt'), past, past)

        await copyFolder(srcDir, publicDir)

        const { mtime } = await fs.stat(path.join(publicDir, 'include.txt'))
        expect(mtime.getTime()).toBe(past.getTime())
    })

    it('follows symlinks and skips a dangling one', async () => {
        const outside = path.join(tmpRoot, 'outside')
        await fs.mkdir(outside, { recursive: true })
        await fs.writeFile(path.join(outside, 'linked.txt'), 'via link')
        await fs.symlink(outside, path.join(srcDir, 'linked-dir'))
        await fs.symlink(path.join(outside, 'linked.txt'), path.join(srcDir, 'linked-file.txt'))
        await fs.symlink(path.join(tmpRoot, 'missing'), path.join(srcDir, 'dangling.txt'))
        // A link back up the tree must not loop.
        await fs.symlink(srcDir, path.join(outside, 'loop'))

        await copyFolder(srcDir, publicDir)

        const files = listFiles(publicDir)

        expect(files).toContain(path.join('linked-dir', 'linked.txt'))
        expect(files).toContain('linked-file.txt')
        expect(files).not.toContain('dangling.txt')
        expect(
            await fs.readFile(path.join(publicDir, 'linked-file.txt'), 'utf8'),
        ).toBe('via link')
    })

    // A folder reachable under two names (itself and a link to it) is copied
    // under both: only a link back up the tree is cut off.
    it('copies a folder under every name a link gives it', async () => {
        await fs.mkdir(path.join(srcDir, 'img'), { recursive: true })
        await fs.writeFile(path.join(srcDir, 'img', 'a.png'), 'png')
        await fs.symlink(path.join(srcDir, 'img'), path.join(srcDir, 'img-alias'))

        await copyFolder(srcDir, publicDir)

        const files = listFiles(publicDir)

        expect(files).toContain(path.join('img', 'a.png'))
        expect(files).toContain(path.join('img-alias', 'a.png'))
    })

    // §2d: the theme asset pass passes `null` so a theme package's payload is
    // never filtered by a .neraignore — author-controlled via `files:`.
    it('skips the ignore list entirely when ignoreBase is null', async () => {
        await copyFolder(srcDir, publicDir, null)

        const files = listFiles(publicDir)

        expect(files).toContain('include.txt')
        expect(files).toContain('ignore.txt') // not filtered
        expect(files).toContain(path.join('css', 'ignore.css'))
    })

    // §2d: the site asset pass passes the site root, so a site's .neraignore
    // keeps filtering its assets even though they moved under theme/assets and
    // the source folder's parent is no longer the site root.
    it('reads .neraignore from an explicit base directory', async () => {
        const base = path.join(tmpRoot, 'siteroot')
        await fs.mkdir(base, { recursive: true })
        await fs.writeFile(path.join(base, '.neraignore'), 'include.txt\n')

        await copyFolder(srcDir, publicDir, base)

        const files = listFiles(publicDir)

        // the explicit base's list wins; the parent's src/.neraignore is not read
        expect(files).not.toContain('include.txt')
        expect(files).toContain('ignore.txt')
    })

    // Root reads every file, so there it cannot fail that way.
    it.skipIf(process.getuid?.() === 0)('rejects with the source and the file when a file cannot be read', async () => {
        const file = path.join(srcDir, 'locked.txt')
        await fs.writeFile(file, 'x', { mode: 0o000 })

        const error = await copyFolder(srcDir, publicDir, null, 'theme assets').catch((err) => err)

        expect(error).toBeInstanceOf(Error)
        expect(error.message).toContain(`Could not copy theme assets: ${file}: EACCES`)
        expect(error.cause.code).toBe('EACCES')
    })

    it.skipIf(process.getuid?.() === 0)('rejects with the folder when a folder cannot be listed', async () => {
        const folder = path.join(srcDir, 'locked')
        await fs.mkdir(folder, { mode: 0o000 })

        try {
            await expect(copyFolder(srcDir, publicDir, null, 'site assets'))
                .rejects.toThrow(`Could not copy site assets: ${folder}: EACCES`)
        } finally {
            await fs.chmod(folder, 0o755)
        }
    })

    // The copy keeps the mode, so the site pass can meet a theme's 0444 file.
    it('replaces a read-only file of an earlier pass', async () => {
        await fs.mkdir(publicDir)
        await fs.writeFile(path.join(publicDir, 'include.txt'), 'theme', { mode: 0o444 })

        await copyFolder(srcDir, publicDir)

        expect(await fs.readFile(path.join(publicDir, 'include.txt'), 'utf8')).toBe('Include me')
    })

    it.skipIf(process.getuid?.() === 0)('keeps the file of an earlier pass when the new one cannot be read', async () => {
        const target = path.join(publicDir, 'locked.txt')
        await fs.mkdir(publicDir)
        await fs.writeFile(target, 'old')
        await fs.writeFile(path.join(srcDir, 'locked.txt'), 'new', { mode: 0o000 })

        await expect(copyFolder(srcDir, publicDir, null)).rejects.toThrow('EACCES')

        expect(await fs.readFile(target, 'utf8')).toBe('old')
    })

    // `watch-assets.js` starts a copy per change, also while one is running.
    it('lets copies into the same folder overlap', async () => {
        for (let i = 0; i < 30; i++) await fs.writeFile(path.join(srcDir, `${i}.txt`), 'x')

        await Promise.all([1, 2, 3].map(() => copyFolder(srcDir, publicDir, null)))

        expect((await fs.readdir(publicDir)).length).toBe((await fs.readdir(srcDir)).length)
    })

    // The theme, plugin and site passes each log a line; the label tells
    // them apart in the build log instead of three bare "Assets copied".
    describe('log line', () => {
        let log

        beforeEach(() => {
            log = vi.spyOn(console, 'log').mockImplementation(() => {})
        })

        afterEach(() => {
            log.mockRestore()
        })

        const logged = () => log.mock.calls.map((args) => args.at(-1))

        it('names the source when labelled', async () => {
            await copyFolder(srcDir, publicDir, null, 'theme assets')
            await copyFolder(
                path.join(tmpRoot, 'missing'),
                publicDir,
                null,
                'site assets',
            )

            expect(logged()).toEqual([
                'Theme assets copied',
                'No site assets found',
            ])
        })

        it('keeps the unlabelled text when the label is omitted', async () => {
            await copyFolder(srcDir, publicDir, null)
            await copyFolder(path.join(tmpRoot, 'missing'), publicDir, null)

            expect(logged()).toEqual(['Assets copied', 'No Assets found'])
        })
    })
})

describe('copyPluginAssets', () => {
    let tmpRoot, log

    beforeEach(async () => {
        tmpRoot = tempDir('nera-render-')
        await fs.mkdir(path.join(tmpRoot, 'payload'), { recursive: true })
        await fs.writeFile(path.join(tmpRoot, 'payload', 'a.css'), 'a {}')
        log = vi.spyOn(console, 'log').mockImplementation(() => {})
    })


    it('names the plugin in the log line of a directory entry', async () => {
        await copyPluginAssets(
            [
                {
                    from: path.join(tmpRoot, 'payload'),
                    to: '_nera',
                    plugin: 'code-blocks',
                },
            ],
            path.join(tmpRoot, 'public'),
        )

        expect(log.mock.calls.map((args) => args.at(-1))).toEqual([
            'Plugin "code-blocks" assets copied',
        ])
    })

    it('replaces a read-only file of an earlier pass with a single file', async () => {
        const target = path.join(tmpRoot, 'public')
        await fs.mkdir(target)
        await fs.writeFile(path.join(target, 'a.css'), 'theme', { mode: 0o444 })

        await copyPluginAssets(
            [{ from: path.join(tmpRoot, 'payload', 'a.css'), to: 'a.css', plugin: 'code-blocks' }],
            target,
        )

        expect(await fs.readFile(path.join(target, 'a.css'), 'utf8')).toBe('a {}')
    })
})

describe('createHtmlFiles', () => {
    let viewsDir, publicDir, tmpRoot

    beforeEach(async () => {
        tmpRoot = tempDir('nera-render-')
        viewsDir = path.join(tmpRoot, 'src', 'views')
        publicDir = path.join(tmpRoot, 'public')

        await fs.mkdir(viewsDir, { recursive: true })

        const layoutPath = path.join(viewsDir, 'index.pug')
        await fs.writeFile(
            layoutPath,
            'html\n  head\n    title #{meta.title}\n  body\n    h1= t("headline")',
        )
    })


    it('resolves absolute includes against the views folder', async () => {
        // Plugin READMEs document `include /vendor/<plugin>/<template>`, which
        // only compiles when pug is given a basedir.
        const vendorDir = path.join(viewsDir, 'vendor', 'x')
        await fs.mkdir(vendorDir, { recursive: true })
        await fs.writeFile(path.join(vendorDir, 'y.pug'), 'p Vendor partial')
        await fs.writeFile(
            path.join(viewsDir, 'with-include.pug'),
            'html\n  body\n    include /vendor/x/y.pug',
        )

        const data = {
            app: {},
            pagesData: [
                {
                    meta: {
                        layout: 'with-include.pug',
                        dirname: '/',
                        filename: 'index.html',
                        fullPath: '/index.html',
                    },
                },
            ],
        }

        await createHtmlFiles(data, viewsDir, publicDir)

        const content = await fs.readFile(
            path.join(publicDir, 'index.html'),
            'utf8',
        )
        expect(content).toContain('<p>Vendor partial</p>')
    })

    it('renders HTML from Pug template and writes to public folder', async () => {
        const data = {
            app: { lang: 'en', translations: { en: { headline: 'Welcome!' } } },
            pagesData: [
                {
                    meta: {
                        layout: 'index.pug',
                        title: 'Home',
                        lang: 'en',
                        dirname: '/',
                        filename: 'index.html',
                        fullPath: '/index.html',
                    },
                },
            ],
        }

        await createHtmlFiles(data, viewsDir, publicDir)

        const filePath = path.join(publicDir, 'index.html')
        const exists = fssync.existsSync(filePath)
        expect(exists).toBe(true)

        const content = await fs.readFile(filePath, 'utf8')
        expect(content).toContain('<h1>Welcome!</h1>')
        expect(content).toContain('<title>Home</title>')
    })

    describe('t()', () => {
        const pageData = (meta) => ({
            meta: {
                layout: 'index.pug',
                dirname: '/',
                filename: 'index.html',
                fullPath: '/index.html',
                ...meta,
            },
        })
        const translations = {
            de: { headline: 'Willkommen!' },
            en: { headline: 'Welcome!' },
        }
        const render = async (app, meta) => {
            await createHtmlFiles(
                { app, pagesData: [pageData(meta)] },
                viewsDir,
                publicDir,
            )
            return fs.readFile(path.join(publicDir, 'index.html'), 'utf8')
        }

        it('finds the translations of a page lang with surrounding spaces', async () => {
            const html = await render({ lang: 'en', translations }, { lang: 'de ' })
            expect(html).toContain('<h1>Willkommen!</h1>')
        })

        it('falls back to the site lang when the page sets none', async () => {
            const html = await render({ lang: 'de', translations }, {})
            expect(html).toContain('<h1>Willkommen!</h1>')
        })

        it('reads the en translations when neither page nor site sets a lang', async () => {
            const html = await render({ translations }, {})
            expect(html).toContain('<h1>Welcome!</h1>')
        })

        it('returns the key when the language has no such entry', async () => {
            const html = await render({ translations: { de: {} } }, { lang: 'de' })
            expect(html).toContain('<h1>headline</h1>')
        })
    })

    it('logs each page as the path written under public/, without base_path', async () => {
        const pageData = (dirname, filename) => ({
            meta: {
                layout: 'index.pug',
                dirname,
                filename,
                fullPath: path.posix.join(dirname, filename),
            },
        })
        const data = {
            app: { basePath: '/repo' },
            pagesData: [
                pageData('/', 'index.html'),
                pageData('/', 'about.html'),
                pageData('/de', 'index.html'),
            ],
        }
        const log = vi.spyOn(console, 'log').mockImplementation(() => {})

        try {
            await createHtmlFiles(data, viewsDir, publicDir)
            const lines = log.mock.calls
                .map((args) => args.at(-1))
                .filter((line) => line.startsWith('HTML created:'))

            expect(lines).toEqual([
                'HTML created: /index.html',
                'HTML created: /about.html',
                'HTML created: /de/index.html',
            ])
            expect(fssync.existsSync(path.join(publicDir, 'de/index.html'))).toBe(true)
        } finally {
            log.mockRestore()
        }
    })
})

describe('ignoreFiles (deprecated)', () => {
    it('says whether the asset pass keeps a file, the opposite of isIgnoredAsset', () => {
        const root = path.join('site', 'assets')
        const list = ['images', 'robots']
        expect(ignoreFiles(list, path.join(root, 'images', 'a.png'), root)).toBe(false)
        expect(ignoreFiles(list, path.join(root, 'images'), root)).toBe(false)
        expect(ignoreFiles(list, path.join(root, 'robots.txt'), root)).toBe(true)
        expect(ignoreFiles([], path.join(root, 'a.css'), root)).toBe(true)
    })
})

describe('deleteFolder', () => {
    let publicDir

    beforeEach(async () => {
        publicDir = path.join(tempDir('nera-render-'), 'public')
        await fs.mkdir(publicDir)
        await fs.writeFile(path.join(publicDir, 'temp.txt'), 'test')
    })

    it('removes the public folder if it exists', async () => {
        expect(fssync.existsSync(publicDir)).toBe(true)

        await deleteFolder(publicDir)

        expect(fssync.existsSync(publicDir)).toBe(false)
    })
})

describe('rewriteHtmlUrls (base_path)', () => {
    const BP = '/nera-website'

    it('prefixes root-absolute href/src/data-search-index attributes', () => {
        const html =
            '<link href="/css/main.css"><a href="/de/index.html">de</a>' +
            '<script src="/js/search.js"></script>' +
            '<input data-search-index="/search-index.json">'
        expect(rewriteHtmlUrls(html, BP)).toBe(
            '<link href="/nera-website/css/main.css">' +
                '<a href="/nera-website/de/index.html">de</a>' +
                '<script src="/nera-website/js/search.js"></script>' +
                '<input data-search-index="/nera-website/search-index.json">',
        )
    })

    it('leaves external, protocol-relative, and anchor URLs untouched', () => {
        const html =
            '<a href="https://example.com/x">e</a>' +
            '<img src="//cdn.example.com/i.png">' +
            '<a href="#top">top</a><a href="page.html">rel</a>'
        expect(rewriteHtmlUrls(html, BP)).toBe(html)
    })

    it('is idempotent — never double-prefixes an already-prefixed URL', () => {
        const once = rewriteHtmlUrls('<a href="/a.html">a</a>', BP)
        expect(rewriteHtmlUrls(once, BP)).toBe(once)
        expect(once).toBe('<a href="/nera-website/a.html">a</a>')
    })

    it('prefixes each URL in a srcset list, preserving descriptors', () => {
        const html = '<img srcset="/a.png 1x, /b.png 2x">'
        expect(rewriteHtmlUrls(html, BP)).toBe(
            '<img srcset="/nera-website/a.png 1x, /nera-website/b.png 2x">',
        )
    })

    it('keeps a comma inside a srcset URL and the list\'s own spacing', () => {
        const html =
            '<img srcset="/a.png?w=1,2 1x,/b.png  2x , data:image/png;base64,AA 3x">'
        expect(rewriteHtmlUrls(html, BP)).toBe(
            '<img srcset="/nera-website/a.png?w=1,2 1x,/nera-website/b.png  2x , data:image/png;base64,AA 3x">',
        )
    })

    it('leaves non-root-absolute values and the base path itself alone', () => {
        const html =
            '<a href="/repo">a</a><a href="relative.html">b</a>' +
            '<a href="mailto:x@example.com">c</a><img srcset="/repo 1x">'
        expect(rewriteHtmlUrls(html, '/repo')).toBe(html)
    })

    it('is a no-op with an empty basePath', () => {
        const html = '<a href="/a.html">a</a>'
        expect(rewriteHtmlUrls(html, '')).toBe(html)
    })

    it('leaves quoted attributes in inline code text untouched', () => {
        const html =
            '<p>Use <code>script(src="/js/search.js")</code> and ' +
            '<code>link(href=\'/css/main.css\')</code>.</p>'
        expect(rewriteHtmlUrls(html, BP)).toBe(html)
    })

    it('leaves <pre> text untouched but prefixes elements inside it', () => {
        const html =
            '<pre><code class="hljs">img(src="/a.png" srcset="/a.png 1x")\n' +
            '<span class="x">a(href="/b.html")</span>' +
            '<a href="/c.html">c</a></code></pre>'
        expect(rewriteHtmlUrls(html, BP)).toBe(
            '<pre><code class="hljs">img(src="/a.png" srcset="/a.png 1x")\n' +
                '<span class="x">a(href="/b.html")</span>' +
                '<a href="/nera-website/c.html">c</a></code></pre>',
        )
    })

    it('prefixes every attribute of a tag with ">" in another value', () => {
        const html =
            '<a title="a > b" href="/a.html">a</a>' +
            '<img alt=\'x > y\' src="/i.png" srcset="/i.png 1x, /j.png 2x">'
        expect(rewriteHtmlUrls(html, BP)).toBe(
            '<a title="a > b" href="/nera-website/a.html">a</a>' +
                '<img alt=\'x > y\' src="/nera-website/i.png" ' +
                'srcset="/nera-website/i.png 1x, /nera-website/j.png 2x">',
        )
    })

    it('keeps text with a bare "<", comments and the doctype intact', () => {
        const html =
            '<!doctype html><!-- keep --><p>a < b, src="/x.js"</p>' +
            '<script src="/app.js"></script>'
        expect(rewriteHtmlUrls(html, BP)).toBe(
            '<!doctype html><!-- keep --><p>a < b, src="/x.js"</p>' +
                '<script src="/nera-website/app.js"></script>',
        )
    })

    it('stays linear on many stray, never-closed "<a x" in text', () => {
        const html = '<a x'.repeat(50000)
        const start = performance.now()
        expect(rewriteHtmlUrls(html, BP)).toBe(html)
        // The scan that let `<` into a tag took ~20 s here; linear is ms.
        expect(performance.now() - start).toBeLessThan(1000)
    })

    it('leaves text after a stray "<a x" alone, prefixes the next tag', () => {
        expect(
            rewriteHtmlUrls('<p>if a <a x(href="/z")</p><link href="/m.css">', BP),
        ).toBe('<p>if a <a x(href="/z")</p><link href="/nera-website/m.css">')
    })

    it('prefixes a tag whose quoted value holds a "<"', () => {
        expect(
            rewriteHtmlUrls('<a title="a < b" href="/a.html">a</a>', BP),
        ).toBe('<a title="a < b" href="/nera-website/a.html">a</a>')
    })
})

describe('rewriteAssetUrls (base_path)', () => {
    const BP = '/nera-website'
    let dir

    beforeEach(() => {
        dir = tempDir('nera-render-')
    })

    it('rewrites url(/…) in CSS but not external or relative urls', async () => {
        const css =
            '@font-face{src:url("/fonts/x.woff2")}' +
            '.a{background:url(/img/a.png)}' +
            '.b{background:url(https://cdn/x.png)}'
        const file = path.join(dir, 'main.css')
        await fs.writeFile(file, css)

        await rewriteAssetUrls(dir, BP)

        expect(await fs.readFile(file, 'utf-8')).toBe(
            '@font-face{src:url("/nera-website/fonts/x.woff2")}' +
                '.a{background:url(/nera-website/img/a.png)}' +
                '.b{background:url(https://cdn/x.png)}',
        )
    })

    it('rewrites start_url and icon src in a .webmanifest', async () => {
        const file = path.join(dir, 'site.webmanifest')
        await fs.writeFile(
            file,
            JSON.stringify({
                start_url: '/',
                icons: [{ src: '/icon-192.png' }, { src: 'https://cdn/i.png' }],
            }),
        )

        await rewriteAssetUrls(dir, BP)

        const out = JSON.parse(await fs.readFile(file, 'utf-8'))
        expect(out.start_url).toBe('/nera-website/')
        expect(out.icons[0].src).toBe('/nera-website/icon-192.png')
        expect(out.icons[1].src).toBe('https://cdn/i.png')
    })

    it('rewrites href/url values in a .json asset (e.g. the search index)', async () => {
        const file = path.join(dir, 'search-index.json')
        const original = JSON.stringify([
            { title: 'About', href: '/about.html', content: 'see /docs later' },
            { title: 'Ext', url: 'https://x/y', href: '/de/x.html' },
        ])
        await fs.writeFile(file, original)

        await rewriteAssetUrls(dir, BP)

        const out = JSON.parse(await fs.readFile(file, 'utf-8'))
        expect(out[0].href).toBe('/nera-website/about.html')
        // a path mentioned inside a non-URL field is left untouched
        expect(out[0].content).toBe('see /docs later')
        expect(out[1].href).toBe('/nera-website/de/x.html')
        expect(out[1].url).toBe('https://x/y')
    })

    it('is a no-op with an empty basePath', async () => {
        const file = path.join(dir, 'main.css')
        await fs.writeFile(file, '.a{background:url(/img/a.png)}')
        await rewriteAssetUrls(dir, '')
        expect(await fs.readFile(file, 'utf-8')).toBe(
            '.a{background:url(/img/a.png)}',
        )
    })
})

describe('dotenv loading', () => {
    let tmpRoot

    beforeEach(async () => {
        tmpRoot = tempDir('nera-render-')
        await fs.writeFile(path.join(tmpRoot, '.env'), 'NERA_DOTENV_PROBE=loaded\n')
    })


    it('loads .env from the site root without printing the injected-env banner', () => {
        // A child process, because render.js calls dotenv.config() once at
        // import time — this worker imported it long ago, from another cwd.
        const renderUrl = pathToFileURL(
            path.resolve(import.meta.dirname, '../src/render.js'),
        ).href
        const env = { ...process.env }
        delete env.NERA_DOTENV_PROBE
        const result = spawnSync(
            process.execPath,
            [
                '--input-type=module',
                '-e',
                `await import(${JSON.stringify(renderUrl)}); console.log(process.env.NERA_DOTENV_PROBE)`,
            ],
            { cwd: tmpRoot, env, encoding: 'utf8' },
        )

        expect(result.status).toBe(0)
        expect(result.stdout.trim()).toBe('loaded')
        expect(result.stderr + result.stdout).not.toContain('injected env')
    })
})
