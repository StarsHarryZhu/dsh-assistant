/**
 * The `dshAssisstant` service the settings row provides to the preset's
 * plugins (policy and compactor), plus the serialized settings writer the row
 * uses to store what the host finds out.
 * @module dsh-assisstant/host/service
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { PLUGIN_ID } from '../shared/settings.ts'
import type { AssistantSettings, Person, ModelPreferences } from '../shared/settings.ts'
import type { AnswerGuard } from './answer-guard.ts'
import type { BalanceState } from './balance.ts'
import type { BeatNote, WakeRequest } from './heartbeat.ts'
import type { WorkState } from './records/tasks.ts'
import type { PeakWindow } from '../shared/peak.ts'
import type { StandardWorkspace } from './takeover.ts'
import type { DuplicateFile } from './outbound.ts'
import type { AgentLike, HostNoteLike, ImDeliveryStatus, SessionControllerLike, SessionLike, SettingsLike } from './types.ts'

export type { DuplicateFile } from './outbound.ts'

export type SharedSettings = ModelPreferences

/**
 * Wrap a host event listener so a failure in it stays in this plugin. Many of
 * these fire for every session of the host, so what escapes one can make every
 * conversation unusable. Each listener logs its first failure only.
 * @param warn - where the failure goes.
 * @param label - what the listener is, for the log.
 * @param listener - the listener, which may be async.
 * @returns the listener, never throwing or rejecting.
 */
export function guarded<A extends unknown[]>(warn: (message: string) => void, label: string, listener: (...args: A) => unknown): (...args: A) => void {
  let reported = false
  const report = (error: unknown): void => {
    if (reported) return
    reported = true
    warn(`the ${label} listener failed and is skipped for this event: ${String(error)}`)
  }
  return (...args) => {
    try {
      const result = listener(...args)
      if (result instanceof Promise) result.catch(report)
    } catch (error) {
      report(error)
    }
  }
}

/**
 * Send a host note into an assistant conversation as a turn of its own, resuming a
 * cold session. Its source is not `user`, so the host's conversation view draws
 * one folded notice instead of the user's own words, and session
 * titles ignore it. The model must explicitly route a follow-up to WeChat.
 * Only the specific admitted note carries a quiet-hours exception.
 * @param controller - the session controller.
 * @param sessionId - the assistant conversation.
 * @param text - the note.
 */
export async function sendHostNote(controller: Pick<SessionControllerLike, 'resolveAgent'>, sessionId: string, text: string, throughQuiet = false): Promise<void> {
  const result = await controller.resolveAgent(sessionId)
  if ('error' in result) throw result.error
  const accepted = await result.agent.followup(hostNote(text, throughQuiet))
  if (accepted === false) throw new Error('The session declined the system note')
}

/**
 * @param text - the note.
 * @returns a host note message, which the host's view draws as one folded notice.
 */
export function hostNote(text: string, throughQuiet = false): HostNoteLike {
  return { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'host-note', plugin: PLUGIN_ID, ...(throughQuiet ? { throughQuiet: true } : {}) } }
}

/**
 * Hand a live agent a host note: at its running turn's next step, where an
 * inbox wait (`wait_agent`) sees it, else as a turn of its own.
 * @param agent - a live agent.
 * @param text - the note.
 */
export function noteAgent(agent: AgentLike, text: string): void {
  const message = hostNote(text)
  if (agent.status === 'running' && typeof agent.steer === 'function') agent.steer(message)
  else agent.followup(message)
}

/** The user channels a running turn can receive. */
export type InputChannel = 'web' | 'wechat'

/** What became of routing a turn's reply. */
export type RouteOutcome =
  /** The reply goes to the chat app when the turn ends. */
  | { readonly status: 'routed' }
  /** Quiet hours are on: the reply goes to the chat app when they end. */
  | { readonly status: 'held'; readonly until: number }
  /** The reply stays in the app. */
  | { readonly status: 'kept' }
  /** No turn of the conversation is running. */
  | { readonly status: 'no-turn' }
  /** No chat app is connected and switched on. */
  | { readonly status: 'unavailable' }
  /** Automatic (non-user) turn attempted to resend file(s) already sent or still queued. */
  | { readonly status: 'duplicate-files'; readonly duplicates: readonly DuplicateFile[] }

/** The service. */
export interface AssistantService {
  settings(sessionId?: string): ModelPreferences
  people(): readonly Person[]
  personForSession(sessionId: string): Person | undefined
  balance(sessionId?: string): BalanceState
  refreshBalance(sessionId?: string): Promise<BalanceState>
  readonly replies: AnswerGuard
  /** The user's IANA zone: what the profile records, else this computer's as a stand-in. */
  zoneFor(session: SessionLike | undefined): string
  /** A binding accepts queued replies offline. Only a live connection warrants a second model step. */
  chatConnected(person: Person, requireOnline?: boolean): boolean
  /** Outbox and recent delivery state of the assistant's chat app, when connected and available. */
  chatDelivery(person: Person): ImDeliveryStatus | undefined
  /**
   * Route the running turn's final reply: to the chat app as well (at the end
   * of quiet hours, unless this turn may reach them inside them), followed by
   * `files` (checked absolute paths), or the app only.
   */
  routeChat(person: Person, sessionId: string, send: boolean, files?: readonly string[]): RouteOutcome
  /** Whether the session's running turn holds a message from the user, on any channel. */
  turnFromUser(sessionId: string): boolean
  /** Where a worker stands, when the host has seen it lately: what a task given that worker shows. */
  workState(worker: string): WorkState | undefined
  /** The wake-ups an assistant has waiting, soonest first. */
  wakes(person: Person): readonly WakeRequest[]
  addWake(person: Person, wake: Omit<WakeRequest, 'id'>): WakeRequest | undefined
  /** The notes an assistant left itself for later heartbeats, soonest first. */
  beatNotes(person: Person): readonly BeatNote[]
  /** Leave a note for the `after`-th heartbeat from now; undefined when too many are waiting. */
  addBeatNote(person: Person, after: number, text: string): { beat: number; at: number | undefined } | undefined
  /** Cancel the wake-ups and heartbeat notes containing the words, and say what they were. */
  cancelWakes(person: Person, match: string): string[]
  /** DeepSeek's peak hours while work that can wait is to wait for off-peak hours; undefined while it is not. */
  peakWindows(person?: Person): readonly PeakWindow[] | undefined
  /** The host's standard workspaces this assistant took over, which its workers may work in besides its own folder. */
  takenOver(person: Person): readonly StandardWorkspace[]
  /** Run the assistant's own complete-subagent until the context ends (its row). */
  runSubagents(row: Context): void
  /** Run the assistant's own im-robot until the context ends (its row). */
  runWechat(row: Context): void
  /** Whether workers can be started: the own complete-subagent's row is on. */
  delegating(): boolean
  /**
   * Offer the assistant's own delegation tools to the agents of the preset this context is mounted in;
   * `changed` is called whenever they are about to arrive or have gone.
   */
  mountDelegation(preset: Context, changed: () => void): void
  /** Change an assistant's own settings; a field set to undefined goes back to its default. */
  updateSettings(personId: string, patch: { readonly [K in keyof AssistantSettings]?: AssistantSettings[K] | undefined }): Promise<void>
}

/**
 * Run a call outside the host's settings transaction.
 *
 * Settings updates run in the HMR service's exclusive transactions, which
 * refuse to nest; the "inside a transaction" flag is an AsyncLocalStorage, so
 * every async continuation started by a settings change (this plugin's
 * reaction to a new user, a WeChat login that a request started)
 * still carries it. Leaving that storage lets the write queue behind the open
 * transaction instead of failing.
 * @param hmr - the `hmr` service, if present.
 * @returns a runner; a plain call when the service or its storage is absent.
 */
export function outsideTransactions(hmr: unknown): <T>(run: () => T) => T {
  const storage = (hmr as { executing?: { exit?: unknown } } | undefined)?.executing
  const exit = storage?.exit
  if (typeof exit !== 'function') return run => run()
  return run => (exit as (callback: () => unknown) => unknown).call(storage, run) as ReturnType<typeof run>
}

/** Retries of a write refused because a settings transaction is still open. */
const MAX_NESTED_RETRIES = 50

/** Delay between those retries, in milliseconds. */
const NESTED_RETRY_MS = 100

/**
 * Writes to this plugin's settings row one at a time, each patch computed
 * from the stored values at its turn, so the host never overwrites a change
 * the page made in between.
 */
export class SettingsWriter {
  private queue: Promise<void> = Promise.resolve()

  /**
   * @param settings - the settings service, read at write time.
   * @param namespace - this plugin's settings namespace.
   * @param warn - reports a write that failed for good.
   * @param outside - runs a call outside any open settings transaction (see `outsideTransactions`).
   */
  constructor(
    private readonly settings: () => SettingsLike | undefined,
    private readonly namespace: string,
    private readonly warn: (message: string) => void,
    private readonly outside: <T>(run: () => T) => T = run => run(),
  ) {}

  /** The settings namespace of the row: its id, as `describe()` lists it. */
  private ns(settings: SettingsLike): string {
    const forms = settings.describe()
    return forms.find(form => form.ns === this.namespace)?.ns
      ?? forms.find(form => form.ns.endsWith(this.namespace))?.ns
      ?? this.namespace
  }

  /**
   * Queue one write. Each field replaces what is stored: `settings.update`
   * merges plain objects recursively, so a key dropped from one would stay.
   * @param patch - computes the fields to set from the stored values at write time, or undefined to skip.
   * @returns a promise that settles when this write is done.
   */
  write(patch: () => Record<string, unknown> | undefined): Promise<void> {
    const run = async (): Promise<void> => {
      // A write that a settings change set off runs while that change's
      // transaction is still open, and the host refuses nested transactions:
      // wait for it to close, recomputing the patch from the latest values.
      for (let attempt = 0; ; attempt += 1) {
        const settings = this.settings()
        if (settings === undefined) return
        const fields = patch()
        if (fields === undefined) return
        try {
          const ns = this.ns(settings)
          const ops = Object.entries(fields).map(([key, value]) => ({ op: 'set' as const, path: [key], value }))
          await this.outside(() => settings.mutate(ns, ops))
          return
        } catch (error) {
          if (/cannot be nested/u.test(String(error)) && attempt < MAX_NESTED_RETRIES) {
            await new Promise(resolve => setTimeout(resolve, NESTED_RETRY_MS))
            continue
          }
          this.warn(`could not store ${Object.keys(fields).join(', ')}: ${String(error)}`)
          return
        }
      }
    }
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => undefined)
    return next
  }
}
