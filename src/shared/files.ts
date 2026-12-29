/**
 * Where the assistant keeps its own files in a workspace: everything it
 * maintains lives in the workspace's `.assistant/` folder (the user's choice,
 * 2026-12-13), and the rest of the workspace is the user's. The host writes these
 * files through the record tools, and the task board reads them through the
 * host's workspace file service. The names below are relative to the assistant
 * folder unless they say otherwise; {@link inAssistantFolder} gives a name's
 * path from the workspace.
 * @module dsh-assisstant/shared/files
 */

/** The folder in every workspace that holds what the assistant keeps for itself, made with the assistant and again whenever it is missing. */
export const ASSISTANT_FOLDER = '.assistant'

/** The schedule, with repeating items, undated to-dos, and each item's reminders: kept only by the schedule tools. */
export const CALENDAR_FILE = 'schedule.json'

/** The Markdown schedule earlier versions wrote, in the workspace itself: moved into {@link CALENDAR_FILE} once, and kept beside it as `ddl.md.migrated`. */
export const OLD_CALENDAR_FILE = 'ddl.md'

/** Short-lived files: pictures the assistant makes for the user, such as the week's schedule, kept a few days. Earlier versions called it `exports/`. */
export const TEMP_FOLDER = 'temp'

/** What the assistant knows about its user, the time zone and birthday among it. */
export const PROFILE_FILE = 'profile.md'

/** The task board: the work handed to workers, kept by the assistant conversation. */
export const TASKS_FILE = 'tasks.json'
export const OLD_TASKS_FILE = 'tasks.md'

/** The chat inbox, `IM/<app>/`, where what the user sends from a chat app lands. */
export const INBOX_FOLDER = 'IM'

/**
 * @param name - a name relative to the assistant folder.
 * @returns its path from the workspace, with forward slashes: `.assistant/schedule.json`.
 */
export function inAssistantFolder(name: string): string {
  return `${ASSISTANT_FOLDER}/${name}`
}

/** The picker normally supplies an absolute path. Host validation also resolves links. */
export function containsFolder(parent: string, child: string): boolean {
  const clean = (path: string): string => path.replaceAll('\\', '/').replace(/\/+$/u, '')
  const root = clean(parent)
  const candidate = clean(child)
  return candidate === root || candidate.startsWith(`${root}/`)
}

export function foldersOverlap(a: string, b: string): boolean {
  return containsFolder(a, b) || containsFolder(b, a)
}
