/**
 * What was running when the app last closed. The host resumes nothing by itself:
 * an assistant or a worker whose turn a quit, a crash, or a restart cut off stays
 * where it was until someone writes to it. So every running turn is written down
 * here, one file per assistant conversation, and at the next start the heartbeat
 * wakes each assistant once with what was cut off, to decide what goes on.
 *
 * A start of the app is told from a mere reload of this plugin (which happens in
 * the same process): after a reload an assistant is woken only when something of
 * its own was cut off.
 * @module dsh-assisstant/host/unfinished
 */

import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, writeJson } from './files.ts'
import { folderName } from '../shared/settings.ts'
import { whenText } from '../shared/time.ts'

/** A turn that is running, or was when the app closed. */
export interface WorkEntry {
  /** The session: the assistant conversation itself, a worker, or a worker's nested worker. */
  readonly id: string
  /** Who started it; absent for the conversation itself. */
  readonly parent?: string
  /** What the one who started it called the task. */
  readonly label?: string
  /** When the turn started, epoch milliseconds. */
  readonly since: number
}

/** A worker whose work was cut off, its own or its nested workers'. */
export interface CutWorker {
  readonly id: string
  readonly label?: string
  /** When its cut turn started; absent when only nested workers it was waiting for were cut off. */
  readonly since?: number
  readonly nested: readonly WorkEntry[]
}

/** What an assistant is told at a start. */
export interface StartReport {
  /** When the app was last seen running, when that is known. */
  readonly lastAlive?: number
  /** Whether the assistant's own turn was cut off. */
  readonly own: boolean
  readonly workers: readonly CutWorker[]
  /** The tasks the task board still marks as working, as the model reads them. */
  readonly working?: readonly string[]
}

/** What the file of one assistant conversation holds. */
interface Book {
  /** What the last run left, until the assistant has been told. */
  left: WorkEntry[]
  /** The turns running now. */
  readonly work: Map<string, WorkEntry>
  readonly lastAlive: number | undefined
  /** Whether the assistant is still owed its wake-up for this start. */
  owed: boolean
}

/** What the ledger needs from the plugin. */
export interface WorkLedgerDeps {
  now(): number
  /** Whether a session is running a turn right now. */
  running(sessionId: string): boolean
  warn(message: string): void
  /** The folder of the files. */
  readonly directory: string
  /** Tells this run of the app from an earlier one. */
  readonly launch: string
}

/** How a turn ended, from a `turn/end` event's data. */
export interface TurnEnd {
  readonly reason?: { readonly kind?: string; readonly reason?: { readonly kind?: string } }
}

/**
 * How long a stopped turn stays written down. Closing the app stops turns too,
 * and the process is gone before this is over, so those stay; a turn the user,
 * the watchdog, or a parent stopped is dropped.
 */
export const STOPPED_GRACE_MS = 5000

/** The most task names remembered for workers that may be written to again. */
const MAX_LABELS = 200

const LAUNCH_KEY = Symbol.for('dsh-assisstant.launch')

/** @returns an id of this run of the app, the same after a reload of this plugin. */
export function launchId(): string {
  const shared = globalThis as { [LAUNCH_KEY]?: string }
  return shared[LAUNCH_KEY] ??= randomUUID()
}

/** @returns a well-formed entry, or nothing. */
function readEntry(value: unknown): WorkEntry[] {
  const entry = value as Partial<WorkEntry> | null | undefined
  if (typeof entry?.id !== 'string' || typeof entry.since !== 'number') return []
  return [{
    id: entry.id,
    since: entry.since,
    ...typeof entry.parent === 'string' ? { parent: entry.parent } : {},
    ...typeof entry.label === 'string' ? { label: entry.label } : {},
  }]
}

/** Writes down what is running, and tells each assistant at a start what was cut off. */
export class WorkLedger {
  private readonly books = new Map<string, Book>()
  private readonly labels = new Map<string, string>()
  private readonly stopping = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private readonly deps: WorkLedgerDeps) {}

  private pathOf(assistant: string): string {
    return join(this.deps.directory, `${folderName(assistant)}.json`)
  }

  /**
   * Read what the last run left for an assistant conversation that existed then.
   * Call it once per conversation at the start, before anything runs.
   * @param assistant - the assistant conversation.
   */
  open(assistant: string): void {
    // No file yet, or one nobody can read: nothing is known to be cut off.
    const stored = readJson(this.pathOf(assistant)) as Record<string, unknown> | null | undefined
    const list = (value: unknown): WorkEntry[] => (Array.isArray(value) ? value.flatMap(readEntry) : [])
    // A turn cut off twice is the same turn: the latest entry stands for it.
    const left = [...new Map([...list(stored?.left), ...list(stored?.work)].map(entry => [entry.id, entry])).values()]
    for (const entry of left) if (entry.label !== undefined) this.remember(entry.id, entry.label)
    this.books.set(assistant, {
      left,
      work: new Map(),
      lastAlive: typeof stored?.aliveAt === 'number' ? stored.aliveAt : undefined,
      owed: stored?.launch !== this.deps.launch || stored.owed === true || left.length > 0,
    })
    this.save(assistant)
  }

  private book(assistant: string): Book {
    const known = this.books.get(assistant)
    if (known !== undefined) return known
    // A conversation created during this run: it is owed nothing.
    const book: Book = { left: [], work: new Map(), lastAlive: undefined, owed: false }
    this.books.set(assistant, book)
    return book
  }

  private save(assistant: string): void {
    const book = this.books.get(assistant)
    if (book === undefined) return
    try {
      writeJson(this.pathOf(assistant), { launch: this.deps.launch, aliveAt: this.deps.now(), owed: book.owed, left: book.left, work: [...book.work.values()] })
    } catch (error) {
      this.deps.warn(`could not write down what is running: ${String(error)}`)
    }
  }

  /**
   * A worker was given its task. The host says so just after the worker's first turn started.
   * @param id - the worker.
   * @param label - what the one who started it called the task.
   */
  nameTask(id: string, label: string): void {
    this.remember(id, label)
    for (const [assistant, book] of this.books) {
      const entry = book.work.get(id)
      if (entry === undefined) continue
      book.work.set(id, { ...entry, label })
      this.save(assistant)
    }
  }

  /** Keep a task's name for when its worker is written to again. */
  private remember(id: string, label: string): void {
    this.labels.delete(id)
    this.labels.set(id, label)
    for (const oldest of this.labels.keys()) {
      if (this.labels.size <= MAX_LABELS) break
      this.labels.delete(oldest)
    }
  }

  /**
   * A turn started.
   * @param id - the session.
   * @param assistant - the assistant conversation it works for (itself for that conversation).
   * @param parent - who started the session; undefined for the conversation itself.
   */
  started(id: string, assistant: string, parent?: string): void {
    this.keepStopped(id)
    const book = this.book(assistant)
    const label = this.labels.get(id)
    // Whatever it was cut off in, it is at work again.
    book.left = book.left.filter(entry => entry.id !== id)
    book.work.set(id, { id, since: this.deps.now(), ...parent === undefined ? {} : { parent }, ...label === undefined ? {} : { label } })
    this.save(assistant)
  }

  /**
   * A turn ended.
   * @param id - the session.
   * @param assistant - the assistant conversation it works for.
   * @param end - how it ended.
   */
  ended(id: string, assistant: string, end: TurnEnd | undefined): void {
    const drop = (): void => {
      this.stopping.delete(id)
      if (this.books.get(assistant)?.work.delete(id) === true) this.save(assistant)
    }
    if (end?.reason?.kind !== 'aborted') {
      drop()
      return
    }
    // The host closes a session under a running turn only when it, or the app, goes away.
    if (end.reason.reason?.kind === 'disposed') return
    this.keepStopped(id)
    const timer = setTimeout(drop, STOPPED_GRACE_MS)
    timer.unref?.()
    this.stopping.set(id, timer)
  }

  private keepStopped(id: string): void {
    const timer = this.stopping.get(id)
    if (timer !== undefined) clearTimeout(timer)
    this.stopping.delete(id)
  }

  /**
   * What an assistant is still to be told about this start.
   * @param assistant - the assistant conversation.
   * @returns the report, or undefined when it has been told or is owed none.
   */
  report(assistant: string): StartReport | undefined {
    const book = this.books.get(assistant)
    if (book === undefined || !book.owed) return undefined
    const cut = book.left.filter(entry => !this.deps.running(entry.id))
    const workers = new Map<string, { id: string; label?: string; since?: number; nested: WorkEntry[] }>()
    const worker = (id: string): { id: string; label?: string; since?: number; nested: WorkEntry[] } => {
      const label = this.labels.get(id)
      const known = workers.get(id) ?? { id, ...label === undefined ? {} : { label }, nested: [] }
      workers.set(id, known)
      return known
    }
    for (const entry of cut) {
      if (entry.parent === undefined) continue
      if (entry.parent === assistant) worker(entry.id).since = entry.since
      else worker(entry.parent).nested.push(entry)
    }
    return {
      ...book.lastAlive === undefined ? {} : { lastAlive: book.lastAlive },
      own: cut.some(entry => entry.id === assistant),
      workers: [...workers.values()],
    }
  }

  /** The assistant has been told: it decides from here on. */
  told(assistant: string): void {
    const book = this.books.get(assistant)
    if (book === undefined) return
    book.owed = false
    book.left = []
    this.save(assistant)
  }

  /** Write down that the app is still running; call it once a minute. */
  alive(): void {
    for (const assistant of this.books.keys()) this.save(assistant)
  }

  /** Forget a removed assistant. */
  forget(assistant: string): void {
    this.books.delete(assistant)
    try {
      rmSync(this.pathOf(assistant), { force: true })
    } catch (error) {
      this.deps.warn(`could not remove what was written down of ${assistant}: ${String(error)}`)
    }
  }

  /** The plugin goes away, with the app or for a reload: what runs now stays written down. */
  dispose(): void {
    for (const timer of this.stopping.values()) clearTimeout(timer)
    this.stopping.clear()
    this.alive()
  }
}

/** @returns a session as the note names it: `id "label"`. */
function named(entry: { readonly id: string; readonly label?: string }): string {
  return entry.label === undefined ? entry.id : `${entry.id} "${entry.label}"`
}

/**
 * The part of a heartbeat note that follows a start of the app. In English: only the model reads it.
 * @param report - what was cut off.
 * @param zone - the user's IANA zone.
 * @param silent - the reply that says nothing.
 * @returns the lines.
 */
export function startLines(report: StartReport, zone: string, silent: string): string[] {
  const lines = [`This app has just started${report.lastAlive === undefined ? '' : `; it last ran until ${whenText(report.lastAlive, zone)}`}. Nothing you or your workers were doing goes on by itself, so check for unfinished work now:`]
  if (report.own) lines.push('- Your own last turn was cut off when the app closed. Go back over what it was for.')
  if (report.workers.length === 0) {
    lines.push('- No worker was cut off at its work.')
  } else {
    lines.push('- These workers were cut off at their work. Each still has everything it did and read:')
    for (const worker of report.workers) {
      const when = worker.since === undefined ? 'was waiting for the workers it started' : `at work since ${whenText(worker.since, zone)}`
      const nested = worker.nested.length === 0 ? '' : `; the workers it started, ${worker.nested.map(named).join(', ')}, were cut off too, and it must wake them itself`
      lines.push(`  - ${named(worker)}, ${when}${nested}`)
    }
    lines.push('  Decide for each whether its task is still wanted: not when its time has passed, or when the user has dropped it or it has been done since. When it is, `send_message` it to look at where it stopped and go on from there (and which nested to wake); only when the message cannot reach it, `delegate` the task again. Leave the others alone.')
  }
  if (report.working !== undefined && report.working.length > 0) {
    lines.push(`- Your task board still marks these as working: ${report.working.join('; ')}. A worker you wake moves its task by itself; remove with \`task_set\` the task of one you let go.`)
  }
  lines.push('- Replies and files you already routed with `im_route` in a turn that finished normally are kept in the host\'s WeChat outbox and sent automatically across restarts: check the WeChat delivery context before assuming anything failed, and never resend files or replies just because an earlier turn had no delivery receipt.')
  lines.push(`- Then go over this conversation for anything you promised, or they asked for, that is neither done nor on its way, and do it or hand it on now.`)
  lines.push(`Speak only for a result or a question they need. When nothing was left, or all of it is on its way again, and nothing else below is due, reply with exactly ${silent}.`)
  return lines
}
