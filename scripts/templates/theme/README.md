# {{package}}

[![Test](https://github.com/seebaermichi/{{name}}/actions/workflows/test.yml/badge.svg)](https://github.com/seebaermichi/{{name}}/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/{{package}})](https://www.npmjs.com/package/{{package}})

{{description}}

<!-- One paragraph: "A theme for the [Nera](https://github.com/seebaermichi/nera) static site generator that …" -->

## Installation

```bash
npm install {{package}}
```

Then name it in your site's `config/app.yaml`:

```yaml
theme: '{{package}}'
```

## Page types

A page picks its page type with `layout:` in its frontmatter, a path relative to the views root:

```markdown
---
layout: pages/default.pug
title: About
---
```

| `layout:` | renders |
| --- | --- |
| `pages/default.pug` | the page's content in an `<article class="page">` |

Every page type extends `layouts/layout.pug` and fills its `main` block. Every page may set `title`, `description` and `lang`.

## Seams: where plugin output goes

A seam is a partial the theme ships empty. A site fills it with a file of the same path in its own `theme/views/`. The theme reads no plugin data: plugin output reaches a page only through a seam the site fills.

| seam | renders |
| --- | --- |
| `partials/head-extra.pug` | at the end of `<head>` |
| `partials/nav-main.pug` | inside `nav.site-header__nav` |
| `partials/footer-extra.pug` | inside `footer.site-footer`, before the copyright line |
| `partials/scripts-extra.pug` | at the end of `<body>` |

In scope in every seam: `app`, `meta`, `t()` and the contract functions below.

## Configuration: `config/theme.yaml`

The theme's colours and font are design tokens. Set any of them in your site's `config/theme.yaml`; the others keep their defaults:

```yaml
tokens:
    color:
        accent: '#006400'
```

Each token becomes a custom property `--theme-<group>-<name>` in one inline `<style>` (`_` written as `-`). A value with `<`, `>`, `{`, `}` or `;` is dropped.

| token | custom property | default |
| --- | --- | --- |
| `color.bg` | `--theme-color-bg` | `#fff` |
| `color.text` | `--theme-color-text` | `#1b1b1f` |
| `color.accent` | `--theme-color-accent` | `#0b57d0` |
| `font.body` | `--theme-font-body` | `system-ui, sans-serif` |

## Translations

Every string the theme renders goes through `t()` with an English key, so an English site needs nothing. For other languages add the keys under `translations.<lang>` in `config/app.yaml`:

| key | where |
| --- | --- |
| `Skip to content` | the skip link |
| `Main navigation` | `aria-label` of the header navigation |

## Overriding the theme

A site overrides any file of the theme with a file of the same path in its own `theme/views/` or `theme/assets/`; everything it does not override keeps updating with `npm update`.

The layout defines the blocks `head`, `header`, `main`, `footer` and `scripts`. A site's own views and layout may call the contract functions of `partials/helpers.pug`:

| function | returns |
| --- | --- |
| `pageLang(page)` | the language of a page (`{ meta }`): its `lang`, else the site's, else `en` |
| `homeHref(lang)` | the href of that language's home page, else `/` |

`neraTheme`, the object that holds the theme's internal helpers, is not part of the contract. A layout of your own includes `../partials/helpers.pug` first, as the theme's does.

## What your site must do

-   Name the theme in `config/app.yaml` and set `name` and `lang` there.
-   Give every page a `layout:` of one of the page types, and a `title`.
-   Fill `footer-extra.pug` with your legal links if your site needs an imprint or a privacy page.

## Accessibility and privacy

Every page has a skip link to `main#main`, `<html lang>` from the page's language and a labelled header navigation. The theme loads nothing from another host, ships no JavaScript and sets no cookie. Its fixture site passes `nera validate` and `nera build --check` with every rule at `error`.

## Versioning

The theme follows semantic versioning over its contract: view, partial, seam and block paths; the contract functions; token names and every `config/theme.yaml` key; the `t()` keys; the public classes.

Requires `@nera-static/core` 4.15.0 or later (`nera.generator` in `package.json`) and Node.js 22.12.0 or later.

## Development

```bash
npm install
npx vitest run
npm run lint
```

The tests build the fixture site in `test/site/` with the installed `nera` CLI. `npm run lint` runs [`nera-stan`](https://www.npmjs.com/package/@nera-static/stan), the Nera style check. See the [Nera contributing guide](https://github.com/seebaermichi/nera/blob/main/CONTRIBUTING.md) and the [style guide](https://nera.js.org/docs/style-guide/).

## License

MIT, see [LICENSE](LICENSE).
