import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const VENDOR = join(import.meta.dirname, '..', 'vendor')
const COPIES = { 'complete-subagent': '1.0.3', 'im-robot': '1.0.4' }

/** Every file below a folder, relative to it. */
function files(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(folder, join(entry.parentPath, entry.name)))
}

describe('the vendored sub-plugins', () => {
  it('are the versions this release was tested with, each with its license', () => {
    expect(JSON.parse(readFileSync(join(VENDOR, 'versions.json'), 'utf8'))).toEqual(COPIES)
    for (const name of Object.keys(COPIES)) expect(readFileSync(join(VENDOR, name, 'LICENSE'), 'utf8')).toContain('SPDX-License-Identifier: LicenseRef-MITNC-1.0')
    expect(existsSync(join(VENDOR, 'im-robot', 'THIRD_PARTY_NOTICES.md'))).toBe(true)
  })

  it('load only themselves, Node built-ins, and the host packages this package already has', () => {
    const allowed = new Set(['@deepseek-ai/schemastery', '@deepseek-ai/dsh-tools'])
    for (const name of Object.keys(COPIES)) {
      for (const file of files(join(VENDOR, name)).filter(entry => entry.endsWith('.js'))) {
        const path = join(VENDOR, name, file)
        for (const [, request] of readFileSync(path, 'utf8').matchAll(/(?:\bfrom\s+|^\s*import\s+|\bimport\()['"]([^'"]+)['"]/gmu)) {
          if (request === undefined || request.startsWith('node:') || allowed.has(request)) continue
          expect(request.startsWith('.'), `${name}/${file} loads ${request}`).toBe(true)
          const target = resolve(dirname(path), request)
          expect(target.startsWith(join(VENDOR, name)) && existsSync(target), `${name}/${file} loads ${request}`).toBe(true)
        }
      }
    }
  })
})
