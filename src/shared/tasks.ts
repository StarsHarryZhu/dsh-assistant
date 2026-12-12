/**
 * The task board's file, `tasks.md`: the work the assistant hands to workers,
 * and read by the task board. The assistant adds its tasks and names the worker
 * of each; whether a task is working, done, or failed the host follows from
 * that worker (the user's choice, 2026-12-11). The user reads it, so the format words are
 * Chinese and titles and details are in the user's own words.
 *
 * Line format, one section per status:
 * `- [#a1b2] 标题 · 员工 session-… · 更新 2026-12-07T10:05Z`, a done task
 * ending `· 完成 <UTC>` instead and a failed one `· 报错 <UTC>`, which an
 * archived task keeps so that restoring it puts it back, then its details as lines
 * indented by two spaces. The id is the host's, four lowercase letters and
 * digits; the board refers to a task by it.
 * @module dsh-assisstant/shared/tasks
 */

/** Where a task stands. Only the user archives, and only what is done or failed. */
export type TaskStatus = 'todo' | 'working' | 'error' | 'done' | 'archived'

/** The statuses the assistant may set; the others follow the task's worker. */
export const MODEL_TASK_STATUSES = ['todo'] as const

/** One task. */
export interface Task {
  readonly id: string
  readonly title: string
  readonly status: TaskStatus
  /** The worker it was handed to, a session id. */
  readonly worker?: string
  /** What it is and how it stands, in the user's words; may span lines; empty when none. */
  readonly detail: string
  /** When it last changed, or for a done, failed, or archived task when it ended; epoch ms. */
  readonly at: number
  /** For an archived task: it had failed, so restoring it puts it back among the failed. */
  readonly failed?: true
}

/** The longest detail a task keeps, in characters. */
export const MAX_TASK_DETAIL = 600

/** Each status's section heading, in file order. */
export const TASK_SECTIONS: readonly (readonly [TaskStatus, string])[] = [
  ['working', '工作中'],
  ['todo', '未开始'],
  ['error', '报错'],
  ['done', '已完成'],
  ['archived', '已归档'],
]

const HEADER = '# 任务\n\n> 助理维护：交给员工的工作。已完成的任务可以在「任务看板」里归档或删除。\n'
/** A task's line; `小帮手` is what earlier versions wrote for 员工. */
const TASK_LINE = /^- \[#([a-z0-9]{4})\] (.+?)(?: · (?:员工|小帮手) (\S+))? · (更新|完成|报错) (\d{4}-\d{2}-\d{2}T\d{2}:\d{2})Z$/u
const ID = /^[a-z0-9]{4}$/u

/** @returns "YYYY-MM-DDTHH:MMZ". */
function utc(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16)}Z`
}

/** @returns the text on one line, with the field separator taken out. */
export function taskTitle(text: string): string {
  return text.replace(/\s+/gu, ' ').replaceAll(' · ', ' - ').trim()
}

/** @returns the detail's lines, trimmed, blank ones dropped, cut to the limit. */
export function taskDetail(text: string): string {
  const lines = text.split('\n').map(line => line.trim()).filter(line => line !== '')
  const joined = lines.join('\n')
  return [...joined].length <= MAX_TASK_DETAIL ? joined : `${[...joined].slice(0, MAX_TASK_DETAIL - 1).join('')}…`
}

/**
 * Parse `tasks.md`.
 * @param text - the file, or undefined when there is none.
 * @returns every well-formed task, in file order; other lines are skipped.
 */
export function parseTasks(text: string | undefined): Task[] {
  const tasks: { id: string; title: string; status: TaskStatus; worker?: string; detail: string[]; at: number; failed?: true }[] = []
  let status: TaskStatus | undefined
  let current: (typeof tasks)[number] | undefined
  const seen = new Set<string>()
  for (const raw of (text ?? '').split('\n')) {
    const heading = /^##\s+(.+?)\s*$/u.exec(raw)?.[1]
    if (heading !== undefined) {
      status = TASK_SECTIONS.find(([, name]) => name === heading)?.[0]
      current = undefined
      continue
    }
    const match = TASK_LINE.exec(raw.trimEnd())
    if (match !== null && status !== undefined) {
      const [, id, title, worker, word, time] = match as unknown as [string, string, string, string | undefined, string, string]
      const at = Date.parse(`${time}:00Z`)
      if (seen.has(id) || Number.isNaN(at) || title.trim() === '') {
        current = undefined
        continue
      }
      seen.add(id)
      current = { id, title: title.trim(), status, ...(worker === undefined ? {} : { worker }), detail: [], at, ...(status === 'archived' && word === '报错' ? { failed: true as const } : {}) }
      tasks.push(current)
      continue
    }
    if (current !== undefined && raw.startsWith('  ') && raw.trim() !== '') {
      current.detail.push(raw.trim())
      continue
    }
    if (raw.trim() !== '') current = undefined
  }
  return tasks.map(({ detail, ...task }) => ({ ...task, detail: detail.join('\n') }))
}

/**
 * Write `tasks.md`: every section, newest first within each.
 * @param tasks - the tasks.
 * @returns the file.
 */
export function writeTasks(tasks: readonly Task[]): string {
  const sections = TASK_SECTIONS.map(([status, name]) => {
    const lines = tasks
      .filter(task => task.status === status)
      .sort((a, b) => b.at - a.at)
      .flatMap((task) => {
        const worker = task.worker === undefined ? '' : ` · 员工 ${task.worker}`
        const when = task.status === 'error' || (task.status === 'archived' && task.failed === true) ? '报错'
          : task.status === 'done' || task.status === 'archived' ? '完成' : '更新'
        const detail = task.detail === '' ? [] : task.detail.split('\n').map(line => `  ${line}`)
        return [`- [#${task.id}] ${task.title}${worker} · ${when} ${utc(task.at)}`, ...detail]
      })
    return `## ${name}\n${lines.length === 0 ? '' : `\n${lines.join('\n')}\n`}`
  })
  return `${HEADER}\n${sections.join('\n')}`
}

/**
 * @param taken - the ids in use.
 * @param random - a source of numbers in [0, 1).
 * @returns a new id, four lowercase letters and digits.
 */
export function newTaskId(taken: ReadonlySet<string>, random: () => number = Math.random): string {
  for (;;) {
    const id = Array.from({ length: 4 }, () => '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(random() * 36)]).join('')
    if (!taken.has(id)) return id
  }
}

/** @returns the id a reference names ("#a1b2" or "a1b2"), or undefined when it names none. */
export function taskIdOf(reference: string): string | undefined {
  const id = reference.trim().replace(/^#/u, '').toLowerCase()
  return ID.test(id) ? id : undefined
}
