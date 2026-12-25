import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { greetingText } from '../src/host/people.ts'
import { readProfileZone } from '../src/shared/time.ts'
import { exportWorkspace, importWorkspace } from '../src/host/workspace-zip.ts'

let root: string
let source: string
let target: string
let output: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsa-zip-'))
  source = join(root, 'source')
  target = join(root, 'target')
  output = join(root, 'output')
  await Promise.all([source, target, output].map(folder => mkdir(folder)))
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

/** Independent one-entry deflated ZIP fixture, with its CRC and Unix file type configurable. */
function fixture(name: string, content: string, mode = 0o100644, corrupt = false): Buffer {
  const path = Buffer.from(name)
  const data = Buffer.from(content)
  const body = deflateRawSync(data)
  const checksum = corrupt ? 0 : crc32(data)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(checksum, 14)
  local.writeUInt32LE(body.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(path.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50)
  central.writeUInt16LE(0x314, 4)
  local.copy(central, 6, 4, 28)
  central.writeUInt32LE((mode << 16) >>> 0, 38)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + path.length, 12)
  end.writeUInt32LE(local.length + path.length + body.length, 16)
  return Buffer.concat([local, path, body, central, path, end])
}

describe('workspace ZIP archives', () => {
  it('exports the contents at the ZIP root and imports hidden files, directories, and identity while merging ordinary files', async () => {
    await mkdir(join(source, '.assistant', '空'), { recursive: true })
    await mkdir(join(source, 'nested'))
    await mkdir(join(target, 'nested'))
    await writeFile(join(source, '.assistant', 'profile.md'), '# Profile\n- Time zone: Asia/Shanghai\n')
    await writeFile(join(source, '.hidden'), '')
    await writeFile(join(source, 'nested', '文件.txt'), 'new')
    await writeFile(join(target, 'nested', '文件.txt'), 'old')
    await writeFile(join(target, 'nested', 'keep.txt'), 'nested keep')
    await writeFile(join(target, 'keep.txt'), 'root keep')
    const identity = { name: '小管家', address: '爸', sessionId: 'private-session', settings: { sandboxMode: 'full-access' } }
    const zip = await exportWorkspace(source, output, identity)
    expect(zip).toBe(join(await realpath(output), '小管家.zip'))
    expect((await readFile(zip)).includes(Buffer.from('private-session'))).toBe(false)
    expect(await importWorkspace(zip, target)).toEqual({ name: identity.name, address: identity.address })
    expect(await readdir(join(target, '.assistant', '空'))).toEqual([])
    const profile = await readFile(join(target, '.assistant', 'profile.md'), 'utf8')
    expect(profile).toBe('# Profile\n- Time zone: Asia/Shanghai\n')
    const greeting = greetingText({}, readProfileZone(profile))
    expect(greeting).toContain('Asia/Shanghai')
    expect(greeting).not.toContain('ask')
    expect(await readFile(join(target, '.hidden'), 'utf8')).toBe('')
    expect(await readFile(join(target, 'nested', '文件.txt'), 'utf8')).toBe('new')
    expect(await readFile(join(target, 'nested', 'keep.txt'), 'utf8')).toBe('nested keep')
    expect(await readFile(join(target, 'keep.txt'), 'utf8')).toBe('root keep')
    expect((await readdir(target)).sort()).toEqual(['.assistant', '.hidden', 'keep.txt', 'nested'])
  })

  it('imports a deflated generic ZIP and takes the assistant name from the ZIP filename', async () => {
    const zip = join(output, 'Project.zip')
    await writeFile(zip, fixture('./nested/report.txt', 'a deflated document'))
    expect(await importWorkspace(zip, target)).toEqual({ name: 'Project' })
    expect(await readFile(join(target, 'nested', 'report.txt'), 'utf8')).toBe('a deflated document')
  })

  it.each([
    ['../escape.txt', 0o100644],
    ['nested/../../escape.txt', 0o100644],
    ['/escape.txt', 0o100644],
    ['C:/escape.txt', 0o100644],
    ['C:\\escape.txt', 0o100644],
    ['nested\\escape.txt', 0o100644],
    ['link', 0o120777],
  ])('rejects an unsafe archive path or file type (%s)', async (path, mode) => {
    const zip = join(output, 'malicious.zip')
    await writeFile(zip, fixture(path, 'changed', mode))
    await expect(importWorkspace(zip, target)).rejects.toThrow(/unsafe path|symbolic link/u)
    expect(await readdir(target)).toEqual([])
    await expect(readFile(join(root, 'escape.txt'))).rejects.toThrow()
  })

  it('keeps originals even when a later archive entry fails its checksum', async () => {
    await writeFile(join(source, 'a.txt'), 'new a')
    await writeFile(join(source, 'z.txt'), 'new z')
    await writeFile(join(target, 'a.txt'), 'old a')
    const zip = await exportWorkspace(source, output, { name: 'Broken' })
    const bytes = await readFile(zip)
    bytes[bytes.indexOf('new z')] = 0x20
    await writeFile(zip, bytes)
    await expect(importWorkspace(zip, target)).rejects.toThrow(/checksum/u)
    expect(await readFile(join(target, 'a.txt'), 'utf8')).toBe('old a')
    expect(await readdir(target)).toEqual(['a.txt'])
  })

  it('rejects a target symlink instead of following it when merging', async () => {
    const zip = join(output, 'Links.zip')
    await mkdir(join(root, 'outside'))
    await symlink(join(root, 'outside'), join(target, 'nested'), 'junction')
    await writeFile(zip, fixture('nested/document.txt', 'changed'))
    await expect(importWorkspace(zip, target)).rejects.toThrow(/symbolic link/u)
    expect(await readdir(join(root, 'outside'))).toEqual([])
  })

  it('rejects file/directory conflicts without deleting a directory or changing other files', async () => {
    await mkdir(join(target, 'z.txt'))
    await writeFile(join(target, 'z.txt', 'keep'), 'inside')
    await writeFile(join(target, 'a.txt'), 'old a')
    await writeFile(join(source, 'a.txt'), 'new a')
    await writeFile(join(source, 'z.txt'), 'new z')
    const zip = await exportWorkspace(source, output, { name: 'Conflict' })
    await expect(importWorkspace(zip, target)).rejects.toThrow(/different workspace file type/u)
    expect(await readFile(join(target, 'z.txt', 'keep'), 'utf8')).toBe('inside')
    expect(await readFile(join(target, 'a.txt'), 'utf8')).toBe('old a')
  })

  it('rejects an archive or target whose required assistant record folder is a file', async () => {
    const zip = join(output, 'Records.zip')
    await writeFile(zip, fixture('.assistant/IM', 'not a directory'))
    await expect(importWorkspace(zip, target)).rejects.toThrow(/records directory/u)
    await writeFile(join(target, '.assistant'), 'original')
    await writeFile(zip, fixture('document.txt', 'new file'))
    await expect(importWorkspace(zip, target)).rejects.toThrow(/records directory/u)
    expect(await readdir(target)).toEqual(['.assistant'])
  })

  it('leaves the existing ZIP in place on export name collisions and rejects export inside its source', async () => {
    const target = join(output, 'Assistant.zip')
    await writeFile(target, 'original')
    await expect(exportWorkspace(source, output, { name: 'Assistant' })).rejects.toThrow(/already contains Assistant\.zip/u)
    expect(await readFile(target, 'utf8')).toBe('original')
    expect(await readdir(output)).toEqual(['Assistant.zip'])
    await expect(exportWorkspace(source, source, { name: 'Assistant' })).rejects.toThrow(/outside/u)
  })
})
