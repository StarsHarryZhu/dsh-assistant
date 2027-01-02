/**
 * Files the assistant sends to a chat app with its reply: only files inside
 * its workspace (the chat inbox included) or a standard workspace it took
 * over, checked after following links, so no path or link reaches outside
 * them; each a regular, non-empty file within what im-robot sends. im-robot
 * decides how each shows by its extension.
 * @module dsh-assisstant/host/outbound
 */

import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { ImDeliveryStatus } from './types.ts'

/** Largest file sent: im-robot's limit. */
export const MAX_OUTBOUND_FILE_BYTES = 100 * 1024 * 1024

/** Most files one reply carries. */
export const MAX_OUTBOUND_FILES = 9

/** How long an already-sent identical file stays blocked on automatic (non-user) turns. */
export const DUPLICATE_FILE_WINDOW_MS = 6 * 60 * 60_000

/** Largest file hashed in full for duplicate detection; larger files fall back to size + mtime. */
const MAX_FINGERPRINT_BYTES = 20 * 1024 * 1024

/** One requested file that was already sent or is still queued in the WeChat outbox. */
export interface DuplicateFile {
  /** Real absolute path of the requested file. */
  readonly path: string
  /** Current state of the existing delivery. */
  readonly state: 'sent' | 'queued' | 'held' | 'awaiting-message'
  /** When it was sent, when a held item is scheduled to go, or when it entered the outbox. */
  readonly at: number
}

/** The checked files, as absolute paths, or why none goes. */
export type OutboundFiles =
  | { readonly ok: true; readonly paths: readonly string[] }
  | { readonly ok: false; readonly message: string }

/** @returns the real path, or undefined when nothing is there. */
function realOf(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

/** @returns whether a real path is inside one of the real folders. */
function insideOne(folders: readonly string[], real: string): boolean {
  return folders.some(folder => real.startsWith(`${folder}${sep}`))
}

/**
 * Check the files a reply should carry.
 * @param root - the assistant's workspace.
 * @param files - paths relative to the workspace, or absolute inside it or a taken-over workspace.
 * @param others - the standard workspaces the assistant took over, as real folders.
 * @returns their real absolute paths, in order and without repeats, or one plain English reason for the model.
 */
export function outboundFiles(root: string, files: readonly string[], others: readonly string[] = []): OutboundFiles {
  if (files.length > MAX_OUTBOUND_FILES) return { ok: false, message: `At most ${MAX_OUTBOUND_FILES} files go with one reply. Send the rest in a later turn.` }
  const realRoot = realOf(root)
  if (realRoot === undefined) return { ok: false, message: 'The workspace folder is missing, so nothing was sent.' }
  const paths: string[] = []
  for (const file of files) {
    const given = file.trim()
    if (given === '') return { ok: false, message: 'A file path is empty.' }
    const full = isAbsolute(given) ? resolve(given) : resolve(root, given)
    const real = realOf(full)
    if (real === undefined) return { ok: false, message: `There is no file ${given} in the workspace.` }
    // A link inside the workspace may point out of it, so the check follows it.
    if (!insideOne([realRoot, ...others], real)) {
      return { ok: false, message: `${given} is outside the workspace${others.length === 0 ? '' : ' and the standard workspaces you took over'}. Only files in ${others.length === 0 ? 'the workspace' : 'them'} can be sent; ask the user to put it there.` }
    }
    const stats = statSync(real)
    if (!stats.isFile()) return { ok: false, message: `${given} is a folder, not a file.` }
    if (stats.size === 0) return { ok: false, message: `${given} is empty.` }
    if (stats.size > MAX_OUTBOUND_FILE_BYTES) return { ok: false, message: `${given} is over 100 MB, more than the chat app takes.` }
    if (!paths.includes(real)) paths.push(real)
  }
  return { ok: true, paths }
}

/** @returns how a sent file is named to the model: its path in the workspace, or its full path elsewhere. */
export function workspaceName(root: string, path: string): string {
  const realRoot = realOf(root) ?? root
  return path.startsWith(`${realRoot}${sep}`) ? relative(realRoot, path) : path
}

/** Content fingerprint matching im-robot's format (`sha256:<hex>` up to 20 MB, else `meta:<size>:<mtime>`). */
export function fileFingerprint(path: string): string | undefined {
  try {
    const stats = statSync(path)
    if (!stats.isFile()) return undefined
    if (stats.size <= MAX_FINGERPRINT_BYTES) {
      return `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`
    }
    return `meta:${stats.size}:${Math.trunc(stats.mtimeMs)}`
  } catch {
    return undefined
  }
}

/** Whether a queued or recent delivery entry represents the same file as `realPath` / `hash`. */
function matchesFile(
  entry: { readonly kind: 'text' | 'file'; readonly file?: string; readonly fileHash?: string },
  realPath: string,
  hash: string | undefined,
): boolean {
  if (entry.kind !== 'file') return false
  if (hash !== undefined && entry.fileHash !== undefined) return entry.fileHash === hash
  return entry.file === realPath
}

/**
 * Find requested files that are already queued in WeChat's outbox or were
 * recently sent with identical content. Used to guard automatic (non-user)
 * turns against duplicate resends while still allowing retries after failures
 * and modified files with a new hash.
 */
export function findDuplicateFiles(
  paths: readonly string[],
  delivery: ImDeliveryStatus | undefined,
  now = Date.now(),
): DuplicateFile[] {
  if (delivery === undefined || paths.length === 0) return []
  const duplicates: DuplicateFile[] = []
  for (const path of paths) {
    const hash = fileFingerprint(path)
    const queued = delivery.queued.find(entry => entry.kind === 'file' && (entry.file === path || matchesFile(entry, path, hash)))
    if (queued !== undefined) {
      if (delivery.awaitingMessage) {
        duplicates.push({ path, state: 'awaiting-message', at: queued.createdAt })
      } else if (queued.notBefore !== undefined && queued.notBefore > now) {
        duplicates.push({ path, state: 'held', at: queued.notBefore })
      } else {
        duplicates.push({ path, state: 'queued', at: queued.createdAt })
      }
      continue
    }
    const latest = delivery.recent.find(entry => matchesFile(entry, path, hash))
    if (latest !== undefined && latest.status === 'sent' && now - latest.at <= DUPLICATE_FILE_WINDOW_MS) {
      duplicates.push({ path, state: 'sent', at: latest.at })
    }
  }
  return duplicates
}
