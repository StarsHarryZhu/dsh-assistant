import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PACKAGE_NAME, PLUGIN_ID } from '../src/shared/settings.ts'

const ROOT = join(import.meta.dirname, '..')
const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Record<string, unknown> & {
  files: string[]
  devDependencies: Record<string, string>
  peerDependencies: Record<string, string>
  engines: Record<string, string>
  exports: Record<string, unknown>
  dsh: { bundle: { patch: string }; client: { platform: string; inject: string[] } }
}

/** The patch text from one row's `- id:` line to the next top-level row. */
function row(id: string): string {
  const start = patch.indexOf(`    - id: ${id}\n`)
  expect(start, `row ${id}`).toBeGreaterThanOrEqual(0)
  const next = patch.indexOf('\n    - id: ', start + 1)
  return next < 0 ? patch.slice(start) : patch.slice(start, next + 1)
}

describe('the bundle patch', () => {
  it('inserts the settings row, the two sub-plugins, and the two hidden presets', () => {
    expect([...patch.matchAll(/^ {4}- id: (\S+)$/gmu)].map(match => match[1])).toEqual([
      'dsh-assisstant', 'dsh-assisstant-subagents', 'dsh-assisstant-wechat', 'preset-dsh-assisstant', 'preset-dsh-assisstant-worker',
    ])
    expect(row('dsh-assisstant')).toContain("name: '@starsharryzhu/dsh-assistant'\n")
    // Both are this package's own entries, so no package a profile has can stand in for them.
    expect(row('dsh-assisstant-subagents')).toContain("name: '@starsharryzhu/dsh-assistant/complete-subagent'\n")
    expect(row('dsh-assisstant-wechat')).toContain("name: '@starsharryzhu/dsh-assistant/im-robot'\n")
    expect(patch).not.toMatch(/name: '@starsharryzhu\/(complete-subagent|im-robot)'/u)
    expect(patch).not.toContain('loader.entries()')
  })

  it('gives the assistant no writes, no shell, no web, no skills, and no official subagent tool', () => {
    const assistant = row('preset-dsh-assisstant')
    expect(assistant).toContain('id: dsh-assisstant\n')
    expect(assistant).toMatch(/\n {6}config:\n(?: {8}\S[^\n]*\n)* {8}availability: hidden\n(?: {8}\S[^\n]*\n)* {8}plugins:\n/u)
    for (const absent of ['dsh-tool-bash', 'dsh-tool-web', 'dsh-skill-filesystem', 'dsh-tool-skill', 'dsh-tool-subagent\'', 'dsh-tool-ask-user', 'dsh-persona', 'tool-cua', 'dsh-tool-cua', 'cua_run_code']) {
      expect(assistant).not.toContain(absent)
    }
    expect(assistant).toMatch(/dsh-tool-fs'\n {12}config:\n {14}write: false\n {14}edit: false/u)
    // The heartbeat replaces the host's automation tasks, and the policy its clock of browser and device zones.
    for (const absent of ['dsh-tool-schedule', 'dsh-time-context']) expect(assistant).not.toContain(absent)
    expect(assistant).toContain("name: '@starsharryzhu/dsh-assistant/compactor'")
    expect(assistant).toContain('role: assistant')
  })

  it('gives the worker the working tools with a 5-second shell, skills, and the subagent controls for a lead', () => {
    const worker = row('preset-dsh-assisstant-worker')
    expect(worker).toContain('id: dsh-assisstant-worker\n')
    expect(worker).toMatch(/\n {6}config:\n(?: {8}\S[^\n]*\n)* {8}availability: hidden\n(?: {8}\S[^\n]*\n)* {8}plugins:\n/u)
    expect(worker).toMatch(/dsh-bash-sandbox'\n {16}config:\n {18}timeoutMs: 5000/u)
    expect(worker).toContain('waitTimeoutMs: 5000')
    expect(worker).toContain('dsh-tool-web')
    expect(worker).toMatch(/\n {10}- id: tool-cua\n {12}name: '@deepseek-ai\/dsh-tool-cua'\n {12}config:\n {14}exposedTool: cua_run_code\n(?= {10}(?:- id: |#)|$)/u)
    expect(worker.match(/- id: tool-cua\b/gu)).toHaveLength(1)
    expect(worker.match(/dsh-tool-cua/gu)).toHaveLength(1)
    expect(worker).toContain('role: worker')
    expect(worker).toContain("name: '@deepseek-ai/dsh-skill-filesystem'")
    expect(worker).toContain("name: '@deepseek-ai/dsh-tool-skill'")
    expect(worker).toContain('customSkillDirs: !!js |-')
    expect(worker).toContain("'@deepseek-ai/dsh-agent-preset/package.json'")
    // No official subagent tool: a lead starts nested workers through the assistant's own complete-subagent; the controls message, interrupt, and wait.
    expect(worker).not.toMatch(/dsh-tool-subagent'/u)
    expect(worker).toContain("name: '@deepseek-ai/dsh-tool-subagent-control'")
    expect(worker).not.toContain('dsh-time-context')
  })
})

describe('the manifest', () => {
  it('pins the identity, the engine range, and the entries', () => {
    expect(manifest.name).toBe('@starsharryzhu/dsh-assistant')
    expect(manifest.version).toBe('1.0.6')
    expect(manifest.license).toBe('SEE LICENSE IN LICENSE')
    expect(manifest.engines.node).toBe('^24.22.3 || >=26.13.1')
    // Start at alpha.2 and stop before 0.4.2 stable.
    expect(manifest.engines.dsh).toBe('>=0.4.1-alpha.2 <0.4.2')
    expect(manifest.peerDependencies['@deepseek-ai/dsh-tools']).toBe(manifest.engines.dsh)
    expect(manifest.devDependencies['@deepseek-ai/dsh-tools']).toBe(manifest.engines.dsh)
    expect(manifest.peerDependencies['@deepseek-ai/cordis']).toBe('~4.3.1-alpha.3')
    expect(manifest.devDependencies['@deepseek-ai/cordis']).toBe('~4.3.1-alpha.3')
    expect(manifest.peerDependencies['@deepseek-ai/schemastery']).toBe('~3.21.1-alpha.3')
    expect(manifest.devDependencies['@deepseek-ai/schemastery']).toBe('~3.21.1-alpha.3')
    expect(manifest.description).toContain('Requires DeepSeek Harness Desktop 0.4.1 (>=0.4.1-alpha.2 <0.4.2)')
    for (const readme of ['README.md', 'README-zh.md']) {
      expect(readFileSync(join(ROOT, readme), 'utf8')).toContain(manifest.engines.dsh)
    }
    expect(Object.keys(manifest.exports)).toEqual(expect.arrayContaining(['.', './policy', './compactor', './complete-subagent', './im-robot', './client']))
    expect(manifest.dsh.bundle.patch).toBe('./cordis.patch.yml')
    expect(manifest.dsh.client.platform).toBe('web')
  })

  it('ships a transparent PNG within the host icon limit', () => {
    expect(manifest.icon).toBe('./icon.png')
    expect(manifest.exports['./icon']).toBe(manifest.icon)
    expect(manifest.files).toContain('icon.png')
    const png = readFileSync(join(ROOT, 'icon.png'))
    expect(png.length).toBeLessThanOrEqual(256 * 1024)
    expect(png.subarray(1, 4).toString()).toBe('PNG')
    expect(png.readUInt32BE(16)).toBe(png.readUInt32BE(20))
    expect(png[25]).toBe(6) // RGBA
  })

  it('exports only files the build has made, every module the patch mounts among them', () => {
    const targets = Object.values(manifest.exports).flatMap(target => (typeof target === 'string' ? [target] : Object.values(target as Record<string, string>)))
    for (const target of targets.filter(path => !path.includes('*'))) expect(existsSync(join(ROOT, target)), target).toBe(true)
    const modules = [...patch.matchAll(/name: '@starsharryzhu\/dsh-assistant\/?([^']*)'/gu)].map(match => (match[1] === '' ? '.' : `./${match[1]}`))
    expect(new Set(modules)).toEqual(new Set(['.', './complete-subagent', './im-robot', './compactor', './policy']))
    for (const entry of modules) expect(Object.keys(manifest.exports)).toContain(entry)
  })

  it('carries its sub-plugins instead of depending on them', () => {
    for (const field of ['dependencies', 'optionalDependencies', 'bundleDependencies', 'bundledDependencies']) expect(manifest[field]).toBeUndefined()
    expect(JSON.stringify(manifest.peerDependencies)).not.toContain('@starsharryzhu/')
    expect(manifest.files).toContain('vendor')
  })

  it('never makes an npm or git install fetch dsh-mails', () => {
    // Email lives in its own dsh-mails package: no dependency of any kind names it, no row mounts it, and this package has no lockfile or prepare script.
    expect(readFileSync(join(ROOT, 'package.json'), 'utf8')).not.toContain('dsh-mails')
    expect((manifest as { scripts?: Record<string, string> }).scripts?.prepare).toBeUndefined()
    expect(patch).not.toMatch(/^\s*(-\s*)?name: '@starsharryzhu\/dsh-mails'/mu)
    expect(patch).not.toContain('dsh-assisstant-mails')
  })

  it('keeps the internal ids stable while the package name carries the scope', () => {
    expect(PACKAGE_NAME).toBe(manifest.name)
    expect(PLUGIN_ID).toBe('dsh-assisstant')
    expect(manifest.name).not.toBe(PLUGIN_ID)
  })

  it('names the sub-plugins on the Plugins page, through the exports the host reads a row\'s title from', () => {
    for (const [entry, zh, en] of [['complete-subagent', '完全子代理', 'Complete Subagent'], ['im-robot', 'IM 机器人', 'IM Robot']] as const) {
      expect(manifest.exports[`./${entry}/locale/*.json`]).toBe(`./locale/${entry}/*.json`)
      for (const [language, title] of [['zh', zh], ['en', en]] as const) {
        const { meta } = JSON.parse(readFileSync(join(ROOT, 'locale', entry, `${language}.json`), 'utf8')) as { meta: Record<string, string> }
        expect(Object.keys(meta)).toEqual(['title', 'description'])
        expect(meta.title).toBe(title)
      }
    }
    expect(manifest.files).toContain('locale/**/*.json')
  })

  it('names its titles in both languages', () => {
    const zh = JSON.parse(readFileSync(join(ROOT, 'locale', 'zh.json'), 'utf8')) as { meta: { title: string } }
    const en = JSON.parse(readFileSync(join(ROOT, 'locale', 'en.json'), 'utf8')) as { meta: { title: string } }
    expect(zh.meta.title).toBe('助理')
    expect(en.meta.title).toBe('Assistant')
  })
})

describe('the worker\'s built-in skill folder', () => {
  /** The `customSkillDirs` expression, as the patch holds it. */
  const expression = (() => {
    const lines = patch.split('\n')
    const at = lines.findIndex(line => line.includes('customSkillDirs: !!js |-'))
    const indent = (lines[at + 1] ?? '').search(/\S/u)
    const body: string[] = []
    for (const line of lines.slice(at + 1)) {
      if (line.trim() !== '' && line.search(/\S/u) < indent) break
      body.push(line.slice(indent))
    }
    return body.join('\n')
  })()
  /** A package folder with the host's preset package beside a fake loader, as the host lays them out. */
  function hostTree(): { root: string; skills: string } {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsa-skills-')))
    const scope = join(root, 'node_modules', '@deepseek-ai')
    mkdirSync(join(scope, 'dsh-agent-preset', 'skills'), { recursive: true })
    writeFileSync(join(scope, 'dsh-agent-preset', 'package.json'), '{"name":"@deepseek-ai/dsh-agent-preset","version":"0.0.0"}')
    mkdirSync(join(scope, 'cordis-plugin-loader', 'lib'), { recursive: true })
    writeFileSync(join(scope, 'cordis-plugin-loader', 'package.json'), '{"name":"@deepseek-ai/cordis-plugin-loader","type":"module"}')
    // The loader's own evaluator, character for character in what matters: with (ctx) eval(expr).
    writeFileSync(join(scope, 'cordis-plugin-loader', 'lib', 'index.js'), 'export const evaluate = new Function("ctx", "expr", "with (ctx) { return eval(expr) }")\n')
    return { root, skills: join(scope, 'dsh-agent-preset', 'skills') }
  }

  it('finds the folder next to the loader that evaluates it', async () => {
    const { root, skills } = hostTree()
    const loader = await import(pathToFileURL(join(root, 'node_modules', '@deepseek-ai', 'cordis-plugin-loader', 'lib', 'index.js')).href) as { evaluate(ctx: object, expr: string): unknown }
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'dsa-skills-pkg-')))
    expect(loader.evaluate({ baseUrl: pathToFileURL(join(elsewhere, 'cordis.patch.yml')).href }, expression)).toEqual([skills])
  })

  it('falls back to this package\'s own resolution, then to nothing, without throwing', () => {
    const evaluate = new Function('ctx', 'expr', 'with (ctx) { return eval(expr) }') as (ctx: object, expr: string) => unknown
    const { root, skills } = hostTree()
    expect(evaluate({ baseUrl: pathToFileURL(join(root, 'cordis.patch.yml')).href }, expression)).toEqual([skills])
    const bare = realpathSync(mkdtempSync(join(tmpdir(), 'dsa-skills-none-')))
    expect(evaluate({ baseUrl: pathToFileURL(join(bare, 'cordis.patch.yml')).href }, expression)).toEqual([])
    expect(evaluate({}, expression)).toEqual([])
  })
})
