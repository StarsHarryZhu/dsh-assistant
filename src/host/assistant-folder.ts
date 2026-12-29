/**
 * The workspace's `.assistant/` folder, which holds everything the assistant
 * keeps for itself (the user's choice, 2026-12-13): the schedule, the task
 * board, the profile, the persona, memos, lists, logs, project records, the chat
 * inbox `IM/`, and `temp/`. It is made with the assistant, and made again,
 * silently, whenever it is found missing (the heartbeat looks each minute, the
 * policy before each model step), so a folder the user deleted by accident comes
 * back before the model next works. What it held is gone with it.
 *
 * Assistants from earlier versions kept these files in the workspace itself;
 * {@link moveIntoAssistantFolder} moves them in once.
 * @module dsh-assisstant/host/assistant-folder
 */

import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, rmSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, readOptionalText, writeJson } from './files.ts'
import { ASSISTANT_FOLDER, CALENDAR_FILE, INBOX_FOLDER, OLD_CALENDAR_FILE, PROFILE_FILE, OLD_TASKS_FILE, TEMP_FOLDER } from '../shared/files.ts'
import { scheduleForChange } from './records/calendar.ts'
import { LISTS_FOLDER } from './records/lists.ts'
import { LOGS_FOLDER } from './records/logs.ts'
import { MEMO_FILE } from './records/memos.ts'
import { PERSONA_FILE } from './records/persona.ts'
import { PROJECTS_FOLDER } from './records/projects.ts'

/** The chat app whose inbox the folder holds. */
export const WECHAT_FOLDER = 'WeChat'

/** The folders made inside the assistant folder, relative to it. */
export const ASSISTANT_SUBFOLDERS: readonly string[] = [join(INBOX_FOLDER, WECHAT_FOLDER), TEMP_FOLDER, LISTS_FOLDER, LOGS_FOLDER, PROJECTS_FOLDER]

/** @returns the assistant folder of a workspace. */
export function assistantFolder(cwd: string): string {
  return join(cwd, ASSISTANT_FOLDER)
}

/**
 * Make the assistant folder and its subfolders where any is missing.
 * @param cwd - the workspace.
 * @returns whether anything had to be made; false when the workspace itself is gone.
 */
export function ensureAssistantFolder(cwd: string): boolean {
  if (!existsSync(cwd)) return false
  const root = assistantFolder(cwd)
  let made = false
  for (const folder of ['', INBOX_FOLDER, ...ASSISTANT_SUBFOLDERS]) {
    const path = join(root, folder)
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (entry?.isDirectory()) continue
    if (entry) throw new Error(`Expected a plain directory at ${path}`)
    mkdirSync(path, { recursive: true })
    made = true
  }
  return made
}

/** What a move did, for the log. */
export interface MoveOutcome {
  /** Paths from the workspace that moved. */
  readonly moved: readonly string[]
  /** Paths left where they were, because the assistant folder already had something by that name. */
  readonly kept: readonly string[]
}

/** The files earlier versions kept in the workspace itself, moved to the same name in the assistant folder. */
const ROOT_FILES = [CALENDAR_FILE, OLD_TASKS_FILE, PROFILE_FILE, PERSONA_FILE, MEMO_FILE, `${OLD_CALENDAR_FILE}.migrated`]

/** Folders whose Markdown files move to the folder of the same name inside the assistant folder; anything else in them stays. */
const ROOT_RECORD_FOLDERS = [LISTS_FOLDER, LOGS_FOLDER, PROJECTS_FOLDER]

/** Finder's view settings, which never keep a folder from being empty. */
const FINDER_FILE = '.DS_Store'

/** Only the old schedule pictures and timestamped downloads are ours. */
export function inboxDownload(name: string): boolean {
  return /^\d{8}-\d{6}-.+$/u.test(name)
}

export function temporaryAsset(name: string): boolean {
  return /^日程-\d{4}-\d{2}-\d{2}\.png$/u.test(name) || /^\d{8}-\d{6}-(?:image|file|voice|video)(?:-\d+)?\.[a-z0-9]+$/iu.test(name)
}

export function legacyDdl(text: string): boolean {
  return /^# DDL\s*$/mu.test(text) && /^## (?:待完成|已完成)\s*$/mu.test(text)
}

function recordMatches(file: string, name: string, text: string): boolean {
  switch (file) {
    case CALENDAR_FILE:
      try { scheduleForChange(text); return true } catch { return false }
    case OLD_TASKS_FILE: return text.startsWith('# 任务\n') && /^> (?:助理|小帮手)维护/mu.test(text)
    case PROFILE_FILE: return text.startsWith('# Profile\n') && /^- Time zone:/mu.test(text)
    case PERSONA_FILE: return text.startsWith('# Persona\n') && text.includes('## Adjustable')
    case MEMO_FILE: return text.startsWith('# Memos\n')
    case `${OLD_CALENDAR_FILE}.migrated`: return legacyDdl(text)
    case LISTS_FOLDER: return text.startsWith(`# ${name}\n`) && /^- \[[ xX]\] /mu.test(text)
    case LOGS_FOLDER: return text.startsWith(`# ${name}\n`) && /^- \d{4}-\d\d-\d\d \d\d:\d\d · /mu.test(text)
    case PROJECTS_FOLDER: return text.startsWith('# ') && text.includes('\n- Goal:') && text.includes('\n## To-do\n') && text.includes('\n## Notes\n')
    default: return false
  }
}

/**
 * Move what an assistant of an earlier version kept in the workspace into the
 * assistant folder. Nothing is overwritten: a file whose name is already taken
 * there stays where it was. Subfolders of `projects/`, where workers put their
 * documents, stay; so does every file that is not a record. A folder left empty
 * is removed.
 * @param cwd - the workspace.
 * @returns what moved and what stayed.
 */
export function moveIntoAssistantFolder(cwd: string): MoveOutcome {
  const moved: string[] = []
  const kept: string[] = []
  const root = assistantFolder(cwd)
  const move = (from: string, to: string, recognized: () => boolean): void => {
    const source = join(cwd, from)
    const target = join(root, to)
    if (lstatSync(target, { throwIfNoEntry: false })) {
      kept.push(from)
      return
    }
    if (!recognized()) return
    mkdirSync(join(target, '..'), { recursive: true })
    // An exclusive link on this workspace's filesystem cannot overwrite a concurrent file.
    linkSync(source, target)
    unlinkSync(source)
    moved.push(from)
  }
  const files = (folder: string): string[] => {
    const path = join(cwd, folder)
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return []
    return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isFile() && entry.name !== FINDER_FILE).map(entry => entry.name)
  }
  // Finder's own `.DS_Store` does not keep a folder: it is only the folder's view settings.
  const dropIfEmpty = (folder: string): void => {
    try {
      const left = readdirSync(join(cwd, folder))
      if (!left.every(name => name === FINDER_FILE)) return
      rmSync(join(cwd, folder, FINDER_FILE), { force: true })
      rmdirSync(join(cwd, folder))
    } catch {
      // Gone already, or not empty after all.
    }
  }

  for (const name of ROOT_FILES) {
    const path = join(cwd, name)
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) move(name, name, () => recordMatches(name, name, readOptionalText(path) ?? ''))
  }
  const transfer = (folder: string, destination: string, match: (name: string) => boolean): void => {
    const before = moved.length
    for (const name of files(folder)) move(join(folder, name), join(destination, name), () => match(name))
    if (moved.length > before) dropIfEmpty(folder)
  }
  for (const folder of ROOT_RECORD_FOLDERS) {
    transfer(folder, folder, name => name.endsWith('.md') && recordMatches(folder, name.slice(0, -3), readOptionalText(join(cwd, folder, name)) ?? ''))
  }
  if (lstatSync(join(cwd, INBOX_FOLDER), { throwIfNoEntry: false })?.isDirectory()) {
    const folder = join(INBOX_FOLDER, WECHAT_FOLDER)
    const before = moved.length
    transfer(folder, folder, inboxDownload)
    if (moved.length > before) dropIfEmpty(INBOX_FOLDER)
  }
  transfer('exports', TEMP_FOLDER, name => temporaryAsset(name) && !inboxDownload(name))
  transfer('temp', TEMP_FOLDER, temporaryAsset)
  return { moved, kept }
}

/**
 * Which assistants have their files in the assistant folder already, kept in
 * this package's data folder so the move from an earlier version's layout
 * happens once: a user's own `projects/plan.md` written later must never be
 * taken in.
 */
export class FolderLayout {
  private readonly done: Set<string>

  /** @param file - the JSON file that remembers the assistants. */
  constructor(private readonly file: string) {
    const ids = (readJson(file) as { laidOut?: unknown } | null | undefined)?.laidOut
    this.done = new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [])
  }

  /** @returns whether this assistant still has to be looked at. */
  pending(id: string): boolean {
    return !this.done.has(id)
  }

  /** Remember an assistant as laid out. */
  mark(id: string): void {
    if (this.done.has(id)) return
    writeJson(this.file, { laidOut: [...this.done, id].sort() })
    this.done.add(id)
  }
}
