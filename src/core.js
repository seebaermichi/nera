import fs from 'node:fs'
import path from 'node:path'
import MarkdownIt from 'markdown-it'
import yaml from 'yaml'
import {
    FRONTMATTER_OPTIONS,
    splitFrontmatter,
} from '@nera-static/plugin-utils/frontmatter'
import { walkFiles } from '@nera-static/plugin-utils/files'
import { normalizeBasePath } from '@nera-static/plugin-utils/urls'

// `normalizeBasePath` (a site's `base_path` → '' or `/sub`) lives in
// plugin-utils; it stays exported here because tooling imports it from
// `@nera-static/core/core`.
export { normalizeBasePath }

const md = new MarkdownIt({ html: true })

// A page's frontmatter and Markdown body: the `---` fence is found by
// plugin-utils' `splitFrontmatter` and the YAML parsed with its
// `FRONTMATTER_OPTIONS` (unquoted dates become Dates, `<<` merge keys work, a
// repeated key takes the last value), the same rule `nera validate` applies.
// The meta is built per page, so a page without frontmatter never inherits
// another page's.
const parsePage = (fileContent) => {
    const split = splitFrontmatter(fileContent)
    if (!split) return { content: md.render(fileContent), meta: {} }
    return {
        content: md.render(split.body),
        meta: yaml.parse(split.yamlText, FRONTMATTER_OPTIONS) || {},
    }
}

export const defaultSettings = {
    folders: {
        assets: './assets',
        config: './config',
        pages: './pages',
        dist: './public',
        views: './views',
        plugins: './src/plugins',
    },
}

// The `folders.<key>` names core itself reads from app.yaml (`config` is not
// one: app.yaml is found through it, so only `settings` can set it).
const SITE_FOLDER_KEYS = Object.keys(defaultSettings.folders).filter(
    (key) => key !== 'config',
)

// The example path a message suggests: the `theme/` layout for the
// presentation folders (the root `views/`/`assets/` are deprecated), the
// default for the rest.
const SUGGESTED_FOLDERS = {
    ...defaultSettings.folders,
    views: './theme/views',
    assets: './theme/assets',
}

const describeValue = (value) => {
    if (value === null) return 'empty'
    if (Array.isArray(value)) return 'a list'
    if (typeof value === 'number') return 'a number'
    if (typeof value === 'boolean') return 'true or false'
    return 'a mapping'
}

const isInvalidFolder = (folders, key) =>
    folders[key] !== undefined && typeof folders[key] !== 'string'

// Every `folders.<key>` of core's own in app.yaml whose value is no string
// (`views:` left empty, a number, a list, a mapping, true/false), as
// `[{ key, message }]` in the order of `defaultSettings.folders`; `[]` when
// there is none. computeFolders treats such a value as absent and the build
// fails with the message (loadAppData); resolveSiteModel returns the list as
// `folderErrors` for a validator to report. A key core does not read (a
// plugin's `folders.data`) is the plugin's to check. `configFolder` is the
// folder app.yaml lives in, for the message.
export const folderErrors = (
    appConfig = {},
    { configFolder = defaultSettings.folders.config } = {},
) => {
    const folders = appConfig?.folders
    if (!folders || typeof folders !== 'object') return []
    const appYaml = path.posix.join(configFolder, 'app.yaml')

    return SITE_FOLDER_KEYS.filter((key) => isInvalidFolder(folders, key)).map(
        (key) => ({
            key,
            message:
                `\`folders.${key}\` in ${appYaml} is ` +
                `${describeValue(folders[key])}, not a folder path — write a ` +
                `path such as \`${SUGGESTED_FOLDERS[key]}\`, or remove the ` +
                'key to use the default',
        }),
    )
}

// app.yaml's `folders` block without the values folderErrors names, so each
// of them behaves exactly like a missing key (the default and the `theme/`
// probe apply) and no caller hands a non-string to a path function.
const validSiteFolders = (appConfig) => {
    const folders = appConfig?.folders
    if (!folders || typeof folders !== 'object') return {}
    return Object.fromEntries(
        Object.entries(folders).filter(
            ([key]) =>
                !SITE_FOLDER_KEYS.includes(key) ||
                !isInvalidFolder(folders, key),
        ),
    )
}

// Resolve a site's presentation folders — the `folders` block from app.yaml
// merged over the defaults, then the `theme/` probe:
// when `<cwd>/theme/` exists and views/assets are still the untouched defaults,
// point them at `./theme/views`/`./theme/assets`. `config` can only come from
// `settings` (app.yaml is found through it), so it is never overridden here.
// A value of core's own keys in app.yaml that is no string counts as absent
// (folderErrors names it); `settings` is taken as given.
//
// cwd-aware and side-effect-free by default, so a caller outside the site
// directory — `@nera-static/validate`, the platform's Node service — gets the
// exact same folders the build uses (see resolveSiteModel). Pass `warn: true`
// to emit the one-time legacy-root deprecation notice; loadAppData does, a
// read-only caller does not.
//
// `exists(name)` answers the two probes (`'theme'`, `'views'`, relative to
// `cwd`); it defaults to a disk check under `cwd`. A caller whose site is not
// on disk — nera-mcp's hosted mode reads a repository tree — passes its own.
export const computeFolders = (
    appConfig = {},
    {
        settings = defaultSettings,
        cwd = process.cwd(),
        warn = false,
        exists = (name) => fs.existsSync(path.join(cwd, name)),
    } = {},
) => {
    const baseFolders = settings?.folders || defaultSettings.folders
    const siteFolders = validSiteFolders(appConfig)
    const folders = {
        ...baseFolders,
        ...siteFolders,
        config: baseFolders.config,
    }

    const themeFolderExists = exists('theme')
    // A site that names a theme package but has no presentation of its own —
    // neither `theme/` nor a legacy root `views/` — takes the theme layout too:
    // the theme supplies every view, and a later override lands in `theme/`.
    const themeOnly = Boolean(appConfig.theme) && !exists('views')
    const usesDefault = (key) =>
        folders[key] === defaultSettings.folders[key] &&
        siteFolders[key] === undefined

    if (themeFolderExists || themeOnly) {
        if (usesDefault('views')) folders.views = './theme/views'
        if (usesDefault('assets')) folders.assets = './theme/assets'
    } else if (warn && usesDefault('views')) {
        console.warn(
            '⚠️ Nera: rendering from the legacy root `views/`/`assets/` is ' +
                'deprecated — move your presentation to `theme/views/` and ' +
                '`theme/assets/`.',
        )
    }

    return folders
}

export const loadAppData = (settings = defaultSettings) => {
    let appConfig = {}
    let pages = []

    // Load app.yaml with better error handling. The folders may be relative
    // (the defaults are), so they are resolved against `process.cwd()` here,
    // as computeFolders does, instead of handing fs a relative path.
    const appConfigPath = path.resolve(settings.folders.config, 'app.yaml')
    try {
        if (fs.existsSync(appConfigPath)) {
            const configContent = fs.readFileSync(appConfigPath, 'utf-8')
            appConfig = yaml.parse(configContent) || {}
            console.log('✅ App configuration loaded successfully')
        } else {
            console.warn('⚠️ No app.yaml found, using empty configuration')
        }
    } catch (err) {
        console.error('❌ Failed to load app.yaml:', err.message)
        console.warn('⚠️ Using empty configuration as fallback')
    }

    // A `folders.<key>` that is no string fails the build with folderErrors'
    // message, before any folder is read — the same text a validator reports
    // through resolveSiteModel, instead of Node's raw TypeError from a path
    // function further down.
    const invalidFolders = folderErrors(appConfig, {
        configFolder: settings.folders.config,
    })
    if (invalidFolders.length > 0) {
        const err = new Error(
            invalidFolders.map((entry) => entry.message).join('; '),
        )
        err.code = 'ERR_NERA_FOLDER_INVALID'
        throw err
    }

    // Resolve the folders once, here, so every later stage reads the same
    // answer — the `folders` merge plus the `theme/` probe, both now owned by
    // computeFolders so a read-only caller (the validator, the platform) gets
    // an identical answer. `warn: true` emits the legacy-root deprecation notice
    // once per build (loadAppData is called once).
    const folders = computeFolders(appConfig, { settings, warn: true })

    appConfig = { ...appConfig, folders }

    // The site's URL prefix for subdirectory deploys, exposed to templates and
    // plugins as `app.basePath` and used by getPagesData/render to prefix
    // root-absolute URLs. '' for a root-served site (the default) → no-op.
    appConfig.basePath = normalizeBasePath(appConfig.base_path)

    // Load pages directory with error handling
    try {
        const pagesFolder = path.resolve(appConfig.folders.pages)
        if (fs.existsSync(pagesFolder)) {
            pages = walkFiles(pagesFolder, { relative: true })
            console.log(`✅ Found ${pages.length} page(s) to process`)
        } else {
            console.warn(
                `⚠️ Pages directory not found: ${appConfig.folders.pages}`,
            )
        }
    } catch (err) {
        console.error('❌ Failed to read pages directory:', err.message)
        console.warn('⚠️ No pages will be processed')
    }

    return {
        app: appConfig,
        content: null,
        meta: null,
        pages,
        plugins: [],
        pagesData: [],
    }
}

export const getPagesData = (
    pages,
    baseDir = defaultSettings.folders.pages,
) => {
    const results = []
    let successCount = 0
    let errorCount = 0

    // Resolved against `process.cwd()`, like loadAppData's folders: the
    // default is relative, and fs would read it from the real working dir.
    const pagesRoot = path.resolve(baseDir)

    pages.forEach((page) => {
        const fullPath = path.join(pagesRoot, page)

        try {
            // Check if file exists and is readable
            if (!fs.existsSync(fullPath)) {
                console.warn(`⚠️ Page file not found: ${fullPath}`)
                errorCount++
                return
            }

            // Read and parse markdown
            const fileContent = fs.readFileSync(fullPath, 'utf-8')
            const { content, meta: pageMeta } = parsePage(fileContent)

            // Resolve the creation date. Prefer an author/platform-supplied
            // date from frontmatter — `createdAt`, else `date` — because the
            // filesystem `birthtime` fallback is unreliable under CI: a fresh
            // clone/checkout stamps every file with the same birthtime, which
            // silently breaks anything that orders or displays by date
            // (pagination, tag overviews, page lists, printed dates). Only when
            // frontmatter carries neither key do we fall back to `birthtime`,
            // which keeps a purely-local build byte-identical to before.
            let createdAt = pageMeta.createdAt || pageMeta.date
            if (!createdAt) {
                try {
                    createdAt = fs.statSync(fullPath).birthtime
                } catch (statErr) {
                    console.warn(
                        `⚠️ Could not get file stats for ${fullPath}:`,
                        statErr.message,
                    )
                    createdAt = new Date() // Fallback to current date
                }
            }

            // Single source of truth for the output path: separators are
            // normalised to `/` so URLs are identical on every platform, and
            // only a trailing `.md` is replaced so `.mdx` or a path
            // containing `.md` mid-string cannot make href and fullPath
            // disagree.
            const wholeFilePathString = `/${page
                .split(path.sep)
                .join('/')
                .replace(/\.md$/, '.html')}`

            // `href` stays in the site's LOGICAL (un-prefixed) namespace — the
            // same value whether or not the site is deployed to a subdirectory.
            // A `base_path` prefix is applied uniformly at the very end, in the
            // render/asset URL rewrite, NOT here: templates and plugins do URL
            // math on `meta.href` (e.g. a language switcher stripping `/de`, an
            // active-link `link.href === meta.href` check), and pre-prefixing it
            // would break that math and double-prefix on rewrite.
            results.push({
                content,
                meta: {
                    ...pageMeta,
                    createdAt,
                    href: wholeFilePathString,
                    fullPath: wholeFilePathString,
                    dirname: path.posix.dirname(wholeFilePathString),
                    filename: path.posix.basename(wholeFilePathString),
                },
            })

            successCount++
        } catch (err) {
            console.error(`❌ Failed to process page ${page}:`, err.message)
            errorCount++
            // Skip this page - don't add it to results
        }
    })

    // Summary logging
    if (pages.length > 0) {
        console.log(
            `📄 Page processing complete: ${successCount} success, ${errorCount} errors`,
        )
        if (errorCount > 0) {
            console.warn(`⚠️ ${errorCount} page(s) were skipped due to errors`)
        }
    }

    return results
}
