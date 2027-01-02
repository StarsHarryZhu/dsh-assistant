/**
 * dsh-assisstant policy, mounted once in each hidden preset.
 *
 * `role: assistant` (the `dsh-assisstant` preset, each user's own
 * conversation):
 * - the persona its settings picked (`host/personas/<id>.md`) and
 *   assistant.md as the whole system prompt;
 * - contexts: the calendar, the workspace (who it is, profile, persona,
 *   projects), the schedule from `.assistant/schedule.json`, the balance
 *   reminder, the chat app's rules while one is connected, the permission when
 *   it is not the default, the standard workspaces it took over, and the
 *   heartbeat with the quiet hours;
 * - the standard workspaces it took over, registered as writable folders of its
 *   conversation (`host/takeover.ts`);
 * - the clock, every few minutes, in the user's own time zone;
 * - the conversation's live file policy, as selected in the composer;
 * - a turn holding the user's message sent back once when it would end
 *   without an answer (`host/answer-guard.ts`);
 * - every global tool but its block list (`DENIED_TOOLS`);
 * - the delegation tools of the assistant's own complete-subagent;
 * - the record tools, its own tools (routing a reply to the chat app, wake-ups
 *   and notes for later heartbeats, quiet hours, the brief's time, copying files
 *   out of the chat inbox `.assistant/IM/`), the `balance_check` tool, and the `/ddl`
 *   command, which prints the week view itself.
 *
 * `role: worker` (the `dsh-assisstant-worker` preset every `delegate` child
 * runs on): worker.md, the clock, the calendar and workspace contexts, the record
 * tools but the profile's and persona's, the same delegation tools, and every
 * global tool, unfiltered; a worker that starts nested workers of its own, which run on this preset one level
 * further down, is kept waiting for them.
 * @module dsh-assisstant/policy
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context, EventOptions } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { guarded, hostNote } from './host/service.ts'
import { ANSWER_NOTE, ROUTE_NOTE } from './host/answer-guard.ts'
import { CLOCK_SOURCE } from './host/reminder-reply.ts'
import type { AssistantService } from './host/service.ts'
import { formatYuan, reminderFor } from './host/balance.ts'
import { assistantTools } from './host/assistant-tools.ts'
import { calendarText, clockText, local, processZone, whenText, zonedToUtc } from './shared/time.ts'
import { weekView } from './shared/ddl.ts'
import { parseSchedule } from './shared/schedule-store.ts'
import { scheduleView } from './host/records/calendar.ts'
import { OwnFailures, ownFailureText } from './host/failure.ts'
import { assistantSettings } from './shared/settings.ts'
import { PERSONAS, personaOf } from './shared/personas.ts'
import type { Person, SandboxMode } from './shared/settings.ts'
import { CALENDAR_FILE, TASKS_FILE, inAssistantFolder } from './shared/files.ts'
import { workspaceStore } from './host/records/store.ts'
import { ensureAssistantFolder } from './host/assistant-folder.ts'
import { openTasksText } from './host/records/tasks.ts'
import { recordTools } from './host/records/tools.ts'
import { DELEGATION_TOOLS } from './host/own-subagents.ts'
import { blockMatcher, createToolFence } from './host/tool-fence.ts'
import type {
  AgentLike,
  AgentsLike,
  AssemblyLike,
  CommandsLike,
  ImDeliveryStatus,
  PresentationLike,
  SandboxPolicyLike,
  SessionLike,
  SystemPromptLike,
  ToolsLike,
} from './host/types.ts'
import { workspaceText } from './host/workspace.ts'
import { WritableRoots, takeoverText } from './host/takeover.ts'
import { offPeakText } from './host/off-peak.ts'
import { MAX_KEEPER_NUDGES, WAIT_TOOL, keeperNote } from './host/nested-workers.ts'

export const name = 'dsh-assisstant-policy'
export const inject = ['systemPrompt', 'tools', 'agents', 'dshAssisstant']

/** Which preset this instance serves. */
export type Role = 'assistant' | 'worker'

export interface Config {
  /** `router` is the assistant's earlier name, which a profile's root file may still hold. */
  role: Role | 'router'
}

export const Config: z<Config> = z.object({
  role: z.union(['assistant', 'worker', 'router']).default('assistant').description('Which hidden preset this policy row serves'),
}) as unknown as z<Config>

/**
 * The global tools each role never gets; a name ending in `*` covers every tool
 * with that prefix. Every other global tool, from any plugin, gets through, so a
 * newly installed plugin's tools work in the assistant at once (a block list,
 * the user's choice, 2026-11-30). The assistant talks, records, and delegates, so
 * it has no shell, no general file writes (office documents included), no web,
 * no other agent, and no widgets ("no IUI", 2026-11-01); some of these names
 * are preset tools on hosts that bundle the web app, listed in case a profile
 * registers them globally. A worker gets every tool (the user's choice,
 * 2026-12-01: workers filter no tool and no skill).
 */
export const DENIED_TOOLS: Record<Role, readonly string[]> = {
  assistant: [
    // Changing the folder would carry the conversation out of its workspace limit.
    'working_directory', 'enter_worktree', 'exit_worktree', 'change_host',
    // The heartbeat owns every timed thing; the host's automation tasks stay out.
    'schedule_*',
    // The assistant asks in plain words only.
    'ask_user_question',
    // Work is delegated through the assistant's own complete-subagent only, where the assistant reviews writes.
    'subagent', 'subagent_fork', 'list_subagent_models',
    // The host's shared task board would carry assistant work into other sessions.
    'team_task_*',
    // Taking over a workspace never includes its ordinary conversations.
    'session_send_message', 'session_search', 'session_trace', 'session_event_search', 'session_event_trace', 'session_event_read',
    'bash', 'pwsh', 'job_*', 'terminal_*', 'cua', 'cua_run_code',
    'write', 'edit', 'apply_patch', 'str_replace_editor', 'office_*', 'univer_*',
    'document_convert', 'document_recalculate',
    'web_fetch', 'web_search',
    'agy_*',
    // An installed complete-subagent's; the assistant's own copy keeps its own from the assistant (`own-subagents.ts`).
    'delegate_fork',
    'ui_render',
  ],
  worker: [],
}

/** The prompt section name of each role, which the assemble hook keys on. */
export const SECTION: Record<Role, string> = {
  assistant: 'dsh-assisstant:assistant',
  worker: 'dsh-assisstant:worker',
}

/** The services this plugin reads, beyond what cordis types. */
interface HostContext {
  readonly systemPrompt: SystemPromptLike
  readonly tools: ToolsLike
  readonly agents: AgentsLike
  readonly dshAssisstant: AssistantService
  get(name: 'commands'): CommandsLike | undefined
  get(name: 'sandboxPolicy'): SandboxPolicyLike | undefined
  on(name: string, listener: (...args: never[]) => unknown, options?: EventOptions): () => void
}

/** How often the model gets the time, in milliseconds, as the host's own clock does. */
export const CLOCK_REFRESH_MS = 10 * 60_000

/** What an `agent/pre-step` hook gets and passes on. */
interface PreStepInput {
  readonly messages?: readonly unknown[]
  readonly agent: AgentLike
  readonly signal?: AbortSignal
}
type PreStepDecision = { readonly kind: string; readonly messages?: readonly unknown[] }

/**
 * Keep only this role's section: the prompt is complete, so persona or
 * instruction sections another plugin adds globally stay out.
 * @param assembly - the presentation after the downstream hooks.
 * @param role - this instance's role.
 * @returns the presentation with only this role's section.
 */
export function settleSections<T extends PresentationLike>(assembly: T, role: Role): T {
  const own = role === 'assistant' ? [SECTION.assistant, PERSONA_SECTION] : [SECTION[role]]
  return { ...assembly, sections: assembly.sections.filter(section => own.includes(section.name)) }
}

/** The assistant's persona section: the tone its settings picked, before its own prompt. */
export const PERSONA_SECTION = 'dsh-assisstant:persona'

/** @returns every persona's text by id, read once from the files next to this module. */
function personaTexts(): ReadonlyMap<string, string> {
  return new Map(PERSONAS.map(persona => [persona.id, readFileSync(new URL(`./host/personas/${persona.id}.md`, import.meta.url), 'utf8')]))
}

/** @returns the assistant's text for the low-balance reminder, or an empty string. */
export function balanceText(service: AssistantService, sessionId?: string): string {
  const { balanceThreshold, balanceReminder } = service.settings(sessionId)
  const reminder = reminderFor(service.balance(sessionId), balanceThreshold, balanceReminder)
  if (reminder === undefined) return ''
  return `# Balance\n\nThe account balance is low. In your next reply to a message from the user, add this sentence once, word for word, as the last line: ${reminder}\nDo not mention the balance otherwise, and never for it alone.`
}

/** @returns what the assistant must know when an assistant's permission is not the default the prompt assumes. */
export function permissionText(mode: SandboxMode): string {
  if (mode === 'read-only') {
    return '# Permission\n\nThis assistant is read-only: workers cannot change any file and you cannot grant anything, so deny write-access requests. Your own records still work. When a request needs files changed, say in one plain sentence that the current permission does not allow it and that it can be changed in the chat composer.'
  }
  if (mode === 'danger-full-access') {
    return '# Permission\n\nThis assistant has full access to this computer, which replaces the workspace limit under "Approving workers\' write access": you can grant paths, and start workers, outside the workspace folder. Allow what the task plainly needs when the user asked for that place; still deny hidden files, keys, system folders, and other users\' folders unless they asked for exactly that.'
  }
  return ''
}

/** Most queued or recent WeChat deliveries surfaced in the channel context. */
const DELIVERY_CONTEXT_LIMIT = 5

/** @returns "MM/DD HH:MM" in the user's zone, stable across minutes. */
function deliveryStamp(ms: number, zone: string): string {
  const at = local(ms, zone)
  return `${at.short} ${at.time}`
}

/** @returns compact description of one outbound WeChat item. */
function deliveryItem(item: { readonly kind: 'text' | 'file'; readonly label: string }): string {
  return item.kind === 'file' ? `file ${item.label}` : `text "${item.label}"`
}

/** @returns 1-2 factual lines of WeChat outbox and recent delivery state, or empty when nothing has been queued or sent. */
export function deliveryContext(delivery: ImDeliveryStatus | undefined, zone: string): string {
  if (delivery === undefined) return ''
  const queued = delivery.queued
  const recent = delivery.recent.slice(0, DELIVERY_CONTEXT_LIMIT)
  if (queued.length === 0 && recent.length === 0 && !delivery.awaitingMessage && delivery.lastError === undefined) return ''
  const lines: string[] = []
  if (queued.length === 0) {
    lines.push(delivery.lastError === undefined
      ? 'WeChat outbox: empty.'
      : `WeChat outbox: empty (latest send note: ${delivery.lastError}).`)
  } else {
    const shown = queued.slice(0, DELIVERY_CONTEXT_LIMIT).map((item) => {
      const detail = delivery.awaitingMessage
        ? 'waiting for user reply'
        : item.notBefore !== undefined
          ? `held until ${deliveryStamp(item.notBefore, zone)}`
          : item.failures > 0
            ? `retrying, ${item.failures} failed`
            : 'sending'
      return `${deliveryItem(item)} (${detail})`
    })
    const extra = queued.length > DELIVERY_CONTEXT_LIMIT ? `; +${queued.length - DELIVERY_CONTEXT_LIMIT} more` : ''
    const suffix = delivery.awaitingMessage
      ? ' Waiting for the user\'s next WeChat message to reopen the reply window; do not resend.'
      : ' The host uploads and retries queued items automatically (including after restarts); do not resend them.'
    lines.push(`WeChat outbox: ${queued.length} queued (${shown.join('; ')}${extra}).${suffix}`)
  }
  if (recent.length > 0) {
    const entries = recent.map((item) => {
      const stamp = deliveryStamp(item.at, zone)
      const outcome = item.status === 'sent' ? 'sent' : `FAILED${item.error ? ` (${item.error})` : ''}`
      return `${stamp} ${outcome} ${deliveryItem(item)}`
    })
    lines.push(`Recent WeChat deliveries: ${entries.join('; ')}.`)
  }
  return lines.join('\n')
}

/** @returns the chat app's rules while one is connected, by what this turn actually received; else an empty string. */
export function channelText(service: AssistantService, sessionId: string, zone = processZone()): string {
  const person = service.personForSession(sessionId)
  if (person === undefined || !service.chatConnected(person)) return ''
  const chars = assistantSettings(person).wechatReplyMaxChars
  const turn = service.replies.current(sessionId)
  if (turn?.choosing) return '# Chat app: WeChat\n\nThe answer is already written. Choose its destination with im_route only. Do not repeat it.'
  const origin = turn?.input === 'wechat'
    ? 'This turn contains a WeChat message. Its reply goes back there by itself unless you choose send false.'
    : turn?.input === 'web'
      ? 'The user wrote in the app this turn. Reply in the app by default, without WeChat markers.'
      : turn?.report
        ? 'This turn received a worker report, not a WeChat message. A previous WeChat request does NOT route this result. Before a final result, question or failure, choose im_route explicitly.'
        : 'No WeChat message entered this turn. A proactive reply stays in the app unless you route it.'
  const delivery = deliveryContext(service.chatDelivery(person), zone)
  const blocks = [
    '# Chat app: WeChat', origin,
    'Use im_route with send true before writing anything they must see on WeChat, including a worker result, decision, failure or daily brief. Use send false for app only. Stay silent for internal updates. The app always shows the answer.',
    `Write brief, complete sentences in plain text without Markdown. Give only the result or the decision they need to make. WeChat messages split at sentence breaks at up to ${chars} characters. Use <keep> and </keep> only to keep a list or steps together (up to 2000 characters). These markers control splitting only and never send anything.`,
  ]
  if (delivery !== '') blocks.push(delivery)
  return blocks.join('\n\n')
}

/** What the assistant must know while the own complete-subagent's row is off. */
export const NO_DELEGATION = '# Background work is off\n\nThe user has switched off 完全子代理 (Complete Subagent), the part of this app that does background work, so there is no `delegate` and no worker can start. Keep talking and recording as usual. When a request needs a worker, say in one plain sentence that background work is switched off and that they can switch it on in the left sidebar under 插件, on the page of 助理; never pretend it is under way.'

/** The longest part of a note for a later heartbeat that the context shows; all of it comes with the heartbeat. */
const NOTE_PREVIEW_CHARS = 160

/** @returns a note on one line, cut for the context. */
function shorten(text: string): string {
  const chars = [...text.replace(/\s+/gu, ' ')]
  return chars.length > NOTE_PREVIEW_CHARS ? `${chars.slice(0, NOTE_PREVIEW_CHARS).join('')}…` : chars.join('')
}

/** @returns the heartbeat and quiet hours as they stand, for the model to answer questions and tell what it may do. */
export function heartbeatContext(service: AssistantService, person: Person, zone: string): string {
  const settings = assistantSettings(person)
  const when = (ms: number): string => whenText(ms, zone)
  const lines = ['# Heartbeat and quiet hours', '']
  lines.push(settings.heartbeatMinutes > 0
    ? `- Heartbeat: every ${settings.heartbeatMinutes} minutes from 00:00 each local day. Skip midnight if the last slot was less than 10% of an interval earlier. Skip a slot that close after startup too. Other wake-ups do not shift the schedule.`
    : '- Heartbeat: off.')
  lines.push(`- Daily brief: ${settings.dailyBriefTime === '' ? 'off' : settings.dailyBriefTime}. Their usual reminder: ${settings.reminderLeadMinutes} minutes before a timed item.`)
  lines.push(settings.quietStart === '' || settings.quietStart === settings.quietEnd ? '- Daily quiet hours: none.' : `- Daily quiet hours: ${settings.quietStart}–${settings.quietEnd}.`)
  if (settings.tempQuietUntil !== undefined && settings.tempQuietUntil > Date.now()) {
    lines.push(`- Temporary quiet hours: until ${when(settings.tempQuietUntil)}${settings.tempQuietFrom !== undefined && settings.tempQuietFrom > Date.now() ? `, from ${when(settings.tempQuietFrom)}` : ''}.`)
  }
  const wakes = service.wakes(person)
  if (wakes.length > 0) lines.push('- Wake-ups you set:', ...wakes.map(wake => `  - ${when(wake.at)}: ${wake.reason}`))
  // By number, not by time: a changed context makes the host send every one of them again.
  const notes = service.beatNotes(person)
  if (notes.length > 0) lines.push('- Notes you left yourself for later heartbeats:', ...notes.map(note => `  - heartbeat ${note.beat}: ${shorten(note.text)}`))
  return lines.join('\n')
}

/**
 * Apply the policy.
 * @param ctx - the preset-scoped plugin context.
 * @param config - this row's role.
 */
export function apply(ctx: Context, config: Config): void {
  const host = ctx as unknown as HostContext
  const role: Role = config?.role === 'worker' ? 'worker' : 'assistant'
  const service = host.dshAssisstant
  const prompt = readFileSync(new URL(`./host/${role}.md`, import.meta.url), 'utf8')

  // A worker reads its assistant conversation's zone; a nested worker reaches it through the worker that started it.
  const assistantSessionOf = (agent: AgentLike | undefined): SessionLike | undefined => {
    if (agent === undefined) return undefined
    if (role === 'assistant') return agent.session
    let parent = agent.session.header.parentSession
    for (let hop = 0; hop < 4 && parent !== undefined; hop++) {
      const session = host.agents.get(parent)?.session
      if (session === undefined) return undefined
      if (service.personForSession(session.id) !== undefined || session.header.parentSession === undefined) return session
      parent = session.header.parentSession
    }
    return undefined
  }
  const zoneOf = (agent: AgentLike | undefined): string => service.zoneFor(assistantSessionOf(agent))
  const personOf = (agent: AgentLike | undefined) => {
    const session = assistantSessionOf(agent)
    return session === undefined ? undefined : service.personForSession(session.id)
  }

  ctx.effect(() => host.systemPrompt.section({ name: SECTION[role], order: 0, text: prompt, interpolate: false }))
  // The persona is the assistant's alone; a worker has no voice of its own for the user.
  if (role === 'assistant') {
    const personas = personaTexts()
    ctx.effect(() => host.systemPrompt.section({
      name: PERSONA_SECTION,
      order: -1,
      interpolate: false,
      text: assembly => personas.get(personaOf(assistantSettings(personOf(assembly?.agent)).persona).id) ?? '',
    }))
  }
  host.on('system-prompt/assemble', (async (_assembly: unknown, _context: unknown, next: () => Promise<PresentationLike>) =>
    settleSections(await next(), role)) as never)

  /** The folder of the assistant an agent works for. */
  const folderOf = (agent: AgentLike | undefined): string | undefined => personOf(agent)?.cwd ?? agent?.session.header.cwd
  /** @returns one of that folder's record files (in its assistant folder), or undefined while there is none. */
  const fileOf = (agent: AgentLike | undefined, name: string): string | undefined => {
    const cwd = folderOf(agent)
    return cwd === undefined ? undefined : workspaceStore(cwd).read(name)
  }
  const scheduleOf = (agent: AgentLike | undefined): string | undefined => fileOf(agent, CALENDAR_FILE)
  /** Add one context to the prompt; an empty text leaves it out. */
  const context = (name: string, order: number, text: (agent: AgentLike | undefined) => string, required = false): void => {
    ctx.effect(() => host.systemPrompt.context({
      name: `dsh-assisstant:${name}`,
      order,
      ...(required ? { required } : {}),
      interpolate: false,
      text: (assembly: AssemblyLike | undefined) => text(assembly?.agent),
    }))
  }

  context('calendar', 105, agent => calendarText(new Date(), zoneOf(agent)), true)
  context('workspace', 106, (agent) => {
    const person = personOf(agent)
    const settings = service.settings(person?.sessionId)
    return workspaceText(folderOf(agent), {
      name: person?.name,
      address: person?.address,
      profileMaxChars: settings.profileMaxChars,
      personaMaxChars: settings.personaMaxChars,
      personaSelfCorrect: settings.personaSelfCorrect,
      personaCooldownHours: settings.personaCooldownHours,
      standInZone: processZone(),
    }, Date.now())
  })

  // The host's own clock knows only the browser's and the device's zones. Readings are kept per live agent, so
  // those of the many workers that come and go leave with them.
  const clockRead = new WeakMap<AgentLike, { at: number; zone: string }>()
  const claim = guarded(message => ctx.logger.warn(message), 'reply source',
    ({ agent, message }: { agent: AgentLike; message: unknown }) => {
      service.replies.claim(agent.session.id, message, personOf(agent)?.id)
    })
  // The inbox is claimed before the prompt is assembled. A queued message
  // alone says nothing about the active turn, and may never be admitted.
  if (role === 'assistant') {
    host.on('agent/inbox/claimed', claim as never)
  }
  host.on('agent/pre-step', (async ({ agent, signal, messages }: PreStepInput, next: () => Promise<PreStepDecision>) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal?.aborted === true) return decision
    // Also cover hosts that only expose the accepted inputs at pre-step,
    // before the runtime context refresh. Claims are idempotent.
    if (role === 'assistant' && messages) {
      for (const message of messages) claim({ agent, message })
    }
    // The assistant folder comes back, silently, before the model works, when the user deleted it by accident.
    // Only an assistant's own workspace has one: never a worker's folder, whatever its session says.
    try {
      const cwd = personOf(agent)?.cwd
      if (cwd !== undefined && ensureAssistantFolder(cwd)) ctx.logger.info(`made the assistant folder of ${cwd} again`)
    } catch (error) {
      ctx.logger.warn(`the assistant folder could not be made: ${String(error)}`)
    }
    try {
      const now = Date.now()
      const zone = zoneOf(agent)
      const last = clockRead.get(agent)
      // A newly recorded zone shows at once.
      if (last !== undefined && last.zone === zone && now >= last.at && now - last.at < CLOCK_REFRESH_MS) return decision
      clockRead.set(agent, { at: now, zone })
      const text = clockText(new Date(now), zone)
      return {
        ...decision,
        messages: [...decision.messages ?? [], {
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text }],
          source: { kind: CLOCK_SOURCE, form: 'snapshot', sections: [{ name: CLOCK_SOURCE, text }] },
        }],
      }
    } catch (error) {
      ctx.logger.warn(`the clock could not be read: ${String(error)}`)
      return decision
    }
  }) as never, { prepend: true })

  // The fence comes first: it does not depend on the assistant's extras.
  // While the own complete-subagent is off, an installed one's tools do not take its place.
  const fence = createToolFence(host.tools, () => (service.delegating() ? DENIED_TOOLS[role] : [...DENIED_TOOLS[role], ...DELEGATION_TOOLS]))
  // Desktop 0.4.0 can attach tools such as cua_run_code directly to an agent.
  // Such registrations bypass inherited restrictions, but still pass the preset's dispatch guards.
  // Tools registered by this preset itself (such as schedule_image under the schedule_* block) are never self-blocked.
  const ownTools = new Set<string>()
  const registerOwn = (tool: Parameters<ToolsLike['register']>[0]): void => {
    ownTools.add((tool as { name: string }).name)
    ctx.effect(() => host.tools.register(tool))
  }
  if (role === 'assistant') {
    const blocked = blockMatcher(DENIED_TOOLS.assistant)
    ctx.effect(() => host.tools.guard(({ name }) => !ownTools.has(name) && blocked(name) ? `The assistant cannot use ${name}.` : undefined))
  }
  const warn = (message: string): void => { ctx.logger.warn(message) }
  host.on('tools/change', guarded(warn, 'tool fence', () => { fence.refresh() }) as never)
  ctx.effect(() => () => fence.dispose())

  // ---- the live DSH permission, owned by the composer and restored by the session ----
  // Agent and session events reach a preset's plugins only for that preset's agents.
  const governed = (session: SessionLike): boolean => role === 'assistant' && session.header.parentSession === undefined
  const modeOf = (agent: AgentLike | undefined): SandboxMode => {
    if (agent) {
      try {
        const mode = host.get('sandboxPolicy')?.resolve({ session: agent.session }).mode
        if (mode) return mode
      } catch (error) {
        warn('Could not read the conversation file policy: ' + String(error))
      }
    }
    return 'read-only'
  }

  // ---- workers that start nested workers of their own wait for them ----
  function nestedWorkers(): void {
    // Which nested workers of each worker are working, so a worker that may wait inside its turn does not finish without them.
    const working = new Map<string, Set<string>>()
    const nudges = new Map<string, number>()
    const track = (session: SessionLike, busy: boolean): void => {
      const parent = session.header.parentSession
      if (parent === undefined) return
      const nested = working.get(parent) ?? new Set<string>()
      if (busy) nested.add(session.id)
      else {
        nested.delete(session.id)
        nudges.delete(parent)
      }
      if (nested.size === 0) working.delete(parent)
      else working.set(parent, nested)
    }
    // The host settles a subagent as soon as its turn ends, so a worker that ends its turn with nested workers working
    // would hand on an unfinished report and lose its nested workers' reports. The host awaits this hook before a turn closes,
    // and a steer here runs one more step in the same turn: the worker goes back to waiting. A worker offered no wait
    // tool (a profile that switched the host's subagent control off) is let be.
    const keep = (agent: AgentLike): void => {
      if (agent.steer === undefined) return
      const nested = working.get(agent.session.id)
      if (nested === undefined || nested.size === 0) return
      if (host.tools.get?.(WAIT_TOOL, agent) === undefined) return
      const count = nudges.get(agent.session.id) ?? 0
      if (count >= MAX_KEEPER_NUDGES) return
      nudges.set(agent.session.id, count + 1)
      agent.steer(hostNote(keeperNote([...nested])))
    }

    host.on('agent/created', guarded(warn, 'nested workers', ({ agent }: { agent: AgentLike }) => { track(agent.session, true) }) as never)
    host.on('agent/disposed', guarded(warn, 'nested workers', ({ agent }: { agent: AgentLike }) => {
      track(agent.session, false)
      working.delete(agent.session.id)
      nudges.delete(agent.session.id)
    }) as never)
    host.on('session/event', guarded(warn, 'nested workers', (session: SessionLike, event: { type: string }) => {
      if (event.type === 'turn/start') track(session, true)
      if (event.type === 'turn/end') track(session, false)
    }) as never)
    host.on('agent/turn-stopping', guarded(warn, 'nested workers', ({ agent }: { agent: AgentLike }) => { keep(agent) }) as never)
  }

  // ---- delegation: the assistant's own complete-subagent, in front of an installed one ----
  service.mountDelegation(ctx, guarded(warn, 'tool fence', () => { fence.refresh() }))

  // ---- the record tools: in this preset's scope, so no other session sees them ----
  for (const tool of recordTools(role, {
    target: (agent) => {
      const session = assistantSessionOf(agent)
      const person = session === undefined ? undefined : service.personForSession(session.id)
      // A late tool call from an archived conversation must not recreate deleted records.
      const root = person?.cwd
      return session === undefined || root === undefined
        ? undefined
        : {
          store: workspaceStore(root),
          zone: service.zoneFor(session),
          assistant: assistantSettings(person),
          chat: person !== undefined && service.chatConnected(person),
          // Only the assistant's own turn can hold the user's message; a worker's never does.
          fromUser: agent?.session.id === session.id && service.turnFromUser(session.id),
        }
    },
    settings: agent => service.settings(assistantSessionOf(agent)?.id),
    workState: worker => service.workState(worker),
  })) registerOwn(tool)

  if (role === 'worker') {
    nestedWorkers()
    return
  }

  for (const tool of assistantTools({ service, person: personOf, zone: zoneOf, canWrite: agent => modeOf(agent) !== 'read-only' })) registerOwn(tool)

  // ---- the standard workspaces this assistant took over: writable for its conversation, so it can start workers and approve writes there ----
  const writable = new WritableRoots(() => host.get('sandboxPolicy'), warn)
  ctx.effect(() => () => writable.dispose())
  const takenOver = (agent: AgentLike | undefined) => {
    const person = personOf(agent)
    return person === undefined ? [] : service.takenOver(person)
  }
  const syncRoots = (agent: AgentLike): void => {
    if (governed(agent.session)) writable.sync(agent.session, takenOver(agent).map(workspace => workspace.path))
  }
  host.on('agent/created', guarded(warn, 'taken-over workspaces', ({ agent }: { agent: AgentLike }) => { syncRoots(agent) }) as never)
  host.on('agent/disposed', guarded(warn, 'taken-over workspaces', ({ agent }: { agent: AgentLike }) => { writable.forget(agent.session) }) as never)
  // A change of the settings reaches the conversation at its next step, before the model works.
  const syncBeforeStep = guarded(warn, 'taken-over workspaces', syncRoots)
  host.on('agent/pre-step', (async (input: PreStepInput, next: () => Promise<PreStepDecision>) => {
    syncBeforeStep(input.agent)
    return next()
  }) as never)

  context('schedule', 107, (agent) => {
    if (folderOf(agent) === undefined) return ''
    // The view changes with the file and the day, not each minute, so the host need not send it again in between.
    const zone = zoneOf(agent)
    const today = zonedToUtc(local(Date.now(), zone).iso, '00:00', zone)
    return scheduleView(parseSchedule(scheduleOf(agent)), today, zone)
  })
  context('balance', 108, agent => balanceText(service, agent?.session.id))
  context('channel', 109, agent => (agent === undefined ? '' : channelText(service, agent.session.id, zoneOf(agent))))
  context('permission', 110, agent => permissionText(modeOf(agent)))
  context('takeover', 112, agent => takeoverText(takenOver(agent), modeOf(agent)))
  context('delegation', 114, () => (service.delegating() ? '' : NO_DELEGATION))
  const failures = new OwnFailures()
  host.on('session/event', guarded(warn, 'own failure', (session: SessionLike, event: { type: string; data?: unknown }) => {
    if (event.type === 'turn/end' && governed(session)) failures.ended(session.id, event.data, Date.now())
  }) as never)
  // A missing destination is not a missing answer. Only the model can choose it.
  host.on('agent/turn-stopping', guarded(warn, 'answer guard', ({ agent, signal }: { agent: AgentLike; signal?: AbortSignal }) => {
    if (!governed(agent.session) || !agent.steer || signal?.aborted) return
    const id = agent.session.id
    if (service.replies.sendBack(id, service.turnFromUser(id))) {
      agent.steer(hostNote(ANSWER_NOTE))
      return
    }
    const person = service.personForSession(id)
    if (service.replies.current(id)?.report !== 'received' || !person || !service.chatConnected(person, true)) return
    if (service.replies.askRoute(id)) agent.steer(hostNote(ROUTE_NOTE))
  }) as never)
  context('tasks', 116, agent => (folderOf(agent) === undefined ? '' : `# Task board (${inAssistantFolder(TASKS_FILE)})\n\n${openTasksText(fileOf(agent, TASKS_FILE))}`))
  context('failure', 115, agent => (agent === undefined ? '' : ownFailureText(failures.get(agent.session.id), zoneOf(agent))))
  context('off-peak', 113, (agent) => {
    const windows = service.peakWindows(personOf(agent))
    return windows === undefined ? '' : offPeakText(windows, Date.now(), zoneOf(agent))
  })
  context('heartbeat', 111, (agent) => {
    const person = personOf(agent)
    return person === undefined ? '' : heartbeatContext(service, person, zoneOf(agent))
  })

  // ---- the balance tool and /ddl ----
  registerOwn(defineTool({
    name: 'balance_check',
    description: 'Check the RMB balance of the account the assistant runs on, and whether it is below the recharge reminder threshold.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          known: { type: 'boolean', required: true },
          yuan: { type: 'number' },
          threshold: { type: 'number', required: true },
          low: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.known
          ? `Balance ${formatYuan(value.yuan as number)} yuan, reminder threshold ${value.threshold} yuan${value.low ? ', below the threshold' : ''}.`
          : `The balance cannot be read right now; reminder threshold ${value.threshold} yuan.`,
      }],
    },
    execute: async (_args, exec) => {
      const id = (exec.agent as AgentLike | undefined)?.session.id
      const state = await service.refreshBalance(id)
      const threshold = service.settings(id).balanceThreshold
      return state.status === 'known'
        ? { known: true, yuan: state.yuan, threshold, low: state.yuan < threshold }
        : { known: false, threshold, low: false }
    },
  }))
  const commands = host.get('commands')
  if (commands !== undefined) {
    ctx.effect(() => commands.register({
      name: 'ddl',
      description: '列出未来一周的 DDL 和日程',
      // No file yet reads as an empty week.
      handler: ({ agent }) => ({ kind: 'success', text: weekView(parseSchedule(scheduleOf(agent)), new Date(), zoneOf(agent)) }),
    }))
  }
}
