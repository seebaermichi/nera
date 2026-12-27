import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadAppData, getPagesData, defaultSettings } from './core.js'
import { getPluginsData } from './setup-plugins.js'
import {
    copyFolder,
    copyPluginAssets,
    createHtmlFiles,
    rewriteAssetUrls,
    hashAssetUrls,
} from './render.js'
import { syncFolder } from './output.js'
import { resolveTheme, checkThemeCompatibility } from './theme.js'

// The render stages, all of them into `target`: pages, assets, URL rewrites.
const renderSite = async (data, { views, assets, theme }, target) => {
    await createHtmlFiles(data, views, target, theme)

    // Assets layer like views: theme first, site second, so a site file with
    // the same path overwrites the theme's (§2). A theme that ships no assets
    // is fine — copyFolder no-ops on a missing source. The theme pass passes
    // `null` so it is unfiltered — a theme package's payload is author-controlled
    // and must not be dropped by anyone's .neraignore (§2d). The site pass reads
    // the site's own .neraignore from the site root (`process.cwd()`, not '.',
    // so fs is never handed a relative path), so it keeps filtering the site's
    // assets even though they now live under `theme/assets`.
    if (theme) {
        await copyFolder(theme.assetsRoot, target, null, 'theme assets')
    }
    // Plugin assets (`getAssets`) sit between the two: they override the
    // theme and the site overrides them. Unfiltered like the theme pass — the
    // payload is plugin-controlled.
    await copyPluginAssets(data.assets, target)
    await copyFolder(assets, target, process.cwd(), 'site assets')

    // Subdirectory deploys: prefix root-absolute URLs inside copied assets that
    // the HTML rewrite can't reach (CSS `url(/…)`, the web app manifest). Runs
    // after both asset passes; no-op when `base_path` is unset.
    await rewriteAssetUrls(target, data.app.basePath)

    // Cache busting: append `?v=<content hash>` to local asset URLs in the
    // output. Last, so it hashes the final files behind the final URLs. No-op
    // unless `asset_hashing: true` is set in config/app.yaml.
    await hashAssetUrls(target, data.app.basePath, data.app.asset_hashing === true)
}

// A leftover in the temp folder is no reason to fail a finished build, or to
// hide the error of a failed one.
const removeStaging = async (staging) => {
    try {
        await fs.rm(staging, { recursive: true, force: true })
    } catch (error) {
        console.warn(
            `⚠️ Nera: could not remove the temporary build folder ${staging}, ` +
                `delete it by hand: ${error.message}`,
        )
    }
}

const run = async (settings = defaultSettings) => {
    let data = loadAppData(settings)

    // Discover the configured theme (`theme:` in app.yaml). Null when no
    // `theme:` key is set, in which case render behaves exactly as before.
    const theme = resolveTheme({ app: data.app })
    if (theme && process.env.NERA_THEME) {
        console.log(`🎨 Nera: using theme "${theme.name}" (from NERA_THEME)`)
    }

    // Verify the theme's compatibility declarations before doing any work (§5):
    // a nera.generator range that excludes THIS generator fails the build (a
    // newer theme may use an app.* key or behaviour that does not exist here),
    // while an unsatisfied plugin peerDependency only warns (the plugin still
    // renders correct markup; the theme just may lack CSS for it). Synchronous;
    // a theme declaring neither field, or a themeless site, is unaffected.
    checkThemeCompatibility(theme)

    // Expose the theme to templates as one namespaced object (§1c), so a layout
    // reads `app.theme.config.colors.primary`. `config` is the theme's own
    // `config/theme.yaml` defaults deep-merged with the site's optional override.
    // Attached before the plugin pass so plugins see it too and it threads
    // through the app object like `lang` and `name` do.
    if (theme) {
        data.app = {
            ...data.app,
            theme: {
                name: theme.name,
                package: theme.package,
                config: theme.config,
            },
        }
    }

    // From `data.app`, not from `settings`: loadAppData has already merged any
    // `folders` block in config/app.yaml over the defaults, and this is what
    // makes that block take effect. Reading `settings.folders` here meant the
    // key was honoured by anything reading `app.folders` — plugins — while the
    // render itself ignored it, so a site that set `folders.assets` had its
    // plugin output written to one folder and a different one copied into
    // public/.
    //
    // Resolved against `process.cwd()` here, once, because the folders may be
    // relative (the defaults are) and fs would resolve a relative path against
    // the process's real working directory instead: every stage below gets an
    // absolute path, so a caller that points `process.cwd()` at a site (a test
    // spy) builds that site without `process.chdir`. A folder a caller's
    // `settings` leaves out stays undefined, so the stage's own default applies.
    const [assets, dist, views, pages, plugins] = [
        'assets',
        'dist',
        'views',
        'pages',
        'plugins',
    ].map((key) => {
        const folder = data.app.folders[key]
        return typeof folder === 'string' ? path.resolve(folder) : folder
    })

    data.pagesData = getPagesData(data.pages, pages)
    data = await getPluginsData(data, plugins)

    // A caller's `settings` without a `dist` names no folder to sync. As ever,
    // writing the first page fails on it.
    if (typeof dist !== 'string') {
        await renderSite(data, { views, assets, theme }, dist)
        return
    }

    // The complete output is built in a temporary folder and only then brought
    // into `dist`, so no page is missing while the build runs, and a build that
    // fails leaves the previous output as it was.
    const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'nera-build-'))
    try {
        await renderSite(data, { views, assets, theme }, staging)
        await syncFolder(staging, dist)
    } finally {
        await removeStaging(staging)
    }
}

export default run

// Public API barrel for `@nera-static/core`. `run` (the whole build) doubles as
// the default and a named export; the rest is what the CLI, `@nera-static/validate`
// and tooling reuse — the pipeline stages, the layered resolver, the template-
// engine seam, and the read-only site-model loader. Subpath exports
// (`@nera-static/core/resolve`, `/engine`, `/site-model`, …) stay available for
// callers that want only one module.
export { run }
export {
    loadAppData,
    getPagesData,
    computeFolders,
    folderErrors,
    defaultSettings,
    normalizeBasePath,
} from './core.js'
export { getPluginsData } from './setup-plugins.js'
export {
    makeLayeredResolver,
    resolveEntry,
    defaultResolvePath,
} from './resolve.js'
export { compileLayout, templateExtension } from './engine.js'
export { resolveSiteModel } from './site-model.js'
export {
    resolveTheme,
    checkThemeCompatibility,
    deepMerge,
} from './theme.js'
