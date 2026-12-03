# {{package}}

[![Test](https://github.com/seebaermichi/{{name}}/actions/workflows/test.yml/badge.svg)](https://github.com/seebaermichi/{{name}}/actions/workflows/test.yml)
[![npm version](https://img.shields.io/npm/v/{{package}})](https://www.npmjs.com/package/{{package}})

{{description}}

<!-- One paragraph: what the tool does for a Nera site or repo, and who runs it. -->

## Installation

```bash
npm install {{package}}
```

Requires Node.js 22.12.0 or later. ESM only.

## Usage

```js
import { version } from '{{package}}'

version() // the running version of {{package}}
```

## Development

```bash
npm install
npx vitest run
npm run lint
```

`npm run lint` runs [`nera-stan`](https://www.npmjs.com/package/@nera-static/stan), the Nera style check. See the [Nera contributing guide](https://github.com/seebaermichi/nera/blob/main/CONTRIBUTING.md) and the [style guide](https://nera.js.org/docs/style-guide/).

## License

MIT, see [LICENSE](LICENSE).
