/**
 * The file helpers the host modules share: reading a file that may be absent,
 * reading a JSON state file, replacing a file through a temporary one so a
 * crash never leaves half of it, and whether a path is a folder or inside it.
 * @module dsh-assisstant/host/files
 */

import { closeSync, constants, fstatSync, openSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, sep } from 'node:path'

/** @returns a file's text, or undefined when it cannot be read (absent, a folder, no permission). */
export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

/** Only absence permits creating a record. An unreadable file must never become an empty one. */
export function readOptionalText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** @returns a JSON file's value, or undefined when it cannot be read or is not JSON. */
export function readJson(path: string): unknown {
  const text = readText(path)
  if (text === undefined) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/**
 * Replace a file, creating its folder. The text goes to a temporary file beside
 * it first, named after this process, and is then renamed over it.
 * @throws when the folder or the file cannot be written.
 */
export function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, text)
  renameSync(temporary, path)
}

/** Replace a JSON file with a value, two-space indented and ending in a newline, as {@link writeText} does. */
export function writeJson(path: string, value: unknown): void {
  writeText(path, `${JSON.stringify(value, null, 2)}\n`)
}

/** @returns whether a path is the folder or inside it, by their spelling. */
export function within(folder: string, path: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`)
}

/** Preserve existing user text and never append through a symbolic or hard link. */
export function appendNotice(path: string, notice: string): void {
  const fd = openSync(path, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  try {
    const entry = fstatSync(fd)
    if (!entry.isFile() || entry.nlink !== 1) throw new Error('Expected a plain file at ' + path)
    const existing = readFileSync(fd, 'utf8')
    if (!existing.includes(notice.trimEnd())) writeFileSync(fd, (existing ? '\n\n' : '') + notice)
  } finally {
    closeSync(fd)
  }
}
