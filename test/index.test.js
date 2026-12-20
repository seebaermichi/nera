import { describe, it, expect, beforeEach } from 'vitest'
import path from 'node:path'
import fs from 'node:fs/promises'
import fssync from 'node:fs'
import { folders, makeSite, useSiteCwd } from '@nera-static/test-utils'
import run, * as core from '../src/index.js'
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
