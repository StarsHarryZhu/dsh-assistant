/**
 * Edits of `tasks.json`, the task board: the assistant's (`task_set`), the
 * host's as a task's worker works and ends (`host/task-status.ts`), and the
 * user's from the board (ignore, archive, restore, delete). Pure: text in, text out.
 * The format is `shared/tasks.ts`'s.
 *
 * A finished or failed task is the user's. The host expires completed tasks
 * after the assistant's retention period. Archived tasks stay. Whether a
 * task with a worker is working, done, or failed follows that worker (the
 * user's choice, 2026-12-11); the assistant sets only `todo`.
 * @module dsh-assisstant/host/records/tasks
 */

import { MAX_TASK_DETAIL, decodeTasks, newTaskId, parseTasks, taskDetail, taskIdOf, taskTitle, writeTasks } from '../../shared/tasks.ts'
import type { Task } from '../../shared/tasks.ts'
import type { BoardRequest } from '../../shared/settings.ts'

/** Require a lossless read before any change, including background updates. */
export function tasksForChange(text: string | undefined): Task[] {
  const tasks = decodeTasks(text)
  if (!tasks) throw new Error('Cannot safely update tasks.json. Check its version, fields and duplicate IDs. The original file was left intact.')
  return tasks
}

/** Expiry is measured from completion or dismissal. Never rewrite an unchanged board. */
export function pruneCompletedTasks(text: string | undefined, days: number, now: number): string | undefined {
  if (text === undefined || !Number.isInteger(days) || days <= 0 || !Number.isFinite(now)) return
  const tasks = tasksForChange(text)
  const cutoff = now - days * 86_400_000
  const kept = tasks.filter(task => task.status !== 'done' || task.at > cutoff)
  return kept.length === tasks.length ? undefined : writeTasks(kept)
}

/** What the assistant asks of the board. */
export interface TaskEdit {
  readonly action: 'add' | 'change' | 'remove'
  /** The task, by its id ("#a1b2") or title; for change and remove. */
  readonly match?: string | undefined
  readonly title?: string | undefined
  readonly detail?: string | undefined
  /** Back to not started; the other statuses follow the worker. */
  readonly status?: 'todo' | undefined
  /** The worker's session id; an empty string clears it. */
  readonly worker?: string | undefined
}

/** Where a worker stands, as the host follows it. */
export interface WorkState {
  readonly status: 'working' | 'done' | 'error'
  /** For a failed worker: why, in the user's language, shown at the end of the task's detail. */
  readonly note?: string
}

/** How the line the host adds to a failed task's detail starts. */
export const ERROR_LINE = '错误：'

/**
 * A task as its worker's state leaves it: working, done, or failed with the
 * reason as the last line of its detail; an earlier reason goes.
 * @param task - a task that is not archived.
 * @param state - its worker's state.
 * @param now - the current instant.
 * @returns the task.
 */
export function followWorker(task: Task, state: WorkState, now: number): Task {
  const { failed: _failed, ...rest } = task
  const kept = task.detail.split('\n').filter(line => !line.startsWith(ERROR_LINE)).join('\n')
  const reason = state.status === 'error' && state.note !== undefined && state.note !== '' ? taskDetail(`${ERROR_LINE}${state.note}`) : ''
  const room = MAX_TASK_DETAIL - [...reason].length - 1
  const detail = reason === '' ? kept : [[...kept].slice(0, Math.max(0, room)).join(''), reason].filter(part => part !== '').join('\n')
  return { ...rest, status: state.status, detail, at: now }
}

/** What the user asks of the board. */
export type BoardAction = BoardRequest['action']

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
 * Apply the assistant's edit. A task given a worker follows that worker at once:
 * working, or done or failed when the host has already seen it end.
 * @param text - the file, undefined when absent.
 * @param edit - the edit.
 * @param now - the current instant.
 * @param random - a source of numbers in [0, 1), for a new id.
 * @param stateOf - where a worker stands, when the host has seen it.
 * @returns the outcome.
 */
export function editTasks(text: string | undefined, edit: TaskEdit, now: number, random?: () => number, stateOf: (worker: string) => WorkState | undefined = () => undefined): TaskResult {
  const tasks = tasksForChange(text)
  const detail = edit.detail === undefined ? undefined : taskDetail(edit.detail)
  const cut = edit.detail !== undefined && [...edit.detail.trim()].length > MAX_TASK_DETAIL
  const worker = edit.worker?.trim()
  if (edit.action === 'add') {
    const title = taskTitle(edit.title ?? '')
    if (title === '') return { ok: false, message: 'A new task needs a title.' }
    const planned: Task = {
      id: newTaskId(new Set(tasks.map(entry => entry.id)), random),
      title,
      status: 'todo',
      ...(worker === undefined || worker === '' ? {} : { worker }),
      detail: detail ?? '',
      at: now,
    }
    const task = planned.worker === undefined ? planned : followWorker(planned, stateOf(planned.worker) ?? { status: 'working' }, now)
    return { ok: true, text: writeTasks([...tasks, task]), task, cut }
  }
  const found = find(tasks, edit.match)
  if (typeof found === 'string') return { ok: false, message: found }
  if (found.status === 'archived') return { ok: false, message: `#${found.id} "${found.title}" was archived by the user; leave it as it is.` }
  if (found.ignored) return { ok: false, message: `#${found.id} was dismissed by the user. Leave it in Done.` }
  if (edit.action === 'remove') {
    if (found.status === 'done' || found.status === 'error') {
      return { ok: false, message: `#${found.id} "${found.title}" ${found.status === 'done' ? 'is done' : 'failed'}, and only the user manages finished tasks on the board; leave it.` }
    }
    return { ok: true, text: writeTasks(tasks.filter(task => task.id !== found.id)), task: found, cut: false }
  }
  const title = edit.title === undefined ? found.title : taskTitle(edit.title)
  if (title === '') return { ok: false, message: 'The title cannot be empty.' }
  const { worker: _old, ...rest } = found
  const kept = worker === undefined ? found.worker : worker === '' ? undefined : worker
  const base: Task = {
    ...rest,
    title,
    // A task that loses its worker is not worked on any more.
    status: edit.status ?? (kept === undefined && found.status === 'working' ? 'todo' : found.status),
    ...(kept === undefined ? {} : { worker: kept }),
    detail: detail ?? found.detail,
    // Cosmetic edits must not restart the completed-task retention window.
    at: found.status === 'done' && edit.status === undefined ? found.at : now,
  }
  const handed = kept !== undefined && kept !== found.worker && edit.status === undefined
  const changed = handed ? followWorker(base, stateOf(kept) ?? { status: 'working' }, now) : base
  return { ok: true, text: writeTasks(tasks.map(task => (task.id === found.id ? changed : task))), task: changed, cut }
}

/**
 * Apply the user's action from the board.
 * @param text - the file, undefined when absent.
 * @param action - ignore a failure, archive, restore, or delete.
 * @param id - the task's id.
 * @param now - when the user dismissed a failure.
 * @returns the new text, or undefined when there is nothing to do.
 */
export function boardAction(text: string | undefined, action: BoardAction, id: string, now = Date.now()): string | undefined {
  const tasks = tasksForChange(text)
  const task = tasks.find(entry => entry.id === id)
  if (task === undefined) return undefined
  if (action === 'ignore') {
    if (task.status !== 'error') return undefined
    return writeTasks(tasks.map(entry => entry.id === id ? { ...entry, status: 'done', ignored: true, at: now } : entry))
  }
  if (action === 'delete') return writeTasks(tasks.filter(entry => entry.id !== id))
  if (action === 'archive') {
    if (task.status !== 'done' && task.status !== 'error') return undefined
    const archived: Task = { ...task, status: 'archived', ...(task.status === 'error' ? { failed: true as const } : {}) }
    return writeTasks(tasks.map(entry => (entry.id === id ? archived : entry)))
  }
  if (task.status !== 'archived') return undefined
  const { failed, ...rest } = task
  return writeTasks(tasks.map(entry => (entry.id === id ? { ...rest, status: failed === true ? 'error' : 'done' } : entry)))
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
  const failed = tasks.filter(task => task.status === 'error')
  const done = tasks.filter(task => task.status === 'done').length
  const list = (some: readonly Task[], line: (task: Task) => string): string => {
    const more = some.length - MAX_LISTED
    return `${some.slice(0, MAX_LISTED).map(task => `- ${line(task)}`).join('\n')}${more > 0 ? `\n- and ${more} more` : ''}`
  }
  const reason = (task: Task): string => {
    const line = task.detail.split('\n').find(entry => entry.startsWith(ERROR_LINE))
    return line === undefined ? '' : `: ${line.slice(ERROR_LINE.length)}`
  }
  const parts = [
    open.length === 0 ? 'No task on the board is open.' : `Open on the board:\n${list(open, taskLine)}`,
    failed.length === 0 ? '' : `Failed (retry with a new worker, or tell the user; the user may dismiss them):\n${list(failed, task => `${taskLine(task)}${reason(task)}`)}`,
    done === 0 ? '' : `${done} done task${done === 1 ? '' : 's'} stay${done === 1 ? 's' : ''} on the board.`,
  ]
  return parts.filter(part => part !== '').join('\n')
}
