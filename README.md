# @nera-static/core – the Nera engine

[![Test](https://github.com/seebaermichi/nera/actions/workflows/test.yml/badge.svg)](https://github.com/seebaermichi/nera/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/@nera-static/core)](https://www.npmjs.com/package/@nera-static/core)

**`@nera-static/core`** is the engine behind [Nera](https://github.com/seebaermichi/nera-cli): the four-stage build pipeline that turns Markdown + [Pug](https://pugjs.org/) into static HTML, plus the layered theme/view resolver. It is an **importable library**, consumed by the [`@nera-static/nera`](https://www.npmjs.com/package/@nera-static/nera) CLI, by [`@nera-static/validate`](https://www.npmjs.com/package/@nera-static/validate), and by other tooling.

📖 **Documentation:** [nera.js.org](https://nera.js.org)

> ⚠️ This project is under active development. Breaking changes may occur.

---

## 👉 Building a website? You probably don't want this package

If you want to **create and build a site**, install the CLI, not the engine — it brings `@nera-static/core` and `@nera-static/validate` transitively:

```bash
npm install -g @nera-static/nera

nera new my-nera-site
cd my-nera-site
nera dev            # build + live-reload dev server
nera build          # render pages/ → public/
```

A site is a **thin project** — a `package.json` whose only Nera dependency is `@nera-static/nera`, plus `config/`, `pages/`, and a `theme/`. It is not a clone of this repo. See the [Nera docs](https://nera.js.org/docs/) for the full site workflow (content, translations, deployment) and the [CLI README](https://github.com/seebaermichi/nera-cli) for its commands.

Install `@nera-static/core` directly only if you are **embedding the engine** — a custom build script, a hosted platform, or your own tooling:

```bash
npm install @nera-static/core
```

---

## 🧱 What the engine does

`run()` executes a fixed **four-stage pipeline** against the current working directory:

1. **`loadAppData`** — parse `config/app.yaml` into `app`; resolve the presentation folders (and the `theme/` probe) and list `pages/` recursively.
2. **`getPagesData`** — render each Markdown file with markdown-it, extract frontmatter, and derive `meta.href`/`dirname`/`filename`/`createdAt`. Returns `[{ content, meta }]`.
3. **`getPluginsData`** — load and apply plugins (see the plugin contract below), threading their `app`/`pagesData` results.
4. **render** — in a temporary folder, write the HTML files (layering theme views under the site's), copy assets (theme first, site second), rewrite root-absolute URLs for `base_path` deploys, and (opt-in) version asset URLs with content hashes for cache busting. Then bring `public/` in line with the result, file by file: no page is missing while a build runs, an unchanged file is not written again, and a build that fails while rendering leaves `public/` as it was.

Two things that are easy to miss:

- A page is only rendered if its frontmatter defines `layout`. Pages without it are silently skipped.
- Every build deletes whatever it did not produce from `public/`, so nothing may be authored there by hand.

---

## 📦 Public API

The package is ESM (`"type": "module"`), requires **Node 22.12 or later**, and exposes a barrel at the root plus per-module subpath exports.

On Node 22 before 22.22.2, `npm install` prints `npm warn EBADENGINE` for `nopt` and `abbrev`. They come with `js-beautify` 2, which formats the HTML, and only its command-line tool uses them, never core, so the warning is harmless and every page renders the same.

`npm audit` reports [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) (`glob`) and [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) (`minimatch`) through `js-beautify` 2.0.3, and `npm audit fix` cannot resolve them. `js-beautify` 2.1.0 accepts a fixed `glob` (15.0.14 or later), but it requires Node 22.22.2, 24.15 or 26, and npm installs 2.0.3 on an older Node. Only its command-line tool loads `glob` and `editorconfig`; core calls `beautify.html()`, which never does, so neither advisory reaches a build. To silence the finding until core requires a fixed `js-beautify`, add this scoped override to your site's `package.json` and run `npm install`. It only replaces the copies under `js-beautify`, not the `minimatch` your other tools (eslint and the like) use, and every page renders the same. Remove it once a core release names a fixed `js-beautify` in its changelog.

```json
"overrides": {
    "js-beautify": {
        "glob": "^15.0.14",
        "editorconfig": {
            "minimatch": "^11.0.1"
        }
    }
}
```

```js
import { run } from '@nera-static/core'

// Build the site in process.cwd(): pages/ → public/
await run()
```

`run(settings?)` accepts an optional `settings` object (defaults to `defaultSettings`); its `folders` block is normally taken from the site's `config/app.yaml`, not passed here.

### Exports

| Export | From | Purpose |
|---|---|---|
| `run` (also default) | `.` | Run the whole four-stage build against the cwd. |
| `loadAppData`, `getPagesData`, `computeFolders`, `folderErrors`, `defaultSettings`, `normalizeBasePath` | `./core` | Pipeline stages 1–2 and the folder/base-path helpers. |
| `getPluginsData` | (`.` / `setup-plugins`) | Pipeline stage 3 — load and apply plugins. |
| `makeLayeredResolver`, `resolveEntry`, `defaultResolvePath` | `./resolve` | The layered Pug view resolver (site over theme, per file). |
| `compileLayout`, `templateExtension` | `./engine` | The template-engine seam: compile a layout against the view-root chain into `fn(data) → html`, and the templates' file extension (`.pug`). The only module in core that calls Pug. |
| `resolveSiteModel` | `./site-model` | Read-only: the folders, theme, and resolver `roots` chain for a directory **without building it** — the bridge `@nera-static/validate` and the platform use to agree with the engine on "how this site resolves." |
| `resolveTheme`, `checkThemeCompatibility`, `deepMerge` | `./theme` | Theme discovery, `nera.generator`/peer-dependency compatibility checks, config merge. |

Subpath exports (`@nera-static/core/resolve`, `/engine`, `/site-model`, `/core`, `/render`, `/theme`) are available for callers that want a single module without pulling in the whole barrel.

```js
import { resolveSiteModel } from '@nera-static/core/site-model'

const model = resolveSiteModel({ cwd: '/path/to/site' })
// → { folders, folderErrors, theme, roots, appConfigError, appConfigErrorLine, themeError, ... }  (never throws)
```

A malformed `config/app.yaml` comes back as `appConfigError` (the parser's message) and `appConfigErrorLine` (its 1-based line, core ≥ 4.18.0; `null` when the file is missing or parses, or the parser gives no position).

A `folders.<key>` of core's own (`assets`, `pages`, `dist`, `views`, `plugins`) in `config/app.yaml` whose value is no string — `views:` left empty, a number, a list — comes back in `folderErrors` (core ≥ 4.23.0) as `[{ key, message }]` (always an array), and the key's default is used. `folderErrors(appConfig, { configFolder })` from `./core` gives the same list for a parsed app.yaml, and `computeFolders` treats such a value as absent. The build fails on it with the first message (all of them, joined, when there are several) and `code: 'ERR_NERA_FOLDER_INVALID'`, before any page is read.

Pass `root` (core ≥ 4.22.0) when the site is untrusted, as a validator on someone else's checkout does: nothing whose real path leaves `root` is read or probed. An `app.yaml` outside it (a symlinked config folder) is not read and comes back as `appConfigOutsideRoot: true` with an empty config; a local `theme:` or `NERA_THEME` outside it comes back as `themeError` with `themeErrorCode: 'ERR_NERA_OUTSIDE_ROOT'`. A theme installed as a package may live outside `root` (an `npm link`ed theme). Without `root` nothing is checked.

On a server, also pass `trustPackageTheme: false` (core ≥ 4.24.0; default `true`, no effect without `root`): a package theme must then lie inside `root` as well. It is looked up only in the `node_modules` folders inside `root`, so a theme that is installed above it, linked out of it, not installed at all, or named by something that is no package name (`@acme/../../../outside`, an absolute path) comes back as the same `themeErrorCode: 'ERR_NERA_OUTSIDE_ROOT'`. Nothing outside is searched or opened; a link inside `root` is only followed to see where it points. `resolveTheme` takes both options too and throws an error with that `code`.

---

## 🔌 Plugin contract

Plugins are discovered from two places: local directories under the configured plugins folder (`folders.plugins`, default `./src/plugins`; a thin site sets `./plugins`), and any dependency in the **site's** `package.json` whose name starts with **`@nera-static/plugin-`** (excluding the `@nera-static/plugin-utils` library).

A plugin is an ESM module exporting any of these hooks — no registration, no base class:

```js
export function getAppData({ app, pagesData }) { /* return a new app object */ }
export function getMetaData({ app, pagesData }) { /* return a new pagesData array */ }
export function getAssets({ app, pagesData }) { /* return [{ from, to }] to copy into public/ */ }
```

- `getAppData` runs first and must return a **plain object**; `getMetaData` must return an **array**. A wrong return type is discarded with a warning and the build continues.
- Results are threaded: `getMetaData` sees the `app` that `getAppData` returned.
- `getAssets` (core ≥ 4.13.0) is for plugins that produce files. It runs after every plugin's `getAppData`/`getMetaData`, in plugin order, with the final `app`/`pagesData`, and returns an array of `{ from, to }`: `from` an absolute file or directory, `to` a path relative to `public/` (for a file, the target file path; for a directory, the folder its contents go into). Core copies them after the theme's assets and before the site's (theme → plugins → site, so the site wins a collision), unfiltered by `.neraignore`, and before `base_path` rewriting and asset hashing, which therefore cover them. A non-array result, or an entry with a missing/relative `from` or an absolute or `public/`-escaping `to`, is skipped with a warning; a `from` that does not exist is skipped at copy time.
- Both hooks are awaited (generator ≥ 4.3.0), but keeping them synchronous is the safe default.
- Config is read from the **user's site** (`config/<name>.yaml` via `getConfig`), not from the plugin package; supply per-key JS fallbacks.

Execution order: names under `start:` in `config/plugin-order.yaml`, then everything else alphabetically, then names under `end:`. For the full catalog see [PLUGINS.md](https://github.com/seebaermichi/nera/blob/main/PLUGINS.md).

---

## 🎨 Templates and the layered resolver

Rendering uses [Pug](https://pugjs.org/). Templates receive:

- `app`: values from `config/app.yaml` (including `app.theme` when a theme is set)
- `meta`: frontmatter metadata for the current page
- `t(key)`: translation helper — resolves `app.translations[meta.lang || app.lang][key]`, falling back to the key itself
- `url(path)`: prefixes a root-absolute path with the site's `base_path` (a no-op when unset)

Views resolve **layered**: a site's `theme/views/<file>` overrides an installed theme package's same-path file, WordPress child-theme style. A themeless site renders exactly as before this layer existed.

The `NERA_THEME` environment variable overrides `theme:` in `config/app.yaml` for one run, in any of its forms (`NERA_THEME=./themes/classic nera build`), so you can build or preview another design without editing the config. An empty value falls back to `app.yaml`.

---

## 📁 Deploying to a subdirectory (`base_path`)

By default the engine writes root-absolute URLs (`/css/main.css`, `/about.html`), which assume the site is served from a domain root. When it is served from a **subdirectory** instead — most commonly a GitHub **project** Pages site at `https://<user>.github.io/<repo>/` — those URLs 404.

Set `base_path` in `config/app.yaml`:

```yaml
base_path: /my-repo
```

The engine then prefixes every root-absolute URL in the built output — links, `<script>`/`<link>`/`<img>` sources, `srcset`, CSS `url(…)`, the web app manifest, and `href`/`url` values in JSON assets such as the search index. Only real attributes are rewritten, inside an element's start tag: text that merely quotes one, such as `script(src="/js/app.js")` in a `<code>` sample, is left as written. The physical output layout is unchanged, and `meta.href` stays in the site's logical (un-prefixed) namespace so template URL logic keeps working.

It is fully additive: with no `base_path` (or `base_path: ''`) the build is byte-identical. Remove it when you move the site to a domain root.

For **absolute** URLs you build yourself (canonical/OpenGraph tags, a sitemap), set the relevant plugin's origin to include the subdirectory, or wrap a hardcoded path in the `url()` helper.

---

## 🔄 Cache busting (`asset_hashing`)

Browsers cache stylesheets, scripts and fonts, so after a deploy visitors can keep seeing the old CSS/JS until they force a reload. Enable content hashing in `config/app.yaml`:

```yaml
asset_hashing: true
```

As the last build step the engine appends `?v=<hash>` — the first 10 hex chars of the file's SHA-256 — to every local asset URL in the output: `<link>`/`<script>`/`<img>` sources, `srcset`, `poster`, `data-search-index`, and `url(…)` inside CSS. The hash is taken from the file that actually landed in `public/`, so site assets, theme-package assets and plugin output are all covered, and templates keep writing plain `/css/main.css`. Each file is versioned on its own: its URL changes exactly when its content does, and stays cacheable otherwise. A stylesheet is hashed after its `url()` references are rewritten, so a changed font busts the CSS as well.

Left untouched: links to pages (`.html`, directories), external and protocol-relative URLs, other schemes (`data:`, `mailto:`), fragment-only refs, URLs that already carry a query string, and references that don't resolve to a file in `public/`. Text is left alone too: a tutorial's `<code>link(href="/css/main.css")</code>` stays as written, since only attributes inside an element's start tag are versioned. It composes with `base_path`. URLs a script builds at runtime (a `fetch('/data.json')` literal in JS) are not rewritten — pass them in through an attribute such as `data-search-index` instead.

Opt-in and additive: without the key the build is byte-identical.

---

## 🛠 Developing this engine

This repo ships a bundled demo site used to exercise the pipeline during development — the same pipeline the CLI drives via `run()`:

```bash
npm run render  # build the demo site to /public
npm run dev     # render, then vite + asset watch + rebuild on change
npm run serve   # vite over the built output
npm test        # vitest, single pass (`npm run test:watch` for watch mode)
npm run lint    # eslint .
```

Formatting is enforced by eslint: 4-space indent, no semicolons, single quotes. There is no build step.

---

## 📚 Further reading

- [nera.js.org](https://nera.js.org) — the official Nera website and documentation
- [`@nera-static/nera`](https://github.com/seebaermichi/nera-cli) — the CLI, and the getting-started for building a site
- [PLUGINS.md](https://github.com/seebaermichi/nera/blob/main/PLUGINS.md) — the plugin catalog
