import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import path from 'node:path'
import fs from 'node:fs/promises'
import fssync from 'node:fs'
import { tempDir, writeFiles } from '@nera-static/test-utils'
import { resolveSiteModel } from '../src/site-model.js'

// resolveSiteModel is cwd-parameterised on purpose — no chdir here. It must
// return the same folders/roots the build uses, and must NOT throw on a broken
// site (it reports appConfigError/themeError for the validator to surface).

let cwd

beforeEach(async () => {
    cwd = tempDir('nera-sitemodel-')
    await fs.mkdir(path.join(cwd, 'config'))
})

const writeApp = (yaml) => writeFiles(cwd, { 'config/app.yaml': yaml })

describe('resolveSiteModel', () => {
    it('points views at theme/ and yields a single root when no theme package is set', async () => {
        writeApp('name: Probe\nlang: en\n')
        await fs.mkdir(path.join(cwd, 'theme', 'views'), { recursive: true })

        const model = resolveSiteModel({ cwd })

        expect(model.folders.views).toBe('./theme/views')
        expect(model.viewsRoot).toBe(path.join(cwd, 'theme', 'views'))
        expect(model.roots).toEqual([path.join(cwd, 'theme', 'views')])
        expect(model.theme).toBeNull()
        expect(model.themeError).toBeNull()
        expect(model.appConfigError).toBeNull()
        expect(model.appConfigErrorLine).toBeNull()
    })

    it('falls back to the legacy root views/ without warning', async () => {
        writeApp('name: Probe\n')

        const model = resolveSiteModel({ cwd })

        expect(model.folders.views).toBe('./views')
        expect(model.viewsRoot).toBe(path.join(cwd, 'views'))
    })

    it('honours an explicit folders block in app.yaml', async () => {
        writeApp('name: Probe\nfolders:\n  views: ./custom-views\n')

        const model = resolveSiteModel({ cwd })

        expect(model.folders.views).toBe('./custom-views')
        expect(model.viewsRoot).toBe(path.join(cwd, 'custom-views'))
    })

    it('resolves a local theme and layers its views after the site', async () => {
        writeApp('name: Probe\ntheme: ./my-theme\n')
        await fs.mkdir(path.join(cwd, 'theme', 'views'), { recursive: true })
        await fs.mkdir(path.join(cwd, 'my-theme', 'views'), { recursive: true })

        const model = resolveSiteModel({ cwd })

        expect(model.theme).not.toBeNull()
        expect(model.themeError).toBeNull()
        expect(model.roots).toEqual([
            path.join(cwd, 'theme', 'views'),
            path.join(cwd, 'my-theme', 'views'),
        ])
    })

    it('captures an unresolvable theme as themeError instead of throwing', async () => {
        writeApp('name: Probe\ntheme: ./missing-theme\n')

        const model = resolveSiteModel({ cwd })

        expect(model.theme).toBeNull()
        expect(model.themeError).toEqual(expect.stringContaining('missing-theme'))
        // Still yields a usable single-root chain for the rest of validation.
        expect(model.roots).toHaveLength(1)
    })

    it('captures a malformed app.yaml as appConfigError instead of throwing', async () => {
        writeApp('name: [unterminated\n')

        const model = resolveSiteModel({ cwd })

        expect(model.appConfigError).toBeTruthy()
        expect(model.appConfigErrorLine).toEqual(expect.any(Number))
        // Degrades to defaults rather than aborting.
        expect(model.folders.views).toBe('./views')
    })

    it('reports the parser\'s line for a malformed app.yaml as appConfigErrorLine', async () => {
        // The duplicate key sits on line 3 of 4, so neither an off-by-one nor
        // the end-of-file line would match.
        writeApp('name: Probe\nlang: en\nname: Duplicate\nfooter: x\n')

        const model = resolveSiteModel({ cwd })

        expect(model.appConfigError).toEqual(expect.stringContaining('unique'))
        expect(model.appConfigErrorLine).toBe(3)
    })

    it('leaves appConfigErrorLine null when the error carries no position', async () => {
        // A directory named app.yaml fails in readFileSync (EISDIR), not in
        // the parser, so there is no line to report.
        await fs.mkdir(path.join(cwd, 'config', 'app.yaml'))

        const model = resolveSiteModel({ cwd })

        expect(model.appConfigError).toBeTruthy()
        expect(model.appConfigErrorLine).toBeNull()
    })

    it('treats a site with no app.yaml as empty config', async () => {
        const model = resolveSiteModel({ cwd })

        expect(model.appConfigError).toBeNull()
        expect(model.appConfigErrorLine).toBeNull()
        expect(model.appConfig).toEqual({})
        expect(model.roots).toHaveLength(1)
    })
})

describe('resolveSiteModel with the root option', () => {
    // <tmp>/site is the checkout (cwd and root); <tmp>/outside holds a config
    // folder and a theme the site must not reach.
    let site
    let outside

    beforeEach(async () => {
        const tmpRoot = tempDir('nera-sitemodel-root-')
        site = path.join(tmpRoot, 'site')
        outside = path.join(tmpRoot, 'outside')
        await fs.mkdir(site)
        await fs.mkdir(path.join(outside, 'config'), { recursive: true })
        await fs.mkdir(path.join(outside, 'views'))
        await fs.writeFile(
            path.join(outside, 'config', 'app.yaml'),
            'name: Secret\n',
        )
    })

    afterEach(() => {
        vi.unstubAllEnvs()
        vi.restoreAllMocks()
    })

    it('does not read an app.yaml whose config folder links outside', async () => {
        await fs.symlink(path.join(outside, 'config'), path.join(site, 'config'))
        const read = vi.spyOn(fssync, 'readFileSync')

        const model = resolveSiteModel({ cwd: site, root: site })

        expect(model.appConfigOutsideRoot).toBe(true)
        expect(model.appConfig).toEqual({})
        expect(model.appConfigError).toBeNull()
        expect(read).not.toHaveBeenCalledWith(
            path.join(site, 'config', 'app.yaml'),
            expect.anything(),
        )
    })

    it('reads the same linked app.yaml when no root is given', async () => {
        await fs.symlink(path.join(outside, 'config'), path.join(site, 'config'))

        const model = resolveSiteModel({ cwd: site })

        expect(model.appConfigOutsideRoot).toBe(false)
        expect(model.appConfig).toEqual({ name: 'Secret' })
    })

    it('reports a local theme outside the root as themeErrorCode ERR_NERA_OUTSIDE_ROOT', async () => {
        await writeFiles(site, { 'config/app.yaml': 'theme: ../outside\n' })

        const model = resolveSiteModel({ cwd: site, root: site })

        expect(model.appConfigOutsideRoot).toBe(false)
        expect(model.theme).toBeNull()
        expect(model.themeErrorCode).toBe('ERR_NERA_OUTSIDE_ROOT')
        expect(model.themeError).toEqual(expect.stringContaining('"../outside"'))
        expect(model.themeError).not.toContain(outside)
        expect(model.roots).toHaveLength(1)
    })

    it('reports a NERA_THEME outside the root the same way', async () => {
        vi.stubEnv('NERA_THEME', '../outside')

        const model = resolveSiteModel({ cwd: site, root: site })

        expect(model.themeErrorCode).toBe('ERR_NERA_OUTSIDE_ROOT')
    })

    it('leaves themeErrorCode null for a theme error without a code', async () => {
        await writeFiles(site, { 'config/app.yaml': 'theme: ./missing\n' })

        const model = resolveSiteModel({ cwd: site, root: site })

        expect(model.themeError).toEqual(expect.stringContaining('missing'))
        expect(model.themeErrorCode).toBeNull()
    })

    it('resolves a theme outside the site as before when no root is given', async () => {
        await writeFiles(site, { 'config/app.yaml': 'theme: ../outside\n' })

        const model = resolveSiteModel({ cwd: site })

        expect(model.themeError).toBeNull()
        expect(model.themeErrorCode).toBeNull()
        expect(model.roots).toHaveLength(2)
    })

    it('trusts a package theme above the root unless trustPackageTheme is false', async () => {
        await writeFiles(path.dirname(site), {
            'site/config/app.yaml': 'theme: docs\n',
            'node_modules/@nera-static/theme-docs/package.json': '{}',
            'node_modules/@nera-static/theme-docs/views/index.pug': 'p',
        })

        const trusted = resolveSiteModel({ cwd: site, root: site })
        const untrusted = resolveSiteModel({
            cwd: site,
            root: site,
            trustPackageTheme: false,
        })

        expect(trusted.themeError).toBeNull()
        expect(trusted.roots).toHaveLength(2)
        expect(untrusted.theme).toBeNull()
        expect(untrusted.themeErrorCode).toBe('ERR_NERA_OUTSIDE_ROOT')
        expect(untrusted.themeError).toEqual(expect.stringContaining('"docs"'))
        expect(untrusted.themeError).not.toContain(path.dirname(site))
        expect(untrusted.roots).toHaveLength(1)
    })
})

describe('resolveSiteModel with a folders.<key> that is no string', () => {
    it.each([
        ['empty', 'folders:\n  views:\n'],
        ['a number', 'folders:\n  views: 3\n'],
        ['a list', 'folders:\n  views: [a]\n'],
    ])('reports folders.views %s as one folderErrors entry instead of throwing', (kind, yaml) => {
        writeApp(`name: Probe\n${yaml}`)

        const model = resolveSiteModel({ cwd })

        expect(model.folderErrors).toHaveLength(1)
        expect(model.folderErrors[0].key).toBe('views')
        expect(model.folderErrors[0].message).toContain('`folders.views`')
        expect(model.folderErrors[0].message).toContain('config/app.yaml')
        expect(model.folderErrors[0].message).toContain(`is ${kind}`)
        expect(model.folders.views).toBe('./views')
        expect(model.viewsRoot).toBe(path.join(cwd, 'views'))
    })

    it('probes theme/ for an invalid views as for a missing one', async () => {
        writeApp('name: Probe\nfolders:\n  views:\n  assets: 3\n')
        await fs.mkdir(path.join(cwd, 'theme', 'views'), { recursive: true })

        const model = resolveSiteModel({ cwd })

        expect(model.folders.views).toBe('./theme/views')
        expect(model.folders.assets).toBe('./theme/assets')
        expect(model.folderErrors.map((entry) => entry.key)).toEqual([
            'assets',
            'views',
        ])
    })

    it('returns an empty folderErrors for a valid site', () => {
        writeApp('name: Probe\nfolders:\n  views: ./custom-views\n')

        expect(resolveSiteModel({ cwd }).folderErrors).toEqual([])
    })

    it('leaves a key core does not own alone', () => {
        writeApp('name: Probe\nfolders:\n  data: 3\n')

        const model = resolveSiteModel({ cwd })

        expect(model.folderErrors).toEqual([])
        expect(model.folders.data).toBe(3)
    })
})
