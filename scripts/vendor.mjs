/**
 * Copy the two sub-plugins into `vendor/`.
 *
 * The assistant runs its own copies of complete-subagent and im-robot, never the
 * ones a profile may have installed, so their built host halves are part of this
 * package. The copies come from the two repositories' committed `lib/` folders:
 * build there first. im-robot's entry stays behind, because it wires the service
 * for an installed plugin and this package wires its own.
 *
 * Usage: `node scripts/vendor.mjs [folder that holds both repositories]`; the
 * folder beside this package is the default. Nothing is written outside `vendor/`.
 * @module dsh-assisstant/scripts/vendor
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = resolve(process.argv[2] ?? join(ROOT, '..'))

/** Each sub-plugin, and the built files at the top of its `lib/` this package does not use. */
const PLUGINS = { 'complete-subagent': /^client\./u, 'im-robot': /^index\./u }

/** Files beside `lib/` that go with the code. */
const NOTICES = ['LICENSE', 'THIRD_PARTY_NOTICES.md']

/** Copy a folder's files, except the top-level ones that match `skip`. */
function copy(from, to, skip) {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (skip?.test(entry.name)) continue
    if (entry.isDirectory()) copy(join(from, entry.name), join(to, entry.name))
    else copyFileSync(join(from, entry.name), join(to, entry.name))
  }
}

const versions = {}
for (const [name, skip] of Object.entries(PLUGINS)) {
  const source = join(SOURCE, name)
  if (!existsSync(join(source, 'lib', 'index.js'))) {
    console.error(`vendor: no built ${name} at ${source}`)
    process.exit(1)
  }
  const target = join(ROOT, 'vendor', name)
  rmSync(target, { recursive: true, force: true })
  copy(join(source, 'lib'), target, skip)
  for (const notice of NOTICES) {
    if (existsSync(join(source, notice))) copyFileSync(join(source, notice), join(target, notice))
  }
  versions[name] = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version
  console.log(`vendor: ${name} ${versions[name]}`)
}
writeFileSync(join(ROOT, 'vendor', 'versions.json'), `${JSON.stringify(versions, null, 2)}\n`)
