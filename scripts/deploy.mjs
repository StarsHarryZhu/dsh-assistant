/**
 * Deploy this development copy to the stable copy the Desktop profile links.
 *
 * Development happens here and is pushed to GitHub; the Desktop profile loads a
 * separate copy through `link:`, so building and testing here never disturbs a
 * running app. A deploy copies one committed state of this copy, built and
 * tested, into that stable folder:
 *
 * 1. it refuses while Desktop runs and loads either copy, and while this copy has
 *    uncommitted changes (a deploy is always one commit);
 * 2. it builds and runs the specs here, and refuses when the build changed a
 *    tracked file (the commit's `lib/` was stale);
 * 3. it copies exactly what `npm pack` would ship, plus the links to the runtime
 *    peers in `node_modules`, into `<target>.next`, writes `DEPLOYED.json`, keeps
 *    the old copy as `<target>.prev`, and puts the new one in place;
 * 4. it warns when the profile's root `cordis.yml` holds rows, which win over the
 *    bundle patch at the next start.
 *
 * Usage: `npm run deploy`. `DEPLOY_TARGET` overrides the stable folder
 * (`$DSH_HOME/local-packages/dsh-assistant`); `DSH_PROFILE` the profile
 * (`$DSH_HOME/profiles/desktop`). Roll back by renaming `<target>.prev` back.
 * @module dsh-assisstant/scripts/deploy
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const TARGET = resolve(process.env.DEPLOY_TARGET ?? join(DSH_HOME, 'local-packages', 'dsh-assistant'))
const PROFILE = resolve(process.env.DSH_PROFILE ?? join(DSH_HOME, 'profiles', 'desktop'))

/** What `lib/` imports at run time, resolved from the linked folder's `node_modules`. */
const RUNTIME_PEERS = ['@deepseek-ai/cordis', '@deepseek-ai/dsh-tools', '@deepseek-ai/schemastery']

/** @param {string} message */
function fail(message) {
  console.error(`deploy: ${message}`)
  process.exit(1)
}

/** @returns {string} the trimmed output of a git command run here. */
function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
}

/** @returns {boolean} whether the Desktop app is running. */
function desktopRunning() {
  return spawnSync('pgrep', ['-x', 'DeepSeek Harness'], { stdio: 'ignore' }).status === 0
}

/** @returns {string} the profile's `package.json`, or an empty string. */
function profilePackage() {
  try {
    return readFileSync(join(PROFILE, 'package.json'), 'utf8')
  } catch {
    return ''
  }
}

/** @param {string} label @param {string[]} args */
function run(label, args) {
  const result = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' })
  if (result.status !== 0) fail(`${label} failed`)
}

// ---- 1. what may be deployed now ----
if (desktopRunning()) {
  const links = profilePackage()
  if (links.includes(`link:${TARGET}`)) fail('Desktop is running and loads the deployed copy; quit it first')
  if (links.includes(`link:${ROOT}`)) fail('Desktop is running and still loads this development copy; quit it first')
}
if (git('status', '--porcelain') !== '') fail('this copy has uncommitted changes; commit them first, so the deploy is one commit')
const commit = git('rev-parse', 'HEAD')
const branch = git('rev-parse', '--abbrev-ref', 'HEAD')

// ---- 2. build and test the commit ----
run('the build', ['build.js'])
run('the specs', ['node_modules/vitest/vitest.mjs', 'run'])
if (git('status', '--porcelain') !== '') fail('the build changed tracked files, so the commit\'s lib/ is stale; commit the rebuilt files and deploy again')

// ---- 3. copy what npm would ship ----
const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: ROOT, encoding: 'utf8' }))
/** @type {string[]} */
const files = packed[0].files.map(file => file.path)
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const next = `${TARGET}.next`
rmSync(next, { recursive: true, force: true })
mkdirSync(next, { recursive: true })
for (const file of files) {
  mkdirSync(dirname(join(next, file)), { recursive: true })
  cpSync(join(ROOT, file), join(next, file), { preserveTimestamps: true })
}
for (const peer of RUNTIME_PEERS) {
  const from = join(ROOT, 'node_modules', peer)
  if (!existsSync(from)) fail(`${peer} is missing from node_modules; run npm run link-dev`)
  const to = join(next, 'node_modules', peer)
  mkdirSync(dirname(to), { recursive: true })
  if (lstatSync(from).isSymbolicLink()) symlinkSync(resolve(dirname(from), readlinkSync(from)), to, 'dir')
  else cpSync(from, to, { recursive: true, verbatimSymlinks: true })
}
writeFileSync(join(next, 'DEPLOYED.json'), `${JSON.stringify({ name: pkg.name, version: pkg.version, branch, commit, from: ROOT, deployedAt: new Date().toISOString() }, null, 2)}\n`)

// ---- 4. put it in place, keeping the previous copy ----
const previous = `${TARGET}.prev`
if (existsSync(TARGET)) {
  rmSync(previous, { recursive: true, force: true })
  renameSync(TARGET, previous)
}
renameSync(next, TARGET)
console.log(`deploy: ${pkg.name} ${pkg.version} (${branch} ${commit.slice(0, 7)}) is in ${TARGET}, ${files.length} files`)
if (existsSync(previous)) console.log(`deploy: the previous copy is kept in ${previous}`)

// ---- 5. what else decides what the next start loads ----
if (!profilePackage().includes(`link:${TARGET}`)) console.warn(`deploy: the profile ${PROFILE} does not link ${TARGET} yet`)
try {
  const rows = readFileSync(join(PROFILE, 'cordis.yml'), 'utf8').split('\n').filter(line => line.trim() !== '' && !line.trimStart().startsWith('#'))
  if (rows.join('').trim() !== '[]') console.warn(`deploy: ${join(PROFILE, 'cordis.yml')} holds rows; they win over the bundle patch at the next start, so set it back to [] first`)
} catch {
  // No root file: nothing overrides the patch.
}
console.log('deploy: start Desktop again to load it')
