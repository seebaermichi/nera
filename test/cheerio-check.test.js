import { afterEach, describe, it, expect, onTestFinished, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { listFiles, tempDir, writeFiles } from '@nera-static/test-utils'
import { CHECK, nextPackages } from '../scripts/cheerio-check.js'
import { assertNode, parseArgs } from '../scripts/downstream/check.js'

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/cheerio-check.js')

describe('arguments', () => {
    it('checks all three repos by default, or the named ones once', () => {
        expect(parseArgs([], CHECK)).toEqual({ release: null, repos: CHECK.repos })
        expect(CHECK.repos).toHaveLength(3)
        expect(parseArgs(['--release', '1.3.0', 'nera-test-utils', 'nera-test-utils'], CHECK))
            .toEqual({ release: '1.3.0', repos: ['nera-test-utils'] })
    })

    it('refuses an unknown repo or option and a release that is no exact version', () => {
        expect(() => parseArgs(['nera-plugin-tags'], CHECK)).toThrow(/unknown repo nera-plugin-tags/)
        expect(() => parseArgs(['--fast'], CHECK)).toThrow(/unknown option --fast/)
        expect(() => parseArgs(['--release'], CHECK)).toThrow(/exact version.*got nothing/)
        expect(() => parseArgs(['--release', '^1.3.0'], CHECK)).toThrow(/exact version.*got \^1\.3\.0/)
    })

    it('refuses a Node older than cheerio needs', () => {
        expect(() => assertNode('v22.12.0', CHECK)).toThrow(/needs Node >= 22\.19\.0, this is v22\.12\.0/)
        expect(() => assertNode('v22.19.0', CHECK)).not.toThrow()
        expect(() => assertNode('v26.0.0', CHECK)).not.toThrow()
    })

    it('exits 2 without a report on a usage error', () => {
        const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, 'nope'], { encoding: 'utf-8' })
        expect(status).toBe(2)
        expect(stdout).toBe('')
        expect(stderr).toMatch(/unknown repo nope/)
    })
})

describe('the packages of a release', () => {
    afterEach(() => vi.unstubAllEnvs())

    /**
     * Point npm to a registry on localhost that holds only these packages.
     * @param {Record<string, object[]>} published name → its manifests, the last one tagged `latest`
     */
    const serveRegistry = async (published) => {
        const tarballs = tempDir('nera-registry-')
        const packuments = {}
        const server = http.createServer((request, response) => {
            const name = request.url.slice(1)
            if (packuments[name]) return response.end(JSON.stringify(packuments[name]))
            const file = path.join(tarballs, name)
            if (fs.existsSync(file)) return response.end(fs.readFileSync(file))
            response.writeHead(404).end('{}')
        })
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
        onTestFinished(() => new Promise((resolve) => {
            server.close(resolve)
            server.closeAllConnections()
        }))
        const registry = `http://127.0.0.1:${server.address().port}`
        for (const [name, manifests] of Object.entries(published)) {
            const versions = {}
            for (const manifest of manifests) {
                const { version } = manifest
                const file = `${name}-${version}.tgz`
                const dir = writeFiles(tempDir('nera-package-'), {
                    'package/package.json': JSON.stringify({ name, ...manifest }),
                })
                execFileSync('tar', ['-czf', path.join(tarballs, file), '-C', dir, 'package'])
                versions[version] = { name, ...manifest, dist: { tarball: `${registry}/${file}` } }
            }
            packuments[name] = { name, 'dist-tags': { latest: manifests.at(-1).version }, versions }
        }
        vi.stubEnv('npm_config_registry', registry)
        vi.stubEnv('npm_config_cache', tempDir('nera-npm-cache-'))
    }
    const cheerio = { version: '1.3.0', dependencies: { 'cheerio-select': '^2.1.0' } }
    const select = (...versions) => versions.map((version) => ({ version }))
    const labels = (packages) => packages.map(({ label }) => label)

    it('takes the newest cheerio-select in cheerio\'s range, not one outside it', async () => {
        await serveRegistry({ cheerio: [cheerio], 'cheerio-select': select('2.1.0', '2.2.0', '3.0.0') })
        const packages = await nextPackages('1.3.0', tempDir('nera-next-'))
        expect(labels(packages)).toEqual(['cheerio@1.3.0 from npm', 'cheerio-select@2.2.0 from npm'])
        expect(packages.map(({ name }) => name)).toEqual(['cheerio', 'cheerio-select'])
        for (const { dir, tarball } of packages) {
            expect(listFiles(dir)).toEqual(['package.json'])
            expect(fs.existsSync(tarball)).toBe(true)
        }
    })

    it('takes cheerio alone when the release has no cheerio-select dependency', async () => {
        await serveRegistry({ cheerio: [{ version: '1.3.0' }], 'cheerio-select': select('2.2.0') })
        expect(labels(await nextPackages('1.3.0', tempDir('nera-next-')))).toEqual(['cheerio@1.3.0 from npm'])
    })

    it('fails when no published cheerio-select is in the range', async () => {
        await serveRegistry({ cheerio: [cheerio], 'cheerio-select': select('2.0.0', '3.0.0') })
        await expect(nextPackages('1.3.0', tempDir('nera-next-'))).rejects.toThrow(/npm pack cheerio-select@\^2\.1\.0[\s\S]*ETARGET/)
    })
})
