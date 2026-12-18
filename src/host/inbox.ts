/**
 * The chat inbox: the folder `IM/<app>/` in the workspace's assistant folder
 * (`.assistant/IM/WeChat/`), where what the user sends from a chat app lands
 * (im-robot saves it there), kept for the days the assistant's settings say and
 * then removed. Nobody works on a file in place: whoever needs one copies it out
 * to a folder of the workspace first, so the inbox can be cleared without
 * losing work. The assistant folder's `temp/` (pictures the assistant made, and
 * chat files from before the inbox existed) is copied out the same way.
 * Earlier versions kept the inbox in the workspace itself; their paths, which
 * older messages still show, are read as the new ones.
 * @module dsh-assisstant/host/inbox
 */

import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { within } from './files.ts'
import { ASSISTANT_FOLDER, INBOX_FOLDER, TEMP_FOLDER } from '../shared/files.ts'
import { WECHAT_FOLDER } from './assistant-folder.ts'

export { INBOX_FOLDER }

/** The workspace folders earlier versions kept chat files and pictures in, and where each now is in the assistant folder. */
const LEGACY_FOLDERS: Readonly<Record<string, string>> = { [INBOX_FOLDER]: INBOX_FOLDER, temp: TEMP_FOLDER, exports: TEMP_FOLDER }

const DAY_MS = 86_400_000

/** @returns WeChat's inbox folder in a workspace. */
export function wechatFolder(cwd: string): string {
  return join(cwd, ASSISTANT_FOLDER, INBOX_FOLDER, WECHAT_FOLDER)
}

/** @returns whether `path` lies strictly inside `folder`. */
function inside(folder: string, path: string): boolean {
  const rest = relative(folder, path)
  return rest !== '' && !rest.startsWith('..') && !isAbsolute(rest)
}

/**
 * Where a file named in a message is now: a path from the workspace or a full
 * path, as the assistant folder has it or as an earlier version wrote it, or a
 * bare name in WeChat's inbox.
 * @param root - the workspace folder.
 * @param file - the file as named.
 * @returns its full path.
 */
export function inboxPath(root: string, file: string): string {
  const relativePath = isAbsolute(file) ? relative(root, resolve(file)) : file
  if (relativePath.startsWith('..') || isAbsolute(relativePath)) return resolve(file)
  const [first = '', ...rest] = relativePath.split(/[/\\]/u)
  if (first === ASSISTANT_FOLDER) return resolve(root, relativePath)
  const now = LEGACY_FOLDERS[first]
  if (now !== undefined && rest.length > 0) return resolve(root, ASSISTANT_FOLDER, now, ...rest)
  return isAbsolute(file) ? resolve(file) : resolve(wechatFolder(root), file)
}

/**
 * Remove the files in a chat folder older than `keepDays`, by when they were
 * saved. Only plain files directly in the folder go; links and folders stay.
 * @param folder - one chat app's inbox folder.
 * @param keepDays - days to keep; 0 keeps everything.
 * @param now - epoch milliseconds.
 * @returns how many files were removed.
 */
export function pruneOldFiles(folder: string, keepDays: number, now: number, owns: (name: string) => boolean = () => true): number {
  if (!(keepDays > 0) || !lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return 0
  const cutoff = now - keepDays * DAY_MS
  let removed = 0
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isFile() || !owns(entry.name)) continue
    const path = join(folder, entry.name)
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.mtimeMs >= cutoff) continue
    unlinkSync(path)
    removed += 1
  }
  return removed
}

/**
 * The name a copy gets: the name the file was sent with, without the time the
 * inbox put in front, unless that leaves only a generic name (`image.jpg`).
 * @param saved - the name in the inbox.
 * @returns the copy's name.
 */
export function copyName(saved: string): string {
  const sent = saved.replace(/^\d{8}-\d{6}-/u, '')
  return sent === '' || /^(?:image|file|voice|video)(?:-\d+)?\.[a-z0-9]+$/iu.test(sent) ? saved : sent
}

/** A copy's result, for the model. */
export interface CopyOutcome {
  ok: boolean
  message: string
}

/**
 * Copy a file out of the chat inbox (or the assistant folder's `temp/`) into a
 * folder of the workspace, or of a standard workspace the assistant took over,
 * under a free name. The original stays for the inbox's own clean-up.
 * @param root - the workspace folder.
 * @param file - the file: its path from the workspace, its full path, or its name in WeChat's inbox.
 * @param to - a folder inside the workspace and outside the assistant folder, or by its full path inside a taken-over workspace; created when missing.
 * @param others - the standard workspaces the assistant took over, as real folders.
 * @returns where the copy went, or why there is none.
 */
export function copyFromInbox(root: string, file: string, to: string, others: readonly string[] = []): CopyOutcome {
  const assistant = resolve(root, ASSISTANT_FOLDER)
  const inbox = resolve(assistant, INBOX_FOLDER)
  const temp = resolve(assistant, TEMP_FOLDER)
  const shown = `${ASSISTANT_FOLDER}/${INBOX_FOLDER}/`
  const source = inboxPath(root, file)
  if (!inside(inbox, source) && !inside(temp, source)) {
    return { ok: false, message: `Only files in ${shown} (or ${ASSISTANT_FOLDER}/${TEMP_FOLDER}/) are copied with this tool. A file elsewhere in the workspace can be used where it is.` }
  }
  if (!existsSync(source) || !statSync(source).isFile()) {
    return { ok: false, message: `There is no file ${relative(root, source)}. Files in ${shown} are removed after the days the settings keep them; ask the user to send it again.` }
  }
  const realRoot = realpathSync(root)
  const records = join(realRoot, ASSISTANT_FOLDER)
  const realSource = realpathSync(source)
  if (![INBOX_FOLDER, TEMP_FOLDER].some(name => inside(join(records, name), realSource))) {
    return { ok: false, message: 'The source must be a file in the assistant inbox or temporary folder.' }
  }
  const folder = isAbsolute(to) ? resolve(to) : resolve(root, to)
  const allowed = [resolve(root), ...others]
  const where = others.length === 0 ? 'the workspace' : 'the workspace or a standard workspace you took over'
  if (!allowed.some(base => folder === base || inside(base, folder))) return { ok: false, message: `The target must be a folder inside ${where}, such as projects/装修 or files.` }
  if (folder === assistant || inside(assistant, folder)) return { ok: false, message: `The target must be outside ${ASSISTANT_FOLDER}/: that folder is the assistant's own, and its inbox is cleared on its own.` }
  // Check the nearest existing ancestor before creating subfolders through a link.
  const allowedReal = (real: string) => !within(records, real) && [realRoot, ...others].some(base => within(base, real))
  let parent = folder
  while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent)
  if (!allowedReal(realpathSync(parent))) return { ok: false, message: `The target must be a folder inside ${where}.` }
  mkdirSync(folder, { recursive: true })
  if (!allowedReal(realpathSync(folder))) return { ok: false, message: `The target must be a folder inside ${where}.` }
  const name = copyName(basename(source))
  const extension = extname(name)
  const base = name.slice(0, name.length - extension.length)
  let target = join(folder, name)
  for (let index = 1; existsSync(target); index += 1) target = join(folder, `${base}-${index}${extension}`)
  copyFileSync(source, target, constants.COPYFILE_EXCL)
  const shownTarget = inside(resolve(root), target) ? relative(root, target) : target
  return { ok: true, message: `Copied to ${shownTarget}. Work on that copy, never on the file in ${ASSISTANT_FOLDER}/.` }
}
