import fs from 'node:fs/promises'
import fssync from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import beautify from 'js-beautify'
import { rimraf } from 'rimraf'
import dotenv from 'dotenv'
import { walkFiles } from '@nera-static/plugin-utils/files'
import { isIgnoredAsset, readIgnoreList } from '@nera-static/plugin-utils/glob'
import { pageLang } from '@nera-static/plugin-utils/lang'
import {
    hasScheme,
    isInside,
    mapSrcset,
    stripBasePath,
    withBasePath,
} from '@nera-static/plugin-utils/urls'
import { resolveEntry } from './resolve.js'
import { compileLayout } from './engine.js'
import { copyPreserving } from './output.js'

// `quiet` drops dotenv's `◇ injected env (N) from .env` banner from every build;
// the `.env` values are still loaded into `process.env`.
dotenv.config({ quiet: true })

const SUCCESS_COLOR = '\x1b[32m%s\x1b[0m'

// The defaults of the `pretty` package, which core used until 4.16.0: calling
// js-beautify 2 directly keeps the output and drops the deprecated `glob@10`
// that `pretty` pulled in through js-beautify 1.
const HTML_FORMAT = {
    unformatted: ['code', 'pre', 'em', 'strong', 'span'],
    indent_inner_html: true,
    indent_char: ' ',
    indent_size: 2,
}

// --- Base-path URL rewriting (config `base_path` → `app.basePath`) ------------
//
// A site served from a subdirectory (e.g. GitHub *project* Pages under
// `/<repo>/`) needs every root-absolute URL — links and assets alike — prefixed
// with that path, or they resolve against the domain root and 404. The physical
// output layout is unchanged (files still land at the artifact root); only the
// URLs *inside* the output are prefixed. All of this is a no-op when `basePath`
// is '' (a root-served site), so a site without `base_path` is byte-identical.
//
// Every prefixer goes through plugin-utils' `withBasePath`, which is
// idempotent: a value already under `basePath` is left alone, and so are
// protocol-relative (`//cdn`), non-absolute and non-string values. Build-time
// rewriting therefore composes safely with basePath-aware `meta.href` and the
// `url()` template helper (double-prefixing can't happen).

// A start tag: `<` + a letter, then anything up to the first `>` outside a
// quoted attribute value (so `title="a > b"` does not end it). Comments,
// `<!doctype>` and end tags start with another character and never match.
// An unquoted `<` ends the attempt: it is invalid inside a real tag, and it
// keeps the scan linear when text holds a stray `<x` that never closes, so
// the real tag after it still matches.
const START_TAG = /<[a-zA-Z](?:"[^"]*"|'[^']*'|[^'"<>])*>/g

// Apply `fn` to every start tag of an HTML string and copy the text between
// them as is. URL rewrites go through this so a quoted attribute that is only
// text — `script(src="/js/app.js")` inside <code> — is never touched.
const mapStartTags = (html, fn) => html.replace(START_TAG, (tag) => fn(tag))

// Rewrite the URL-bearing attributes in a rendered HTML string. Covers the
// attributes Nera and its plugins actually emit; `srcset` is handled specially
// because it holds a comma-separated list of `url descriptor` pairs, split by
// the HTML standard's rule (`mapSrcset`), so a comma inside a URL survives.
export const rewriteHtmlUrls = (html, basePath) => {
    if (!basePath) return html

    return mapStartTags(html, (tag) =>
        tag
            .replace(
                /\b(href|src|poster|data-search-index)=("|')(\/[^"']*)\2/gi,
                (m, attr, quote, val) =>
                    `${attr}=${quote}${withBasePath(val, basePath)}${quote}`,
            )
            .replace(
                /\bsrcset=("|')([^"']*)\1/gi,
                (m, quote, list) =>
                    `srcset=${quote}${mapSrcset(list, (url) => withBasePath(url, basePath))}${quote}`,
            ),
    )
}

// Rewrite `url(/…)` references inside a CSS string (fonts, background images).
const rewriteCssUrls = (css, basePath) =>
    css.replace(
        /url\(\s*(['"]?)(\/[^)'"]*)\1\s*\)/gi,
        (m, quote, val) =>
            `url(${quote}${withBasePath(val, basePath)}${quote})`,
    )

// Rewrite root-absolute URLs held under `href`/`url` keys in a JSON asset —
// chiefly the search index the search plugin builds from `meta.href`, whose
// per-result links must resolve under the subpath. Done as a format-preserving
// regex on the key/value pair (not a parse+reserialize) so it stays agnostic to
// the emitting plugin's schema and never rewrites unrelated strings (a `content`
// field mentioning a path, say) — only values of an `href`/`url` key.
const rewriteJsonUrls = (json, basePath) =>
    json.replace(
        /("(?:href|url)"\s*:\s*")(\/[^"]*)(")/gi,
        (m, pre, val, post) => `${pre}${withBasePath(val, basePath)}${post}`,
    )

// Rewrite a web app manifest's root-absolute URL fields. Parsed as JSON so we
// only touch known URL keys — never arbitrary strings that happen to start
// with `/`. Returns null (caller keeps the original) if it does not parse.
const rewriteManifestUrls = (json, basePath) => {
    let data
    try {
        data = JSON.parse(json)
    } catch {
        return null
    }

    const pfx = (v) => withBasePath(v, basePath)
    for (const key of ['start_url', 'scope', 'id']) {
        if (typeof data[key] === 'string') data[key] = pfx(data[key])
    }
    for (const key of ['icons', 'screenshots']) {
        if (Array.isArray(data[key])) {
            data[key].forEach((item) => {
                if (item && typeof item.src === 'string') item.src = pfx(item.src)
            })
        }
    }
    if (Array.isArray(data.shortcuts)) {
        data.shortcuts.forEach((s) => {
            if (s && typeof s.url === 'string') s.url = pfx(s.url)
            if (Array.isArray(s.icons)) {
                s.icons.forEach((it) => {
                    if (it && typeof it.src === 'string') it.src = pfx(it.src)
                })
            }
        })
    }
    return JSON.stringify(data, null, 4)
}

// Second pass over the built `public/` tree: rewrite root-absolute URLs inside
// copied assets that the HTML rewrite can't reach — CSS `url(/…)` and the web
// app manifest. Runs after both asset copies, so it also covers theme assets.
// No-op without a basePath.
export const rewriteAssetUrls = async (publicFolder, basePath) => {
    if (!basePath || !fssync.existsSync(publicFolder)) return

    const walk = async (dir) => {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) {
                await walk(full)
                continue
            }
            const lower = entry.name.toLowerCase()
            if (lower.endsWith('.css')) {
                const css = await fs.readFile(full, 'utf-8')
                const out = rewriteCssUrls(css, basePath)
                if (out !== css) await fs.writeFile(full, out, 'utf-8')
            } else if (lower.endsWith('.webmanifest')) {
                const json = await fs.readFile(full, 'utf-8')
                const out = rewriteManifestUrls(json, basePath)
                if (out !== null && out !== json) {
                    await fs.writeFile(full, out, 'utf-8')
                }
            } else if (lower.endsWith('.json')) {
                const json = await fs.readFile(full, 'utf-8')
                const out = rewriteJsonUrls(json, basePath)
                if (out !== json) await fs.writeFile(full, out, 'utf-8')
            }
        }
    }
    await walk(publicFolder)
}
// -----------------------------------------------------------------------------

// --- Asset hashing (config `asset_hashing: true` → cache busting) -------------
//
// Appends `?v=<content hash>` to every local asset URL in the built output, so
// a browser's cached copy is invalidated exactly when that file changes and
// kept otherwise. Runs as the very last build pass, over the files that actually
// landed in `public/` — site assets, theme-package assets and plugin output
// alike — so templates and themes keep writing plain `/css/main.css` and never
// need to know about it. Opt-in: without the key the output is byte-identical.
//
// Order matters: CSS files are rewritten first (their `url()` references —
// fonts, images — are leaves), and a file's hash is taken from its *final*
// content, so a font change changes the CSS hash too and busts the stylesheet.
//
// Left alone: external and protocol-relative URLs, `data:`/`mailto:` and other
// schemes, fragment-only refs, URLs that already carry a query string (the
// author chose one), links to pages (`.html`/`.htm`, directories), and any
// reference that does not resolve to a file in `public/`.

const HASH_LENGTH = 10
const PAGE_EXTENSIONS = new Set(['.html', '.htm'])

// Split `path#fragment` so the query lands before the fragment.
const splitFragment = (url) => {
    const i = url.indexOf('#')
    return i === -1 ? [url, ''] : [url.slice(0, i), url.slice(i)]
}

const isHashable = (url) =>
    typeof url === 'string' &&
    url !== '' &&
    !url.startsWith('#') &&
    !url.startsWith('//') &&
    !hasScheme(url) &&
    !url.includes('?')

// Returns `hashUrl(url, fromFile)`. Hashes are memoised per hasher and read
// from the file as it is on disk at first use.
const makeHasher = (publicFolder, basePath) => {
    const cache = new Map()
    const root = path.resolve(publicFolder)

    // Resolve a URL as written in `fromFile` to a file inside `public/`, or null.
    const resolveTarget = (url, fromFile) => {
        let decoded
        try {
            decoded = decodeURI(url)
        } catch {
            return null
        }
        let target
        if (decoded.startsWith('/')) {
            // Root-absolute: strip a `base_path` prefix the base-path pass added.
            target = path.join(root, stripBasePath(decoded, basePath))
        } else {
            target = path.resolve(path.dirname(fromFile), decoded)
        }
        // Strictly below `public/`: `public/` itself (`/`, or `basePath`
        // alone) is no file to version.
        if (!isInside(root, target, { self: false })) return null
        if (PAGE_EXTENSIONS.has(path.extname(target).toLowerCase())) return null
        try {
            return fssync.statSync(target).isFile() ? target : null
        } catch {
            return null
        }
    }

    return (url, fromFile) => {
        if (!isHashable(url)) return url
        const [pathPart, fragment] = splitFragment(url)
        if (!pathPart) return url
        const target = resolveTarget(pathPart, fromFile)
        if (!target) return url

        let hash = cache.get(target)
        if (!hash) {
            hash = createHash('sha256')
                .update(fssync.readFileSync(target))
                .digest('hex')
                .slice(0, HASH_LENGTH)
            cache.set(target, hash)
        }
        return `${pathPart}?v=${hash}${fragment}`
    }
}

// Version the URL-bearing attributes of one HTML document. Mirrors the
// attribute set of the base-path rewrite, but also accepts relative values;
// like it, it only looks inside start tags.
export const hashHtmlUrls = (html, htmlFile, hashUrl) =>
    mapStartTags(html, (tag) =>
        tag
            .replace(
                /\b(href|src|poster|data-search-index)=("|')([^"']*)\2/gi,
                (m, attr, quote, val) =>
                    `${attr}=${quote}${hashUrl(val, htmlFile)}${quote}`,
            )
            .replace(
                /\bsrcset=("|')([^"']*)\1/gi,
                (m, quote, list) =>
                    `srcset=${quote}${mapSrcset(list, (url) => hashUrl(url, htmlFile))}${quote}`,
            ),
    )

// Version the `url()` references of one CSS file (root-absolute or relative).
export const hashCssUrls = (css, cssFile, hashUrl) =>
    css.replace(
        /url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi,
        (m, quote, val) =>
            `url(${quote}${hashUrl(val.trim(), cssFile)}${quote})`,
    )

// The pass itself. No-op unless `enabled`; run it after every asset copy and
// after rewriteAssetUrls, so it sees the final files and final (prefixed) URLs.
export const hashAssetUrls = async (publicFolder, basePath, enabled) => {
    if (!enabled || !fssync.existsSync(publicFolder)) return

    const cssFiles = []
    const htmlFiles = []
    const walk = async (dir) => {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) {
                await walk(full)
                continue
            }
            const ext = path.extname(entry.name).toLowerCase()
            if (ext === '.css') cssFiles.push(full)
            else if (PAGE_EXTENSIONS.has(ext)) htmlFiles.push(full)
        }
    }
    await walk(publicFolder)

    // CSS first, so each stylesheet's hash is taken from its rewritten content.
    // The HTML pass gets a fresh hasher: a stylesheet hashed during the CSS pass
    // (as an `@import` target) may have been rewritten since.
    const hashInCss = makeHasher(publicFolder, basePath)
    for (const file of cssFiles.sort()) {
        const css = await fs.readFile(file, 'utf-8')
        const out = hashCssUrls(css, file, hashInCss)
        if (out !== css) await fs.writeFile(file, out, 'utf-8')
    }
    const hashInHtml = makeHasher(publicFolder, basePath)
    for (const file of htmlFiles) {
        const html = await fs.readFile(file, 'utf-8')
        const out = hashHtmlUrls(html, file, hashInHtml)
        if (out !== html) await fs.writeFile(file, out, 'utf-8')
    }
    console.log(SUCCESS_COLOR, 'Asset URLs hashed')
}
// -----------------------------------------------------------------------------

/**
 * Whether the site asset pass keeps `filePath` (the opposite of plugin-utils'
 * `isIgnoredAsset`, which `copyFolder` uses).
 *
 * @deprecated Use `isIgnoredAsset` from `@nera-static/plugin-utils/glob`;
 * this export is removed in 5.0.
 * @param {string[]} ignoreList the `.neraignore` patterns
 * @param {string} filePath
 * @param {string} sourceRoot the assets folder the patterns are relative to
 * @returns {boolean}
 */
export function ignoreFiles(ignoreList, filePath, sourceRoot) {
    return !isIgnoredAsset(ignoreList, filePath, sourceRoot)
}

// OS and editor clutter that never belongs in public/, matched against a file's
// basename. The list cpy (via the `junk` package) skipped by default, plus the
// `.gitkeep`/`.keep` markers that keep an empty folder in git (`nera new`
// ships `theme/assets/.gitkeep`); a marker is never content to serve.
const JUNK = new RegExp([
    /^\.gitkeep$/, /^\.keep$/, /^npm-debug\.log$/, /^\..*\.swp$/, /^\.DS_Store$/, /^\.AppleDouble$/,
    /^\.LSOverride$/, /^Icon\r$/, /^\._.*/, /^\.Spotlight-V100(?:$|\/)/, /\.Trashes/, /^__MACOSX$/, /~$/,
    /^Thumbs\.db$/, /^ehthumbs\.db$/, /^[Dd]esktop\.ini$/, /@eaDir$/,
].map((re) => re.source).join('|'))

// Run `copy`, which writes `target`. An earlier pass may have put a read-only
// file there (a copy keeps the mode), which cannot be written over until it is
// made writable. It is not deleted first: when the source is what cannot be read,
// the old file stays, and two copies that overlap (`watch-assets.js`) do not
// remove each other's file.
const copyOver = async (target, copy) => {
    try {
        await copy()
    } catch (error) {
        if (!['EACCES', 'EPERM'].includes(error.code)) throw error
        try {
            await fs.chmod(target, 0o644)
        } catch {
            throw error
        }
        await copy()
    }
}

// `ignoreBase` is the directory to read `.neraignore` from:
//   - omitted → the source's parent (back-compat with the pre-theme layout,
//     where `assets/` sat at the site root so its parent *was* the root)
//   - a path → read `.neraignore` there (pass the site root so a site's ignore
//     list keeps filtering its assets after they move under `theme/`, §2d)
//   - null → skip ignore entirely, as the theme pass does: a theme package's
//     payload is author-controlled (`files:`), so nobody's `.neraignore` filters it
// `label` names the source in the build log ("Theme assets copied", "No site
// assets found"), so the theme, plugin and site passes are told apart. Omitted,
// the log keeps the unlabelled "Assets copied" / "No Assets found".
// A missing source folder is fine. A file that cannot be read or written rejects:
// an output without it would replace a good one, so the build has to stop here.
export const copyFolder = async (
    sourceFolder,
    targetFolder,
    ignoreBase,
    label = 'Assets',
) => {
    if (fssync.existsSync(sourceFolder)) {
        const base =
            ignoreBase === undefined ? path.dirname(sourceFolder) : ignoreBase
        const ignore = base === null ? [] : readIgnoreList(base)

        // What is being worked on, for the message of a copy that fails.
        let current = sourceFolder
        try {
            // Dotfiles included (`.htaccess`, `.well-known/`), junk matched by
            // basename. plugin-utils' `walkFiles` follows symlinks like cpy's
            // glob did: a linked folder is walked, a dangling link skipped, a
            // link back up the tree not walked again.
            for (const file of walkFiles(sourceFolder, { dotfiles: true })) {
                if (JUNK.test(path.basename(file))) continue
                if (isIgnoredAsset(ignore, file, sourceFolder)) continue
                current = file
                const target = path.join(targetFolder, path.relative(sourceFolder, file))
                await copyOver(target, () => copyPreserving(file, target))
            }
            console.log(
                SUCCESS_COLOR,
                `${label.charAt(0).toUpperCase()}${label.slice(1)} copied`,
            )
        } catch (err) {
            // A folder that cannot be listed fails before `current` moves on, and
            // only the error knows which one it is.
            const failed = current === sourceFolder ? (err.path ?? current) : current
            throw new Error(`Could not copy ${label}: ${failed}: ${err.message}`, { cause: err })
        }
    } else {
        console.log(SUCCESS_COLOR, `No ${label} found`)
    }
}

// Copy the entries plugins returned from `getAssets` (already validated by
// setup-plugins.js#validateAsset) into `targetFolder`. A directory `from` has
// its contents copied into `to`; a file `from` is copied to the file path `to`.
// A `from` that does not exist is skipped with a warning, the build continues.
// No `.neraignore` filtering: the payload is plugin-controlled.
export const copyPluginAssets = async (assets = [], targetFolder) => {
    for (const { from, to, plugin } of assets) {
        const target = path.join(targetFolder, to)
        let stat

        try {
            stat = await fs.stat(from)
        } catch {
            console.warn(
                `⚠️ Plugin "${plugin}" asset not found, skipped: ${from}`,
            )
            continue
        }

        if (stat.isDirectory()) {
            await copyFolder(from, target, null, `plugin "${plugin}" assets`)
        } else if (to === '') {
            console.warn(
                `⚠️ Plugin "${plugin}" asset ${from} is a file and needs a file path as "to", skipped`,
            )
        } else {
            await fs.mkdir(path.dirname(target), { recursive: true })
            await copyOver(target, () => fs.copyFile(from, target))
        }
    }
}

// The layered view resolver (`makeLayeredResolver`/`resolveEntry`) lives in
// `./resolve.js` so `@nera-static/validate` can reuse the exact same logic.
// Compiling a layout goes through the engine seam in `./engine.js`, the only
// module in core that imports Pug; this file uses `resolveEntry` to find the
// layout and `compileLayout` to compile it.

export const createHtmlFiles = async (
    data,
    viewsFolder,
    publicFolder,
    theme = null,
) => {
    // With a theme the site's own views folder is optional: the theme supplies
    // every layout, and the resolver falls through a missing site root.
    if (theme || fssync.existsSync(viewsFolder)) {
        // No theme → single root, no resolve hook: byte-identical to before.
        // One array per build, so the engine builds its layered resolver once
        // for the whole page loop (`compileLayout` in ./engine.js).
        const roots = theme ? [viewsFolder, theme.viewsRoot] : [viewsFolder]

        // Compile each distinct layout once per build, then reuse the template
        // function for every page that uses it. This loop previously re-ran
        // pug.compileFile per page, recompiling the same tree
        // dozens of times — the dominant build cost (measured ~70× on 69 pages,
        // ~500× on 500, since a site's pages share a handful of layouts). Keyed
        // on the resolved entry path, so different layouts stay separate and,
        // under a theme, a layout resolved from the theme caches independently of
        // one resolved from the site. Scoped to this call — a fresh Map per
        // build, no process-global pug.cache to leak between run()s or tests.
        const compiled = new Map()

        // The site's URL prefix for subdirectory deploys ('' when root-served).
        // Exposed to templates as `url()` so authors can prefix a hardcoded path
        // explicitly (`link(href=url('/css/main.css'))`); the post-render rewrite
        // below also catches paths that weren't wrapped, so `url()` is optional.
        const basePath = data.app?.basePath || ''
        data.url = (p) => withBasePath(p, basePath)

        for (const pageData of data.pagesData) {
            if (pageData.meta.layout) {
                // The page's language, trimmed, else the site's, else 'en'.
                const lang = pageLang(pageData.meta, data.app)
                data.t = (key) =>
                    data.app.translations?.[lang]?.[key] || key

                const entry = theme
                    ? resolveEntry(pageData.meta.layout, roots)
                    : `${viewsFolder}/${pageData.meta.layout}`

                let fn = compiled.get(entry)
                if (!fn) {
                    fn = compileLayout(entry, { roots })
                    compiled.set(entry, fn)
                }
                let html = fn({ ...data, ...pageData })

                // Prefix root-absolute URLs in the rendered page for a
                // subdirectory deploy (no-op when basePath is '').
                html = rewriteHtmlUrls(html, basePath)

                const htmlPath = path.join(
                    publicFolder,
                    pageData.meta.dirname.replace(/^\/+/, ''),
                    `${pageData.meta.filename}`,
                )

                await fs.mkdir(path.dirname(htmlPath), { recursive: true })
                await fs.writeFile(htmlPath, beautify.html(html, HTML_FORMAT), 'utf-8')

                // Name the file actually written, as its path under `public/`
                // (`/de/index.html`), so every page gets a distinct line.
                const outputPath = path
                    .relative(publicFolder, htmlPath)
                    .split(path.sep)
                    .join('/')
                console.log(SUCCESS_COLOR, `HTML created: /${outputPath}`)
            }
        }
    } else {
        console.error('Views folder not found')
    }
}

/**
 * Delete a folder with its content; a missing one is no error, and a failure is
 * only logged. The build no longer uses it: it replaces the output folder file
 * by file.
 *
 * @deprecated Use `fs.rm(folder, { recursive: true, force: true })` from
 * `node:fs/promises`; this export is removed in 5.0.
 * @param {string} folder
 * @returns {Promise<void>}
 */
export const deleteFolder = async (folder) => {
    if (fssync.existsSync(folder)) {
        try {
            await rimraf(folder)
            console.log(SUCCESS_COLOR, 'Public folder removed')
        } catch (error) {
            console.error(error)
        }
    }
}
