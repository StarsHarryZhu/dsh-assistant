/**
 * Fake host services shared by the specs: a cordis-like context that records
 * effects and listeners, a tool registry with restrictions, sessions, agents,
 * and a `dshAssisstant` service over plain settings.
 */

import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { EventOptions } from '@deepseek-ai/cordis'
import { DEFAULTS } from '../src/shared/settings.ts'
import type { Person } from '../src/shared/settings.ts'
import type { BalanceState } from '../src/host/balance.ts'
import { AnswerGuard } from '../src/host/answer-guard.ts'
import type { AssistantService, SharedSettings } from '../src/host/service.ts'

/** A recorded listener. */
type Listener = (...args: never[]) => unknown

/** A fake cordis context. */
export class FakeContext {
  readonly listeners = new Map<string, Listener[]>()
  readonly disposers: (() => void)[] = []
  readonly provided = new Map<string, unknown>()
  readonly warnings: string[] = []
  readonly infos: string[] = []
  readonly logger = { warn: (message: string) => { this.warnings.push(message) }, info: (message: string) => { this.infos.push(message) } }

  constructor(readonly services: Record<string, unknown> = {}) {
    for (const [name, value] of Object.entries(services)) (this as Record<string, unknown>)[name] = value
  }

  get(name: string): unknown {
    return this.services[name] ?? this.provided.get(name)
  }

  on(name: string, listener: Listener, options: EventOptions = {}): () => void {
    if (options === null || typeof options !== 'object') throw new TypeError('Expected Cordis EventOptions')
    const list = this.listeners.get(name) ?? []
    if (options.prepend) list.unshift(listener)
    else list.push(listener)
    this.listeners.set(name, list)
    return () => { list.splice(list.indexOf(listener), 1) }
  }

  private collectEffect(effect: unknown): void {
    if (typeof effect === 'function') {
      this.disposers.push(effect as () => void)
      return
    }
    if (effect === undefined || effect === null) return
    if (typeof effect === 'object' && 'then' in effect && typeof (effect as PromiseLike<unknown>).then === 'function') return
    throw new TypeError('Invalid effect')
  }

  effect(execute: () => (() => void) | void): void {
    this.collectEffect(execute())
  }

  provide(name: string, value: unknown): void {
    this.provided.set(name, value)
  }

  inject(deps: string[], callback: (scope: FakeContext) => void): void {
    if (deps.every(dep => this.get(dep) !== undefined)) this.collectEffect(callback(this))
  }

  /** Call every listener of an event and return their results. */
  emit(name: string, ...args: unknown[]): unknown[] {
    return (this.listeners.get(name) ?? []).map(listener => (listener as (...a: unknown[]) => unknown)(...args))
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0).reverse()) dispose()
  }
}

/** A fake tool registry: global tools, preset tools, and deny restrictions. */
export class FakeTools {
  readonly globals = new Set<string>()
  /** Tools other rows of the preset register in its scope, such as subagent-control's. */
  readonly presetRows = new Set<string>()
  readonly scoped: { name: string }[] = []
  readonly restrictions: { deny?: readonly string[]; allow?: readonly string[] }[] = []
  readonly guards = new Set<(execution: { name: string }) => string | undefined>()
  onChange: () => void = () => undefined

  register(definition: { name: string }): () => void {
    this.scoped.push(definition)
    return () => { this.scoped.splice(this.scoped.indexOf(definition), 1) }
  }

  guard(check: (execution: { name: string }) => string | undefined): () => void {
    this.guards.add(check)
    return () => { this.guards.delete(check) }
  }

  restrict(filter: { deny?: readonly string[]; allow?: readonly string[] }): () => void {
    // From 0.3.0 `deny` takes any name, so a scope can deny a tool before anything offers it; `allow` must be inherited.
    for (const name of [...filter.deny ?? [], ...filter.allow ?? []]) {
      if (name === 'run_code') throw new Error('run_code cannot be restricted')
    }
    for (const name of filter.allow ?? []) {
      if (!this.globals.has(name)) throw new Error(`unknown global tool ${name}`)
    }
    this.restrictions.push(filter)
    this.onChange()
    return () => {
      const index = this.restrictions.indexOf(filter)
      if (index >= 0) this.restrictions.splice(index, 1)
      this.onChange()
    }
  }

  names(): { restrictable: Set<string>; known: Set<string> } {
    return { restrictable: new Set(this.globals), known: new Set(this.globals) }
  }

  /** A tool as an agent of the preset sees it: a global one the preset's fence lets through, or one registered in the preset's scope. */
  get(name: string): { name: string } | undefined {
    const shown = this.visibleGlobals().includes(name) || this.presetRows.has(name) || this.scoped.some(tool => tool.name === name)
    return shown ? { name } : undefined
  }

  /** Global tools an agent of the restricted scope sees. */
  visibleGlobals(): string[] {
    return [...this.globals].filter(name => this.restrictions.every(filter => !(filter.deny ?? []).includes(name))).sort()
  }
}

/** A fake session. */
export function fakeSession(id: string, header: Record<string, unknown> = {}) {
  const appended: { type: string; data: unknown }[] = []
  return {
    id,
    header: { id, ...header },
    appended,
    append(type: string, data: unknown) { appended.push({ type, data }) },
  }
}

/** A fake agent over a fake session. */
export function fakeAgent(session: ReturnType<typeof fakeSession>, route: Record<string, string> = { provider: 'other', model: 'other-model', reasoningEffort: 'high' }) {
  let current: Record<string, string> = { ...route }
  const selections: Record<string, string>[] = []
  return {
    id: session.id,
    session,
    selections,
    model: {
      current: () => current,
      select: (next: Record<string, string>) => { selections.push(next); current = { ...next } },
    },
  }
}

/** A `dshAssisstant` service over editable settings. */
export function fakeService(overrides: Partial<SharedSettings> = {}, people: Person[] = []) {
  const settings: SharedSettings = { ...DEFAULTS, ...overrides }
  let balance: BalanceState = { status: 'unknown', checkedAt: 0 }
  const replies = new AnswerGuard()
  const service: AssistantService & { setBalance(state: BalanceState): void } = {
    settings: () => settings,
    people: () => people,
    personForSession: sessionId => people.find(person => person.sessionId === sessionId),
    balance: () => balance,
    refreshBalance: async () => balance,
    replies,
    zoneFor: () => 'America/New_York',
    chatConnected: () => false,
    chatDelivery: () => undefined,
    routeChat: () => ({ status: 'unavailable' }),
    turnFromUser: id => replies.current(id)?.fromUser === true,
    workState: () => undefined,
    wakes: () => [],
    addWake: () => undefined,
    beatNotes: () => [],
    addBeatNote: () => undefined,
    cancelWakes: () => [],
    runSubagents: () => undefined,
    runWechat: () => undefined,
    delegating: () => true,
    mountDelegation: () => undefined,
    updateSettings: async () => undefined,
    peakWindows: () => undefined,
    takenOver: () => [],
    setBalance: (state) => { balance = state },
  }
  return service
}

/**
 * A path in a workspace's assistant folder, whose folder is made first, for specs that put files where the host keeps them.
 * @param cwd - the workspace.
 * @param parts - the path inside `.assistant/`.
 * @returns the full path.
 */
export function own(cwd: string, ...parts: string[]): string {
  const path = join(cwd, '.assistant', ...parts)
  mkdirSync(dirname(path), { recursive: true })
  return path
}
