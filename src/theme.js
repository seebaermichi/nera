import fs from 'node:fs'
import path from 'node:path'
import yaml from 'yaml'
import { satisfies, validRange } from 'semver'
import {
    ownVersion,
    requireFromSite,
    themePackage,
} from '@nera-static/plugin-utils/packages'
import { isInsideReal } from '@nera-static/plugin-utils/files'
import { isInside } from '@nera-static/plugin-utils/urls'
import { isPlainObject } from '@nera-static/plugin-utils/values'

// Theme discovery: turn `app.theme` into the root of an installed theme.
//
// `app.theme` accepts three forms, and every one resolves to a THEME ROOT whose
// payload — `views/`, `assets/`, `config/` — sits directly at that root, with no
// inner `theme/` wrapper (§1b, revised 2026-07-23). A theme package contains
// nothing but the theme, so its package root already *is* the theme root:
//
//   docs                 → @nera-static/theme-docs   (bare name, scoped prefix)
//   @acme/my-theme       → verbatim                   (contains `/` or `@`)
//   .  /  ./path/to/it   → path relative to cwd       (local, in-dev or private)
//
// A missing `theme:` key returns null and the generator renders exactly as it
// does today. A `theme:` that cannot be resolved throws — a theme set but not
// found means every layout is missing, and the build would otherwise produce an
// unstyled site with exit code 0 (the "fail loudly" decision, §1a).
//
// The returned `config` is the theme's `config/theme.yaml` defaults deep-merged
// with the site's optional `config/theme.yaml` (§1c). The pipeline exposes the
// whole result to templates as `app.theme = { name, package, config }`.
//
// The NERA_THEME environment variable, when set and non-empty, takes the place
// of `app.theme` — in any of the three forms — so a site can build or preview
// another design without editing app.yaml (`NERA_THEME=./themes/classic nera
// build`). It is read here, the one place every consumer resolves a theme
// through, so build, dev and validate (via resolveSiteModel) all agree on it.
//
// `siteRoot`, when given (the `root` option), is the folder nothing may be read
// or probed outside of — a validator running on an untrusted checkout passes
// it. A local theme whose real path leaves it, or whose views/ does, throws an
// error with `code: 'ERR_NERA_OUTSIDE_ROOT'` BEFORE anything there is probed,
// since the existence check itself would leak. A package theme is trusted: its
// own root is where its files may live, so an `npm link`ed or hoisted theme
// keeps working. The site's config/theme.yaml is read only inside `siteRoot`.
// Without `siteRoot` nothing is checked, as before.
//
// `trustPackageTheme: false` takes that trust away, for a server where a
// node_modules above the checkout is not the site's: a package theme, its own
// files included, must lie inside `siteRoot` too, or the same code is thrown.
// Nothing outside is looked up, so "installed above the site" and "not
// installed" are one error. It acts only together with `root`.
export function resolveTheme({
    app,
    cwd = process.cwd(),
    env = process.env,
    root: siteRoot,
    trustPackageTheme = true,
} = {}) {
    const spec = themeSpec(app, env)
    if (!spec) return null

    const isLocal = spec.startsWith('.')
    const confined = siteRoot !== undefined && !trustPackageTheme
    const root = isLocal
        ? path.resolve(cwd, spec)
        : confined
            ? packageRootInside(spec, cwd, siteRoot)
            : resolvePackageRoot(spec, cwd)

    // The theme root IS the payload root — no wrapper to append (§1b, revised).
    const viewsRoot = path.join(root, 'views')
    const assetsRoot = path.join(root, 'assets')

    // Where the theme's own files may live: the site for a local or an
    // untrusted package theme, the package root for a trusted one (D3).
    // Null means nothing is checked.
    const bound = isLocal || confined ? siteRoot : root
    const themeBound = siteRoot === undefined ? null : bound
    if (themeBound !== null && !isInsideReal(themeBound, viewsRoot)) {
        throw isLocal ? outsideRootError(spec) : packageOutsideRootError(spec)
    }

    if (!fs.existsSync(viewsRoot)) {
        throw new Error(
            `theme: "${spec}" resolved to ${siteRelative(cwd, root)}, but it ` +
                'has no views/ folder — point `theme:` in config/app.yaml (or ' +
                'NERA_THEME) at a theme folder with views/, or remove it to ' +
                'build without a theme',
        )
    }

    const config = loadThemeConfig(root, app, cwd, { siteRoot, themeBound })

    return {
        name: spec,
        package: isLocal ? null : packageName(spec),
        root,
        viewsRoot,
        assetsRoot,
        config,
    }
}

// A theme root as the site sees it, for error messages: relative to cwd, `.`
// when it is the site itself. A resolved package root is already a realpath, so
// when the root exists both sides go through realpath — otherwise a macOS temp
// dir (/var → /private/var) or an `npm link`ed theme reads `../../private/…`. A
// root that does not exist has no realpath, and its plain path is relative to
// the plain cwd it was resolved from.
function siteRelative(cwd, root) {
    const real = (p) => {
        try {
            return fs.realpathSync(p)
        } catch {
            return p
        }
    }
    const exists = fs.existsSync(root)
    const from = exists ? real(cwd) : cwd
    const to = exists ? real(root) : root
    return path.relative(from, to) || '.'
}

// An error for a theme outside the `root` option. Its message quotes the spec
// as written, never the path it resolves to, so a validator's finding reveals
// nothing about the machine it runs on.
function outsideRoot(message) {
    const err = new Error(message)
    err.code = 'ERR_NERA_OUTSIDE_ROOT'
    return err
}

const outsideRootError = (spec) =>
    outsideRoot(
        `theme: "${spec}" points outside the site folder — keep a local theme ` +
            'inside the site, or install it as a package and set `theme:` in ' +
            'config/app.yaml (or NERA_THEME) to its name',
    )

// The one message for a package theme `trustPackageTheme: false` refuses: not
// installed, installed above the site, linked out of it, or no package name.
// Telling them apart would take the lookup outside that the option forbids.
const packageOutsideRootError = (spec) =>
    outsideRoot(
        `theme: "${spec}" names no theme package that lies inside the site ` +
            'folder, its views/ included — install the theme in the site\'s ' +
            'own node_modules, or set `theme:` in config/app.yaml (or ' +
            'NERA_THEME) to a theme folder inside the site',
    )

// The theme spec in effect: NERA_THEME over `app.theme`. An empty NERA_THEME is
// treated as unset, so `NERA_THEME= nera build` falls back to app.yaml rather
// than silently building themeless.
export function themeSpec(app, env = process.env) {
    return env?.NERA_THEME || app?.theme || null
}

// §1c: the theme package ships `config/theme.yaml` (at its root) with real
// defaults; the site's `config/theme.yaml` (at the site's config folder — config
// stays out of `theme/`) is optional and deep-merges OVER those defaults.
//
// This is a DELIBERATE divergence from the plugin `getConfig` contract, where
// the site's file is read wholesale with no merge. Here the merge IS the point
// (§1c): a site changing one token inherits the rest, and still receives tokens
// the theme adds later. Do not "fix" this for consistency — a missing site file
// is fine (all defaults inherited), and everything stays synchronous.
//
// With the `root` option a file outside its bound (`themeBound` for the
// theme's defaults, `siteRoot` for the site's overrides) is treated as absent
// and never opened — a symlinked config file must not be read.
function loadThemeConfig(root, app, cwd, { siteRoot, themeBound } = {}) {
    const readInside = (bound, file) =>
        bound == null || isInsideReal(bound, file) ? readYaml(file) : {}

    const themeDefaults = readInside(
        themeBound,
        path.join(root, 'config', 'theme.yaml'),
    )
    // Mirror the site config lookup the rest of the pipeline uses: the config
    // folder from app.folders (set by loadAppData), resolved against cwd. A bare
    // `config` default covers callers that resolve a theme before folders merge.
    const configFolder = app?.folders?.config || 'config'
    const siteOverrides = readInside(
        siteRoot,
        path.resolve(cwd, configFolder, 'theme.yaml'),
    )

    return deepMerge(themeDefaults, siteOverrides)
}

// Parse a YAML file to a plain object, tolerating absence and malformed content
// the same warn-and-continue way loadAppData does — a broken theme.yaml must not
// abort the build, it just contributes nothing to the merge.
function readYaml(file) {
    if (!fs.existsSync(file)) return {}
    try {
        return yaml.parse(fs.readFileSync(file, 'utf-8')) || {}
    } catch (err) {
        console.warn(`⚠️ Nera: failed to parse ${file}: ${err.message}`)
        return {}
    }
}

// Deep merge for §1c: objects merge per key, arrays are replaced wholesale, the
// override (site) wins at every leaf. Pure and synchronous — returns a fresh
// object and mutates neither argument.
export function deepMerge(base, override) {
    if (!isPlainObject(base) || !isPlainObject(override)) return override

    const out = { ...base }
    for (const key of Object.keys(override)) {
        out[key] =
            isPlainObject(base[key]) && isPlainObject(override[key])
                ? deepMerge(base[key], override[key])
                : override[key]
    }
    return out
}

// The package a non-local spec names (plugin-utils' `themePackage`: a bare name
// becomes @nera-static/theme-<name>, a scoped or slashed one is used verbatim).
// `themePackage` names no package for a blank spec; a quoted `theme: "  "` is
// a mistake, not a theme called "  ", so it fails here with what to do.
function packageName(spec) {
    const pkg = themePackage(spec)
    if (pkg) return pkg
    throw new Error(
        `theme: "${spec}" is blank — set \`theme:\` in config/app.yaml (or ` +
            'NERA_THEME) to a theme name, or remove it to build without a theme',
    )
}

// Locate an installed theme on disk. A theme has no JS entry point, so it cannot
// be import()ed; instead resolve its package.json from the site's node_modules
// and take the directory — that dirname is the theme root directly (§1b). Theme
// packages expose "./package.json" in exports (or omit exports entirely)
// precisely so this resolves.
function resolvePackageRoot(spec, cwd) {
    const pkg = packageName(spec)
    // Resolve from the site (cwd), like every other lookup in the pipeline —
    // the theme is a dependency of the site, not of the generator.
    try {
        return path.dirname(requireFromSite(cwd).resolve(`${pkg}/package.json`))
    } catch {
        throw new Error(
            `theme: "${spec}" — package ${pkg} is not installed; ` +
                `run \`npm install ${pkg}\``,
        )
    }
}

// The same lookup for `trustPackageTheme: false`: only in the node_modules
// folders Node would search that lie inside `siteRoot`, nearest first. It never
// calls `require.resolve`, which probes every folder up to the file system root
// and Node's global ones. `cwd` and `siteRoot` are compared by their real paths,
// so a site reached through a link (macOS's /var) keeps its own node_modules.
//
// A candidate that leads out through a link ends the search: the build would
// use it, so a theme further up must not be reported in its place.
function packageRootInside(spec, cwd, siteRoot) {
    const pkg = packageName(spec)
    for (const dir of nodeModulesInside(cwd, siteRoot)) {
        const root = path.join(dir, pkg)
        // `@acme/../../../outside` is no package name; dropped by path alone.
        if (!isInside(dir, root, { self: false })) continue
        const manifest = path.join(root, 'package.json')
        if (!isInsideReal(siteRoot, manifest)) break
        // The real path, as `require.resolve` returns it.
        if (fs.existsSync(manifest)) {
            return path.dirname(fs.realpathSync(manifest))
        }
    }
    throw packageOutsideRootError(spec)
}

// The node_modules folders Node searches from `cwd` that lie inside `siteRoot`,
// nearest first; none when either folder does not exist.
function nodeModulesInside(cwd, siteRoot) {
    let realCwd
    let realRoot
    try {
        realCwd = fs.realpathSync(cwd)
        realRoot = fs.realpathSync(siteRoot)
    } catch {
        return []
    }
    // Any package name gives the same folders; the spec is not used, since a
    // builtin's name (`fs/promises`) gives none.
    return requireFromSite(realCwd)
        .resolve.paths('@nera-static/core')
        .filter((dir) => isInside(realRoot, dir))
}

// §5: compatibility declarations. A theme declares what it supports two ways,
// and a mismatch has two different severities:
//
//   generator (nera.generator range)  → FAIL the build (non-cosmetic)
//   plugins   (peerDependencies)      → WARN, keep rendering (cosmetic)
//
// The generator check FAILS because a theme built against a newer generator may
// use an app.* key, a Pug feature or a resolution behaviour the running one does
// not have — that breaks rendering, not just styling, and npm cannot catch it
// (the generator is git-cloned, not an npm package; §7). The plugin check only
// WARNS because the failure is cosmetic: the plugin still renders correct markup,
// the theme just lacks CSS for BEM class names a newer major introduced. npm
// already surfaces peer conflicts at install; the build-time check is a soft
// nudge, so it must never abort.
//
// Everything here is synchronous, and a theme that declares neither field (or a
// themeless site, which never calls this) is entirely unaffected.
export function checkThemeCompatibility(
    theme,
    { cwd = process.cwd(), generatorVersion = readGeneratorVersion() } = {},
) {
    if (!theme) return

    const themePkg = readThemePackageJson(theme.root)

    checkGeneratorCompatibility(theme, themePkg, generatorVersion)
    checkPluginCompatibility(theme, themePkg, cwd)
}

// The generator's OWN version, read from the generator's package.json — NOT the
// site's package.json `version`, which is a clone-flow artefact (mergePackageJson
// copies it in) and, after the generator becomes an npm package (§8), would be a
// different number than the generator's. Reading the generator's own manifest is
// the one source that stays correct across that change (the §5 "trap").
export function readGeneratorVersion() {
    // The nearest manifest with a version above src/theme.js: the generator's.
    return ownVersion(import.meta.url)
}

// Read a theme package's package.json off its root; tolerate absence/malformed
// content the warn-and-continue way, so a theme without a manifest (e.g. a bare
// local folder used in development) simply declares no compatibility and passes.
function readThemePackageJson(root) {
    if (!root) return {}
    const file = path.join(root, 'package.json')
    if (!fs.existsSync(file)) return {}
    try {
        return JSON.parse(fs.readFileSync(file, 'utf-8')) || {}
    } catch (err) {
        console.warn(`⚠️ Nera: failed to parse ${file}: ${err.message}`)
        return {}
    }
}

// nera.generator: a plain semver range, standard npm semantics — chosen so the
// day the generator becomes an npm package (§8) the value moves verbatim into
// peerDependencies and this check becomes redundant, not wrong (§5). A range
// that excludes the running generator throws, failing the build with a non-zero
// exit (the same fail-loudly path resolveTheme uses for a missing theme).
function checkGeneratorCompatibility(theme, themePkg, generatorVersion) {
    const range = themePkg?.nera?.generator
    if (!range) return // no declaration → nothing to enforce

    if (!validRange(range)) {
        // A malformed range is the theme author's bug, not the site's — warn
        // rather than fail so it cannot brick every site that installs the theme.
        console.warn(
            `⚠️ Nera: theme "${theme.name}" declares an invalid ` +
                `nera.generator range "${range}" — ignoring it.`,
        )
        return
    }

    // Can't read our own version (should not happen) → skip rather than
    // false-fail a build over a missing manifest.
    if (!generatorVersion) return

    if (!satisfies(generatorVersion, range)) {
        throw new Error(
            `theme "${theme.name}" requires Nera generator ${range}, but this ` +
                `generator is ${generatorVersion} — update the generator ` +
                '(`nera update`) or install a theme version compatible with ' +
                generatorVersion,
        )
    }
}

// peerDependencies: the plugins whose BEM class names the theme's CSS targets
// (§4 — a theme never ships views/vendor, so its entire plugin-facing surface is
// CSS against class names). A plugin installed at a version OUTSIDE the declared
// range warns: the plugin still renders correct markup, the theme just may lack
// CSS for it. A plugin the site does not install at all is silent — there is
// nothing to mis-style, and npm already flagged any genuine unmet peer at install.
function checkPluginCompatibility(theme, themePkg, cwd) {
    const peers = themePkg?.peerDependencies
    if (!peers) return

    for (const [name, range] of Object.entries(peers)) {
        const installed = installedVersion(name, cwd)
        if (!installed) continue // not used by this site → no styling to break
        if (validRange(range) && !satisfies(installed, range)) {
            console.warn(
                `⚠️ Nera: theme "${theme.name}" targets ${name}@"${range}" ` +
                    `for its styling, but ${name}@${installed} is installed — ` +
                    `some ${name} output may be unstyled. Check the theme's ` +
                    'changelog for a compatible version.',
            )
        }
    }
}

// The installed version of a dependency, resolved from the SITE (cwd) exactly
// like resolvePackageRoot — the plugins are the site's dependencies, not the
// generator's. Returns null when the package is not installed or unreadable.
//
// It walks the node_modules folders Node would search instead of resolving
// `<name>/package.json`: a package whose `exports` omits `./package.json` —
// every published plugin, whose `exports` lists only `.` — makes that resolve
// throw ERR_PACKAGE_PATH_NOT_EXPORTED, which silenced this check.
function installedVersion(name, cwd) {
    for (const dir of requireFromSite(cwd).resolve.paths(name) || []) {
        const pkgPath = path.join(dir, name, 'package.json')
        if (!fs.existsSync(pkgPath)) continue
        try {
            return JSON.parse(fs.readFileSync(pkgPath, 'utf-8')).version || null
        } catch {
            return null
        }
    }
    return null
}
