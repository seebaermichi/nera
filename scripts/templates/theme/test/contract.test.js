import path from 'node:path'
import { contractSuite } from '@nera-static/test-utils/theme'

// The theme's contract: what a site may rely on. Renaming or removing any of
// it is a major release.
contractSuite({
    root: path.resolve(import.meta.dirname, '..'),
    views: [
        'layouts/layout.pug', 'partials/helpers.pug', 'partials/tokens.pug',
        'partials/head.pug', 'partials/header.pug', 'partials/footer.pug', 'partials/scripts.pug',
    ],
    seams: ['partials/head-extra.pug', 'partials/scripts-extra.pug', 'partials/footer-extra.pug', 'partials/nav-main.pug'],
    pageTypes: ['pages/default.pug'],
    blocks: ['head', 'header', 'main', 'footer', 'scripts'],
    helpers: ['pageLang', 'homeHref'],
    globals: ['neraTheme'],
    keys: ['tokens'],
    tokens: { color: ['bg', 'text', 'accent'], font: ['body'] },
    tKeys: ['Skip to content', 'Main navigation'],
    classes: [
        'skip-link', 'site-header', 'site-header__inner', 'site-header__brand', 'site-header__nav',
        'site-main', 'site-footer', 'site-footer__inner', 'site-footer__copy', 'page',
    ],
})
