/**
 * Edits of `tasks.md`, the task board: the assistant conversation's (`task_set`)
 * and the user's from the board (archive, restore, delete). Pure: text in, text
 * out. The format is `shared/tasks.ts`'s.
 *
 * A finished task is the user's (the user's choice, 2026-12-07): the
 * conversation may reopen it, but only the user archives or deletes it, and an
 * archived one is left alone.
 * @module dsh-assisstant/host/records/tasks
 */

import { MAX_TASK_DETAIL, newTaskId, parseTasks, taskDetail, taskIdOf, taskTitle, writeTasks } from '../../shared/tasks.ts'
import type { Task } from '../../shared/tasks.ts'

/** What the conversation asks of the board. */
export interface TaskEdit {
  readonly action: 'add' | 'change' | 'remove'
  /** The task, by its id ("#a1b2") or title; for change and remove. */
  readonly match?: string | undefined
  readonly title?: string | undefined
  readonly detail?: string | undefined
  readonly status?: 'todo' | 'working' | 'done' | undefined
  /** The worker's session id; an empty string clears it. */
  readonly worker?: string | undefined
}

/** What the user asks of the board. */
export type BoardAction = 'archive' | 'unarchive' | 'delete'

/** The outcome: the new text and the task touched, or why not. */
export type TaskResult =
  | { readonly ok: true; readonly text: string; readonly task: Task; readonly cut: boolean }
  | { readonly ok: false; readonly message: string }

/** How many candidates an unclear match lists. */
const MAX_CANDIDATES = 10

/** How many open tasks a result or the context lists. */
const MAX_LISTED = 20

/** @returns the task a reference names, or why none or several. */
function find(tasks: readonly Task[], match: string | undefined): Task | string {
  const reference = (match ?? '').trim()
  if (reference === '') return 'Say which task: its id, such as #a1b2, or its title.'
  const id = taskIdOf(reference)
  const byId = id === undefined ? undefined : tasks.find(task => task.id === id)
  if (byId !== undefined) return byId
  const wanted = reference.toLowerCase()
  const exact = tasks.filter(task => task.title.toLowerCase() === wanted)
  const found = exact.length > 0 ? exact : tasks.filter(task => task.title.toLowerCase().includes(wanted))
  if (found.length === 1) return found[0] as Task
  const list = (some: readonly Task[]): string => some.slice(0, MAX_CANDIDATES).map(task => `#${task.id} "${task.title}" (${task.status})`).join(', ')
  if (found.length === 0) return `No task matches "${reference}".${tasks.length === 0 ? ' The board is empty.' : ` There are: ${list(tasks)}.`}`
  return `Several tasks match "${reference}": ${list(found)}. Call again with the id.`
}

/**
 * Apply the conversation's edit.
 * @param text - the file, undefined when absent.
 * @param edit - the edit.
 * @param now - the current instant.
 * @param random - a source of numbers in [0, 1), for a new id.
 * @returns the outcome.
 */
export function editTasks(text: string | undefined, edit: TaskEdit, now: number, random?: () => number): TaskResult {
  const tasks = parseTasks(text)
  const detail = edit.detail === undefined ? undefined : taskDetail(edit.detail)
  const cut = edit.detail !== undefined && [...edit.detail.trim()].length > MAX_TASK_DETAIL
  const worker = edit.worker?.trim()
  if (edit.action === 'add') {
    const title = taskTitle(edit.title ?? '')
    if (title === '') return { ok: false, message: 'A new task needs a title.' }
    const task: Task = {
      id: newTaskId(new Set(tasks.map(entry => entry.id)), random),
      title,
      status: edit.status ?? (worker === undefined || worker === '' ? 'todo' : 'working'),
      ...(worker === undefined || worker === '' ? {} : { worker }),
      detail: detail ?? '',
      at: now,
    }
    return { ok: true, text: writeTasks([...tasks, task]), task, cut }
  }
  const found = find(tasks, edit.match)
  if (typeof found === 'string') return { ok: false, message: found }
  if (found.status === 'archived') return { ok: false, message: `#${found.id} "${found.title}" was archived by the user; leave it as it is.` }
  if (edit.action === 'remove') {
    if (found.status === 'done') return { ok: false, message: `#${found.id} "${found.title}" is done, and finished tasks are the user's to archive or delete on the task board; leave it.` }
    return { ok: true, text: writeTasks(tasks.filter(task => task.id !== found.id)), task: found, cut: false }
  }
  const title = edit.title === undefined ? found.title : taskTitle(edit.title)
  if (title === '') return { ok: false, message: 'The title cannot be empty.' }
  const { worker: _old, ...rest } = found
  const kept = worker === undefined ? found.worker : worker === '' ? undefined : worker
  const changed: Task = {
    ...rest,
    title,
    status: edit.status ?? found.status,
    ...(kept === undefined ? {} : { worker: kept }),
    detail: detail ?? found.detail,
    at: now,
  }
  return { ok: true, text: writeTasks(tasks.map(task => (task.id === found.id ? changed : task))), task: changed, cut }
}

/**
 * Apply the user's action from the board.
 * @param text - the file, undefined when absent.
 * @param action - archive (a done task), unarchive (an archived one), or delete (any).
 * @param id - the task's id.
 * @returns the new text, or undefined when there is nothing to do.
 */
export function boardAction(text: string | undefined, action: BoardAction, id: string): string | undefined {
  const tasks = parseTasks(text)
  const task = tasks.find(entry => entry.id === id)
  if (task === undefined) return undefined
  if (action === 'delete') return writeTasks(tasks.filter(entry => entry.id !== id))
  const from = action === 'archive' ? 'done' : 'archived'
  if (task.status !== from) return undefined
  return writeTasks(tasks.map(entry => (entry.id === id ? { ...entry, status: action === 'archive' ? 'archived' : 'done' } : entry)))
}

/** @returns one task as the model reads it: `#a1b2 working "查机票" (worker session-…)`. */
export function taskLine(task: Task): string {
  return `#${task.id} ${task.status} "${task.title}"${task.worker === undefined ? '' : ` (worker ${task.worker})`}`
}

/**
 * The board as the model reads it: what is not done yet, and how many are done.
 * @param text - the file, undefined when absent.
 * @returns plain English.
 */
export function openTasksText(text: string | undefined): string {
  const tasks = parseTasks(text)
  const open = tasks.filter(task => task.status === 'working' || task.status === 'todo')
  const done = tasks.filter(task => task.status === 'done').length
  const doneText = done === 0 ? '' : ` ${done} done task${done === 1 ? '' : 's'} stay${done === 1 ? 's' : ''} for the user to archive.`
  if (open.length === 0) return `No task on the board is open.${doneText}`
  const more = open.length - MAX_LISTED
  return `Open on the board:\n${open.slice(0, MAX_LISTED).map(task => `- ${taskLine(task)}`).join('\n')}${more > 0 ? `\n- and ${more} more` : ''}${doneText === '' ? '' : `\n${doneText.trim()}`}`
}
