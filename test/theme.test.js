import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import path from 'node:path'
import fs from 'node:fs/promises'
import fssync from 'node:fs'
import Module from 'node:module'
import { tempDir, useSiteCwd } from '@nera-static/test-utils'
import {
    resolveTheme,
    deepMerge,
    checkThemeCompatibility,
    readGeneratorVersion,
} from '../src/theme.js'
import { createHtmlFiles } from '../src/render.js'
import run from '../src/index.js'

// The exact text resolveTheme throws for a theme root without views/ (D1/D2):
// the root site-relative, the fix after ' — '. An Error instance makes toThrow
// compare the whole message, not a substring, so a trailing period fails too.
const noViews = (spec, rel) =>
    new Error(
        `theme: "${spec}" resolved to ${rel}, but it has no views/ folder — ` +
            'point `theme:` in config/app.yaml (or NERA_THEME) at a theme ' +
            'folder with views/, or remove it to build without a theme',
    )

// The exact text checkGeneratorCompatibility throws (D1): the fix after ' — ',
// no trailing period.
const tooOld = (name, range, version) =>
    new Error(
        `theme "${name}" requires Nera generator ${range}, but this generator ` +
            `is ${version} — update the generator (\`nera update\`) or install ` +
            `a theme version compatible with ${version}`,
    )

describe('resolveTheme', () => {
    let tmpRoot

    beforeEach(() => {
        tmpRoot = tempDir('nera-theme-')
    })

    it('returns null when no theme is configured', () => {
        expect(resolveTheme({ app: {} })).toBeNull()
        expect(resolveTheme({ app: { theme: undefined } })).toBeNull()
    })

    it('resolves a local theme to the views root at the package root', async () => {
        // The spec names the theme root; payload sits directly at that root, no
        // `theme/` wrapper (§1b, revised). Here the root is a subfolder, so
        // `./my-theme`.
        await fs.mkdir(path.join(tmpRoot, 'my-theme', 'views'), {
            recursive: true,
        })

        const theme = resolveTheme({
            app: { theme: './my-theme' },
            cwd: tmpRoot,
        })

        expect(theme.name).toBe('./my-theme')
        expect(theme.root).toBe(path.join(tmpRoot, 'my-theme'))
        expect(theme.viewsRoot).toBe(path.join(tmpRoot, 'my-theme', 'views'))
    })

    it('resolves `theme: .` — the theme root is the cwd itself', async () => {
        // Package root is the cwd, so the payload is <cwd>/views directly (§1b,
        // revised — no wrapper).
        await fs.mkdir(path.join(tmpRoot, 'views'), { recursive: true })

        const theme = resolveTheme({ app: { theme: '.' }, cwd: tmpRoot })

        expect(theme.viewsRoot).toBe(path.join(tmpRoot, 'views'))
    })

    it('resolves a bare name to @nera-static/theme-<name> in node_modules', async () => {
        // Simulate an installed package: <cwd>/node_modules/@nera-static/
        // theme-docs with its payload at the package root and a package.json
        // exposing itself.
        const pkgRoot = path.join(
            tmpRoot,
            'node_modules',
            '@nera-static',
            'theme-docs',
        )
        await fs.mkdir(path.join(pkgRoot, 'views'), {
            recursive: true,
        })
        await fs.writeFile(
            path.join(pkgRoot, 'package.json'),
            JSON.stringify({
                name: '@nera-static/theme-docs',
                version: '1.0.0',
                exports: { './package.json': './package.json' },
            }),
        )
        // The site itself needs a package.json for createRequire's base.
        await fs.writeFile(
            path.join(tmpRoot, 'package.json'),
            JSON.stringify({ name: 'site' }),
        )

        const theme = resolveTheme({ app: { theme: 'docs' }, cwd: tmpRoot })

        // require.resolve returns the realpath, so normalise the expected root
        // through it too (macOS /var → /private/var).
        const realPkgRoot = await fs.realpath(pkgRoot)
        expect(theme.package).toBe('@nera-static/theme-docs')
        expect(theme.viewsRoot).toBe(path.join(realPkgRoot, 'views'))
        expect(theme.assetsRoot).toBe(path.join(realPkgRoot, 'assets'))
    })

    it('fails loudly when a bare-name theme is not installed', async () => {
        await fs.writeFile(
            path.join(tmpRoot, 'package.json'),
            JSON.stringify({ name: 'site' }),
        )
        expect(() =>
            resolveTheme({ app: { theme: 'nope' }, cwd: tmpRoot }),
        ).toThrow(
            new Error(
                'theme: "nope" — package @nera-static/theme-nope is not ' +
                    'installed; run `npm install @nera-static/theme-nope`',
            ),
        )
    })

    it('uses a scoped third-party spec verbatim as the package name', async () => {
        await fs.writeFile(
            path.join(tmpRoot, 'package.json'),
            JSON.stringify({ name: 'site' }),
        )
        expect(() =>
            resolveTheme({ app: { theme: '@acme/my-theme' }, cwd: tmpRoot }),
        ).toThrow(
            new Error(
                'theme: "@acme/my-theme" — package @acme/my-theme is not ' +
                    'installed; run `npm install @acme/my-theme`',
            ),
        )
    })

    it('fails with what to do when the spec is blank', () => {
        // `theme: "  "` names no package (themePackage → null); it must not
        // turn into a lookup of a package called "null".
        expect(() =>
            resolveTheme({ app: { theme: '  ' }, cwd: tmpRoot }),
        ).toThrow(
            new Error(
                'theme: "  " is blank — set `theme:` in config/app.yaml (or ' +
                    'NERA_THEME) to a theme name, or remove it to build without a theme',
            ),
        )
    })

    it('fails loudly when a local theme is missing', () => {
        expect(() =>
            resolveTheme({ app: { theme: './nope' }, cwd: tmpRoot }),
        ).toThrow(noViews('./nope', 'nope'))
    })

    it('names the site itself as `.` when `theme: .` has no views/', () => {
        expect(() =>
            resolveTheme({ app: { theme: '.' }, cwd: tmpRoot }),
        ).toThrow(noViews('.', '.'))
    })

    it('names an installed package without views/ site-relative', async () => {
        // The resolved package root is a realpath (macOS /var → /private/var)
        // while cwd is not; the message must still read node_modules/…, never
        // ../../private/….
        const pkgRoot = path.join(
            tmpRoot,
            'node_modules',
            '@nera-static',
            'theme-bare',
        )
        await fs.mkdir(pkgRoot, { recursive: true })
        await fs.writeFile(
            path.join(pkgRoot, 'package.json'),
            JSON.stringify({ name: '@nera-static/theme-bare', version: '1.0.0' }),
        )
        await fs.writeFile(
            path.join(tmpRoot, 'package.json'),
            JSON.stringify({ name: 'site' }),
        )

        expect(() =>
            resolveTheme({ app: { theme: 'bare' }, cwd: tmpRoot }),
        ).toThrow(
            noViews('bare', path.join('node_modules', '@nera-static', 'theme-bare')),
        )
    })

    describe('NERA_THEME override', () => {
        beforeEach(async () => {
            for (const name of ['a', 'b']) {
                await fs.mkdir(path.join(tmpRoot, 'themes', name, 'views'), {
                    recursive: true,
                })
            }
        })

        it('replaces app.theme when set', () => {
            const theme = resolveTheme({
                app: { theme: './themes/a' },
                cwd: tmpRoot,
                env: { NERA_THEME: './themes/b' },
            })

            expect(theme.name).toBe('./themes/b')
            expect(theme.root).toBe(path.join(tmpRoot, 'themes', 'b'))
        })

        it('applies a theme to a site whose app.yaml sets none', () => {
            const theme = resolveTheme({
                app: {},
                cwd: tmpRoot,
                env: { NERA_THEME: './themes/a' },
            })

            expect(theme.name).toBe('./themes/a')
        })

        it('falls back to app.theme when empty', () => {
            const theme = resolveTheme({
                app: { theme: './themes/a' },
                cwd: tmpRoot,
                env: { NERA_THEME: '' },
            })

            expect(theme.name).toBe('./themes/a')
        })

        it('fails loudly when it names a missing theme', () => {
            expect(() =>
                resolveTheme({
                    app: { theme: './themes/a' },
                    cwd: tmpRoot,
                    env: { NERA_THEME: './themes/nope' },
                }),
            ).toThrow(noViews('./themes/nope', path.join('themes', 'nope')))
        })
    })
})

// The exact text resolveTheme throws for a local theme outside `root`: the spec
// as written, never the path it resolves to, and the code validate keys on.
const outsideRoot = (spec) =>
    Object.assign(
        new Error(
            `theme: "${spec}" points outside the site folder — keep a local ` +
                'theme inside the site, or install it as a package and set ' +
                '`theme:` in config/app.yaml (or NERA_THEME) to its name',
        ),
        { code: 'ERR_NERA_OUTSIDE_ROOT' },
    )

describe('resolveTheme with the root option', () => {
    // <tmp>/site is the checkout (cwd and root), <tmp>/outside holds what the
    // site must not reach: a theme with views/ and a theme.yaml.
    let site
    let outside

    beforeEach(async () => {
        const tmpRoot = tempDir('nera-theme-root-')
        site = path.join(tmpRoot, 'site')
        outside = path.join(tmpRoot, 'outside')
        await fs.mkdir(path.join(site, 'config'), { recursive: true })
        await fs.mkdir(path.join(outside, 'views'), { recursive: true })
        await fs.mkdir(path.join(outside, 'config'), { recursive: true })
        await fs.writeFile(
            path.join(outside, 'config', 'theme.yaml'),
            'secret: outside\n',
        )
    })

    afterEach(() => {
        vi.restoreAllMocks()
    })

    // Every path the fs module was asked about, so a test can prove nothing
    // under `outside` was probed or read.
    const spyOnDisk = () => [
        vi.spyOn(fssync, 'existsSync'),
        vi.spyOn(fssync, 'readFileSync'),
    ]
    const touched = (spies, dir) =>
        spies
            .flatMap((spy) => spy.mock.calls.map(([p]) => String(p)))
            .filter((p) => p.includes(dir))

    it('throws ERR_NERA_OUTSIDE_ROOT for `theme: ../outside` before probing it', () => {
        const spies = spyOnDisk()

        let error
        try {
            resolveTheme({ app: { theme: '../outside' }, cwd: site, root: site })
        } catch (err) {
            error = err
        }

        expect(error).toEqual(outsideRoot('../outside'))
        expect(error.code).toBe('ERR_NERA_OUTSIDE_ROOT')
        expect(error.message).not.toContain(outside)
        expect(touched(spies, outside)).toEqual([])
    })

    it('throws ERR_NERA_OUTSIDE_ROOT for a NERA_THEME outside the root', () => {
        expect(() =>
            resolveTheme({
                app: {},
                cwd: site,
                env: { NERA_THEME: '../outside' },
                root: site,
            }),
        ).toThrow(outsideRoot('../outside'))
    })

    it('throws when a local theme inside the site links its views/ outside', async () => {
        await fs.mkdir(path.join(site, 'my-theme'))
        await fs.symlink(
            path.join(outside, 'views'),
            path.join(site, 'my-theme', 'views'),
        )

        expect(() =>
            resolveTheme({ app: { theme: './my-theme' }, cwd: site, root: site }),
        ).toThrow(outsideRoot('./my-theme'))
    })

    it('resolves a local theme inside the root as before', async () => {
        await fs.mkdir(path.join(site, 'my-theme', 'views'), { recursive: true })

        const theme = resolveTheme({
            app: { theme: './my-theme' },
            cwd: site,
            root: site,
        })

        expect(theme.viewsRoot).toBe(path.join(site, 'my-theme', 'views'))
    })

    it('does not read a site config/theme.yaml that links outside', async () => {
        await fs.mkdir(path.join(site, 'my-theme', 'views'), { recursive: true })
        await fs.symlink(
            path.join(outside, 'config', 'theme.yaml'),
            path.join(site, 'config', 'theme.yaml'),
        )
        const spies = spyOnDisk()

        const theme = resolveTheme({
            app: { theme: './my-theme' },
            cwd: site,
            root: site,
        })

        expect(theme.config).toEqual({})
        expect(touched(spies, path.join(site, 'config'))).toEqual([])
    })

    it('trusts a package theme linked from outside the root, its own files included', async () => {
        // An `npm link`ed theme: node_modules/@nera-static/theme-docs is a
        // symlink to a folder outside the site.
        await fs.writeFile(
            path.join(outside, 'package.json'),
            JSON.stringify({ name: '@nera-static/theme-docs', version: '1.0.0' }),
        )
        await fs.writeFile(
            path.join(site, 'package.json'),
            JSON.stringify({ name: 'site' }),
        )
        await fs.mkdir(path.join(site, 'node_modules', '@nera-static'), {
            recursive: true,
        })
        await fs.symlink(
            outside,
            path.join(site, 'node_modules', '@nera-static', 'theme-docs'),
        )

        const theme = resolveTheme({ app: { theme: 'docs' }, cwd: site, root: site })

        expect(theme.package).toBe('@nera-static/theme-docs')
        expect(theme.viewsRoot).toBe(
            path.join(await fs.realpath(outside), 'views'),
        )
        expect(theme.config).toEqual({ secret: 'outside' })
    })

    it('still resolves a theme outside the site when no root is given', async () => {
        const theme = resolveTheme({ app: { theme: '../outside' }, cwd: site })

        expect(theme.viewsRoot).toBe(path.join(outside, 'views'))
        expect(theme.config).toEqual({ secret: 'outside' })
    })
})

// The exact text for a package theme `trustPackageTheme: false` refuses, the
// same for every reason, so it reveals nothing about the machine.
const packageOutsideRoot = (spec) =>
    Object.assign(
        new Error(
            `theme: "${spec}" names no theme package that lies inside the ` +
                'site folder, its views/ included — install the theme in the ' +
                'site\'s own node_modules, or set `theme:` in config/app.yaml ' +
                '(or NERA_THEME) to a theme folder inside the site',
        ),
        { code: 'ERR_NERA_OUTSIDE_ROOT' },
    )

describe('resolveTheme with trustPackageTheme: false', () => {
    // <tmp>/site is the checkout; <tmp>/node_modules and <tmp>/outside lie
    // above it, where Node would find a theme and the option must not look.
    let tmpRoot
    let site
    let outside

    beforeEach(async () => {
        // Real, so a path the code resolves compares equal to these.
        tmpRoot = await fs.realpath(tempDir('nera-theme-untrusted-'))
        site = path.join(tmpRoot, 'site')
        outside = path.join(tmpRoot, 'outside')
        await fs.mkdir(site)
        await writeTheme(outside)
    })

    afterEach(() => {
        vi.restoreAllMocks()
    })

    const writeTheme = async (dir) => {
        await fs.mkdir(path.join(dir, 'views'), { recursive: true })
        await fs.mkdir(path.join(dir, 'config'))
        await fs.writeFile(path.join(dir, 'config', 'theme.yaml'), 'from: theme\n')
        await fs.writeFile(path.join(dir, 'package.json'), '{}')
    }
    const themeIn = (dir) =>
        path.join(dir, 'node_modules', '@nera-static', 'theme-docs')
    const link = async (target, from) => {
        await fs.mkdir(path.dirname(from), { recursive: true })
        await fs.symlink(target, from)
    }

    const resolve = (theme, options) =>
        resolveTheme({
            app: { theme },
            cwd: site,
            env: {},
            root: site,
            trustPackageTheme: false,
            ...options,
        })

    // The error `run` throws, plus every path outside the site it asked the fs
    // module about and every `require.resolve` it made. `lstat` counts too: only
    // the folders the site itself lies in may be looked at, to find real paths.
    const probe = (run) => {
        const spies = ['existsSync', 'readFileSync', 'statSync', 'lstatSync', 'realpathSync']
            .map((name) => vi.spyOn(fssync, name))
        const resolved = vi.spyOn(Module, '_resolveFilename')
        let error
        try {
            run()
        } catch (err) {
            error = err
        }
        const paths = spies.flatMap((spy) => spy.mock.calls.map(([p]) => String(p)))
        const allowed = (p) =>
            p === site || p.startsWith(site + path.sep) ||
            site.startsWith(p.endsWith(path.sep) ? p : p + path.sep)
        return {
            error,
            outside: paths.filter((p) => !allowed(p)),
            resolves: resolved.mock.calls.length,
        }
    }

    it('resolves a theme installed inside the root, its config included', async () => {
        await writeTheme(themeIn(site))

        const theme = resolve('docs')

        expect(theme).toEqual({
            name: 'docs',
            package: '@nera-static/theme-docs',
            root: themeIn(site),
            viewsRoot: path.join(themeIn(site), 'views'),
            assetsRoot: path.join(themeIn(site), 'assets'),
            config: { from: 'theme' },
        })
    })

    it('finds a theme hoisted to a node_modules between the cwd and the root', async () => {
        await writeTheme(themeIn(site))
        const cwd = path.join(site, 'packages', 'blog')
        await fs.mkdir(cwd, { recursive: true })

        expect(resolve('docs', { cwd }).root).toBe(themeIn(site))
    })

    it('resolves a theme linked within the root to its real path, as Node does', async () => {
        const store = path.join(site, 'node_modules', '.store', 'theme-docs')
        await writeTheme(store)
        await link(store, themeIn(site))

        expect(resolve('docs').root).toBe(store)
    })

    it('finds the theme when only the cwd or only the root is a real path', async () => {
        await writeTheme(themeIn(site))
        const alias = path.join(tmpRoot, 'alias')
        await fs.symlink(site, alias)

        expect(resolve('docs', { root: alias }).root).toBe(themeIn(site))
        expect(resolve('docs', { cwd: alias }).root).toBe(themeIn(site))
    })

    it('refuses a theme above the root without looking there', async () => {
        await writeTheme(themeIn(tmpRoot))

        // The spies do see the lookup of a trusted theme above the root.
        const trusted = probe(() => resolve('docs', { trustPackageTheme: true }))
        expect(trusted.error).toBeUndefined()
        expect(trusted.outside).not.toEqual([])
        expect(trusted.resolves).toBeGreaterThan(0)
        vi.restoreAllMocks()

        expect(probe(() => resolve('docs'))).toEqual({
            error: packageOutsideRoot('docs'),
            outside: [],
            resolves: 0,
        })
    })

    it.each([
        ['a theme that is not installed', 'docs'],
        ['a scoped spec that climbs out', '@acme/../../../outside'],
        ['a spec that names node_modules itself', '@acme/..'],
        ['the name of a Node builtin', 'fs/promises'],
    ])('refuses %s without looking outside', (_, spec) => {
        expect(probe(() => resolve(spec))).toEqual({
            error: packageOutsideRoot(spec),
            outside: [],
            resolves: 0,
        })
    })

    it('refuses an absolute path without looking there', () => {
        expect(probe(() => resolve(outside))).toEqual({
            error: packageOutsideRoot(outside),
            outside: [],
            resolves: 0,
        })
    })

    it('refuses a NERA_THEME above the root the same way', async () => {
        await writeTheme(themeIn(tmpRoot))

        const env = { NERA_THEME: 'docs' }
        expect(probe(() => resolve(undefined, { env }))).toEqual({
            error: packageOutsideRoot('docs'),
            outside: [],
            resolves: 0,
        })
    })

    it('refuses a theme linked out of the root before opening it', async () => {
        await link(outside, themeIn(site))
        const spies = ['existsSync', 'readFileSync'].map((name) => vi.spyOn(fssync, name))

        expect(() => resolve('docs')).toThrow(packageOutsideRoot('docs'))
        expect(spies.flatMap((spy) => spy.mock.calls)).toEqual([])
    })

    it('refuses a linked-out theme even when one further up lies inside', async () => {
        // The build would use the nearest one, so the other must not pass for it.
        await writeTheme(themeIn(site))
        const cwd = path.join(site, 'packages', 'blog')
        await link(outside, themeIn(cwd))

        expect(() => resolve('docs', { cwd })).toThrow(packageOutsideRoot('docs'))
    })

    it('refuses a theme inside the root whose views/ links outside', async () => {
        await writeTheme(themeIn(site))
        await fs.rm(path.join(themeIn(site), 'views'), { recursive: true })
        await fs.symlink(path.join(outside, 'views'), path.join(themeIn(site), 'views'))

        expect(() => resolve('docs')).toThrow(packageOutsideRoot('docs'))
    })

    it('accepts a views/ that links elsewhere inside the root', async () => {
        // The bound is the root, not the package's own folder.
        await writeTheme(themeIn(site))
        const views = path.join(themeIn(site), 'views')
        await fs.rename(views, path.join(site, 'shared-views'))
        await fs.symlink(path.join(site, 'shared-views'), views)

        expect(resolve('docs').viewsRoot).toBe(views)
    })

    it('does not read a theme.yaml of the theme that links outside', async () => {
        await writeTheme(themeIn(site))
        const themeYaml = path.join(themeIn(site), 'config', 'theme.yaml')
        await fs.rm(themeYaml)
        await fs.symlink(path.join(outside, 'config', 'theme.yaml'), themeYaml)

        expect(resolve('docs').config).toEqual({})
    })

    it('keeps the message of a local theme outside the root', () => {
        expect(() => resolve('../outside')).toThrow(outsideRoot('../outside'))
    })

    it('has no effect without a root', async () => {
        await writeTheme(themeIn(tmpRoot))

        expect(resolve('docs', { root: undefined }).root).toBe(themeIn(tmpRoot))
    })
})

describe('deepMerge (§1c merge semantics)', () => {
    it('merges nested objects per key, override winning at the leaf', () => {
        const base = { colors: { primary: '#000', accent: '#f00' }, label: 'A' }
        const over = { colors: { primary: '#0b5' } }
        expect(deepMerge(base, over)).toEqual({
            colors: { primary: '#0b5', accent: '#f00' },
            label: 'A',
        })
    })

    it('replaces arrays wholesale rather than concatenating', () => {
        const base = { fonts: ['serif', 'sans'] }
        const over = { fonts: ['mono'] }
        expect(deepMerge(base, over)).toEqual({ fonts: ['mono'] })
    })

    it('lets a scalar override replace an object, and vice versa', () => {
        expect(deepMerge({ x: { a: 1 } }, { x: 2 })).toEqual({ x: 2 })
        expect(deepMerge({ x: 2 }, { x: { a: 1 } })).toEqual({ x: { a: 1 } })
    })

    it('does not mutate either argument', () => {
        const base = { colors: { primary: '#000' } }
        const over = { colors: { primary: '#fff' } }
        deepMerge(base, over)
        expect(base.colors.primary).toBe('#000')
        expect(over.colors.primary).toBe('#fff')
    })

    it('returns the theme defaults unchanged when the site overrides nothing', () => {
        const base = { colors: { primary: '#000' }, label: 'A' }
        expect(deepMerge(base, {})).toEqual(base)
    })
})

describe('resolveTheme config merge (§1c)', () => {
    let tmpRoot

    // A local `./base` theme ships defaults; the site's own config/theme.yaml
    // (at <site>/config, per the default folders) overrides selected keys.
    const writeYaml = (file, body) =>
        fs.writeFile(file, body, 'utf-8')

    beforeEach(async () => {
        tmpRoot = tempDir('nera-theme-')
        await fs.mkdir(path.join(tmpRoot, 'base', 'views'), { recursive: true })
        await fs.mkdir(path.join(tmpRoot, 'base', 'config'), {
            recursive: true,
        })
        await fs.mkdir(path.join(tmpRoot, 'config'), { recursive: true })

        await writeYaml(
            path.join(tmpRoot, 'base', 'config', 'theme.yaml'),
            'label: Base\ncolors:\n    primary: "#000"\n    accent: "#f00"\n',
        )
    })

    it('deep-merges the site config over the theme defaults', async () => {
        await writeYaml(
            path.join(tmpRoot, 'config', 'theme.yaml'),
            'colors:\n    primary: "#0b5"\n',
        )

        const theme = resolveTheme({ app: { theme: './base' }, cwd: tmpRoot })

        // primary overridden, accent + label inherited from the theme defaults
        expect(theme.config).toEqual({
            label: 'Base',
            colors: { primary: '#0b5', accent: '#f00' },
        })
    })

    it('inherits every default when the site has no config/theme.yaml', async () => {
        // No <site>/config/theme.yaml written at all.
        const theme = resolveTheme({ app: { theme: './base' }, cwd: tmpRoot })

        expect(theme.config).toEqual({
            label: 'Base',
            colors: { primary: '#000', accent: '#f00' },
        })
    })

    it('honours a custom folders.config location for the site override', async () => {
        await fs.mkdir(path.join(tmpRoot, 'settings'), { recursive: true })
        await writeYaml(
            path.join(tmpRoot, 'settings', 'theme.yaml'),
            'label: Site\n',
        )

        const theme = resolveTheme({
            app: { theme: './base', folders: { config: './settings' } },
            cwd: tmpRoot,
        })

        expect(theme.config.label).toBe('Site')
        expect(theme.config.colors).toEqual({ primary: '#000', accent: '#f00' })
    })

    it('yields the theme defaults alone when the theme ships no config/theme.yaml', async () => {
        // A theme with no config dir at all — merge still succeeds, contributing
        // only whatever the site provides.
        await fs.mkdir(path.join(tmpRoot, 'bare', 'views'), { recursive: true })
        await writeYaml(
            path.join(tmpRoot, 'config', 'theme.yaml'),
            'colors:\n    primary: "#0b5"\n',
        )

        const theme = resolveTheme({ app: { theme: './bare' }, cwd: tmpRoot })

        expect(theme.config).toEqual({ colors: { primary: '#0b5' } })
    })
})

describe('createHtmlFiles with a theme (layered resolution)', () => {
    let tmpRoot, siteViews, themeViews, publicDir

    // A theme provides the layout, a header and a footer; the site overrides
    // only the header. This is the fixture that proved the mechanism in the
    // ROADMAP, now driven through the real createHtmlFiles.
    beforeEach(async () => {
        tmpRoot = tempDir('nera-theme-')
        siteViews = path.join(tmpRoot, 'views')
        themeViews = path.join(tmpRoot, 'theme', 'views')

        publicDir = path.join(tmpRoot, 'public')

        await fs.mkdir(path.join(themeViews, 'layouts'), { recursive: true })
        await fs.mkdir(path.join(themeViews, 'partials'), { recursive: true })
        await fs.mkdir(path.join(siteViews, 'partials'), { recursive: true })

        await fs.writeFile(
            path.join(themeViews, 'layouts', 'layout.pug'),
            'html\n  body\n    include ../partials/header.pug\n    include ../partials/footer.pug',
        )
        await fs.writeFile(
            path.join(themeViews, 'partials', 'header.pug'),
            'h1 THEME header',
        )
        await fs.writeFile(
            path.join(themeViews, 'partials', 'footer.pug'),
            'footer THEME footer',
        )
        // Site overrides only the header.
        await fs.writeFile(
            path.join(siteViews, 'partials', 'header.pug'),
            'h1 SITE header',
        )
    })

    const pageData = {
        app: {},
        pagesData: [
            {
                content: '',
                meta: {
                    layout: 'layouts/layout.pug',
                    dirname: '/',
                    filename: 'index.html',
                },
            },
        ],
    }

    it('resolves the layout from the theme and overrides one file from the site', async () => {
        const theme = { viewsRoot: themeViews }

        await createHtmlFiles(
            { ...pageData },
            siteViews,
            publicDir,
            theme,
        )

        const html = await fs.readFile(
            path.join(publicDir, 'index.html'),
            'utf8',
        )

        // Layout came from the theme; header overridden by the site; footer
        // fell through to the theme.
        expect(html).toContain('SITE header')
        expect(html).not.toContain('THEME header')
        expect(html).toContain('THEME footer')
    })

    it('renders from the theme alone when the site has no views folder', async () => {
        await fs.rm(siteViews, { recursive: true, force: true })
        // An absolute include resolves against the (missing) site basedir first,
        // then falls through to the theme.
        await fs.writeFile(
            path.join(themeViews, 'layouts', 'layout.pug'),
            'html\n  body\n    include /partials/header.pug\n    include ../partials/footer.pug',
        )
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})

        await createHtmlFiles(
            { ...pageData },
            siteViews,
            publicDir,
            { viewsRoot: themeViews },
        )

        const html = await fs.readFile(
            path.join(publicDir, 'index.html'),
            'utf8',
        )

        expect(html).toContain('THEME header')
        expect(html).toContain('THEME footer')
        expect(error).not.toHaveBeenCalled()
        error.mockRestore()
    })
})

describe('createHtmlFiles resolves extends across the chain', () => {
    let tmpRoot, siteViews, themeViews, publicDir

    // A page template (views/pages/home.pug) extends a base shell
    // (views/layouts/base.pug) that includes a partial. The site overrides only
    // the partial. This exercises the `extends` resolution path — distinct from
    // `include` — through the layered resolver, plus a cross-chain override
    // reached via extends.
    beforeEach(async () => {
        tmpRoot = tempDir('nera-theme-')
        siteViews = path.join(tmpRoot, 'views')
        themeViews = path.join(tmpRoot, 'theme', 'views')
        publicDir = path.join(tmpRoot, 'public')

        await fs.mkdir(path.join(themeViews, 'layouts'), { recursive: true })
        await fs.mkdir(path.join(themeViews, 'pages'), { recursive: true })
        await fs.mkdir(path.join(themeViews, 'partials'), { recursive: true })
        await fs.mkdir(path.join(siteViews, 'partials'), { recursive: true })

        await fs.writeFile(
            path.join(themeViews, 'layouts', 'base.pug'),
            'html\n  body\n    include ../partials/header.pug\n    main\n      block content',
        )
        await fs.writeFile(
            path.join(themeViews, 'pages', 'home.pug'),
            'extends ../layouts/base.pug\n\nblock content\n  p PAGE home',
        )
        await fs.writeFile(
            path.join(themeViews, 'partials', 'header.pug'),
            'h1 THEME header',
        )
        await fs.writeFile(
            path.join(siteViews, 'partials', 'header.pug'),
            'h1 SITE header',
        )
    })

    it('extends a theme base and honours a site partial override', async () => {
        await createHtmlFiles(
            {
                app: {},
                pagesData: [
                    {
                        content: '',
                        meta: {
                            layout: 'pages/home.pug',
                            dirname: '/',
                            filename: 'index.html',
                        },
                    },
                ],
            },
            siteViews,
            publicDir,
            { viewsRoot: themeViews },
        )

        const html = await fs.readFile(
            path.join(publicDir, 'index.html'),
            'utf8',
        )

        expect(html).toContain('PAGE home') // block filled → extends resolved
        expect(html).toContain('SITE header') // partial overridden via extends
        expect(html).not.toContain('THEME header')
    })
})

describe('run() with a theme (assets layering)', () => {
    let tmpRoot

    // Revised §1b layout: the site's own presentation lives under `<site>/theme/`
    // (the core.js probe points views/assets there), and `theme: ./base` names an
    // installed base theme whose views/assets sit directly at its own root. The
    // chain is therefore [<site>/theme, <base>]. run() resolves everything from
    // process.cwd(), so useSiteCwd points it at a throwaway project (the real
    // cwd stays the repo), then asserts the two-pass asset copy (§2): base-theme assets
    // reach public/, a site-only asset is added, and a colliding asset is won by
    // the site's own `theme/` layer.
    beforeEach(async () => {
        tmpRoot = useSiteCwd()

        const mk = (...p) => fs.mkdir(path.join(tmpRoot, ...p), { recursive: true })
        await mk('config')
        await mk('pages')
        // the site's own presentation, grouped under theme/
        await mk('theme', 'views')
        await mk('theme', 'assets', 'css')
        // the installed base theme — payload directly at its root, no wrapper
        await mk('base', 'views', 'layouts')
        await mk('base', 'assets', 'css')

        await fs.writeFile(
            path.join(tmpRoot, 'package.json'),
            JSON.stringify({ name: 'demo', private: true }),
        )
        await fs.writeFile(
            path.join(tmpRoot, 'config', 'app.yaml'),
            'name: Demo\nlang: en\ntheme: ./base',
        )
        await fs.writeFile(
            path.join(tmpRoot, 'pages', 'index.md'),
            '---\ntitle: Home\nlayout: layouts/layout.pug\n---\n# Hi\n',
        )
        // The layout is provided only by the base theme; the site does not
        // override it, so it must resolve through the chain from base/views.
        await fs.writeFile(
            path.join(tmpRoot, 'base', 'views', 'layouts', 'layout.pug'),
            'doctype html\nhtml\n  body\n    != content',
        )
        // base(theme)-only, site-only, and a colliding asset the site must win.
        await fs.writeFile(
            path.join(tmpRoot, 'base', 'assets', 'css', 'main.css'),
            'THEME main',
        )
        await fs.writeFile(
            path.join(tmpRoot, 'base', 'assets', 'css', 'shared.css'),
            'THEME shared',
        )
        await fs.writeFile(
            path.join(tmpRoot, 'theme', 'assets', 'css', 'custom.css'),
            'SITE custom',
        )
        await fs.writeFile(
            path.join(tmpRoot, 'theme', 'assets', 'css', 'shared.css'),
            'SITE shared',
        )

        // §2d wiring: a site-root .neraignore excludes a site asset; the base
        // theme ships its own .neraignore that must NOT filter its payload.
        await fs.writeFile(
            path.join(tmpRoot, 'theme', 'assets', 'css', 'skip.css'),
            'SITE skip',
        )
        await fs.writeFile(path.join(tmpRoot, '.neraignore'), 'css/skip.css\n')
        await fs.writeFile(
            path.join(tmpRoot, 'base', 'assets', 'css', 'keep.css'),
            'THEME keep',
        )
        await fs.writeFile(
            path.join(tmpRoot, 'base', '.neraignore'),
            'css/keep.css\n',
        )
    })

    it('copies theme assets then site assets, with the site winning collisions', async () => {
        // views/assets point at the site's own `theme/` layer (what the core.js
        // probe resolves them to — see core.test.js for the probe itself). Paths
        // are absolute so the copy destination is unambiguous under a symlinked tmpdir.
        await run({
            folders: {
                config: path.join(tmpRoot, 'config'),
                pages: path.join(tmpRoot, 'pages'),
                views: path.join(tmpRoot, 'theme', 'views'),
                assets: path.join(tmpRoot, 'theme', 'assets'),
                dist: path.join(tmpRoot, 'public'),
                plugins: path.join(tmpRoot, 'src/plugins'),
            },
        })

        const read = (f) =>
            fs.readFile(path.join(tmpRoot, 'public', 'css', f), 'utf8')

        expect(await read('main.css')).toBe('THEME main') // theme-only
        expect(await read('custom.css')).toBe('SITE custom') // site-only
        expect(await read('shared.css')).toBe('SITE shared') // site wins
    })

    it('honours the site-root .neraignore but leaves the theme pass unfiltered', async () => {
        await run({
            folders: {
                config: path.join(tmpRoot, 'config'),
                pages: path.join(tmpRoot, 'pages'),
                views: path.join(tmpRoot, 'theme', 'views'),
                assets: path.join(tmpRoot, 'theme', 'assets'),
                dist: path.join(tmpRoot, 'public'),
                plugins: path.join(tmpRoot, 'src/plugins'),
            },
        })

        const cssDir = path.join(tmpRoot, 'public', 'css')

        // site asset dropped by the site's own .neraignore
        expect(fssync.existsSync(path.join(cssDir, 'skip.css'))).toBe(false)
        // theme payload copied whole — the theme's .neraignore does not filter it
        expect(await fs.readFile(path.join(cssDir, 'keep.css'), 'utf8')).toBe(
            'THEME keep',
        )
    })
})

describe('checkThemeCompatibility (§5)', () => {
    let tmpRoot, themeRoot

    // A theme root is just a folder with a package.json declaring compatibility;
    // checkThemeCompatibility only reads `theme.root` and `theme.name`, so the
    // fixtures stay minimal.
    const writeThemePkg = (obj) =>
        fs.writeFile(
            path.join(themeRoot, 'package.json'),
            JSON.stringify(obj),
        )

    const themeObj = () => ({ name: '@nera-static/theme-x', root: themeRoot })

    beforeEach(async () => {
        tmpRoot = tempDir('nera-theme-')
        themeRoot = path.join(tmpRoot, 'theme-pkg')
        await fs.mkdir(themeRoot, { recursive: true })
        // The site needs a package.json for createRequire's base (peer lookups).
        await fs.writeFile(
            path.join(tmpRoot, 'package.json'),
            JSON.stringify({ name: 'site' }),
        )
    })

    // Install a fake plugin into the site's node_modules at a given version, so
    // the peer check can resolve its package.json exactly as it would in a real
    // site (resolved from cwd). `extra` adds fields, e.g. an `exports` map.
    const installPlugin = async (name, version, extra = {}) => {
        const pkgDir = path.join(tmpRoot, 'node_modules', ...name.split('/'))
        await fs.mkdir(pkgDir, { recursive: true })
        await fs.writeFile(
            path.join(pkgDir, 'package.json'),
            JSON.stringify({ name, version, ...extra }),
        )
    }

    describe('generator compatibility (fails the build)', () => {
        it('passes when the running generator satisfies nera.generator', async () => {
            await writeThemePkg({ nera: { generator: '>=4.0.0' } })
            expect(() =>
                checkThemeCompatibility(themeObj(), {
                    cwd: tmpRoot,
                    generatorVersion: '4.6.0',
                }),
            ).not.toThrow()
        })

        it('throws with an actionable message when the range excludes this generator', async () => {
            await writeThemePkg({ nera: { generator: '>=5.0.0' } })
            expect(() =>
                checkThemeCompatibility(themeObj(), {
                    cwd: tmpRoot,
                    generatorVersion: '4.6.0',
                }),
            ).toThrow(tooOld('@nera-static/theme-x', '>=5.0.0', '4.6.0'))
        })

        it('does nothing when the theme declares no nera.generator', async () => {
            await writeThemePkg({ name: '@nera-static/theme-x' })
            expect(() =>
                checkThemeCompatibility(themeObj(), {
                    cwd: tmpRoot,
                    generatorVersion: '4.6.0',
                }),
            ).not.toThrow()
        })

        it('warns and continues on a malformed range rather than bricking the build', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
            await writeThemePkg({ nera: { generator: 'not-a-range' } })
            expect(() =>
                checkThemeCompatibility(themeObj(), {
                    cwd: tmpRoot,
                    generatorVersion: '4.6.0',
                }),
            ).not.toThrow()
            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(/invalid nera\.generator range/),
            )
        })

        it('passes when the theme has no package.json at all (bare local folder)', async () => {
            // No package.json written to themeRoot.
            expect(() =>
                checkThemeCompatibility(themeObj(), {
                    cwd: tmpRoot,
                    generatorVersion: '4.6.0',
                }),
            ).not.toThrow()
        })
    })

    describe('plugin compatibility (warns, never fails)', () => {
        it('warns when an installed plugin is outside the declared range', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
            await writeThemePkg({
                peerDependencies: { '@nera-static/plugin-tags': '^3.0.0' },
            })
            await installPlugin('@nera-static/plugin-tags', '4.1.0')

            checkThemeCompatibility(themeObj(), {
                cwd: tmpRoot,
                generatorVersion: '4.6.0',
            })

            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(
                    /@nera-static\/plugin-tags@"\^3\.0\.0".*4\.1\.0/s,
                ),
            )
        })

        it('warns even when the plugin does not export ./package.json', async () => {
            // Every published plugin's `exports` lists only `.`, so resolving
            // `<plugin>/package.json` through Node's resolver throws
            // ERR_PACKAGE_PATH_NOT_EXPORTED.
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
            await writeThemePkg({
                peerDependencies: { '@nera-static/plugin-tags': '^3.0.0' },
            })
            await installPlugin('@nera-static/plugin-tags', '4.1.0', {
                exports: { '.': './index.js' },
            })

            checkThemeCompatibility(themeObj(), {
                cwd: tmpRoot,
                generatorVersion: '4.6.0',
            })

            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(
                    /@nera-static\/plugin-tags@"\^3\.0\.0".*4\.1\.0/s,
                ),
            )
        })

        it('is silent when the installed plugin satisfies the range', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
            await writeThemePkg({
                peerDependencies: { '@nera-static/plugin-tags': '^3.0.0' },
            })
            await installPlugin('@nera-static/plugin-tags', '3.2.0')

            checkThemeCompatibility(themeObj(), {
                cwd: tmpRoot,
                generatorVersion: '4.6.0',
            })

            expect(warn).not.toHaveBeenCalled()
        })

        it('is silent when the plugin is not installed at all', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
            await writeThemePkg({
                peerDependencies: { '@nera-static/plugin-tags': '^3.0.0' },
            })
            // plugin-tags deliberately not installed

            checkThemeCompatibility(themeObj(), {
                cwd: tmpRoot,
                generatorVersion: '4.6.0',
            })

            expect(warn).not.toHaveBeenCalled()
        })

        it('does nothing when the theme declares no peerDependencies', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
            await writeThemePkg({ name: '@nera-static/theme-x' })

            checkThemeCompatibility(themeObj(), {
                cwd: tmpRoot,
                generatorVersion: '4.6.0',
            })

            expect(warn).not.toHaveBeenCalled()
        })
    })

    it('is a no-op for a themeless site (null theme)', () => {
        expect(() => checkThemeCompatibility(null)).not.toThrow()
    })
})

describe('readGeneratorVersion (§5)', () => {
    it('reads the generator\'s own package.json version, not the site\'s', () => {
        // The version the generator reports about itself is the ground truth for
        // the compat check; it must come from the generator's manifest so the
        // §5 "trap" (site version ≠ generator version after §8) cannot bite.
        const genPkgPath = path.resolve(import.meta.dirname, '..', 'package.json')
        const version = JSON.parse(fssync.readFileSync(genPkgPath, 'utf-8'))
            .version
        expect(readGeneratorVersion()).toBe(version)
    })
})

describe('run() with an incompatible theme (§5, generator check fails the build)', () => {
    let tmpRoot

    // A local base theme whose nera.generator range excludes any real generator
    // must abort run() — proving the check fires through the real pipeline with
    // the generator's own version, and produces a rejected promise (→ non-zero
    // exit via index.js's uncaught rejection, the same path as a missing theme).
    beforeEach(async () => {
        tmpRoot = useSiteCwd()

        const mk = (...p) =>
            fs.mkdir(path.join(tmpRoot, ...p), { recursive: true })
        await mk('config')
        await mk('pages')
        await mk('theme', 'views')
        await mk('base', 'views', 'layouts')

        await fs.writeFile(
            path.join(tmpRoot, 'package.json'),
            JSON.stringify({ name: 'demo', private: true }),
        )
        // The base theme demands a generator far beyond anything real.
        await fs.writeFile(
            path.join(tmpRoot, 'base', 'package.json'),
            JSON.stringify({
                name: 'base',
                nera: { generator: '>=999.0.0' },
            }),
        )
        await fs.writeFile(
            path.join(tmpRoot, 'config', 'app.yaml'),
            'name: Demo\nlang: en\ntheme: ./base',
        )
        await fs.writeFile(
            path.join(tmpRoot, 'pages', 'index.md'),
            '---\ntitle: Home\nlayout: layouts/layout.pug\n---\n# Hi\n',
        )
        await fs.writeFile(
            path.join(tmpRoot, 'base', 'views', 'layouts', 'layout.pug'),
            'doctype html\nhtml\n  body\n    != content',
        )
    })

    it('aborts the build with an actionable message', async () => {
        await expect(
            run({
                folders: {
                    config: path.join(tmpRoot, 'config'),
                    pages: path.join(tmpRoot, 'pages'),
                    views: path.join(tmpRoot, 'theme', 'views'),
                    assets: path.join(tmpRoot, 'theme', 'assets'),
                    dist: path.join(tmpRoot, 'public'),
                    plugins: path.join(tmpRoot, 'src/plugins'),
                },
            }),
        ).rejects.toThrow(
            tooOld('./base', '>=999.0.0', readGeneratorVersion()),
        )
    })
})

describe('run() exposes app.theme.config to templates (§1c)', () => {
    let tmpRoot

    // End-to-end through run(): a base theme ships config/theme.yaml defaults and
    // a layout that renders app.theme.{name,package,config}; the site overrides
    // one token via its own config/theme.yaml. Proves the merge is exposed on the
    // app object the templates render with.
    beforeEach(async () => {
        tmpRoot = useSiteCwd()

        const mk = (...p) =>
            fs.mkdir(path.join(tmpRoot, ...p), { recursive: true })
        await mk('config')
        await mk('pages')
        await mk('theme', 'views')
        await mk('base', 'views', 'layouts')
        await mk('base', 'config')

        await fs.writeFile(
            path.join(tmpRoot, 'package.json'),
            JSON.stringify({ name: 'demo', private: true }),
        )
        await fs.writeFile(
            path.join(tmpRoot, 'config', 'app.yaml'),
            'name: Demo\nlang: en\ntheme: ./base',
        )
        // Site overrides only the primary colour; label + accent inherited.
        await fs.writeFile(
            path.join(tmpRoot, 'config', 'theme.yaml'),
            'colors:\n    primary: "#0b5"\n',
        )
        // Theme defaults.
        await fs.writeFile(
            path.join(tmpRoot, 'base', 'config', 'theme.yaml'),
            'label: Base\ncolors:\n    primary: "#000"\n    accent: "#f00"\n',
        )
        await fs.writeFile(
            path.join(tmpRoot, 'pages', 'index.md'),
            '---\ntitle: Home\nlayout: layouts/layout.pug\n---\n# Hi\n',
        )
        // The layout reads the merged config off app.theme.
        await fs.writeFile(
            path.join(tmpRoot, 'base', 'views', 'layouts', 'layout.pug'),
            [
                'doctype html',
                'html',
                '  body',
                '    p(id="name")= app.theme.name',
                '    p(id="package")= String(app.theme.package)',
                '    p(id="primary")= app.theme.config.colors.primary',
                '    p(id="accent")= app.theme.config.colors.accent',
                '    p(id="label")= app.theme.config.label',
            ].join('\n'),
        )
    })

    it('renders the merged theme config, site overriding one token', async () => {
        await run({
            folders: {
                config: path.join(tmpRoot, 'config'),
                pages: path.join(tmpRoot, 'pages'),
                views: path.join(tmpRoot, 'theme', 'views'),
                assets: path.join(tmpRoot, 'theme', 'assets'),
                dist: path.join(tmpRoot, 'public'),
                plugins: path.join(tmpRoot, 'src/plugins'),
            },
        })

        const html = await fs.readFile(
            path.join(tmpRoot, 'public', 'index.html'),
            'utf8',
        )

        expect(html).toContain('id="name">./base<')
        // a local theme has no package name
        expect(html).toContain('id="package">null<')
        expect(html).toContain('id="primary">#0b5<') // site override wins
        expect(html).toContain('id="accent">#f00<') // inherited from theme
        expect(html).toContain('id="label">Base<') // inherited from theme
    })
})
