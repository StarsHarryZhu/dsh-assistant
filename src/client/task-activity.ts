/**
 * The task board's tasks in the host's Session panel (the user's request,
 * 2026-12-13): a 任务 section right above the host's 子智能体, through the
 * panel's own `sessionPanelActivities` service, for assistant conversations
 * only; any other session reports nothing, so the panel draws no section.
 *
 * The section reads `tasks.md` as the task board does, through the host's
 * workspace file service, again every few seconds while the panel holds the
 * session. Archived tasks stay out. Each status takes the panel's nearest one:
 * working runs, not started waits, failed fails, done is done; the hover card
 * names the board's own status word, the detail, and the worker. The panel puts
 * the ongoing ones first and folds the rest, and the section stays off the
 * header's island, whose 子智能体 part already counts the same workers.
 * @module dsh-assisstant/client/task-activity
 */

import { TASKS_FILE, inAssistantFolder } from '../shared/files.ts'
import { readPeople } from '../shared/settings.ts'
import { parseTasks } from '../shared/tasks.ts'
import type { TaskStatus } from '../shared/tasks.ts'
import { BOARD_REFRESH_MS, readFile } from './board.tsx'
import type { ConfigFormLike, PanelActivitiesLike, PanelActivityItem, PanelActivityStatus, WorkspaceFilesLike } from './host.ts'
import { fallbackT } from './locales.ts'

/** The section's id and place: the host's 上下文 card is 10, 子智能体 200. */
export const TASK_ACTIVITY = { id: 'dsh-assisstant-tasks', order: 190 } as const

/** The panel's status for each of the board's, archived left out. */
const STATUS: Readonly<Record<Exclude<TaskStatus, 'archived'>, PanelActivityStatus>> = {
  working: 'running',
  todo: 'waiting',
  error: 'failed',
  done: 'done',
}

const NONE: readonly PanelActivityItem[] = []

/**
 * The panel's rows for `tasks.md`.
 * @param text - the file, or undefined when there is none.
 * @returns a row for every task not archived.
 */
export function taskItems(text: string | undefined): readonly PanelActivityItem[] {
  const items = parseTasks(text).flatMap((task): PanelActivityItem[] => {
    if (task.status === 'archived') return []
    const worker = task.worker === undefined ? [] : [fallbackT('board.tasks.worker', { id: task.worker.length > 14 ? `${task.worker.slice(0, 14)}…` : task.worker })]
    return [{
      id: task.id,
      status: STATUS[task.status],
      text: task.title,
      // Not started has no time worth counting; the others count from their last change.
      time: task.status === 'todo' ? null : task.at,
      details: {
        title: task.title,
        statusText: fallbackT(`board.status.${task.status}`),
        description: [...(task.detail === '' ? [] : task.detail.split('\n')), ...worker],
      },
    }]
  })
  return items.length === 0 ? NONE : items
}

/** What the section reads. */
export interface TaskActivityDeps {
  readonly form: ConfigFormLike
  /** The live `ctx.remote.workspaceFiles`. */
  files(): WorkspaceFilesLike | undefined
}

/**
 * Register the section.
 * @param activities - the host's `sessionPanelActivities`.
 * @param deps - the assistant list and the file service.
 * @returns the disposer.
 */
export function registerTaskActivity(activities: PanelActivitiesLike, deps: TaskActivityDeps): () => void {
  return activities.register({
    id: TASK_ACTIVITY.id,
    order: TASK_ACTIVITY.order,
    showOnIsland: false,
    title: () => fallbackT('panel.tasks'),
    observe: (sessionId: string) => {
      let items = NONE
      let text: string | undefined
      let busy = false
      let timer: ReturnType<typeof setInterval> | undefined
      const listeners = new Set<() => void>()
      const show = (next: readonly PanelActivityItem[]): void => {
        if (next === items) return
        items = next
        for (const listener of listeners) listener()
      }
      const read = async (): Promise<void> => {
        const service = deps.files()
        const assistant = readPeople(deps.form.getSnapshot().value?.people).some(person => person.sessionId === sessionId)
        if (!assistant || service === undefined) {
          text = undefined
          show(NONE)
          return
        }
        if (busy) return
        busy = true
        try {
          const next = await readFile(service, sessionId, inAssistantFolder(TASKS_FILE))
          if (next !== text || items === NONE) {
            text = next
            show(taskItems(next))
          }
        } catch {
          // Keep what was shown; the next read may succeed.
        } finally {
          busy = false
        }
      }
      return {
        getSnapshot: () => items,
        subscribe: (listener: () => void) => {
          listeners.add(listener)
          if (timer === undefined) {
            void read()
            timer = setInterval(() => { void read() }, BOARD_REFRESH_MS)
          }
          return () => {
            listeners.delete(listener)
            if (listeners.size > 0 || timer === undefined) return
            clearInterval(timer)
            timer = undefined
          }
        },
      }
    },
  })
}
