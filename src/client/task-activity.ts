/**
 * The task board's tasks in the host's Session panel (the user's request,
 * 2026-12-13): in place of the host's 子智能体, one section for each of the
 * board's statuses (工作中, 未开始, 报错, 已完成), so each folds on its own
 * title (the user's choice, the same day), through the panel's own
 * `sessionPanelActivities` service. A section with no task is not drawn, and
 * any session but an assistant conversation reports none.
 *
 * The sections share one reading of `tasks.md`, done as the task board does it,
 * through the host's workspace file service, again every few seconds while the
 * panel holds the session. Archived tasks stay out. Each status takes the
 * panel's nearest one for its icon: working runs, not started waits, failed
 * fails, done is done; the hover card names the board's own status word, the
 * detail, and the worker. A task borrows its worker's navigation action from
 * the same session's hidden Subagents section. That keeps the host's parent
 * breadcrumb and conversation mode even for a nested worker.
 * @module dsh-assisstant/client/task-activity
 */

import { TASKS_FILE, inAssistantFolder } from '../shared/files.ts'
import { readPeople } from '../shared/settings.ts'
import { parseTasks } from '../shared/tasks.ts'
import type { TaskStatus } from '../shared/tasks.ts'
import { BOARD_REFRESH_MS, readFile } from './board.tsx'
import type { ConfigFormLike, PanelActivitiesLike, PanelActivityItem, PanelActivityStatus, PanelGotoAction, WorkspaceFilesLike } from './host.ts'
import { fallbackT } from './locales.ts'

/** A status the panel shows a section for. */
type GroupStatus = Exclude<TaskStatus, 'archived'>

/**
 * The sections, in the board's order, each with its id, its place (the host's
 * 上下文 card is 10, 子智能体 200), and the panel status of its rows.
 */
export const TASK_GROUPS: readonly { readonly status: GroupStatus; readonly id: string; readonly order: number; readonly panel: PanelActivityStatus }[] = [
  { status: 'working', id: 'dsh-assisstant-tasks-working', order: 190, panel: 'running' },
  { status: 'todo', id: 'dsh-assisstant-tasks-todo', order: 191, panel: 'waiting' },
  { status: 'error', id: 'dsh-assisstant-tasks-error', order: 192, panel: 'failed' },
  { status: 'done', id: 'dsh-assisstant-tasks-done', order: 193, panel: 'done' },
]

const NONE: readonly PanelActivityItem[] = []
type WorkerLinks = ReadonlyMap<string, PanelGotoAction>

/**
 * The panel's rows for one status of `tasks.md`.
 * @param text - the file, or undefined when there is none.
 * @param status - the section's status.
 * @param links - the host's navigation actions by full worker session id.
 * @returns a row for every task with that status.
 */
export function taskItems(text: string | undefined, status: GroupStatus, links: WorkerLinks): readonly PanelActivityItem[] {
  const panel = TASK_GROUPS.find(group => group.status === status)?.panel ?? 'inactive'
  const items = parseTasks(text).filter(task => task.status === status).map((task): PanelActivityItem => {
    const worker = task.worker === undefined ? [] : [fallbackT('board.tasks.worker', { id: task.worker.length > 14 ? `${task.worker.slice(0, 14)}…` : task.worker })]
    const action = task.worker === undefined ? undefined : links.get(task.worker)
    return {
      id: task.id,
      status: panel,
      text: task.title,
      ...(action === undefined ? {} : { action }),
      // Not started has no time worth counting; the others count from their last change.
      time: status === 'todo' ? null : task.at,
      details: {
        title: task.title,
        statusText: fallbackT(`board.status.${status}`),
        description: [...(task.detail === '' ? [] : task.detail.split('\n')), ...worker],
      },
    }
  })
  return items.length === 0 ? NONE : items
}

/** What the sections read. */
export interface TaskActivityDeps {
  readonly form: ConfigFormLike
  /** The live `ctx.remote.workspaceFiles`. */
  files(): WorkspaceFilesLike | undefined
}

/** One session's `tasks.md` as last read, shared by the sections. */
interface Reader {
  /** Whether a reading has finished; until then the sections show nothing. */
  loaded: boolean
  text: string | undefined
  busy: boolean
  links: WorkerLinks
  stopLinks?: () => void
  readonly listeners: Set<() => void>
  timer?: ReturnType<typeof setInterval>
}

/** Share one subscription across the four sections. The hub also reports our
 * own rows, so only changes to native worker navigation can invalidate them. */
function watchWorkerLinks(items: NonNullable<PanelActivitiesLike['items']>, sessionId: string, reader: Reader): () => void {
  let previous: readonly Pick<PanelActivityItem, 'id' | 'action'>[] | undefined
  const update = (): boolean => {
    const rows = items.getSnapshot().get(sessionId)?.get('subagents')
    if (rows === previous) return false
    previous = rows
    const links = new Map<string, PanelGotoAction>()
    for (const row of rows ?? NONE) {
      if (row.action?.kind === 'goto') links.set(row.id, row.action)
    }
    // Running workers update their timings and usage without changing the handler.
    if (links.size === reader.links.size && [...links].every(([id, action]) => reader.links.get(id)?.onClick === action.onClick)) return false
    reader.links = links
    return true
  }
  update()
  return items.subscribe(() => {
    if (update()) for (const listener of reader.listeners) listener()
  })
}

/**
 * Register the sections.
 * @param activities - the host's `sessionPanelActivities`.
 * @param deps - the assistant list and the file service.
 * @returns the disposer.
 */
export function registerTaskActivity(activities: PanelActivitiesLike, deps: TaskActivityDeps): () => void {
  const readers = new Map<string, Reader>()

  const read = async (sessionId: string, reader: Reader): Promise<void> => {
    const show = (text: string | undefined): void => {
      if (readers.get(sessionId) !== reader) return
      if (reader.loaded && text === reader.text) return
      // Wait for the file read so the panel has finished mounting its activities.
      if (text !== undefined && reader.stopLinks === undefined && activities.items !== undefined) {
        reader.stopLinks = watchWorkerLinks(activities.items, sessionId, reader)
      }
      reader.loaded = true
      reader.text = text
      for (const listener of reader.listeners) listener()
    }
    const service = deps.files()
    const assistant = readPeople(deps.form.getSnapshot().value?.people).some(person => person.sessionId === sessionId)
    if (!assistant || service === undefined) {
      show(undefined)
      return
    }
    if (reader.busy) return
    reader.busy = true
    try {
      show(await readFile(service, sessionId, inAssistantFolder(TASKS_FILE)))
    } catch {
      // Keep what was shown; the next reading may succeed.
    } finally {
      reader.busy = false
    }
  }

  const subscribe = (sessionId: string, listener: () => void): (() => void) => {
    let reader = readers.get(sessionId)
    if (reader === undefined) {
      const created: Reader = { loaded: false, text: undefined, busy: false, links: new Map(), listeners: new Set() }
      reader = created
      readers.set(sessionId, created)
      void read(sessionId, created)
      created.timer = setInterval(() => { void read(sessionId, created) }, BOARD_REFRESH_MS)
    }
    const held = reader
    held.listeners.add(listener)
    return () => {
      held.listeners.delete(listener)
      if (held.listeners.size > 0 || readers.get(sessionId) !== held) return
      clearInterval(held.timer)
      held.stopLinks?.()
      readers.delete(sessionId)
    }
  }

  const disposers = TASK_GROUPS.map(group => activities.register({
    id: group.id,
    order: group.order,
    showOnIsland: false,
    title: () => fallbackT(`panel.tasks.${group.status}`),
    observe: (sessionId: string) => {
      let links: WorkerLinks | undefined
      let seen: string | undefined
      let items = NONE
      return {
        getSnapshot: () => {
          const reader = readers.get(sessionId)
          if (reader === undefined || !reader.loaded) return NONE
          if (links !== reader.links || reader.text !== seen) {
            links = reader.links
            seen = reader.text
            items = taskItems(seen, group.status, links)
          }
          return items
        },
        subscribe: (listener: () => void) => subscribe(sessionId, listener),
      }
    },
  }))

  return () => {
    for (const dispose of disposers) dispose()
    for (const reader of readers.values()) {
      clearInterval(reader.timer)
      reader.stopLinks?.()
    }
    readers.clear()
  }
}
