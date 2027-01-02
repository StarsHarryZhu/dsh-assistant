import { reminderNote } from '../src/host/reminder-reply.ts'
import { parseSchedule, writeSchedule } from '../src/shared/schedule-store.ts'
import { exportWorkspace } from '../src/host/workspace-zip.ts'
import { existsSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config, apply } from '../src/index.ts'
import * as subagentsRow from '../src/complete-subagent.ts'
import * as wechatRow from '../src/im-robot.ts'
import { REASONS } from '../src/host/wechat-link.ts'
import type { AssistantService } from '../src/host/service.ts'
import type { ImDeliveryStatus, ImLoginState, HostNoteLike } from '../src/host/types.ts'
import type { OwnWechatOptions } from '../src/host/own-wechat.ts'
import { apply as applyPolicy, channelText } from '../src/policy.ts'
import { FakeContext, FakeTools, fakeAgent, fakeSession, own as ownPath } from './helpers.ts'
import { parseTasks, writeTasks } from '../src/shared/tasks.ts'
import { RecordStore } from '../src/host/records/store.ts'

const own = vi.hoisted(() => ({
  subagents: undefined as unknown as object,
  startWechat: undefined as unknown as (scope: unknown, options: never) => unknown,
}))
vi.mock('../src/host/own-subagents.ts', async original => ({
  ...await original<object>(),
  SUBAGENT_SERVICES: [],
  OwnSubagents: class { constructor() { Object.assign(this, own.subagents) } },
}))
vi.mock('../src/host/own-wechat.ts', async original => ({
  ...await original<object>(),
  startWechat: (scope: unknown, options: never) => own.startWechat(scope, options),
}))

/** The preset registry: `list()`, left untouched (hidden presets stay for display and explicit selection), and each session's preset. */
class Registry {
  readonly presets = new Map<string, string>()
  async list() { return [{ id: 'standard' }, { id: 'dsh-assisstant' }, { id: 'dsh-assisstant-worker' }] }
  presetForSession(session: { id: string }) { return this.presets.get(session.id) ?? null }
}

const mounted: FakeContext[] = []
afterEach(() => { for (const ctx of mounted.splice(0)) ctx.dispose() })

function setup(initial: Record<string, unknown> = {}, host: { registry?: Registry; services?: Record<string, unknown>; rows?: boolean; subagents?: Record<string, unknown> } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsa-plugin-'))
  const store: Record<string, unknown> = { ...initial }
  const config = new Proxy({}, { get: (_target, key: string) => ({ get: () => store[key] }) })
  const registry = host.registry ?? new Registry()
  const agents = new Map<string, ReturnType<typeof fakeAgent>>()
  const created: { cwd?: string; agentPreset?: string }[] = []
  const prompts: { sessionId: string; text: string; message: HostNoteLike }[] = []
  const robotCalls: string[] = []
  const scheduleCalls: string[] = []
  const childModels: unknown[] = []
  let loginStates: ImLoginState[] = []
  let deliveryState: ImDeliveryStatus = { queued: [], recent: [], awaitingMessage: false }
  const titles = new Map<string, { title: string; source: { kind: string } }>()
  const renames: string[] = []
  let ctx: FakeContext
  // The own copies are replaced by recorders here; their modules have specs with the real vendored code.
  const starts: unknown[] = []
  own.subagents = { start: (row: unknown) => { starts.push(row) }, running: false, mount: () => undefined, setChildModels: (models: unknown) => { childModels.push(models) }, notes: () => undefined, startWorker: async () => 'w', ...host.subagents }
  own.startWechat = () => {
    return {
        async *login(bindingId: string) {
          robotCalls.push(`login:${bindingId}`)
          for (const state of loginStates) yield state
        },
        bind: async (bindingId: string, target: { sessionId: string }) => { robotCalls.push(`bind:${bindingId}:${target.sessionId}`) },
        unbind: async (bindingId: string) => { robotCalls.push(`unbind:${bindingId}`) },
        status: () => ({ bound: false }),
        setBindingOptions: (bindingId: string, options: unknown) => {
          robotCalls.push(`binding-options:${bindingId}:${JSON.stringify(options)}`)
          return { bound: true }
        },
        send: (bindingId: string, text: string) => { robotCalls.push(`send:${bindingId}:${text}`) },
        route: (bindingId: string, route: { chat: boolean; notBefore?: number; files?: readonly string[] }) => {
          robotCalls.push(`route:${bindingId}:${route.chat}${route.notBefore === undefined ? '' : ':held'}${route.files === undefined ? '' : `:${route.files.join('|')}`}`)
          return true
        },
      reconnect: async () => ({ bound: true }),
      diagnose: async () => ({ ok: true, checks: [] }),
      delivery: () => deliveryState,
    }
  }
  const services = {
    agents: { get: (id: string) => agents.get(id), list: () => agents.values() },
    agentPresets: registry,
    sessionController: {
      create: async (request: { cwd?: string; agentPreset?: string }) => {
        created.push(request)
        return { sessionId: `session-${created.length}` }
      },
      resolveAgent: async (sessionId: string) => ({
        agent: { followup: (message: HostNoteLike) => { prompts.push({ sessionId, message, text: message.content[0]?.text ?? '' }) } },
      }),
      cancel: () => undefined,
    },
    settings: {
      describe: () => [{ ns: 'dsh-assisstant' }],
      mutate: async (_ns: string, ops: readonly { path: readonly string[]; value: unknown }[]) => {
        for (const op of ops) store[op.path[0] as string] = op.value
        ctx.emit('loader/volatile-update')
      },
    },
    sessionTitle: {
      get: (session: { id: string }) => titles.get(session.id),
      rename: (session: { id: string }, title: string) => {
        renames.push(`${session.id}:${title}`)
        const snapshot = { title, source: { kind: 'user' } }
        titles.set(session.id, snapshot)
        ctx.emit('session/event', session, { type: 'session/title', data: snapshot })
        return snapshot
      },
    },
    credentials: { resolve: async () => undefined },
    schedule: {
      catalog: async () => [
        { id: 'old-1', target: { kind: 'session', sessionId: 's-mom' } },
        { id: 'old-2', target: { kind: 'session', sessionId: 's-mom' } },
        { id: 'theirs', target: { kind: 'session', sessionId: 's-other' } },
      ],
      edit: async ({ id }: { id: string }, actor?: string) => { scheduleCalls.push(`${actor}:${id}`) },
    },
    ...host.services,
  }
  ctx = new FakeContext(services)
  mounted.push(ctx)
  apply(ctx as never, config as never)
  const service = ctx.get('dshAssisstant') as AssistantService
  /** Switch one of the sub-plugins' rows on. */
  const row = (plugin: { apply(ctx: never): void }): FakeContext => {
    const scope = new FakeContext({ ...services, dshAssisstant: service })
    mounted.push(scope)
    plugin.apply(scope as never)
    return scope
  }
  if (host.rows !== false) for (const plugin of [subagentsRow, wechatRow]) row(plugin)
  const settle = () => new Promise(resolve => setTimeout(resolve, 10))
  const update = (patch: Record<string, unknown>) => services.settings.mutate('dsh-assisstant', Object.entries(patch).map(([key, value]) => ({ path: [key], value })))
  return { ctx, store, registry, agents, created, prompts, robotCalls, scheduleCalls, childModels, titles, renames, service, settle, update, root, row, starts, setLogin: (states: ImLoginState[]) => { loginStates = states }, setDelivery: (state: ImDeliveryStatus) => { deliveryState = state } }
}

describe('a due reminder', () => {
  it('is answered without the model in an assistant conversation, and left alone elsewhere', async () => {
    const { ctx } = setup({ people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom' }] })
    const stream = ctx.listeners.get('llm/stream')?.[0] as (options: unknown, next: () => unknown) => unknown
    const messages = [{ role: 'user', content: [{ type: 'text', text: reminderNote(['该吃药了。']) }], source: { kind: 'host-note' } }]
    const next = () => 'model'
    expect(stream({ sessionId: 'other', messages }, next)).toBe('model')
    expect(stream({ sessionId: 's-mom', messages: [{ ...messages[0], source: { kind: 'user' } }] }, next)).toBe('model')
    const chunks: unknown[] = []
    for await (const chunk of stream({ sessionId: 's-mom', messages }, next) as AsyncIterable<unknown>) chunks.push(chunk)
    expect(chunks).toContainEqual({ type: 'text-delta', index: 0, text: '该吃药了。' })
  })
})

describe('the worker models', () => {
  it('are looked up by a worker the settings row starts under the assistant, filed on its board, whose report wakes no one', async () => {
    vi.useFakeTimers()
    try {
      const folder = mkdtempSync(join(tmpdir(), 'dsa-research-'))
      const started: { request: { description: string; prompt: string } }[] = []
      const listed: { id: string }[] = []
      const { ctx, registry } = setup({ people: [{ id: 'mom', name: '阿福', cwd: folder, sessionId: 's-mom' }] }, {
        services: {
          llm: {
            listProviders: () => [{ id: 'deepseek-account' }],
            listModels: async () => listed,
            resolveModelInfo: async () => ({ name: 'Flash' }),
          },
        },
        subagents: {
          running: true,
          notes: () => [],
          startWorker: async (_parent: unknown, request: { description: string; prompt: string }) => {
            started.push({ request })
            return 'research-1'
          },
        },
      })
      await vi.advanceTimersByTimeAsync(61_000)
      expect(started).toHaveLength(0)
      listed.push({ id: 'deepseek-flash' })
      ctx.emit('llm/models-updated', 'deepseek-account')
      await vi.advanceTimersByTimeAsync(1)
      expect(started).toHaveLength(1)
      expect(started[0]?.request).toMatchObject({ inheritModel: true })
      expect(started[0]?.request).not.toHaveProperty('model')
      expect(started[0]?.request).not.toHaveProperty('reasoningEffort')
      expect(started[0]?.request.prompt).toContain('- deepseek-account/deepseek-flash')
      const tasks = parseTasks(readFileSync(ownPath(folder, 'tasks.json'), 'utf8'))
      expect(tasks).toMatchObject([{ title: '更新模型信息：deepseek-flash', worker: 'research-1', status: 'working' }])
      // Its report goes to no one; any other worker's still reaches the assistant.
      registry.presets.set('s-mom', 'dsh-assisstant')
      const delivered: unknown[] = []
      const agent = { ...fakeAgent(fakeSession('s-mom')), followup: (message: unknown) => { delivered.push(message) } }
      ctx.emit('agent/created', { agent })
      const settled = (worker: string) => ({
        role: 'user',
        content: [{ type: 'text', text: `Background subagent ${worker} finished and will do no further work unless you send it more.` }, { type: 'text', text: 'Its closing message:' }, { type: 'text', text: 'Status: done' }],
        source: { kind: 'subagent-settled', senderSessionId: worker },
      })
      agent.followup(settled('research-1'))
      agent.followup(settled('w-real'))
      expect(delivered).toEqual([settled('w-real')])
      expect(parseTasks(readFileSync(ownPath(folder, 'tasks.json'), 'utf8'))[0]?.status).toBe('done')
      expect(ctx.warnings).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves the task board alone when it cannot be read while filing a research worker', async () => {
    vi.useFakeTimers()
    try {
      const folder = mkdtempSync(join(tmpdir(), 'dsa-research-'))
      const old = writeTasks([{ id: 'old1', title: '旧任务', status: 'working', detail: '', at: Date.now() }])
      writeFileSync(ownPath(folder, 'tasks.json'), old)
      const model = 'deepseek-flash-research-eio'
      const listed: { id: string }[] = []
      const { ctx } = setup({ people: [{ id: 'mom', name: '阿福', cwd: folder, sessionId: 's-mom', settings: { workerModels: [{ provider: 'deepseek-account', model }] } }] }, {
        services: {
          llm: {
            listProviders: () => [{ id: 'deepseek-account' }],
            listModels: async () => listed,
            resolveModelInfo: async () => ({ name: 'Flash' }),
          },
        },
        subagents: { running: true, notes: () => [], startWorker: async () => 'research-1' },
      })
      await vi.advanceTimersByTimeAsync(61_000)
      listed.push({ id: model })
      const read = vi.spyOn(RecordStore.prototype, 'readForChange').mockImplementation(() => { throw new Error('EIO') })
      try {
        ctx.emit('llm/models-updated', 'deepseek-account')
        await vi.advanceTimersByTimeAsync(1)
        expect(ctx.warnings.some(warning => warning.includes('could not file worker research-1'))).toBe(true)
        expect(readFileSync(ownPath(folder, 'tasks.json'), 'utf8')).toBe(old)
      } finally {
        read.mockRestore()
      }
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a schedule from ddl.md', () => {
  it('joins schedule.json at start, beside what is there already, and rests as ddl.md.migrated, all in the assistant folder', () => {
    const folder = mkdtempSync(join(tmpdir(), 'dsa-move-'))
    writeFileSync(join(folder, 'ddl.md'), '# DDL\n\n## 待完成\n\n- [ ] 2030-01-01T10:00Z · 日程 · 旧的\n- [x] 2030-01-02T10:00Z · 日程 · 做完的（完成 2029-12-01T10:00Z）\n')
    // An assistant of 0.3: schedule.json in the workspace itself, which moves into .assistant/ first.
    writeFileSync(join(folder, 'schedule.json'), writeSchedule([{ id: 'a1b2', title: '新的', kind: '日程', start: Date.parse('2030-01-03T10:00Z'), reminders: [] }]))
    setup({ people: [{ id: 'mom-ddl', name: '妈妈', cwd: folder, sessionId: 's-mom' }] })
    expect(parseSchedule(readFileSync(ownPath(folder, 'schedule.json'), 'utf8')).map(item => item.title)).toEqual(['旧的', '新的'])
    expect(existsSync(join(folder, 'ddl.md'))).toBe(false)
    expect(existsSync(join(folder, 'schedule.json'))).toBe(false)
    expect(readFileSync(ownPath(folder, 'ddl.md.migrated'), 'utf8')).toContain('做完的')
  })
})

describe('the settings row', () => {
  it('provides the service with defaults and leaves the preset registry list intact', async () => {
    const originalList = Registry.prototype.list
    const { service, registry } = setup()
    expect(service.settings().compactRatio).toBe(0.5)
    expect(Registry.prototype.list).toBe(originalList)
    expect(registry.list).toBe(originalList)
    expect((await registry.list()).map(row => row.id)).toEqual(['standard', 'dsh-assisstant', 'dsh-assisstant-worker'])
  })

  it('shares simultaneous balance queries but keeps separate check intervals and manual updates', async () => {
    vi.useFakeTimers()
    try {
      let yuan = 5
      const getBalance = vi.fn(async () => ({ status: 'ready', value: [{ currency: 'CNY', balance: String(yuan) }], bonusWallets: [] }))
      const { service } = setup({ people: [
        { id: 'a', name: 'One', sessionId: 's1', settings: { balanceCheckMinutes: 1 } },
        { id: 'b', name: 'Two', sessionId: 's2', settings: { balanceCheckMinutes: 3 } },
      ] }, { services: { deepseekAccount: { getBalance } } })
      await vi.advanceTimersByTimeAsync(0)
      expect(getBalance).toHaveBeenCalledTimes(1)
      yuan = 12
      await vi.advanceTimersByTimeAsync(60_000)
      expect(service.balance('s1')).toMatchObject({ yuan: 12 })
      expect(service.balance('s2')).toMatchObject({ yuan: 5 })
      await vi.advanceTimersByTimeAsync(120_000)
      expect(getBalance).toHaveBeenCalledTimes(4)
      expect(service.balance('s2')).toMatchObject({ yuan: 12 })
      yuan = 15
      await service.refreshBalance('s2')
      expect(service.balance('s1')).toMatchObject({ yuan: 12 })
      expect(service.balance('s2')).toMatchObject({ yuan: 15 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores legacy peak hours and gates the built-in windows per assistant', () => {
    const { service } = setup({ peakHours: '20:00-22:00', people: [
      { id: 'a', name: 'One', sessionId: 's1' },
      { id: 'b', name: 'Two', sessionId: 's2', settings: { offPeakWork: false } },
    ] })
    expect(service.peakWindows(service.people()[0])).toEqual([{ start: 540, end: 720 }, { start: 840, end: 1080 }])
    expect(service.peakWindows(service.people()[1])).toBeUndefined()
  })

  it('creates a conversation for each new assistant in the folder it chose and writes it back', async () => {
    const { store, created, prompts, settle } = setup({ people: [{ id: 'mom', name: '妈妈', cwd: '/w/mom' }] })
    await settle()
    expect(created).toEqual([{ cwd: '/w/mom', agentPreset: 'dsh-assisstant' }])
    expect(store.people).toEqual([{ id: 'mom', name: '妈妈', cwd: '/w/mom', sessionId: 'session-1' }])
    // A session that never ran a turn is a blank page in the host's view, so the assistant speaks first.
    expect(prompts.map(prompt => prompt.sessionId)).toEqual(['session-1'])
    expect(prompts[0]?.text).toContain('first meeting')
    expect(prompts[0]?.text).toContain('ask in the same message')
  })

  it('hands the new assistant what the user wrote about where they are', async () => {
    const { prompts, settle } = setup({ people: [{ id: 'mom', name: '妈妈', cwd: '/w/mom', zoneHint: '上海' }] })
    await settle()
    expect(prompts[0]?.text).toContain('"上海"')
    expect(prompts[0]?.text).toContain('field Time zone')
  })

  it('creates no conversation for an entry without a folder', async () => {
    const { store, created, settle } = setup({ people: [{ id: 'mom', name: '妈妈' }] })
    await settle()
    expect(created).toEqual([])
    expect(store.people).toEqual([{ id: 'mom', name: '妈妈' }])
  })

  it('still loads a row that stored settings moved elsewhere', () => {
    const resolved = (Config as unknown as (value: unknown) => Record<string, unknown>)({ workspaceRoot: '~/x', watchdogStallMinutes: 120, workerModel: 'deepseek-pro' })
    expect(resolved).toHaveProperty('workerModels')
  })

  it('runs a WeChat binding request and stores each state for the page', async () => {
    const { store, update, settle, robotCalls, setLogin } = setup({ people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom' }] })
    setLogin([{ status: 'qr', qr: 'https://qr', expiresAt: 9 }, { status: 'bound', user: 'wx***' }])
    await update({ wechatRequest: { personId: 'mom', action: 'bind', nonce: 'n1' } })
    await settle()
    expect(robotCalls).toContain('login:mom')
    expect(robotCalls).toContain('bind:mom:s-mom')
    expect((store.wechatState as Record<string, { status: string }>).mom?.status).toBe('bound')
  })

  it('drops the QR code when the binding is cancelled, leaving other assistants alone', async () => {
    const { store, update, settle } = setup({
      people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom' }, { id: 'dad', name: '爸爸', cwd: '/d', sessionId: 's-dad' }],
      wechatState: { mom: { status: 'qr', qr: 'https://qr', updatedAt: 1 }, dad: { status: 'bound', user: 'u', updatedAt: 1 } },
    })
    await settle()
    await update({ wechatRequest: { personId: 'mom', action: 'cancel', nonce: 'c1' } })
    await settle()
    expect(store.wechatState).toEqual({ dad: { status: 'bound', user: 'u', updatedAt: 1 } })
  })

  it('unbinds a removed person and forgets their state', async () => {
    const { store, update, settle, robotCalls } = setup({
      people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom' }],
      wechatState: { mom: { status: 'bound', user: 'u', updatedAt: 1 } },
    })
    await update({ people: [] })
    await settle()
    expect(robotCalls).toContain('unbind:mom')
    expect(store.wechatState).toEqual({})
  })

  it('expires a QR code left from before a restart, and ignores the stored request', async () => {
    const { store, settle, robotCalls } = setup({
      wechatState: { mom: { status: 'qr', qr: 'x', updatedAt: 1 } },
      wechatRequest: { personId: 'mom', action: 'bind', nonce: 'old' },
    })
    await settle()
    expect((store.wechatState as Record<string, { status: string }>).mom?.status).toBe('expired')
    expect(robotCalls.some(call => call.startsWith('login'))).toBe(false)
  })

  it('leaves each assistant conversation on the model its composer chose when the settings change', async () => {
    const { agents, registry, update } = setup()
    const user = fakeAgent(fakeSession('r1'), { provider: 'p', model: 'chosen', reasoningEffort: 'low' })
    agents.set('r1', user)
    registry.presets.set('r1', 'dsh-assisstant')
    await update({ compactRatio: 0.8 })
    expect(user.selections).toEqual([])
    expect(user.model.current()).toEqual({ provider: 'p', model: 'chosen', reasoningEffort: 'low' })
  })

  it('ignores legacy assistant permissions instead of overwriting a live composer choice', async () => {
    const person = { id: 'mom', name: '妈妈', cwd: '/w', sessionId: 'r1' }
    const { agents, update } = setup({ people: [person] })
    const user = fakeAgent(fakeSession('r1'))
    agents.set('r1', user)
    await update({ compactRatio: 0.8 })
    expect(user.session.appended).toEqual([])
    await update({ people: [{ ...person, settings: { sandboxMode: 'read-only' } }] })
    expect(user.session.appended).toEqual([])
  })

  it('ticks on the clock minute even when the plugin was mounted mid-minute', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-18T12:50:37Z') })
    try {
      const cwd = mkdtempSync(join(tmpdir(), 'dsa-minute-'))
      writeFileSync(ownPath(cwd, 'profile.md'), '# Profile\n\n- Time zone: UTC\n')
      const settings = { heartbeatMinutes: 60, quietStart: '', quietEnd: '', dailyBriefTime: '' }
      const { prompts, ctx } = setup({ people: [{ id: 'clock', name: 'Clock', cwd, sessionId: 'clock-root', settings }] })
      await vi.advanceTimersByTimeAsync(563_000 - 1)
      const regular = () => prompts.filter(p => p.text.includes('Heartbeat 1.'))
      expect(regular()).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(regular()).toHaveLength(1)
      expect(regular()[0]?.text).toContain('13:00 (UTC)')
      ctx.dispose()
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(prompts.some(p => p.text.includes('Heartbeat 2.'))).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('wakes an assistant after a start of the app with the workers that were cut off, and tidies by itself what is over', async () => {
    vi.useFakeTimers()
    try {
      const folder = mkdtempSync(join(tmpdir(), 'dsa-start-'))
      // Quiet hours off, so the hour the specs run at does not matter.
      const people = [{ id: 'start', name: '阿福', cwd: folder, sessionId: 'start-r', settings: { quietStart: '', quietEnd: '', dailyBriefTime: '' } }]
      const LAUNCH = Symbol.for('dsh-assisstant.launch')
      const first = setup({ people })
      for (const id of ['start-w1', 'start-w2', 'start-other']) first.registry.presets.set(id, 'dsh-assisstant-worker')
      first.registry.presets.set('start-r', 'dsh-assisstant')
      const conversation = fakeSession('start-r')
      const worker = fakeSession('start-w1', { parentSession: 'start-r' })
      const done = fakeSession('start-w2', { parentSession: 'start-r' })
      first.ctx.emit('session/event', conversation, { type: 'subagent/catalog', data: { childId: 'start-w1', label: 'Find the train' } })
      for (const session of [worker, done, fakeSession('start-other', { parentSession: 'nobody' })]) first.ctx.emit('session/event', session, { type: 'turn/start' })
      first.ctx.emit('session/event', done, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
      first.ctx.emit('session/event', worker, { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'disposed' } } } })
      first.ctx.dispose()
      delete (globalThis as Record<symbol, unknown>)[LAUNCH]

      writeFileSync(ownPath(folder, 'schedule.json'), writeSchedule([{ id: 'a1b2', title: '过去的', kind: '日程', start: Date.parse('2020-01-01T10:00Z'), reminders: [] }]))
      const second = setup({ people })
      await vi.advanceTimersByTimeAsync(180_000)
      expect(second.prompts).toHaveLength(1)
      expect(second.prompts[0]?.sessionId).toBe('start-r')
      expect(second.prompts[0]?.text).toContain('This app has just started; it last ran until')
      expect(second.prompts[0]?.text).toContain('- start-w1 "Find the train", at work since')
      expect(second.prompts[0]?.text).not.toContain('start-w2')
      expect(second.prompts[0]?.text).not.toContain('start-other')
      expect(readFileSync(ownPath(folder, 'schedule.json'), 'utf8')).not.toContain('过去的')
      expect(second.ctx.warnings).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('titles each assistant conversation with its assistant\'s name and keeps it', async () => {
    const { ctx, agents, registry, titles, renames, update, settle } = setup({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 'r1' }] })
    const user = fakeAgent(fakeSession('r1'))
    const worker = fakeAgent(fakeSession('w1', { parentSession: 'r1' }))
    const other = fakeAgent(fakeSession('o1'))
    for (const agent of [user, worker, other]) agents.set(agent.id, agent)
    registry.presets.set('r1', 'dsh-assisstant')
    registry.presets.set('w1', 'dsh-assisstant')
    titles.set('r1', { title: '交房租每日提醒', source: { kind: 'fallback' } })
    for (const agent of [user, worker, other]) ctx.emit('agent/created', { agent })
    await settle()
    expect(renames).toEqual(['r1:阿福'])

    await update({ people: [{ id: 'mom', name: '小福', cwd: '/w', sessionId: 'r1' }] })
    expect(renames).toEqual(['r1:阿福', 'r1:小福'])

    // A title from the host's automatic titling or the session list is replaced.
    titles.set('r1', { title: '看牙医', source: { kind: 'provider' } })
    ctx.emit('session/event', user.session, { type: 'session/title', data: titles.get('r1') })
    await settle()
    expect(renames).toEqual(['r1:阿福', 'r1:小福', 'r1:小福'])
    expect(titles.get('r1')?.title).toBe('小福')
  })

  it('keeps a failure in its listeners away from the host and logs it once', async () => {
    const registry = new Registry()
    registry.presetForSession = () => { throw new Error('host changed') }
    const { ctx, update } = setup({}, { registry })
    const session = fakeSession('o1')
    expect(() => {
      ctx.emit('session/event', session, { type: 'turn/start' })
      ctx.emit('session/event', session, { type: 'turn/end' })
      ctx.emit('agent/created', { agent: fakeAgent(session) })
    }).not.toThrow()
    expect(ctx.warnings.filter(line => line.includes('host changed') && line.includes('session event'))).toHaveLength(1)
    await expect(update({ compactRatio: 0.8 })).resolves.toBeUndefined()
  })

  it('matches WeChat by this assistant’s binding and clears it at turn end', () => {
    const { ctx, service, registry } = setup({ people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 'r1' }] })
    const session = fakeSession('r1')
    registry.presets.set('r1', 'dsh-assisstant')
    const emit = (type: string, source?: unknown) => ctx.emit('session/event', session, { type, data: { source } })
    emit('turn/start')
    emit('user/message', { kind: 'user', rpcId: 'im-robot:dad:1' })
    expect(service.replies.current('r1')?.input).toBe('web')
    emit('user/message', { kind: 'user', rpcId: 'im-robot:mom:2', clientTimeZone: 'Asia/Shanghai' })
    emit('user/message', { kind: 'user' })
    expect(service.replies.current('r1')?.input).toBe('wechat')
    emit('turn/end')
    expect(service.replies.current('r1')).toBeUndefined()
  })

  it('gives each bound account its own assistant\'s WeChat options', async () => {
    const { robotCalls, update } = setup({
      people: [
        { id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom', settings: { wechatReplyMaxChars: 800 } },
        { id: 'dad', name: '爸爸', cwd: '/d', sessionId: 's-dad', settings: { wechatEnabled: false } },
        { id: 'kid', name: '孩子', cwd: '/k', sessionId: 's-kid' },
      ],
      wechatState: { mom: { status: 'bound', updatedAt: 1 }, dad: { status: 'bound', updatedAt: 1 } },
    })
    expect(robotCalls).toContain('binding-options:mom:{"enabled":true,"replyMaxChars":800,"mediaDir":"/w/.assistant/IM/WeChat"}')
    expect(robotCalls).toContain('binding-options:dad:{"enabled":false,"replyMaxChars":100,"mediaDir":"/d/.assistant/IM/WeChat"}')
    expect(robotCalls.some(call => call.startsWith('binding-options:kid'))).toBe(false)
    robotCalls.length = 0
    await update({ wechatState: { mom: { status: 'bound', updatedAt: 1 }, dad: { status: 'bound', updatedAt: 1 }, kid: { status: 'bound', updatedAt: 2 } } })
    expect(robotCalls).toContain('binding-options:kid:{"enabled":true,"replyMaxChars":100,"mediaDir":"/k/.assistant/IM/WeChat"}')
  })

  it('has the assistant introduce itself on WeChat after each binding, even in quiet hours', async () => {
    const { update, settle, prompts, robotCalls, setLogin, service, ctx, registry } = setup({
      people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom', settings: { tempQuietUntil: Date.now() + 3_600_000 } }],
    })
    setLogin([{ status: 'bound', user: 'wx***' }])
    await update({ wechatRequest: { personId: 'mom', action: 'bind', nonce: 'n1' } })
    await settle()
    expect(prompts.at(-1)?.sessionId).toBe('s-mom')
    expect(prompts.at(-1)?.text).toContain('just connected their WeChat')
    expect(robotCalls.some(call => call.startsWith('binding-options:mom:') && call.includes('"mediaDir":"/w/.assistant/IM/WeChat"'))).toBe(true)
    const person = service.people()[0]!
    registry.presets.set('s-mom', 'dsh-assisstant')
    const emit = (type: string, data?: unknown) => ctx.emit('session/event', fakeSession('s-mom'), { type, data })
    // The introduction is still queued. An unrelated turn cannot spend its pass.
    emit('turn/start')
    emit('user/message', { source: { kind: 'host-note' } })
    expect(service.routeChat(person, 's-mom', true).status).toBe('held')
    emit('turn/end')
    emit('turn/start')
    emit('user/message', prompts.at(-1)!.message)
    expect(service.routeChat(person, 's-mom', true)).toEqual({ status: 'routed' })
    expect(robotCalls).toContain('route:mom:true')
    emit('turn/end')
    emit('turn/start')
    expect(service.routeChat(person, 's-mom', true).status).toBe('held')
    emit('turn/end')
    await update({ wechatRequest: { personId: 'mom', action: 'unbind', nonce: 'n2' } })
    await settle()
    const count = prompts.length
    await update({ wechatRequest: { personId: 'mom', action: 'bind', nonce: 'n3' } })
    await settle()
    expect(prompts.length).toBe(count + 1)
  })

  it('routes a reply to the chat app, held in quiet hours unless the user is talking now, and says when nothing is connected', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsa-chat-'))
    writeFileSync(ownPath(root, 'profile.md'), '# Profile\n\n- Time zone: UTC\n')
    const registry = new Registry()
    const hour = new Date().getUTCHours()
    const pad = (value: number) => String(value % 24).padStart(2, '0')
    const inQuiet = { quietStart: `${pad(hour)}:00`, quietEnd: `${pad(hour + 2)}:00` }
    const { service, robotCalls, ctx, store, settle } = setup({
      people: [{ id: 'mom', name: '妈妈', cwd: root, sessionId: 's-mom', settings: inQuiet }],
      wechatState: { mom: { status: 'bound', updatedAt: 1 } },
    }, { registry })
    await settle()
    registry.presets.set('s-mom', 'dsh-assisstant')
    const person = service.people()[0]!
    expect(service.zoneFor(fakeSession('s-mom'))).toBe('UTC')
    expect(service.routeChat(person, 's-mom', true)).toMatchObject({ status: 'held' })
    expect(robotCalls.filter(call => call.startsWith('route:'))).toEqual(['route:mom:true:held'])
    // Files are held with the reply.
    expect(service.routeChat(person, 's-mom', true, ['/w/a.png', '/w/b.pdf'])).toMatchObject({ status: 'held' })
    expect(robotCalls.at(-1)).toBe('route:mom:true:held:/w/a.png|/w/b.pdf')
    service.routeChat(person, 's-mom', true)
    expect(robotCalls.at(-1)).toBe('route:mom:true:held:/w/a.png|/w/b.pdf')
    service.routeChat(person, 's-mom', true, ['/w/c.txt'])
    service.routeChat(person, 's-mom', true)
    expect(robotCalls.at(-1)).toBe('route:mom:true:held:/w/c.txt')
    service.routeChat(person, 's-mom', true, [])
    service.routeChat(person, 's-mom', true)
    expect(robotCalls.at(-1)).toBe('route:mom:true:held')
    service.routeChat(person, 's-mom', true, ['/w/c.txt'])
    ctx.emit('session/event', fakeSession('s-mom'), { type: 'turn/end' })
    service.routeChat(person, 's-mom', true)
    expect(robotCalls.at(-1)).toBe('route:mom:true:held')
    service.routeChat(person, 's-mom', true, ['/w/c.txt'])
    expect(service.routeChat(person, 's-mom', false)).toEqual({ status: 'kept' })
    expect(robotCalls.at(-1)).toBe('route:mom:false')
    service.routeChat(person, 's-mom', true)
    expect(robotCalls.at(-1)).toBe('route:mom:true:held')
    expect(service.turnFromUser('s-mom')).toBe(false)
    ctx.emit('session/event', fakeSession('s-mom'), { type: 'turn/start' })
    ctx.emit('session/event', fakeSession('s-mom'), { type: 'user/message', data: { source: { kind: 'user' } } })
    expect(service.turnFromUser('s-mom')).toBe(true)
    expect(service.routeChat(person, 's-mom', true)).toEqual({ status: 'routed' })
    expect(robotCalls.at(-1)).toBe('route:mom:true')
    ctx.emit('session/event', fakeSession('s-mom'), { type: 'turn/end' })
    expect(service.turnFromUser('s-mom')).toBe(false)
    store.wechatState = {}
    expect(service.chatConnected(person)).toBe(false)
    expect(service.routeChat(person, 's-mom', true)).toEqual({ status: 'unavailable' })
  })

  it('blocks duplicate file resends on automatic turns while allowing user-initiated resends and modified files', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsa-dup-route-'))
    const img = join(cwd, 'week.png')
    writeFileSync(img, 'png-v1')
    const realImg = realpathSync(img)
    const { createHash } = await import('node:crypto')
    const hashV1 = `sha256:${createHash('sha256').update('png-v1').digest('hex')}`

    const registry = new Registry()
    const { ctx, service, robotCalls, settle, setDelivery } = setup({
      people: [{ id: 'mom', name: '妈妈', cwd, sessionId: 's-mom', settings: { quietStart: '', quietEnd: '' } }],
      wechatState: { mom: { status: 'bound', updatedAt: 1 } },
    }, { registry })
    await settle()
    registry.presets.set('s-mom', 'dsh-assisstant')
    const person = service.people()[0]!

    const sentAt = Date.now() - 30_000
    setDelivery({
      queued: [],
      recent: [{ kind: 'file', label: 'week.png', file: realImg, fileHash: hashV1, at: sentAt, status: 'sent' }],
      awaitingMessage: false,
    })
    expect(service.chatDelivery(person)?.recent).toHaveLength(1)

    // Automatic (non-user) turn: blocked without calling robot.route.
    ctx.emit('session/event', fakeSession('s-mom'), { type: 'turn/start' })
    const beforeCalls = robotCalls.length
    expect(service.routeChat(person, 's-mom', true, [realImg])).toEqual({
      status: 'duplicate-files',
      duplicates: [{ path: realImg, state: 'sent', at: sentAt }],
    })
    expect(robotCalls.length).toBe(beforeCalls)

    // If the file changes on disk (new hash), automatic turn is allowed.
    writeFileSync(img, 'png-v2')
    expect(service.routeChat(person, 's-mom', true, [realImg])).toEqual({ status: 'routed' })

    // User-initiated turn: even the identical hash is allowed when the user asks again.
    writeFileSync(img, 'png-v1')
    ctx.emit('session/event', fakeSession('s-mom'), { type: 'turn/end' })
    ctx.emit('session/event', fakeSession('s-mom'), { type: 'turn/start' })
    ctx.emit('session/event', fakeSession('s-mom'), { type: 'user/message', data: { source: { kind: 'user' } } })
    expect(service.turnFromUser('s-mom')).toBe(true)
    expect(service.routeChat(person, 's-mom', true, [realImg])).toEqual({ status: 'routed' })
  })

  it('removes what earlier versions left among the host\'s automation tasks', async () => {
    const { scheduleCalls, settle } = setup({ people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom' }] })
    await settle()
    expect(scheduleCalls).toEqual(['s-mom:old-1', 's-mom:old-2'])
  })

  it('stores what the assistant changes in its settings, dropping defaults and what is unset', async () => {
    const { service, store } = setup({ people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom', settings: { tempQuietUntil: 5, reminderLeadMinutes: 10 } }] })
    await service.updateSettings('mom', { quietStart: '23:00', quietEnd: '08:00', tempQuietUntil: undefined })
    expect((store.people as { settings: unknown }[])[0]?.settings).toEqual({ reminderLeadMinutes: 10, quietStart: '23:00' })
  })

  it('has an installed im-robot let go of accounts that are the assistant\'s, and of nothing else', () => {
    const calls: string[] = []
    setup({ people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom' }, { id: 'kid', name: '孩子', cwd: '/k', sessionId: 's-kid' }] }, {
      services: {
        imRobot: {
          status: (id: string) => ({ bound: id === 'mom' }),
          setBindingOptions: (id: string, options: unknown) => { calls.push(`${id}:${JSON.stringify(options)}`) },
        },
      },
    })
    expect(calls).toEqual(['mom:{"enabled":false}'])
  })

  it('runs each sub-plugin for as long as its own row is on', () => {
    expect(subagentsRow.inject[0]).toBe('dshAssisstant')
    expect(wechatRow.inject).toEqual(['dshAssisstant', 'credentials', 'sessionController'])
    const { service, starts, row } = setup({
      people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom' }],
      wechatState: { mom: { status: 'bound', updatedAt: 1 } },
    }, { rows: false })
    const mom = service.people()[0]!
    expect(starts).toEqual([])
    expect(service.chatConnected(mom)).toBe(false)
    const subagents = row(subagentsRow)
    expect(starts).toEqual([subagents])
    const wechat = row(wechatRow)
    expect(service.chatConnected(mom)).toBe(true)
    wechat.dispose()
    expect(service.chatConnected(mom)).toBe(false)
  })

  it('says on the page that WeChat is off only once its row has been gone for a while', async () => {
    vi.useFakeTimers()
    try {
      const { store, row } = setup({
        people: [{ id: 'mom', name: '妈妈', cwd: '/w', sessionId: 's-mom' }],
        wechatState: { mom: { status: 'bound', connected: true, updatedAt: 1 } },
      }, { rows: false })
      const state = () => (store.wechatState as Record<string, { connected?: boolean; notice?: string }>).mom
      const first = row(wechatRow)
      first.dispose()
      await vi.advanceTimersByTimeAsync(5_000)
      const second = row(wechatRow)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(state()).toEqual({ status: 'bound', connected: true, updatedAt: 1 })
      second.dispose()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(state()).toMatchObject({ connected: false, notice: REASONS.noRobot })
      row(wechatRow)
      await vi.advanceTimersByTimeAsync(10)
      expect(state()?.notice).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('migrates old settings once, then isolates each assistant while deduplicating the research list', async () => {
    const a = { provider: 'p', model: 'a' }
    const b = { provider: 'p', model: 'b' }
    const { service, store, childModels, settle } = setup({
      workerModels: [a, b], compactRatio: 0.65, balanceThreshold: 17, personaMaxChars: 555,
      people: [{ id: 'a', name: 'One', sessionId: 's1' }, { id: 'b', name: 'Two', sessionId: 's2', settings: { workerModels: [b], compactRatio: 0.4 } }],
    })
    await settle()
    expect(childModels.at(-1)).toEqual([a, b])
    expect(service.settings('s1')).toMatchObject({ workerModels: [a, b], balanceThreshold: 17, compactRatio: 0.65 })
    expect(service.settings('s2')).toMatchObject({ workerModels: [b], compactRatio: 0.4, personaMaxChars: 555 })
    expect(store.people).toMatchObject([{ individualSettings: true }, { individualSettings: true }])
    await service.updateSettings('a', { workerModels: [b], compactRatio: 0.5, personaMaxChars: 2000 })
    expect(service.settings('s1')).toMatchObject({ compactRatio: 0.5, personaMaxChars: 2000, workerModels: [b] })
    expect(service.settings('s2').personaMaxChars).toBe(555)
    expect(childModels.at(-1)).toEqual([b])
  })
})

describe('worker replies through the assistant and the offline WeChat outbox', () => {
  // Use the shipped binding store, turn tracker, route validation, segmentation
  // and queue. Accounts start disabled. Replace both network loops before enabling.
  async function offline({ quiet = false, connected = true } = {}) {
    const directory = mkdtempSync(join(tmpdir(), 'dsa-outbox-'))
    const ids = ['mom', 'dad']
    const file = (id: string) => join(directory, id + '.json')
    const people = ids.map(id => ({
      id, name: id, sessionId: 's-' + id, cwd: mkdtempSync(join(tmpdir(), 'dsa-person-')),
      settings: { quietStart: '', quietEnd: '', ...(quiet ? { tempQuietUntil: Date.now() + 3_600_000 } : {}) },
    }))
    for (const person of people) {
      writeFileSync(file(person.id), JSON.stringify({
        version: 1, bindingId: person.id, channel: 'wechat', user: 'dummy', sessionId: person.sessionId,
        lastInputFromChat: false, channelState: {}, outbox: [], boundAt: 1,
        options: { sendMode: 'queue', commands: true, enabled: false },
      }))
    }
    const wechatState = Object.fromEntries(ids.map(id => [id, { status: 'bound', updatedAt: 1, connected: true }]))
    const { ctx, registry, row, service, settle } = setup({ people, wechatState }, { rows: false })
    const { startWechat } = await vi.importActual<typeof import('../src/host/own-wechat.ts')>('../src/host/own-wechat.ts')
    own.startWechat = (scope, options: OwnWechatOptions) => {
      const robot = startWechat(scope as never, { ...options, directory })
      return Object.assign(robot, {
        startReceiving(runtime: { connected: boolean }) { runtime.connected = connected },
        flushOutbox() {},
      })
    }
    const chat = row(wechatRow)
    const tools = new FakeTools()
    const policy = new FakeContext({
      dshAssisstant: service, agents: ctx.get('agents'), tools,
      systemPrompt: { section: () => () => {}, context: () => () => {} },
    })
    mounted.push(policy)
    applyPolicy(policy as never, { role: 'assistant' })
    const route = tools.scoped.find(tool => tool.name === 'im_route') as unknown as {
      execute(args: unknown, exec: unknown): Promise<{ ok: boolean; message: string }>
    }
    await settle()
    function conversation(person: typeof people[number]) {
      const { sessionId, id, cwd } = person
      registry.presets.set(sessionId, 'dsh-assisstant')
      const session = fakeSession(sessionId, { cwd })
      const steers: HostNoteLike[] = []
      const agent = { ...fakeAgent(session), steer: (note: HostNoteLike) => steers.push(note) }
      const emit = (type: string, data: unknown = {}) => {
        for (const scope of [ctx, policy, chat]) scope.emit('session/event', session, { type, data })
      }
      const admit = (message: unknown) => {
        policy.emit('agent/inbox/claimed', { agent, message })
        emit('user/message', message)
      }
      const answer = (text: string, tool?: string, interrupted = false) => emit('assistant/message', {
        message: { content: [{ type: 'text', text }, ...tool ? [{ type: 'tool-call', name: tool }] : []] }, interrupted,
      })
      const report = (senderSessionId = 'w') => admit({
        source: { kind: 'subagent-settled', senderSessionId },
        content: [{ type: 'text', text: 'Worker finished.' }, { type: 'text', text: 'Status: done' }],
      })
      const stop = () => policy.emit('agent/turn-stopping', { agent })
      const concludeTurn = vi.fn()
      const choose = (send: boolean, files?: string[], legacy = false) => {
        answer('incidental text before tool', 'im_route')
        return route.execute(files ? { send, files } : { send }, { agent, ...legacy ? {} : { concludeTurn } })
      }
      const queue = () => JSON.parse(readFileSync(file(id), 'utf8')).outbox as { text: string; file?: string; notBefore?: number }[]
      const ask = (wechat: boolean) => admit({ source: { kind: 'user', rpcId: wechat ? 'im-robot:' + id + ':1' : 'desktop' } })
      return { emit, admit, answer, report, ask, stop, steers, choose, concludeTurn, queue, cwd, channel: () => channelText(service, sessionId) }
    }
    return { mom: conversation(people[0]!), dad: conversation(people[1]!), chat, service }
  }

  it('replays #utnj and queues just the original result after a single destination check', async () => {
    const { mom } = await offline()
    mom.emit('turn/start')
    mom.ask(true)
    expect(mom.channel()).toContain('goes back there by itself')
    mom.answer('', 'delegate')
    mom.emit('subagent/catalog', { childId: 'w' })
    mom.answer('好，我去查一下航班。')
    mom.stop()
    mom.emit('turn/end')
    expect(mom.queue().map(item => item.text)).toEqual(['好，我去查一下航班。'])

    mom.emit('turn/start')
    mom.report()
    mom.admit({ source: { kind: 'runtime-context' } })
    mom.admit({ source: { kind: 'dsh-assisstant-clock' } })
    expect(mom.channel()).toContain('worker report')
    mom.answer('更新任务看板 #utnj', 'task_set')
    const body = 'QR869 18:20 起飞。\n转机 1 小时 35 分。'
    mom.answer('<keep>' + body + '</keep>')
    mom.stop()
    expect(mom.steers).toHaveLength(1)
    expect(mom.steers[0]?.content[0]?.text).toContain('Call only im_route')
    mom.admit(mom.steers[0])
    expect(mom.channel()).toContain('Do not repeat it')
    expect((await mom.choose(true)).ok).toBe(true)
    expect(mom.concludeTurn).toHaveBeenCalledTimes(1)
    mom.stop()
    mom.emit('turn/end')
    expect(mom.steers).toHaveLength(1)
    expect(mom.queue().map(item => item.text)).toEqual(['好，我去查一下航班。', body])
  })

  it('keeps independent app-only and missed decisions off WeChat without retrying', async () => {
    const { mom, dad } = await offline()
    for (const a of [mom, dad]) {
      a.emit('turn/start')
      a.report()
      a.answer('Result')
      a.stop()
      a.admit(a.steers[0])
    }
    expect((await mom.choose(false)).ok).toBe(true)
    expect(mom.concludeTurn).toHaveBeenCalledOnce()
    dad.answer('Result again')
    for (const a of [mom, dad]) {
      a.stop()
      a.emit('turn/end')
      expect(a.steers).toHaveLength(1)
      expect(a.queue()).toEqual([])
    }
  })

  it('keeps the answer and file together through quiet hours on a host without concludeTurn', async () => {
    const { mom } = await offline({ quiet: true })
    writeFileSync(join(mom.cwd, 'result.txt'), 'offline')
    mom.emit('turn/start')
    mom.report()
    expect((await mom.choose(true, ['missing.txt'])).ok).toBe(false)
    mom.answer('文件做好了。')
    mom.stop()
    expect(mom.steers).toHaveLength(1)
    mom.admit(mom.steers[0])
    const result = await mom.choose(true, ['result.txt'], true)
    expect(result.message).toContain('[silent]')
    mom.answer('[silent]')
    mom.stop()
    mom.emit('turn/end')
    const queue = mom.queue()
    expect(queue).toHaveLength(2)
    expect(queue[0]?.text).toBe('文件做好了。')
    expect(queue[0]?.notBefore).toBeGreaterThan(Date.now())
    expect(queue[1]?.notBefore).toBe(queue[0]?.notBefore)
    expect(queue[1]?.file).toMatch(/\/result\.txt$/u)
  })

  it('leaves an explicit choice alone and separates mixed direct inputs across assistants', async () => {
    const { mom, dad } = await offline()
    for (const a of [mom, dad]) {
      a.emit('turn/start')
      a.report()
      a.ask(a === mom)
      a.answer('First')
      a.stop()
      a.emit('turn/end')
      a.emit('turn/start')
      a.report()
      expect((await a.choose(a === dad)).ok).toBe(true)
      expect(a.concludeTurn).not.toHaveBeenCalled()
      a.answer('Second')
      a.stop()
      a.emit('turn/end')
      expect(a.steers).toHaveLength(0)
    }
    expect(mom.queue().map(item => item.text)).toEqual(['First'])
    expect(dad.queue().map(item => item.text)).toEqual(['Second'])
  })

  it('skips silent, unfinished and internal turns and waits for the last parallel worker', async () => {
    const { mom, dad, chat } = await offline()
    for (const reply of [() => mom.answer('[silent]'), () => mom.answer('Working', 'task_set'), () => mom.answer('Partial', undefined, true)]) {
      mom.emit('turn/start')
      mom.report()
      reply()
      mom.stop()
      mom.emit('turn/end')
    }
    mom.emit('turn/start')
    mom.admit({ source: { kind: 'host-note' } })
    mom.answer('Daily brief')
    mom.stop()
    mom.emit('turn/end')
    mom.emit('turn/start')
    mom.emit('subagent/catalog', { childId: 'w1' })
    mom.emit('subagent/catalog', { childId: 'w2' })
    mom.emit('turn/end')
    mom.emit('turn/start')
    mom.report('w1')
    mom.answer('One part')
    mom.stop()
    mom.emit('turn/end')
    expect(mom.steers).toHaveLength(0)
    mom.emit('turn/start')
    mom.report('w2')
    mom.answer('Both parts')
    mom.stop()
    expect(mom.steers).toHaveLength(1)
    mom.emit('turn/end')
    expect(mom.queue()).toEqual([])
    chat.dispose()
    dad.emit('turn/start')
    dad.report()
    dad.answer('Done')
    dad.stop()
    expect(dad.steers).toHaveLength(0)
  })

  it('skips the extra step on a disconnected or disabled binding', async () => {
    for (const connected of [false, true]) {
      const { mom, service } = await offline({ connected })
      if (connected) await service.updateSettings('mom', { wechatEnabled: false })
      mom.emit('turn/start')
      mom.report()
      mom.answer('Done')
      mom.stop()
      mom.emit('turn/end')
      expect(mom.steers).toHaveLength(0)
      expect(mom.queue()).toEqual([])
    }
  })

  it('does not suppress new user input that arrives during the route check', async () => {
    const { mom } = await offline()
    mom.emit('turn/start')
    mom.report()
    mom.answer('First result')
    mom.stop()
    mom.admit(mom.steers[0])
    mom.ask(true)
    mom.answer('New answer')
    mom.stop()
    mom.emit('turn/end')
    expect(mom.steers).toHaveLength(1)
    expect(mom.queue().map(item => item.text)).toEqual(['New answer'])
  })

  it('requires an actual final answer after every new human input', async () => {
    const { mom } = await offline()
    mom.emit('turn/start')
    mom.ask(false)
    mom.answer('One answer')
    mom.ask(false)
    mom.answer('Let me look', 'recall')
    mom.answer('[silent]')
    mom.stop()
    mom.stop()
    expect(mom.steers).toHaveLength(1)
    mom.ask(false)
    mom.answer('', 'recall')
    mom.stop()
    expect(mom.steers).toHaveLength(2)
    mom.answer('Answered')
    mom.answer('[silent]')
    mom.stop()
    expect(mom.steers).toHaveLength(2)
    mom.emit('turn/end')
  })
})

describe('release review safeguards', () => {
  afterEach(() => { vi.useRealTimers() })
  const testAssistant = (id: string) => {
    vi.useFakeTimers({ now: Date.parse('2026-12-18T17:00Z') })
    const cwd = mkdtempSync(join(tmpdir(), 'dsa-review-'))
    return { id, cwd, name: 'Test', sessionId: id + '-session', settings: { quietStart: '', quietEnd: '', heartbeatMinutes: 0, dailyBriefTime: '' } }
  }
  const schedule = (cwd: string, minutes: number) => {
    const path = join(cwd, '.assistant', 'schedule.json')
    writeFileSync(path, writeSchedule([{
      id: 'a123', title: 'test', kind: '日程', start: Date.now() + 30 * 60_000,
      reminders: [{ id: 'r123', minutesBefore: 30 - minutes, text: 'meeting', wechat: false }],
    }]))
    return path
  }

  it('keeps an ordinary export in place during migration and cleanup', async () => {
    const { mkdirSync, utimesSync } = await import('node:fs')
    const person = testAssistant('review-export')
    mkdirSync(join(person.cwd, 'exports'))
    const file = join(person.cwd, 'exports', 'report.csv')
    writeFileSync(file, 'user data')
    const past = new Date(Date.now() - 9 * 86_400_000)
    utimesSync(file, past, past)
    setup({ people: [person] }, { rows: false })
    await vi.advanceTimersByTimeAsync(121_000)
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('user data')
  })

  it('keeps the reminder setup request when quitting between migration and the first tick', async () => {
    const person = testAssistant('review-upgrade')
    writeFileSync(join(person.cwd, 'ddl.md'), '# DDL\n\n## 待完成\n\n- [ ] 2030-01-01T10:00Z · 日程 · 出发\n')
    const input = { people: [person] }
    const first = setup(input, { rows: false })
    expect(existsSync(join(person.cwd, '.assistant', 'ddl.md.migrated'))).toBe(true)
    first.ctx.dispose()
    const second = setup(input, { rows: false })
    await vi.advanceTimersByTimeAsync(121_000)
    expect(second.prompts.filter(p => p.text.includes('Their schedule has moved'))).toHaveLength(1)
    second.ctx.dispose()
    const third = setup(input, { rows: false })
    await vi.advanceTimersByTimeAsync(61_000)
    expect(third.prompts.some(p => p.text.includes('Their schedule has moved'))).toBe(false)
    expect(parseSchedule(readFileSync(join(person.cwd, '.assistant', 'schedule.json'), 'utf8'))).toHaveLength(1)
  })

  it('clears old attachments independently and retries only the failed schedule cleanup that day', async () => {
    const { utimesSync } = await import('node:fs')
    const person = testAssistant('review-cleanup')
    const input = { people: [person] }
    const first = setup(input, { rows: false })
    const root = join(person.cwd, '.assistant')
    const calendar = join(root, 'schedule.json')
    const inbox = join(root, 'IM/WeChat/20250101-100000-test.txt')
    const image = join(root, 'temp/日程-2025-01-01.png')
    const expired = (path: string) => {
      writeFileSync(path, 'sample')
      const old = new Date('2025-01-01T10:00Z')
      utimesSync(path, old, old)
    }
    expired(inbox)
    expired(image)
    writeFileSync(calendar, '{')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(readFileSync(calendar, 'utf8')).toBe('{')
    expect(existsSync(inbox)).toBe(false)
    expect(existsSync(image)).toBe(false)
    first.ctx.dispose()
    expired(image)
    writeFileSync(calendar, writeSchedule([{ id: 'i123', title: 'past', kind: '日程', start: Date.parse('2025-01-01T10:00Z'), reminders: [] }]))
    setup(input, { rows: false })
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(parseSchedule(readFileSync(calendar, 'utf8'))).toEqual([])
    expect(existsSync(image)).toBe(true)
  })

  it('leaves a new unrelated ddl.md and an older migration backup intact', async () => {
    const person = testAssistant('review-ddl')
    setup({ people: [person] }, { rows: false })
    const backup = join(person.cwd, '.assistant', 'ddl.md.migrated')
    const notes = join(person.cwd, 'ddl.md')
    writeFileSync(backup, 'old backup')
    writeFileSync(notes, 'new arbitrary notes')
    await vi.advanceTimersByTimeAsync(61_000)
    expect(readFileSync(backup, 'utf8')).toBe('old backup')
    expect(readFileSync(notes, 'utf8')).toBe('new arbitrary notes')
  })

  it('preserves a truncated schedule when asked to add an item', async () => {
    const { recordTools } = await import('../src/host/records/tools.ts')
    const { workspaceStore } = await import('../src/host/records/store.ts')
    const { assistantSettings } = await import('../src/shared/settings.ts')
    const person = testAssistant('review-json')
    const store = workspaceStore(person.cwd)
    const before = '{"items":[{"title":"old"'
    store.write('schedule.json', before)
    const assistant = assistantSettings(person)
    const tools = recordTools('assistant', { target: () => ({ store, assistant, zone: 'UTC' }), settings: () => assistant }) as {
      name: string; execute(args: unknown, exec: unknown): Promise<{ ok: boolean }>
    }[]
    const result = await tools.find(t => t.name === 'add_schedule')!.execute({ title: 'new', kind: '日程' }, {})
    expect(store.read('schedule.json')).toBe(before)
    expect(result.ok).toBe(false)
  })

  it('delivers a reminder created before the first minute check', async () => {
    const person = testAssistant('review-first')
    const { prompts } = setup({ people: [person] }, { rows: false })
    schedule(person.cwd, 1)
    await vi.advanceTimersByTimeAsync(180_000)
    expect(prompts.filter(p => p.text === reminderNote(['meeting']))).toHaveLength(1)
  })

  it('leaves app-only reminders pending while the session is unavailable', async () => {
    const person = testAssistant('review-retry')
    const { ctx } = setup({ people: [person] }, { rows: false, services: {
      sessionController: { resolveAgent: async () => ({ error: new Error('offline test') }) },
    } })
    const path = schedule(person.cwd, 2)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(ctx.warnings.some(w => w.includes('offline test'))).toBe(true)
    expect(parseSchedule(readFileSync(path, 'utf8'))[0]?.reminders[0]?.sentAt).toBeUndefined()
  })

  it('retries a rejected app handoff after a restart without sending the WeChat copy again', async () => {
    const person = testAssistant('review-restart')
    const input = { people: [person], wechatState: { [person.id]: { status: 'bound', updatedAt: 1 } } }
    const first = setup(input, { services: { sessionController: { resolveAgent: async () => ({ error: new Error('offline test') }) } } })
    const path = schedule(person.cwd, 2)
    writeFileSync(path, readFileSync(path, 'utf8').replace('"wechat": false', '"wechat": true'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(first.robotCalls.filter(c => c.startsWith('send:'))).toEqual([`send:${person.id}:meeting`])
    expect(parseSchedule(readFileSync(path, 'utf8'))[0]?.reminders[0]?.sentAt).toBeUndefined()
    first.ctx.dispose()
    const restored = setup(input)
    await vi.advanceTimersByTimeAsync(360_000)
    expect(restored.robotCalls.filter(c => c.startsWith('send:'))).toEqual([])
    expect(restored.prompts.filter(p => p.text === reminderNote(['meeting']))).toHaveLength(1)
    expect(parseSchedule(readFileSync(path, 'utf8'))[0]?.reminders[0]?.sentAt).toBeDefined()
  })

  it('uses the real workspace before creating a conversation and reports aliases', async () => {
    const { symlinkSync, mkdirSync } = await import('node:fs')
    const person = testAssistant('review-owner')
    const parent = mkdtempSync(join(tmpdir(), 'dsa-alias-'))
    const alias = join(parent, 'alias')
    symlinkSync(person.cwd, alias, 'dir')
    mkdirSync(join(person.cwd, 'child'))
    const result = setup({ people: [person, { id: 'alias', name: 'alias', cwd: alias },
      { id: 'nested', name: 'nested', cwd: join(person.cwd, 'child') }] }, { rows: false })
    await vi.advanceTimersByTimeAsync(1)
    expect(result.created).toEqual([])
    expect(result.store.folderConflicts).toEqual({ alias: person.id, nested: person.id })
    expect(existsSync(join(person.cwd, 'child', '.assistant'))).toBe(false)
  })

  it.each([false, true])('retries only the failed WeChat handoff unless rebound (rebound = %s)', async rebound => {
    const person = testAssistant('review-binding-' + String(rebound))
    const input = { people: [person], wechatState: { [person.id]: { status: 'bound', updatedAt: 1, boundAt: 1 } } }
    const first = setup(input, { rows: false })
    const path = schedule(person.cwd, 2)
    writeFileSync(path, readFileSync(path, 'utf8').replace('"wechat": false', '"wechat": true'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(first.prompts.filter(p => p.text === reminderNote(['meeting']))).toHaveLength(1)
    expect(parseSchedule(readFileSync(path, 'utf8'))[0]?.reminders[0]?.sentAt).toBeUndefined()
    first.ctx.dispose()
    if (rebound) input.wechatState[person.id]!.boundAt = Date.now() + 1
    const restored = setup(input)
    await vi.advanceTimersByTimeAsync(360_000)
    expect(restored.robotCalls.filter(c => c.startsWith('send:'))).toEqual(rebound ? [] : [`send:${person.id}:meeting`])
    expect(restored.prompts.filter(p => p.text === reminderNote(['meeting']))).toHaveLength(0)
    expect(parseSchedule(readFileSync(path, 'utf8'))[0]?.reminders[0]?.sentAt).toBeDefined()
  })

  it('keeps a reminder edited during handoff pending for its replacement time', async () => {
    const person = testAssistant('review-change')
    const pending = Promise.withResolvers<void>()
    const controller = { resolveAgent: async () => {
      await pending.promise
      return { agent: { followup: () => undefined } }
    } }
    setup({ people: [person] }, { rows: false, services: { sessionController: controller } })
    const path = schedule(person.cwd, 2)
    await vi.advanceTimersByTimeAsync(120_000)
    writeFileSync(path, readFileSync(path, 'utf8').replace('"minutesBefore": 28', '"minutesBefore": 20'))
    pending.resolve()
    await vi.advanceTimersByTimeAsync(1)
    const reminder = parseSchedule(readFileSync(path, 'utf8'))[0]?.reminders[0]
    expect(reminder?.minutesBefore).toBe(20)
    expect(reminder?.sentAt).toBeUndefined()
  })
})

describe('assistant workspace actions', () => {
  const folder = () => mkdtempSync(join(tmpdir(), 'dsa-removal-'))
  const request = { personId: 'remove', sessionId: 'remove-session', nonce: 'remove000001' }
  const assistant = () => ({ id: request.personId, sessionId: request.sessionId, name: '阿福', cwd: folder() })

  it('cleans only confirmed records, preserving the existing notice and the other assistant across a restart', async () => {
    const person = assistant()
    const other = { id: 'keep', sessionId: 'keep-session', name: '小星', cwd: folder() }
    const people = [other, person]
    const { update, service, store, robotCalls, ctx, registry } = setup({ people })
    const { cwd } = person
    const note = join(cwd, 'assistant-readme.md')
    writeFileSync(note, '用户已有的说明')
    const discarded = ['IM/WeChat/user.txt', 'IM/extra/a', 'schedule.json', 'profile.md', 'tasks.json', 'tasks.md', 'tasks.md.migrated', 'ddl.md.migrated']
    const kept = ['persona.md', 'memo.md', 'lists/购物.md', 'logs/流水.md', 'projects/demo.md', 'temp/日程.png', 'custom', 'projects/tasks.md']
    for (const file of [...discarded, ...kept]) writeFileSync(ownPath(cwd, file), file)
    writeFileSync(join(cwd, 'tasks.md'), 'workspace')
    writeFileSync(ownPath(other.cwd, 'profile.md'), 'other')
    symlinkSync(join(other.cwd, '.assistant'), join(cwd, '.assistant/IM/linked'))
    const tools = new FakeTools()
    const policy = new FakeContext({
      dshAssisstant: service, agents: ctx.get('agents'), tools,
      systemPrompt: { section: () => () => {}, context: () => () => {} },
    })
    mounted.push(policy)
    applyPolicy(policy as never, { role: 'assistant' })
    await update({ removalRequest: request })
    await vi.waitFor(() => expect(store.removalResult).toEqual({ nonce: request.nonce }))
    expect(service.people().map(p => p.id)).toEqual([other.id])
    expect(robotCalls.filter(c => c.startsWith('unbind:'))).toEqual(['unbind:remove'])
    expect(readFileSync(note, 'utf8')).toMatch(/^用户已有的说明[\s\S]*\.assistant\//u)
    expect(readFileSync(join(cwd, 'tasks.md'), 'utf8')).toBe('workspace')
    for (const name of kept) expect(readFileSync(join(cwd, '.assistant', name), 'utf8')).toBe(name)
    expect(readFileSync(join(other.cwd, '.assistant/profile.md'), 'utf8')).toBe('other')
    const agent = fakeAgent(fakeSession(person.sessionId, { cwd }))
    const tool = tools.scoped.find(t => t.name === 'task_set') as unknown as { execute(a: unknown, e: unknown): Promise<{ ok: boolean }> }
    expect((await tool.execute({ action: 'add', title: 'late' }, { agent })).ok).toBe(false)
    registry.presets.set('late-worker', 'dsh-assisstant-worker')
    ctx.emit('session/event', fakeSession('late-worker', { parentSession: person.sessionId }), { type: 'turn/start' })
    const restarted = setup({ ...store })
    await restarted.update({ balanceThreshold: 11 })
    for (const name of [...discarded, 'IM']) expect(existsSync(join(cwd, '.assistant', name))).toBe(false)
    expect(existsSync(join(cwd, 'assistant'))).toBe(false)
  })

  it('keeps one notice when a new assistant in the same workspace is later removed', async () => {
    const person = assistant()
    const { store, update } = setup({ people: [person] })
    await update({ removalRequest: request })
    await vi.waitFor(() => expect(store.removalResult).toEqual({ nonce: request.nonce }))
    const note = join(person.cwd, 'assistant-readme.md')
    const first = readFileSync(note, 'utf8')
    const again = { ...person, id: 'second', sessionId: 'another-session' }
    await update({ people: [again] })
    writeFileSync(ownPath(person.cwd, 'profile.md'), 'new profile')
    await update({ removalRequest: { personId: again.id, sessionId: again.sessionId, nonce: 'remove000002' } })
    await vi.waitFor(() => expect(store.removalResult).toEqual({ nonce: 'remove000002' }))
    expect(readFileSync(note, 'utf8')).toBe(first)
    expect(existsSync(join(person.cwd, '.assistant/profile.md'))).toBe(false)
  })

  it('leaves both workspaces and bindings intact when the target has a shared folder', async () => {
    const person = assistant()
    const other = { ...person, id: 'other', sessionId: 'another-session' }
    const { store, update, robotCalls } = setup({ people: [person, other] })
    const file = ownPath(person.cwd, 'profile.md')
    writeFileSync(file, 'preserve')
    await update({ removalRequest: request })
    await vi.waitFor(() => expect(store.removalResult).toMatchObject({ error: expect.stringContaining('重叠') }))
    expect(store.people).toHaveLength(2)
    expect(robotCalls.filter(c => c.startsWith('unbind:'))).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe('preserve')
  })

  it('never replays a persisted removal or treats a list change as permission to clear a folder', async () => {
    const person = assistant()
    const { update, settle } = setup({ people: [person], removalRequest: request })
    const file = ownPath(person.cwd, 'profile.md')
    writeFileSync(file, 'unchanged')
    await update({ people: [] })
    await settle()
    expect(readFileSync(file, 'utf8')).toBe('unchanged')
    expect(existsSync(join(person.cwd, 'assistant-readme.md'))).toBe(false)
  })

  it('rejects stale requests and links before clearing files, then allows retry', async () => {
    const person = assistant()
    const { store, update } = setup({ people: [person] })
    const file = ownPath(person.cwd, 'profile.md')
    writeFileSync(file, 'private')
    await update({ removalRequest: { ...request, sessionId: 'stale' } })
    await vi.waitFor(() => expect(store.removalResult).toMatchObject({ error: expect.any(String) }))
    const external = join(folder(), 'external')
    writeFileSync(external, 'safe')
    const note = join(person.cwd, 'assistant-readme.md')
    symlinkSync(external, note)
    await update({ removalRequest: { ...request, nonce: 'remove000002' } })
    await vi.waitFor(() => expect(store.removalResult).toMatchObject({ nonce: 'remove000002', error: expect.any(String) }))
    expect(readFileSync(file, 'utf8')).toBe('private')
    expect(readFileSync(external, 'utf8')).toBe('safe')
    expect(store.people).toHaveLength(1)
    unlinkSync(note)
    await update({ removalRequest: { ...request, nonce: 'remove000003' } })
    await vi.waitFor(() => expect(store.removalResult).toEqual({ nonce: 'remove000003' }))
    expect(existsSync(file)).toBe(false)
    expect(readFileSync(note, 'utf8')).toContain('.assistant/')
  })

  it('upgrades a real ZIP containing a legacy task board before the new conversation opens', async () => {
    const source = folder()
    const target = folder()
    const old = '# 任务\n\n## 工作中\n- [#aaaa] 做事 · 员工 worker · 更新 2026-12-12T03:00Z\n'
    writeFileSync(ownPath(source, 'tasks.md'), old)
    const file = await exportWorkspace(source, folder(), { name: '小星' })
    const { store, update } = setup()
    await update({ archiveRequest: { action: 'import', nonce: 'import000001', folder: target, file } })
    await vi.waitFor(() => expect(store.archiveResult).toMatchObject({ personId: expect.any(String) }))
    expect(readFileSync(join(target, '.assistant/tasks.md.migrated'), 'utf8')).toBe(old)
    expect(JSON.parse(readFileSync(join(target, '.assistant/tasks.json'), 'utf8'))).toMatchObject({
      version: 1, items: [{ id: 'aaaa', worker: 'worker', title: '做事', status: 'working' }],
    })
  })

  it('replaces an externally deleted assistant session without removing workspace records', async () => {
    const person = assistant()
    const note = ownPath(person.cwd, 'profile.md')
    writeFileSync(note, 'keep-me')
    const { ctx, store } = setup({ people: [person] })
    ctx.emit('workspace/session-deleted', { sessionIds: [person.sessionId] })
    await vi.waitFor(() => {
      const next = (store.people as { id: string; sessionId?: string }[])[0]
      expect(next?.id).toBe(person.id)
      expect(next?.sessionId).toBeDefined()
      expect(next?.sessionId).not.toBe(person.sessionId)
    })
    expect(readFileSync(note, 'utf8')).toBe('keep-me')
  })
})

describe('fallback on model API and unclassified errors', () => {
  const base = { provider: 'p', model: 'chat', reasoningEffort: 'high', sessionId: 's', messages: [{ role: 'user', content: 'hello' }], tools: [{ name: 'schedule' }], maxTokens: 3000 }
  const other = { provider: 'secondary', model: 'alternate', reasoningEffort: 'low' }
  const failure = (code: string, message: string, status?: number) => ({ type: 'finish', reason: { kind: 'error', failure: { code, message, status } } })
  const refusal = failure('QUOTA', 'Insufficient Balance', 402)
  const ok = { type: 'finish', reason: { kind: 'stop' } }
  const text = { type: 'text-delta', text: 'answer' }
  const options = (settings: Record<string, unknown>) => ({ people: [{ id: 'a', name: 'An', sessionId: 's', settings }] })
  const mock = (settings: Record<string, unknown>, response: unknown[] = [text, { ...ok, replayState: 'provider-secret' }]) => {
    const sent: unknown[] = []
    const primary = vi.fn(() => other)
    const llm = {
      ...{ listProviders: () => [], listModels: async () => [] },
      stream: (request: unknown): AsyncIterable<unknown> => {
        sent.push(request)
        if (sent.length > 8) throw new Error('recursion')
        return hook(request, async function* () { yield* response })
      },
    }
    const { ctx, update } = setup(options(settings), { services: { llm, agentDefaultModel: { currentSelection: primary } } })
    const hook = ctx.listeners.get('llm/stream')?.[0] as (options: unknown, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>
    const finish = ctx.listeners.get('agent/request-finish')?.[0] as (
      payload: { signal?: AbortSignal; reason: { kind: string }; agent: { session: { id: string } } },
      next: () => Promise<unknown>
    ) => Promise<unknown>
    const first = vi.fn()
    const run = async (changes = {}, chunks: unknown[] = [refusal]) => {
      const results: unknown[] = []
      const request = Object.freeze({ ...base, signal: new AbortController().signal, ...changes })
      for await (const chunk of hook(request, async function* () { first(); yield* chunks })) results.push(chunk)
      return results
    }
    return { run, sent, first, primary, update, finish }
  }

  it('releases the primary stream before calling backup on same-provider ACCOUNT_QUOTA', async () => {
    const events: string[] = []
    const sent: unknown[] = []
    const backup = { provider: base.provider, model: 'backup', reasoningEffort: 'low' }
    let released = false
    const llm = {
      listProviders: () => [],
      listModels: async () => [],
      stream: (request: unknown): AsyncIterable<unknown> => {
        events.push('stream')
        expect(released).toBe(true)
        sent.push(request)
        if (sent.length > 8) throw new Error('recursion')
        return hook(request, async function* () { yield* [text, ok] })
      },
    }
    const { ctx } = setup(options({ fallbackEnabled: true }), { services: { llm, agentDefaultModel: { currentSelection: () => backup } } })
    const hook = ctx.listeners.get('llm/stream')?.[0] as (options: unknown, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>
    const stream = async function* () {
      try {
        yield failure('ACCOUNT_QUOTA', 'Account quota exceeded', 402)
      } finally {
        await Promise.resolve()
        released = true
        events.push('cleanup')
      }
    }
    const results: unknown[] = []
    const request = Object.freeze({ ...base, signal: new AbortController().signal })
    for await (const chunk of hook(request, stream)) results.push(chunk)
    expect(events).toEqual(['cleanup', 'stream'])
    expect(results).toEqual([text, ok])
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ provider: base.provider, model: backup.model })
  })

  it('continues this turn once on the live DSH default, with the same messages and tools, then resets', async () => {
    const { run, sent, first, primary } = mock({ fallbackEnabled: true })
    const signal = new AbortController().signal
    expect(await run({ signal })).toEqual([text, ok])
    expect(sent).toEqual([{ ...other, messages: base.messages, tools: base.tools, sessionId: 's', signal }])
    expect(await run({ signal, messages: [{ role: 'tool' }] })).toEqual([text, ok])
    expect(sent).toHaveLength(2)
    expect(primary).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledTimes(1)
    expect(await run({}, [ok])).toEqual([ok])
    expect(first).toHaveBeenCalledTimes(2)
  })

  it('uses a pinned model on an explicit credit refusal, preserving a model-owned default effort', async () => {
    const { run, sent, primary } = mock({ fallbackEnabled: true, fallbackModel: { provider: 'p2', model: 'm2' } })
    await run({}, [failure('QUOTA', '余额不足')])
    expect(sent[0]).toMatchObject({ provider: 'p2', model: 'm2' })
    expect(sent[0]).not.toHaveProperty('reasoningEffort')
    expect(primary).not.toHaveBeenCalled()
  })

  it('keeps both errors when the backup also fails, with no recursion', async () => {
    const { run, sent } = mock({ fallbackEnabled: true, fallbackModel: other }, [failure('QUOTA', 'Out of credits')])
    const answer = await run()
    expect(JSON.stringify(answer)).toContain('Insufficient Balance')
    expect(JSON.stringify(answer)).toContain('Out of credits')
    expect(sent).toHaveLength(1)
  })

  it('never reroutes other sessions, workers, auxiliary calls, cancelled calls, or a disabled option', async () => {
    const { run, sent, update } = mock({ fallbackEnabled: true })
    for (const changes of [{ sessionId: 'w' }, { purpose: 'compaction' }, { purpose: 'session-title' }, { signal: AbortSignal.abort() }]) {
      expect(await run(changes)).toEqual([refusal])
    }
    await update(options({ fallbackEnabled: false, fallbackModel: other }))
    expect(await run()).toEqual([refusal])
    expect(sent).toEqual([])
  })

  it('does not retry the same provider and model even if the effort differs', async () => {
    const { run, sent } = mock({ fallbackEnabled: true, fallbackModel: { provider: 'p', model: 'chat', reasoningEffort: 'low' } })
    expect(await run()).toEqual([refusal])
    expect(sent).toEqual([])
  })

  it('preserves backup failure and blocks retry only for the same turn and session', async () => {
    const { run, sent, finish } = mock({ fallbackEnabled: true }, [failure('SERVER', 'backup 503', 503)])
    const primary = [failure('RATE_LIMIT', 'primary 429', 429)]
    const signal = new AbortController().signal

    const first = await run({ signal }, primary)
    const serialized = JSON.stringify(first)
    expect(serialized).toContain('primary 429')
    expect(serialized).toContain('backup 503')

    expect(await run({ signal }, primary)).toEqual(first)
    expect(sent).toHaveLength(1)

    const next = vi.fn(async () => 'retried')
    const base = { signal, reason: { kind: 'error' }, agent: { session: { id: 's' } } }

    await expect(finish(base, next)).resolves.toBeUndefined()
    expect(next).not.toHaveBeenCalled()

    await expect(finish({ ...base, agent: { session: { id: 'other' } } }, next)).resolves.toBe('retried')
    await expect(finish({ ...base, signal: new AbortController().signal }, next)).resolves.toBe('retried')
    await expect(finish({ ...base, reason: { kind: 'stop' } }, next)).resolves.toBe('retried')
    expect(next).toHaveBeenCalledTimes(3)
  })

  it('keeps local Harness failures, explicit cancellation, and partial output', async () => {
    const { run, sent } = mock({ fallbackEnabled: true })
    const localFailures = [
      failure('ABORTED', 'Insufficient balance', 402),
      failure('ACCOUNT_SIGN_IN_REQUIRED', 'Sign in required', 401),
      failure('CLIENT_UPGRADE_REQUIRED', 'upgrade required'),
      failure('DISCOVERY_FAILED', 'discovery failed'),
      failure('DISCOVERY_UNSUPPORTED', 'discovery unsupported'),
      failure('DUPLICATE_ADAPTER', 'duplicate adapter'),
      failure('DUPLICATE_DIRECTORY', 'duplicate directory'),
      failure('DUPLICATE_DISCOVERY', 'duplicate discovery'),
      failure('IMAGE_OFFLOAD_REQUIRED', 'image offload required'),
      failure('INVALID_ADAPTER', 'invalid adapter'),
      failure('INVALID_CATALOG', 'invalid catalog'),
      failure('INVALID_CONFIG', 'Payment Required', 402),
      failure('INVALID_CREDENTIAL', 'invalid credential', 401),
      failure('INVALID_DIRECTORY', 'invalid directory'),
      failure('INVALID_DISCOVERY', 'invalid discovery'),
      failure('INVALID_MODEL_CONTEXT', 'invalid model context'),
      failure('INVALID_MODEL_INFO', 'invalid model info'),
      failure('INVALID_MODEL_MAX_TOKENS', 'invalid model max tokens'),
      failure('INVALID_MODEL_REASONING', 'invalid model reasoning'),
      failure('INVALID_PREPARED_CALL', 'invalid prepared call'),
      failure('INVALID_REPLAY_STATE', 'invalid replay state'),
      failure('MISSING_CREDENTIAL', 'Your credit balance is too low', 402),
      failure('MODEL_SWITCH_COMPACTION_FAILED', 'compaction failed'),
      failure('MODEL_UNSUPPORTED', 'model unsupported'),
      failure('NO_ADAPTER', 'no adapter'),
      failure('NO_CREDENTIAL_STORE', 'no credential store'),
      failure('NO_DISCOVERY', 'no discovery'),
      failure('REGISTRATION_DISPOSED', 'registration disposed'),
      failure('REQUEST_EXTENSION', 'request extension'),
      failure('REQUEST_HEADERS', 'request headers'),
      failure('UNKNOWN_MODEL', 'ACCOUNT_QUOTA', 429),
      failure('UNSTORABLE_PROVIDER_ID', 'unstorable provider id'),
      failure('UNSUPPORTED_CONTENT', 'unsupported content'),
      failure('UNSUPPORTED_OPTION', 'unsupported option'),
      failure('UNSUPPORTED_REASONING_EFFORT', 'unsupported reasoning effort'),
    ]
    for (const err of localFailures) {
      expect(await run({}, [err])).toEqual([err])
    }
    for (const chunks of [
      [text, refusal],
      [{ type: 'tool-call-delta' }, refusal],
      [{ type: 'usage' }, refusal],
      [{ type: 'finish', reason: { kind: 'aborted', failure: refusal.reason.failure } }],
    ]) {
      expect(await run({}, chunks)).toEqual(chunks)
    }
    expect(sent).toEqual([])
  })

  it('reroutes API, rate-limit, transport, and unclassified failures', async () => {
    const codeless = { ...refusal, reason: { ...refusal.reason, failure: { message: 'unclassified failure' } } }
    const cases = [
      failure('ACCOUNT_QUOTA', 'Quota exceeded'),
      failure('ACCOUNT_QUOTA', '', 429),
      failure('ACCOUNT_QUOTA', 'Quota exceeded for quota metric Requests per minute', 429),
      failure('HTTP_402', 'Payment Required'),
      failure('QUOTA', 'You exceeded your current quota, please check your plan and billing details.', 429),
      failure('QUOTA', 'insufficient_quota', 429),
      failure('QUOTA', 'Insufficient balance', 429),
      failure('QUOTA', '账户额度已用完'),
      failure('INVALID_REQUEST', 'Your credit balance is too low to access the Anthropic API.', 400),
      failure('QUOTA', 'usage limit reached'),
      failure('QUOTA', 'usage limit reached', 429),
      failure('QUOTA', 'Quota exceeded for quota metric Requests per minute', 429),
      failure('RATE_LIMIT', 'rate limit', 429),
      failure('RATE_LIMIT', 'Insufficient balance', 429),
      failure('HTTP_429', 'Too Many Requests', 429),
      failure('TRANSPORT', 'fetch failed'),
      failure('NETWORK', 'connection reset'),
      failure('TIMEOUT', 'request timed out'),
      failure('STREAM_CLOSED', 'stream closed unexpectedly'),
      failure('ACCOUNT_TOKEN_INVALID', 'Token invalid', 401),
      failure('CONTEXT_WINDOW_EXCEEDED', 'context length exceeded', 400),
      failure('SERVER', 'service unavailable', 500),
      failure('AUTH', 'no access', 401),
      failure('CONTENT_REFUSED', 'safety refusal'),
      failure('INVALID_REQUEST', 'bad request'),
      failure('UNKNOWN', ''),
      failure('UNRECOGNIZED_PROVIDER_CODE', 'unexpected upstream error'),
      failure('', 'unclassified failure'),
      codeless,
    ]
    for (const err of cases) {
      const { run, sent } = mock({ fallbackEnabled: true, fallbackModel: other })
      expect(await run({}, [err])).toEqual([text, ok])
      expect(sent).toHaveLength(1)
    }
  })
})
