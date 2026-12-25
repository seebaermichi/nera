import fs from 'node:fs'
import path from 'node:path'
import yaml from 'yaml'
import { isInsideReal } from '@nera-static/plugin-utils/files'
import { defaultSettings, computeFolders, folderErrors } from './core.js'
import { resolveTheme } from './theme.js'

// Resolve a site's view-resolution model for a given directory WITHOUT building
// it: the folders the build will use, the theme (if any), and the ordered
// `roots` chain the layered resolver walks (`[siteViews]`, or
// `[siteViews, themeViews]` under a theme). This is the bridge that lets
// `@nera-static/validate` — and, later, the platform's Node service — validate a
// site against the exact resolution the generator performs, importing this
// instead of forking a copy.
//
// Unlike loadAppData it is fully cwd-parameterised and read-only: it never lists
// pages, never warns, and never throws on a missing or broken theme. A theme
// that cannot be resolved (unset package, missing `views/`) is returned as
// `themeError` and a malformed app.yaml as `appConfigError`, for the caller to
// surface as a validation finding rather than aborting. `appConfigErrorLine`
// carries the parser's 1-based line for that error, or `null` when there is no
// error or the parser gives no position. A `folders.<key>` whose value is no
// string (`views:` left empty, a number, a list) is listed in `folderErrors`
// (`[{ key, message }]`, always an array) and the key's default is used, as
// the build would before failing with the same message.
//
// `root`, when given, is the folder nothing may be read or probed outside of
// (a validator on an untrusted checkout passes it). An app.yaml whose real path
// leaves it is not read: `appConfigOutsideRoot` is true and the config is
// empty. A local theme outside it is not probed: `themeError` says so and
// `themeErrorCode` is `'ERR_NERA_OUTSIDE_ROOT'`. `themeErrorCode` carries the
// code of any theme error that has one, else null. A theme installed as a
// package may live outside `root` unless `trustPackageTheme` is false: then one
// that is not found inside gives the same error, without a lookup outside (see
// resolveTheme). Without `root` nothing is checked, as before.
export function resolveSiteModel({
    cwd = process.cwd(),
    settings = defaultSettings,
    root,
    trustPackageTheme = true,
} = {}) {
    const configFolder =
        settings?.folders?.config || defaultSettings.folders.config
    const appConfigPath = path.resolve(cwd, configFolder, 'app.yaml')
    const appConfigOutsideRoot =
        root !== undefined && !isInsideReal(root, appConfigPath)

    let appConfig = {}
    let appConfigError = null
    let appConfigErrorLine = null
    if (!appConfigOutsideRoot && fs.existsSync(appConfigPath)) {
        try {
            appConfig = yaml.parse(fs.readFileSync(appConfigPath, 'utf-8')) || {}
        } catch (err) {
            appConfigError = err.message
            appConfigErrorLine = err.linePos?.[0]?.line ?? null
        }
    }

    const folders = computeFolders(appConfig, { settings, cwd })
    const folderErrorList = folderErrors(appConfig, { configFolder })
    const viewsRoot = path.resolve(cwd, folders.views)

    // resolveTheme throws on a `theme:` that cannot be resolved (the build's
    // fail-loudly behaviour). Here that must not abort — capture it so validate
    // can report "theme set but not found" as a finding.
    let theme = null
    let themeError = null
    let themeErrorCode = null
    try {
        theme = resolveTheme({ app: appConfig, cwd, root, trustPackageTheme })
    } catch (err) {
        themeError = err.message
        themeErrorCode = err.code ?? null
    }

    const roots = theme ? [viewsRoot, theme.viewsRoot] : [viewsRoot]

    return {
        cwd,
        appConfig,
        appConfigError,
        appConfigErrorLine,
        appConfigOutsideRoot,
        folders,
        folderErrors: folderErrorList,
        viewsRoot,
        theme,
        themeError,
        themeErrorCode,
        roots,
    }
}
