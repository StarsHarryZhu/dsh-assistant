/**
 * The task board follows each task's worker (the user's choice, 2026-12-11):
 * the host, not the model, says whether it is working, done, or failed.
 *
 * - A worker the assistant started begins a turn: its tasks are working.
 * - It settles: the host hands the assistant a notice (`subagent-settled`),
 *   which opens with how the worker ended and carries its closing report. A
 *   finished worker's tasks follow the report's `Status:` line (done and nothing
 *   to do: done; failed: failed; blocked, which waits for the user: still
 *   working); a worker that failed, was stopped, ran out of room, or declined
 *   leaves its tasks failed, with the reason as the detail's last line.
 * - The assistant often names a task's worker only after starting it, so the
 *   host keeps each worker's last state for a while and a task named later
 *   takes it at once (`stateOf`, which `task_set` reads).
 *
 * Archived tasks are left alone. The notice reaches the host through the
 * assistant's own `followup` and `steer`, which the host calls with it; there is
 * no hook in between, so the two are wrapped on each assistant's agent and every
 * message passes on unchanged (`watchSettlements`).
 * @module dsh-assisstant/host/task-status
 */

import { writeTasks } from '../shared/tasks.ts'
import { TASKS_FILE } from '../shared/files.ts'
import { followWorker, tasksForChange } from './records/tasks.ts'
import type { WorkState } from './records/tasks.ts'
import { workspaceStore } from './records/store.ts'
import type { AgentLike } from './types.ts'

/** How long a worker's last state is kept for a task named after it, in ms. */
export const STATE_KEPT_MS = 60 * 60_000

/** What the host's notice of a settled worker carries. */
interface SettledNotice {
  readonly content?: readonly { readonly type?: string; readonly text?: string }[]
  readonly source?: { readonly kind?: string; readonly senderSessionId?: string }
}

/** A finished worker's status line, Markdown emphasis allowed. */
const STATUS_LINE = /^[\s*_`>-]*status:[\s*_`]*(done|nothing to do|blocked|failed)\b/imu

/** A worker report's error line. */
const ERROR_REPORT = /^[\s*_`>-]*error:[\s*_`]*(.+)$/imu

/** How the host's notice opens for each way a worker ends, and what a task then says. */
const ENDINGS: readonly (readonly [RegExp, string | undefined])[] = [
  [/ failed before it finished\./u, '员工出错了，没有做完。'],
  [/ was stopped before it finished\./u, '员工被中途停下了，没有做完。'],
  [/ ran out of room before it finished\./u, '员工的上下文用完了，没有做完。'],
  [/ declined the task\./u, '员工拒绝了这个任务。'],
  [/ ended abnormally \(([^)]*)\) before it finished\./u, '员工异常结束了，没有做完。'],
  [/ finished\b/u, undefined],
]

/** The longest reason taken from a report's error line. */
const MAX_REASON = 160

/**
 * Where a notice leaves its worker.
 * @param message - what the host is about to hand the assistant.
 * @returns the worker and its state, or undefined when the message is no settlement notice.
 */
export function settledState(message: unknown): { readonly worker: string; readonly state: WorkState } | undefined {
  const notice = message as SettledNotice | null
  const worker = notice?.source?.senderSessionId
  if (notice?.source?.kind !== 'subagent-settled' || typeof worker !== 'string' || !Array.isArray(notice.content)) return undefined
  const texts = notice.content.map(block => (block?.type === 'text' ? block.text ?? '' : ''))
  const opening = texts[0] ?? ''
  const report = texts.slice(1).join('\n')
  const ending = ENDINGS.find(([pattern]) => pattern.test(opening))
  if (ending === undefined) return undefined
  if (ending[1] !== undefined) return { worker, state: { status: 'error', note: ending[1] } }
  const status = STATUS_LINE.exec(report)?.[1]?.toLowerCase()
  if (status === 'blocked') return { worker, state: { status: 'working' } }
  if (status === 'failed') {
    const reason = ERROR_REPORT.exec(report)?.[1]?.trim()
    const cut = reason === undefined ? undefined : [...reason].length <= MAX_REASON ? reason : `${[...reason].slice(0, MAX_REASON - 1).join('')}…`
    return { worker, state: { status: 'error', note: cut ?? '员工没能做完。' } }
  }
  return { worker, state: { status: 'done' } }
}

/** What the tracker needs. */
export interface TaskTrackerDeps {
  now(): number
  warn(message: string): void
  /** The workspace folder of an assistant conversation, or undefined when it is not one. */
  folderOf(assistantSessionId: string): string | undefined
}

/** Follows the workers of assistant conversations onto their task boards. */
export class TaskTracker {
  private readonly states = new Map<string, WorkState & { readonly at: number }>()

  constructor(private readonly deps: TaskTrackerDeps) {}

  /**
   * A worker the assistant started began a turn.
   * @param assistant - the assistant conversation.
   * @param worker - the worker.
   */
  started(assistant: string, worker: string): void {
    this.set(assistant, worker, { status: 'working' })
  }

  /**
   * A message the host is about to hand an assistant: a settlement notice moves its worker's tasks.
   * @param assistant - the assistant conversation.
   * @param message - the message.
   */
  observe(assistant: string, message: unknown): void {
    const settled = settledState(message)
    if (settled !== undefined) this.set(assistant, settled.worker, settled.state)
  }

  /** @returns where a worker stands, when the host has seen it lately. */
  stateOf(worker: string): WorkState | undefined {
    this.prune()
    const known = this.states.get(worker)
    if (known === undefined) return undefined
    const { at: _at, ...state } = known
    return state
  }

  /** Record a worker's state and carry it onto its assistant's tasks. */
  private set(assistant: string, worker: string, state: WorkState): void {
    const now = this.deps.now()
    this.states.set(worker, { ...state, at: now })
    this.prune()
    const folder = this.deps.folderOf(assistant)
    if (folder === undefined) return
    try {
      const store = workspaceStore(folder)
      const text = store.readForChange(TASKS_FILE)
      if (text === undefined) return
      const tasks = tasksForChange(text)
      let changed = false
      const next = tasks.map((task) => {
        if (task.worker !== worker || task.status === 'archived' || task.ignored) return task
        const moved = followWorker(task, state, now)
        if (moved.status === task.status && moved.detail === task.detail) return task
        changed = true
        return moved
      })
      if (changed) store.write(TASKS_FILE, writeTasks(next))
    } catch (error) {
      this.deps.warn(`could not update the task board of ${assistant}: ${String(error)}`)
    }
  }

  /** Forget the workers that ended more than {@link STATE_KEPT_MS} ago. */
  private prune(): void {
    const before = this.deps.now() - STATE_KEPT_MS
    for (const [worker, state] of this.states) {
      if (state.status !== 'working' && state.at < before) this.states.delete(worker)
    }
  }
}

/** The methods the host hands a settled worker's notice to. */
const METHODS = ['followup', 'steer'] as const

const WATCHED = Symbol.for('dsh-assisstant.settlements')

/**
 * Show every message the host hands an assistant's agent to `seen` first; each passes on unchanged, unless
 * `seen` keeps it from the assistant (the host's own model research, whose report is for no one).
 * @param agent - an assistant conversation's agent.
 * @param seen - called with each message, true to keep it from the agent; whatever it throws stays inside, and the message goes on.
 * @returns puts the agent's own methods back.
 */
export function watchSettlements(agent: AgentLike, seen: (message: unknown) => boolean | void): () => void {
  const target = agent as unknown as Record<string | symbol, unknown>
  if (target[WATCHED] === true) return () => {}
  const restores: (() => void)[] = []
  for (const name of METHODS) {
    const original = target[name]
    if (typeof original !== 'function') continue
    const own = Object.prototype.hasOwnProperty.call(target, name)
    target[name] = (message: unknown, ...rest: unknown[]): unknown => {
      let kept = false
      try {
        kept = seen(message) === true
      } catch {
        // The message is delivered whatever happens here.
      }
      if (kept) return undefined
      return (original as (message: unknown, ...rest: unknown[]) => unknown).call(agent, message, ...rest)
    }
    restores.push(own ? () => { target[name] = original } : () => { delete target[name] })
  }
  target[WATCHED] = true
  return () => {
    for (const restore of restores) restore()
    delete target[WATCHED]
  }
}
