# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.24.2] - 2027-01-01

### Changed

-   README: the `overrides` example that silences the `glob` and `minimatch` advisories under `js-beautify` names `glob` `^15.0.14` (was `^14.0.2`), the version that fixes the newest ones, and says when a site needs it. No change to the code.

## [4.24.1] - 2026-12-27

### Fixed

-   A build no longer empties `public/` (`folders.dist`) before it writes it. The site is built in a temporary folder and `public/` is then brought in line with it file by file, so an existing page is never missing or half written, and a browser tab open during a build no longer gets stuck on a 404. A build that fails while rendering leaves the previous output as it was. A file whose content did not change is not written again and keeps its timestamp; files the build did not produce are still deleted. The rendered output is the same.
-   An asset that cannot be copied (an unreadable file, a full disk) fails the build with a message that names the file, and the previous output stays. Until now the error was only logged and the build went on without that asset and the ones after it. **A site whose build log shows `Copy failed:` now gets a failed build** until the file is readable. A missing assets folder and a dangling link are still no error.
-   A plugin or site asset replaces a read-only file of the same path that the theme or a plugin brought, instead of failing to copy.
-   A file in `public/` that another program holds open for a moment (a virus scanner or an editor on Windows) no longer fails the build at once: renaming and deleting it is tried again for about a second.

### Deprecated

-   `deleteFolder` from `./render`, which the build no longer uses; it is removed in 5.0. Use `fs.rm(folder, { recursive: true, force: true })`.

## [4.24.0] - 2026-12-25

### Added

-   `resolveSiteModel` and `resolveTheme` take `trustPackageTheme` (default `true`). With `root` and `trustPackageTheme: false`, a theme installed as a package must lie inside `root` too, its `views/` included: it is looked up only in the `node_modules` folders inside `root`, never with `require.resolve`, and a theme that is not found there (installed above `root`, linked out of it, not installed, or a spec such as `@acme/../../../outside` or an absolute path) gives `code: 'ERR_NERA_OUTSIDE_ROOT'`. Nothing outside is searched or opened; a link inside `root` is only followed to see where it points. For a validator on a server, where a `node_modules` above the checkout is not the site's. Without the option, or without `root`, nothing changes.

## [4.23.0] - 2026-12-20

### Added

-   `folderErrors(appConfig, { configFolder })` (from `.` and `./core`) lists each `folders.<key>` of core's own (`assets`, `pages`, `dist`, `views`, `plugins`) in `config/app.yaml` whose value is no string, as `[{ key, message }]`, with a message that names the key, says what the value is and suggests a path.
-   `resolveSiteModel` returns that list as `folderErrors` (always an array), so a validator can report it.

### Fixed

-   A `folders.<key>` that is no string (`views:` left empty, a number, a list) no longer makes `resolveSiteModel` throw Node's raw `TypeError`: `computeFolders` treats such a value as absent, so the default applies. The build fails on it with `folderErrors`' message and `code: 'ERR_NERA_FOLDER_INVALID'` before any page is read, instead of crashing in a path function.

## [4.22.0] - 2026-12-10

### Added

-   `resolveSiteModel({ root })` and `resolveTheme({ root })` take an optional `root`, the folder nothing may be read or probed outside of (for a validator on an untrusted checkout). With it, an `app.yaml` whose real path leaves `root` is not read (`appConfigOutsideRoot: true`, empty config), and a local `theme:` or `NERA_THEME` outside it, or one whose `views/` links outside, throws `code: 'ERR_NERA_OUTSIDE_ROOT'` before anything there is probed; `resolveSiteModel` returns that as `themeError` plus the new `themeErrorCode`. The site's `config/theme.yaml` is read only inside `root`. A theme installed as a package stays allowed wherever it lives. Without `root` nothing changes, and the build never passes it.

### Changed

-   `@nera-static/plugin-utils` range raised to `^1.13.0` for `isInsideReal`.

## [4.21.0] - 2026-12-05

### Added

-   `computeFolders(appConfig, { exists })` takes an optional `exists(name)` predicate for the `theme` and `views` probes, called with the folder name relative to `cwd`. It defaults to the disk check under `cwd`, so existing callers are unchanged; a caller without a checkout (the hosted `@nera-static/mcp`) answers from a repository tree instead.

## [4.20.0] - 2026-11-28

### Added

-   `@nera-static/plugin-utils` (^1.9.0) is a dependency: core reads `base_path`, frontmatter, `.neraignore`, package names, the page language, plain-object checks and file listings through its shared helpers instead of local copies, so core, validate, the CLI and the plugins agree on each rule.

### Changed

-   Frontmatter is split with plugin-utils' `splitFrontmatter` and parsed with its `FRONTMATTER_OPTIONS`; only the body is rendered as Markdown. The output of every page is unchanged.
-   A plugin hook result is accepted as `app` only when it is a plain object: a class instance or `Map` returned from `getAppData` is now dropped with the existing warning (it never worked as `app`).
-   A blank `theme:` spec (`theme: "  "`) now fails with its own message, naming `config/app.yaml`, instead of a generic package-not-found error.
-   Plugins not listed in `config/plugin-order.yaml` are sorted by code unit (plugin-utils' `byString`) instead of `localeCompare`, so the order no longer depends on the machine's locale.
-   The exported `deepMerge` treats non-plain objects (class instances, `Map`, `Date`) as leaves and replaces them whole instead of merging their keys.
-   `normalizeBasePath` stays exported from `@nera-static/core` and `@nera-static/core/core`, now as a re-export of plugin-utils.
-   The deprecation warning for the legacy root `views/`/`assets/` no longer points to a local-only spec file.
-   The pages folder and the asset folders are listed with plugin-utils' `walkFiles`. Pages keep their order (depth first, each folder's entries in byte order, dotfiles skipped), so plugins see `pagesData` as before.

### Deprecated

-   `ignoreFiles` (`@nera-static/core/render`): use `isIgnoredAsset` from `@nera-static/plugin-utils/glob`. It stays as a thin wrapper and is removed in 5.0.0.

### Removed

-   The `fs-readdir-recursive` dependency: the page list comes from plugin-utils' `walkFiles`.

### Fixed

-   An asset folder reachable under two names (the folder itself and a symlink to it) is copied under both names; before, only the first one reached `public/`. A link back up the tree is still not walked again.
-   `t()` reads the page language through plugin-utils' `pageLang`: `lang: 'de '` (with a trailing space) now finds the `de` translations, and a site with neither `meta.lang` nor `app.lang` reads `translations.en` instead of returning every key untranslated.
-   `base_path` and `asset_hashing` split a `srcset` by the HTML standard's candidate rule (plugin-utils' `mapSrcset`): a comma inside a URL (`/a.jpg?w=1,2 1x`, a `data:` URI) no longer cuts the URL in two, and the list's own commas and spacing are kept as written instead of being rewritten to `, `. A `srcset` written as `url descriptor, url descriptor` builds byte-identically.

## [4.19.1] - 2026-11-26

### Fixed

-   `asset_hashing` and `base_path` rewrite URLs only inside an element's start tag. Before, they also changed text that quotes an attribute, so a code sample such as `<code>script(src="/js/search.js")</code>` came out as `src="/js/search.js?v=<hash>"` or with the base path prepended. Real attributes, including those on elements inside `<pre>`, are rewritten exactly as before; a site whose text quotes no attributes builds byte-identically.

## [4.19.0] - 2026-11-22

### Added

-   The template-engine seam `src/engine.js`, exported from the barrel and as `@nera-static/core/engine`: `compileLayout(entry, { roots })` compiles a layout against the view-root chain (site first, theme second) into `fn(data) → html`, and `templateExtension` names the templates' file extension (`'.pug'`). It is now the only module in core that calls Pug; the render loop compiles every layout through it. Additive: the rendered output is byte-identical to 4.18.3, and no existing export, option or behaviour changes.

## [4.18.3] - 2026-11-17

### Fixed

-   README: explain the `glob` (GHSA-3g3m-2fjr-6pw4) and `minimatch` (GHSA-g3hv-75wg-m249) findings `npm audit` reports through `js-beautify` 2.0.3: only its command-line tool loads them, never core, so no build is affected. A scoped `overrides` block for a site's `package.json` silences them until core requires a `js-beautify` release on a fixed `glob`.

## [4.18.2] - 2026-10-25

### Fixed

-   README: drop the links to the design notes, which are no longer part of the repository.

## [4.18.1] - 2026-10-23

### Changed

-   The three theme errors read `<what> — <what to do>`, like every `@nera-static/validate` message: lower-case start, no trailing period, paths relative to the site. Only their text changes; the build still fails with the same exit code, and the API is unchanged.
    -   A theme root without `views/` names the root site-relative (`.` for the site itself) instead of two absolute paths, and now carries a fix: `theme: "<spec>" resolved to <path>, but it has no views/ folder — point \`theme:\` in config/app.yaml (or NERA_THEME) at a theme folder with views/, or remove it to build without a theme`.
    -   A theme package that is not installed: `theme: "<spec>" — package <pkg> is not installed; run \`npm install <pkg>\`` (was `… is not installed. Run: npm install <pkg>`).
    -   A theme whose `nera.generator` range excludes the running core: `theme "<name>" requires Nera generator <range>, but this generator is <version> — update the generator (\`nera update\`) or install a theme version compatible with <version>` (was two sentences ending in a period).
-   `@nera-static/validate` 1.6.1 and earlier append their own fix to the old `… does not exist` text of the first error. The new text no longer ends that way, so validate passes it through unchanged and the fix is never doubled.

## [4.18.0] - 2026-10-18

### Added

-   `resolveSiteModel` returns `appConfigErrorLine`: the 1-based line the YAML parser reports for a malformed `config/app.yaml`, or `null` when the file parses (or is missing) or the parser gives no position. `appConfigError` keeps its message. `@nera-static/validate` can now point its `yaml-parse` finding for `config/app.yaml` at that line instead of `line: null`. The build is unchanged.

## [4.17.0] - 2026-10-16

### Changed

-   `engines.node` is now `>=22.12.0` (was `^20.19.0 || >=22.0.0`), documenting the real floor. A site installs core next to `@nera-static/nera`, which brings vite 8, and the npm 10.8.2 bundled with Node 20 crashes in arborist (`Cannot read properties of null (reading 'edgesOut')`) on the optional peer dependencies of current vite 8 releases, so a fresh site cannot be installed there. Node 22.12 bundles npm 10.9, which installs it, and Node 20 is past its end of life. Core renders the same as before.
-   The `npm warn EBADENGINE` for `nopt` and `abbrev` on Node 22 before 22.22.2 (see 4.16.2) stays an accepted warning: only `js-beautify`'s command-line tool uses them, never core.
-   The build log names where copied assets come from: "Theme assets copied", `Plugin "<name>" assets copied` and "Site assets copied" (likewise "No site assets found") instead of up to three bare "Assets copied" lines. `copyFolder` takes the label as an optional fourth argument; without it the log keeps the old text.

## [4.16.4] - 2026-10-15

### Fixed

-   `.gitkeep` and `.keep` files are no longer copied into `public/`. They only keep an empty folder in git, and every site scaffolded by `nera new` has one in `theme/assets/`, so every build shipped `public/.gitkeep`.

## [4.16.3] - 2026-10-15

### Fixed

-   A theme's plugin check (`peerDependencies`, ROADMAP-themes §5) now warns when an installed plugin is outside the theme's range. It looked the plugin up as `<plugin>/package.json`, which every published plugin's `exports` (only `.`) refuses, so the lookup failed, the plugin counted as not installed and the warning never fired. Core now reads the plugin's `package.json` from the `node_modules` folders Node would search.

## [4.16.2] - 2026-10-14

### Fixed

-   The README and the 4.16.1 entry no longer claim that installs are free of warnings on every Node version. `js-beautify` 2 brings `nopt` 10, which declares Node `^22.22.2 || ^24.15.0 || >=26`, so on Node 20 and on Node 22 before 22.22.2 `npm install` prints `npm warn EBADENGINE` for `nopt` and `abbrev`. Only js-beautify's command-line tool uses them, so core renders the same on every supported Node; the README says so under the Node requirement.

## [4.16.1] - 2026-10-14

### Changed

-   HTML output is formatted with `js-beautify` 2 directly instead of through `pretty`, with the same options, so every page comes out byte for byte as before. `pretty` pinned `js-beautify` 1, whose `glob@10` printed `npm warn deprecated glob@10.5.0` on every install of `@nera-static/core` and of every site. (Node 20 and Node 22 before 22.22.2 get an `EBADENGINE` warning instead, see 4.16.2.)

## [4.16.0] - 2026-10-13

### Added

-   **A themed site no longer needs a views folder of its own.** With `theme:`
    set in `config/app.yaml` and no `theme/views/` in the site, the build
    renders every page from the theme's views instead of stopping with
    `Views folder not found`. A site that names a theme and has neither
    `theme/` nor a legacy root `views/` now uses the `theme/` layout, without
    the legacy-root deprecation warning, so a later per-file override goes in
    `theme/views/`. Sites with their own views render exactly as before.

## [4.15.2] - 2026-10-11

### Changed

-   README shows the Test workflow and npm version badges under the title, like every other Nera package.

## [4.15.1] - 2026-10-10

### Fixed

-   **The build log names each page.** `HTML created:` printed the page's
    directory (`meta.dirname`), so every page in the root logged the same
    `HTML created: /`. It now prints the file actually written, as its path
    under `public/`: `HTML created: /about.html`, `/de/index.html`. The path
    is never prefixed with `base_path`.
-   **No more `◇ injected env (0) from .env` banner on every build.** dotenv
    now runs with `quiet: true`; a site's `.env` is still loaded into
    `process.env` exactly as before.

## [4.15.0] - 2026-10-10

### Fixed

-   **A page without frontmatter no longer inherits the previous page's.**
    The frontmatter parser (markdown-it-meta) stored its result on the one
    shared Markdown parser and never reset it, so a page without a `---`
    block got the `meta` of whichever page was read before it, `layout`
    included. Such a page was then rendered with someone else's layout and
    title instead of being skipped, depending on read order. Frontmatter is
    now parsed per page.

### Changed

-   **Frontmatter is parsed with `yaml`**, the parser Nera already uses for
    `app.yaml`, plugin config and `nera validate`, instead of
    markdown-it-meta's js-yaml 3. It is set up to match what pages relied
    on: unquoted dates are still `Date` objects, `<<` merge keys work, and a
    repeated key still takes the last value. Compared on 229 real pages
    (the plugin fleet, nera.js.org and a production site) the result is
    identical, and both sites build byte for byte the same.
    YAML 1.1 leftovers js-yaml 3 still accepted now follow YAML 1.2, exactly
    as `nera validate` already does: `10:30` is the string `"10:30"` (was
    the number 630), `0755`, `1_000` and `0b101` are no longer converted,
    and a tab-indented block is an error, which skips that page like any
    other invalid frontmatter. Run `nera validate`: a site it accepts is
    unaffected.
-   Assets are copied by core itself instead of `cpy`, with the same
    behaviour: files only (no empty directories), dotfiles included, the
    same OS/editor junk skipped (`.DS_Store`, `Thumbs.db`, `*~`, …),
    symlinks followed, mode and timestamps kept, `.neraignore` applied.

### Removed

-   The dependencies `markdown-it-meta`, `cpy` and the unused `gray-matter`.
    This takes js-yaml 3 and micromatch out of every site's dependency tree,
    and with them the open advisories for `sprintf-js` and `braces`, for
    which no fixed release exists.

## [4.14.0] - 2026-10-09

### Changed

-   **`engines.node` corrected from `>=20.0.0` to `^20.19.0 || >=22.0.0`.**
    Since 4.10.0 (markdown-it 15) the engine pulls in `entities@8`, which
    declares `>=20.19.0`, and `rimraf`/`glob` already excluded Node 21; the
    old range claimed support the dependency tree does not. Installing on an
    older Node 20 printed `EBADENGINE` warnings, and failed outright with
    `engine-strict`. Builds on Node 20.0 still work today, so this documents
    the real floor rather than removing working support; Node 20 itself
    reached end of life on 2026-04-30. If you are below 20.19, upgrade Node
    (22 LTS recommended).
-   README states the new floor; the lockfile's stale pre-rename package
    name (`nera`) is now `@nera-static/core`.

## [4.13.0] - 2026-10-09

### Added

-   A third optional plugin hook, `getAssets({ app, pagesData })`, for
    plugins that produce files. It runs after every plugin's `getAppData` and
    `getMetaData`, in plugin order, and returns `[{ from, to }]`: `from` an
    absolute file or directory, `to` a path relative to `public/`. Core copies
    the entries after the theme's assets and before the site's (theme →
    plugins → site, so the site still wins a collision), without
    `.neraignore` filtering, and before `base_path` rewriting and asset
    hashing, so both cover plugin files. Plugins could not do this
    themselves: they run before `public/` is deleted. A non-array result, or
    an entry with a missing or relative `from` or an absolute or escaping
    `to`, is skipped with a warning and the build continues.
    `getPluginsData` returns the validated entries as `assets`. Sites and
    plugins that do not use the hook build byte-identically.

## [4.12.0] - 2026-10-08

### Added

-   The `NERA_THEME` environment variable overrides `theme:` in
    `config/app.yaml` for one run (`NERA_THEME=./themes/classic nera build`),
    in any of its three forms, so a site can build or preview another design
    without editing the config. It is read in `resolveTheme`, so the build and
    `resolveSiteModel` (and with it `nera validate`) agree on it. An empty
    value falls back to `app.yaml`. `themeSpec(app, env)` is exported from
    `./theme` for tooling that needs the spec in effect.

## [4.11.3] - 2026-10-08

### Fixed

-   `README.md` sent site builders to the CLI README for "the full site
    workflow (content, translations, deployment)", which that README does not
    cover. It now points at the docs on nera.js.org for the workflow and keeps
    the CLI README link for the commands. Documentation only.

## [4.11.2] - 2026-10-08

### Fixed

-   Dotfiles and dot-directories in a site's or theme's assets (`.htaccess`,
    `.well-known/`, …) are copied to `public/` again. The asset glob skipped
    them, so they silently went missing from the build. To keep one out of
    `public/` (e.g. `.DS_Store`), list it in `.neraignore`.

## [4.11.1] - 2026-10-08

### Changed

-   Bumped the `dotenv` runtime dependency from `^17.2.0` to `^18.0.4`. The
    engine only calls `dotenv.config()`, whose API is unchanged; the visible
    difference is that dotenv's "injected env" log line now goes to stderr
    instead of stdout, without the rotating tips.

## [4.11.0] - 2026-09-28

### Added

-   Opt-in cache busting via `asset_hashing: true` in `config/app.yaml`. A new
    last build pass (`hashAssetUrls` in `render.js`, after `rewriteAssetUrls`)
    appends `?v=<content hash>` to every local asset URL in the output — HTML
    `href`/`src`/`srcset`/`poster`/`data-search-index` and CSS `url(…)`,
    root-absolute or relative. Each file is hashed from its final content in
    `public/` (stylesheets after their own `url()` rewrite), so site, theme and
    plugin assets are covered without template changes and a URL changes
    exactly when its file does. Page links, external/scheme URLs, fragment-only
    refs, URLs with an existing query and unresolvable refs are left alone;
    composes with `base_path`. Without the key the build is byte-identical.

## [4.10.0] - 2026-08-04

### Changed

-   Upgraded `markdown-it` from `^14.1.0` to `^15.0.0`, the Markdown renderer
    behind stage 2 of the build pipeline. The engine uses only markdown-it's
    public API (`new MarkdownIt({ html: true }).use(meta)`) — it enables no
    linkify and imports no internal subpaths — so 15.0's breaking changes
    (linkify-it v6 fuzzy-link defaults, removed `markdown-it/lib/*` exports,
    dropped `StateBlock#ddIndent`) do not reach it. Rendered output is
    unchanged except for markdown-it 15's CommonMark edge-case fixes (named
    entities now require a trailing semicolon; lowercase HTML declarations are
    recognised as blocks). All 96 tests pass and the bundled demo site renders
    identically. Minor, not major: no core API, config key, or intended output
    changes for consumers.

## [4.9.3] - 2026-07-26

### Changed

-   README rewritten for the package's post-consolidation identity as
    `@nera-static/core`, the importable engine. It previously described the
    pre-consolidation world — `npm install -g @nera-static/installer` (now
    deprecated), the removed git-clone workflow, and a site with a vendored
    engine `src/`. It now leads with a pointer to `@nera-static/nera` for
    building a site, documents the public API barrel and subpath exports, and
    scopes the `render`/`dev`/`serve` scripts to developing this engine's demo
    site. Docs only — no code change. (Published so npm renders the current
    README; the 4.9.2 tarball still shows the old one.)

## [4.9.2] - 2026-07-25

### Fixed

-   `dotenv` moved from devDependencies to **dependencies**. `render.js` imports
    it (and is always loaded via the package entry), so a consumer installing
    `@nera-static/core` from npm without it crashed on import with
    `ERR_MODULE_NOT_FOUND: dotenv`. This broke the 4.9.1 tarball for every
    installed consumer; 4.9.1 should not be used.

### Changed

-   `files` is now an explicit list of the seven engine modules + `index.js`,
    excluding `src/watch-assets.js` — dev-only tooling (used by the engine's own
    `dev` script) that imports the `chokidar`/`dotenv` devDeps and is never loaded
    by a consumer. Keeps the published package free of modules with unmet imports.

## [4.9.1] - 2026-07-24

### Fixed

-   Plugin discovery now matches only `@nera-static/plugin-*` packages (excluding
    the `@nera-static/plugin-utils` library), instead of the whole `@nera-static/`
    scope. A thin site (core consolidation, `ROADMAP-core.md`) depends on
    `@nera-static/nera` directly; the old broad match tried to `import()` the CLI
    as a plugin and logged `❌ Failed to load npm plugin nera` on every build.
    Existing sites are unaffected — their direct `@nera-static/*` dependencies
    were already only plugins (theme packages were, and still are, skipped).

## [4.9.0] - 2026-07-24

First step of the **core consolidation** (`ROADMAP-core.md`): the generator gains
a **publishable engine identity** as `@nera-static/core`, so its build pipeline
and — crucially — its layered theme/view resolver can be imported by the coming
`nera` CLI, by `@nera-static/validate`, and by tooling, instead of being vendored
by clone. Fully additive: the render pipeline is byte-identical to 4.8.0, and a
site cloned as before still builds unchanged.

### Added

-   `src/resolve.js` — the layered view resolver (`makeLayeredResolver`,
    `resolveEntry`, `defaultResolvePath`) extracted verbatim from `render.js` and
    now exported, so `@nera-static/validate` decides "does this include resolve?"
    with the exact logic the build uses (no forked copy to drift).
-   `computeFolders(appConfig, { settings, cwd, warn })` in `core.js` — the
    `folders` merge and `theme/` probe, now cwd-aware and side-effect-free, so a
    read-only caller outside the site directory gets the same folders the build
    does. `loadAppData` delegates to it (behaviour unchanged; still warns once on
    the legacy root layout).
-   `src/site-model.js` — `resolveSiteModel({ cwd })`, which returns a site's
    folders, theme, and the ordered `roots` chain **without building**, capturing
    a broken `app.yaml` or unresolvable theme as `appConfigError`/`themeError`
    rather than throwing. The bridge the validator and platform resolve against.
-   Package identity for npm publishing: scoped name `@nera-static/core`,
    `exports` map (`.`, `./resolve`, `./core`, `./render`, `./theme`,
    `./site-model`), `files` scoped to `src/*.js` + `index.js` (tests excluded),
    `publishConfig.access`, and a trusted-publishing `publish.yml`. The bare
    `nera` name is taken on npm; the scoped name is ours (the *command* stays
    `nera`, provided by the CLI package).

### Changed

-   `render.js` imports `makeLayeredResolver`/`resolveEntry` from `./resolve.js`
    instead of defining them inline — pure refactor, identical output.

## [4.8.0] - 2026-07-24

Subdirectory deploys via a new `base_path` config key. A site served from a
subdirectory — most commonly a GitHub *project* Pages site at
`https://<user>.github.io/<repo>/` — previously broke, because Nera emits
root-absolute URLs (`/css/main.css`) that resolve against the domain root and
404. Setting `base_path` prefixes them at build time. Fully additive: with no
`base_path`, the build is byte-identical to before.

### Added

-   `base_path` in `config/app.yaml` → `app.basePath` (normalised: leading slash,
    no trailing slash; blank/`/` → '' → no-op). On build, every root-absolute URL
    in the output is prefixed with it: HTML `href`/`src`/`poster`/`srcset` and
    `data-search-index`, CSS `url(…)`, the `.webmanifest` (`start_url`/`scope`/
    `id`/icons/screenshots/shortcuts), and `href`/`url` values in `.json` assets
    (e.g. the search index). Prefixing is idempotent, so it never double-applies.
-   a `url(path)` template helper that prefixes a root-absolute path with
    `base_path` (a no-op when unset) — for absolute paths built in inline scripts
    or attributes the automatic rewrite can't reach.

### Changed

-   `meta.href` deliberately stays in the site's logical (un-prefixed) namespace;
    `base_path` is applied uniformly in the render/asset rewrite, not baked into
    `meta.href`, so template URL logic (a language switcher stripping `/de`, an
    `link.href === meta.href` active check) keeps working and never
    double-prefixes.

## [4.7.0] - 2026-07-24

`meta.createdAt` can now come from frontmatter, making date ordering survive CI
builds. The filesystem `birthtime` it derived from is unreliable there: a fresh
clone/checkout stamps every file with the same date, silently breaking anything
that orders or displays by date (pagination, tag overviews, page lists, printed
tutorial dates). Additive and backward compatible — a page with no date keys in
frontmatter still uses `birthtime`, so a purely-local build is unchanged.

### Changed

-   `getPagesData` now resolves `meta.createdAt` as
    `frontmatter.createdAt || frontmatter.date || fs.statSync().birthtime`
    (`src/core.js`). Authors deploying via CI get a stable date by adding
    `createdAt:` (or `date:`) to a page's frontmatter; local builds without
    either key behave exactly as before. See nera-platform R1 (`plans/01`).

## [4.6.0] - 2026-07-24

The installable, updatable theme system (`ROADMAP-themes.md`). A theme is an npm
package (`@nera-static/theme-<name>`) that provides base `views/` and `assets/`;
the site overrides them per file, WordPress child-theme style, and everything it
has not overridden keeps updating via `npm update`. All additive — a site with no
`theme:` key and no `theme/` folder renders byte-identically to 4.5.0.

### Added

-   layered view resolution: a `theme:` key in `config/app.yaml` (`docs` →
    `@nera-static/theme-docs`, a verbatim `@scope/name`, or a local `./path`)
    layers the resolved theme under the site's own presentation. Layouts and
    partials resolve through `[<site>/theme-or-root, <theme pkg>]`, first match
    wins per file, via Pug's `resolve` hook — so a site file overrides only that
    file. A `theme:` that cannot be resolved fails the build with an actionable
    message and a non-zero exit rather than rendering an unstyled site
-   the `theme/` folder layout: a site groups its own presentation under
    `<site>/theme/{views,assets}`; a theme package puts its payload at its own
    root. `core.js` probes for `<site>/theme/` and, when absent, falls back to the
    legacy root `views/`/`assets/` with a one-time deprecation warning — so every
    existing site keeps rendering unchanged
-   `config/theme.yaml` merge: the theme's `config/theme.yaml` defaults
    deep-merge with the site's optional `config/theme.yaml` (objects per key,
    arrays replaced, site wins at the leaf), exposed to templates as
    `app.theme = { name, package, config }`
-   two-pass asset copy (theme first, site second, site wins on collision); the
    site's `.neraignore` filters only the site pass, the theme pass is unfiltered
-   **compatibility declarations** (§5). A theme declares what it supports, and a
    mismatch is surfaced at build time rather than rendering subtly-broken output:
    -   `nera.generator` — a plain semver range in the theme package's
        `package.json`, checked against the version the generator reports about
        **itself** (`readGeneratorVersion`, from the generator's own manifest — not
        the site's `version`, a clone-flow artefact). A range that excludes the
        running generator **fails the build** with a clear message and a non-zero
        exit, because a theme built against a newer generator may use an `app.*`
        key or resolution behaviour that does not exist here
    -   `peerDependencies` — the plugins whose BEM class names the theme's CSS
        targets. A plugin installed at a version outside the declared range only
        **warns** (the plugin still renders correct markup; the theme just may lack
        CSS for it), and a plugin the site does not install is silent
-   `semver` is now a runtime dependency, used only for the compatibility checks

### Changed

-   the generator's own scaffold moved its presentation from root `views/`/
    `assets/` to `theme/views/`/`theme/assets/`, so `nera new` produces
    `theme/`-shaped sites that are not born deprecated
-   `createHtmlFiles` now compiles each distinct layout once per build and reuses
    the compiled template across every page that uses it, instead of re-running
    `pug.compileFile` per page. Sites share a handful of layouts, so this is a
    large win (~72× on 69 pages, ~500× on 500 in profiling) and takes a 69-page
    render from ~225 ms to ~22 ms. Output is byte-identical; the cache is a plain
    `Map` scoped to each build, with no process-global state

## [4.5.0] - 2026-07-22

### Fixed

-   a `folders` block in `config/app.yaml` now actually takes effect. It was
    merged into the app data, so every plugin read the configured value, but
    the render pipeline kept using the built-in defaults — `run()` destructured
    `settings.folders`, and `index.js` calls `run()` with no argument. Setting
    `folders.assets: ./static` therefore had `@nera-static/plugin-search` write
    its index to `static/`, while the render logged `No Assets found` and
    copied nothing into `public/`: the built site 404'd on an index that
    existed on disk. Any plugin writing into the assets folder had the same
    split
-   a `folders` block naming only some keys no longer blanks the rest. The
    merge replaced the whole object, so `folders: { assets: ./static }` left
    `dist`, `views` and `pages` undefined for anything reading `app.folders`.
    Keys are now merged individually over the defaults
-   `folders.pages` is honoured when the page list is built, not just when it
    is read back

### Changed

-   folders are resolved once, in `loadAppData`, and every later stage reads
    the result from `data.app.folders`. `folders.config` remains the one key
    that can only come from the caller — app.yaml is found through it

### Added

-   tests covering per-key merging, the configured pages folder, and that
    app.yaml cannot redirect the config folder it was itself read from


## [4.4.1] - 2026-07-21

### Fixed

-   installed `@nera-static/*` plugins are now discovered from the project
    being built (`process.cwd()`) rather than from a path resolved relative
    to `src/setup-plugins.js`. Every other lookup in the pipeline is already
    cwd-relative — `config/plugin-order.yaml`, and core's `./config`,
    `./pages`, `./views` — so plugin discovery was the one place that ignored
    the working directory. Rendering a site is unaffected, since `npm run
    render` runs from the project root and both paths resolve to the same
    directory; what it fixes is any tooling that points cwd at another
    project, which previously kept loading the wrong dependency list

### Added

-   a regression test covering the above. This repo declares no
    `@nera-static` dependencies of its own, so the defect was invisible to
    the suite until a fixture project declared one


## [4.4.0] - 2026-07-21

### Changed

-   minimum supported Node raised from 18 to 20; Node 18 reached
    end-of-life on 2025-04-30 and the dev toolchain (vitest 4, vite 8,
    eslint 10) requires Node 20+
-   CI matrix now tests Node 20 and 22 (dropped 18)


## [4.3.0] - 2026-07-19

### Fixed

-   plugin hooks are now awaited, so an async `getAppData` no longer
    replaces the entire app config with a Promise
-   pug templates now compile with `basedir` set, so absolute
    `include /vendor/...` paths work as documented by plugins
-   `meta.fullPath` and `meta.href` are derived consistently, so pages
    whose path contains `.md` mid-string no longer render to a location
    their links do not point at
-   path separators are normalised, fixing URLs on Windows


## [4.2.2] - 2025-08-02

### Changed
  - move test folder into src



## [4.2.1] - 2025-07-25

### Changed

-   `loadAppData()` now loads `appConfig.folders` into the app data


## [4.2.0] - 2025-07-23

### Added

-   Plugin execution order control via `config/plugin-order.yaml`
-   Support for `start` and `end` plugin groups with flexible ordering logic
-   Alphabetical fallback sorting for unspecified plugins

### Changed

-   Internal plugin orchestration updated to allow manual ordering
-   `setup-plugins.js` fully rewritten for clarity and flexibility
-   Improved test coverage for plugin ordering edge cases
-   Updated test suite to isolate and verify execution sequences


## [4.1.0] - 2025-07-19

### Added

-   Enhanced error handling in `core.js` with detailed logging and graceful failure recovery
-   Performance optimizations for plugin loading with parallel execution
-   Comprehensive logging system with emoji indicators for better developer experience
-   File existence checks before processing to prevent unnecessary errors
-   Plugin loading performance monitoring with timing information
-   Improved test coverage for error scenarios

### Changed

-   Plugin loading now executes in parallel instead of sequentially for better performance
-   `getPagesData()` now skips corrupted files instead of including them with empty content
-   `loadAppData()` provides better fallback handling for missing configuration files
-   Plugin data merging now uses full object replacement for consistency with meta data handling
-   Added comprehensive test coverage for new error handling scenarios
-   Improved test isolation and safety measures
-   Enhanced plugin architecture consistency across all plugins

### Fixed

-   `link-attributes` plugin now correctly uses `getMetaData` instead of `getAppData`
-   `popular-content` plugin now returns complete app data object instead of partial data
-   File stat errors no longer crash the build process
-   Missing directories are handled gracefully without terminating the build


## [4.0.1] - 2025-07-19

### Fixed

-   HTML page is only created if layout property exists in frontmatter

### Security

-   Updated outdated and deprecated packages
-   Replaced deprecated dependencies with modern alternatives

### Changed

-   Migrated from deprecated ESLint configuration to flat config
-   Updated build tools and development dependencies


## [4.0.0] - 2025-07-15

### Changed

-   **BREAKING**: Major dependency updates with potential breaking changes
-   **BREAKING**: Updated minimum Node.js version requirements

### Added

-   Modern ESLint flat configuration
-   Updated Vite build system
-   Improved development tooling

### Security

-   Fixed multiple security vulnerabilities
-   Updated all dependencies to latest secure versions


## [3.2.0] - 2021-10-29

### Security

-   Updated packages and fixed vulnerabilities
-   Resolved multiple npm audit issues


## [3.0.0] - 2021-01-25

### Added

-   **Translation Support**: Multi-language site capabilities
-   **Canonical Links Plugin**: SEO improvements with canonical URL support
-   Plugin documentation and guides

### Changed

-   Enhanced configuration system for internationalization
-   Updated layout templates for translation support


## [2.0.0] - 2019-11-15

### Added

-   Modular plugin system (`setup-plugins.js`)
-   Functional core components (`core.js`, `render.js`)
-   Improved separation of concerns

### Changed

-   **BREAKING**: **Complete Refactor**: Moved to functional programming paradigm
-   **BREAKING**: Restructured core architecture
-   Plugin API redesigned for better extensibility
-   Core functionality split into focused modules


Versions before 2.0.0 (2019 and earlier) predate this changelog. They brought basic static site generation, Markdown to HTML conversion, Pug template support, the plugin system foundation, main navigation and sub-navigation, asset copying and management, and basic SEO features (meta descriptions, keywords).

[4.2.1]: https://github.com/seebaermichi/nera/compare/v4.2.0...v4.2.1
