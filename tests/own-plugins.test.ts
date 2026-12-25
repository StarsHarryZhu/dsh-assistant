import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DELEGATION_TOOLS, OwnSubagents, SUBAGENT_SERVICES, adoptWorkers, claimOwnPresets } from '../src/host/own-subagents.ts'
import { WECHAT_SERVICES, adoptAccounts, startWechat } from '../src/host/own-wechat.ts'
import { apply as installed } from '../vendor/complete-subagent/index.js'
import { FakeContext, fakeAgent, fakeSession } from './helpers.ts'

const temp = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'dsa-own-')))
const running: FakeContext[] = []
afterEach(() => { for (const ctx of running.splice(0)) ctx.dispose() })

type Tool = { name: string; description: string; parameters: { properties: Record<string, { enum?: string[] }> }; execute(args: unknown, exec: unknown): Promise<unknown> }

/** A host where each context registers into its own layer, and an agent of a preset sees that preset's layer before the global one. */
function fakeHost() {
  const root = temp()
  const layers = new Map<string, Map<string, { tool: Tool; when?: (context: { agent: unknown }) => boolean }>>()
  const presets = new Map<string, string>()
  type Source = { get(name: string, scope?: object): Tool | undefined; getAll(scope?: object): readonly Tool[] }
  const sources = new Map<string, Source>()
  const started: { childId: string; agentPreset?: string; maxDepth: number; agentOptions?: unknown }[] = []
  const seen = (name: string, agent?: { id: string }) => layers.get(presets.get(agent?.id ?? '') ?? '')?.get(name) ?? layers.get('')?.get(name)
  class PolicyService {
    resolve(request: { session?: { header: { cwd?: string } } } = {}) { return { mode: 'workspace-write', workspaceRoot: request.session?.header.cwd ?? root } }
  }
  const sandboxPolicy = new PolicyService()
  const shared = {
    sandboxPolicy,
    workingDirectory: { get: () => root, ensure: async () => root },
    subagents: {
      getProvider: (name: string) => ({ name }),
      resolveMaxDepth: () => 1,
      startActivation: async (spec: typeof started[number]) => { started.push(spec); return { childId: spec.childId } },
      sendMessage: async () => undefined,
    },
    llm: { resolveModelInfo: async () => ({}), resolveCallConfig: async (config: unknown) => config },
    agentPresets: { presetForSession: (session: { id: string }) => presets.get(session.id) ?? null },
  }
  const context = (preset = ''): FakeContext => {
    const layer = layers.get(preset) ?? new Map()
    layers.set(preset, layer)
    const ctx = new FakeContext({
      ...shared,
      tools: {
        include(source: Source) {
          sources.set(preset, source)
          return () => sources.delete(preset)
        },
        register(tool: Tool, options: { when?: (context: { agent: unknown }) => boolean } = {}) {
          if (layer.has(tool.name)) throw new Error(`${tool.name} is already registered`)
          layer.set(tool.name, { tool, ...options })
          return () => layer.delete(tool.name)
        },
        get: (name: string, agent?: { id: string }) => seen(name, agent)?.tool,
        resolve: () => undefined,
      },
      systemPrompt: { context: () => () => undefined, getContextOrder: () => 1 },
    })
    running.push(ctx)
    return ctx
  }
  const agent = (id: string, preset: string, header: Record<string, unknown> = {}) => {
    presets.set(id, preset)
    return fakeAgent(fakeSession(id, { cwd: root, ...header }))
  }
  return {
    root, context, agent, started, sandboxPolicy,
    offered: (who: { id: string }) => [...new Set([...layers.values()].flatMap(layer => [...layer.keys()]))].filter((name) => {
      const found = seen(name, who)
      return found !== undefined && (found.when?.({ agent: who }) ?? true)
    }).sort(),
    tool: (name: string, who: { id: string }) => (sources.get(presets.get(who.id) ?? '')?.get(name, who) ?? seen(name, who)?.tool) as Tool,
    registered: () => [...new Set([...layers.values()].flatMap(layer => [...layer.keys()]))],
  }
}

describe('the assistant\'s own complete-subagent', () => {
  it('names the services it waits for', () => {
    expect(SUBAGENT_SERVICES).toEqual(['tools', 'subagents', 'sandboxPolicy', 'workingDirectory', 'systemPrompt'])
  })

  for (const order of ['the presets come up first', 'the copy starts first']) {
    it(`serves the two presets only, when ${order}`, async () => {
      const host = fakeHost()
      const directory = temp()
      const own = new OwnSubagents(directory, async () => true)
      const [assistant, worker] = [host.context('dsh-assisstant'), host.context('dsh-assisstant-worker')]
      own.setChildModels([{ provider: 'p', model: 'a' }])
      if (order.startsWith('the presets')) for (const preset of [assistant, worker]) own.mount(preset as never)
      own.start(host.context() as never)
      if (order.startsWith('the copy')) for (const preset of [assistant, worker]) own.mount(preset as never)

      const talking = host.agent('s1', 'dsh-assisstant')
      expect(host.offered(talking)).toEqual(['answer_write_request', 'delegate', 'grant_write_access', 'model_notes_set', 'revoke_write_access', 'switch_worker_model'])
      // A worker may start nested workers (fork included); a nested worker, two levels down, may not.
      const working = host.agent('w1', 'dsh-assisstant-worker', { parentSession: 's1', origin: 'subagent', delegationDepth: 1 })
      expect(host.offered(working)).toContain('delegate')
      const helping = host.agent('h1', 'dsh-assisstant-worker', { parentSession: 'w1', origin: 'subagent', delegationDepth: 2 })
      expect(host.offered(helping)).not.toContain('delegate')
      expect(host.offered(host.agent('n1', 'standard'))).toEqual([])

      expect(host.tool('delegate', talking).parameters.properties.model?.enum).toEqual(['p/a'])
      own.setChildModels([{ provider: 'p', model: 'b' }])
      expect(host.tool('delegate', talking).parameters.properties.model?.enum).toEqual(['p/b'])
      await host.tool('delegate', talking).execute({ description: 'Tidy', prompt: 'go', cwd: 'sub' }, { agent: talking, signal: new AbortController().signal })
      expect(host.started[0]).toMatchObject({ agentPreset: 'dsh-assisstant-worker', maxDepth: 2, agentOptions: { provider: 'p', model: 'b' } })
      expect(readdirSync(join(directory, 'children'))).toEqual([`${host.started[0]?.childId}.json`])
    })
  }

  it('puts its tools back into a preset that comes up again, and takes everything out when it ends', () => {
    const host = fakeHost()
    const own = new OwnSubagents(temp(), async () => true)
    const root = host.context()
    own.start(root as never)
    const assistant = host.context('dsh-assisstant')
    own.mount(assistant as never)
    const talking = host.agent('s1', 'dsh-assisstant')
    expect(host.offered(talking)).toContain('delegate')
    assistant.dispose()
    expect(host.offered(talking)).toEqual([])
    own.mount(host.context('dsh-assisstant') as never)
    expect(host.offered(talking)).toContain('delegate')
    root.dispose()
    expect(host.offered(talking)).toEqual([])
    // Started again (a service it needs came back), it fills the presets that are still up.
    own.start(host.context() as never)
    expect(host.offered(talking)).toContain('delegate')
  })

  it('tells each preset when it has started, before its tools arrive, and when it has stopped', () => {
    const host = fakeHost()
    const own = new OwnSubagents(temp(), async () => true)
    const talking = host.agent('s1', 'dsh-assisstant')
    const told: string[] = []
    own.mount(host.context('dsh-assisstant') as never, () => { told.push(`${own.running}:${host.offered(talking).length}`) })
    expect(own.running).toBe(false)
    const row = host.context()
    own.start(row as never)
    expect(told).toEqual(['true:0'])
    row.dispose()
    expect(told.at(-1)?.startsWith('false')).toBe(true)
    expect(own.running).toBe(false)
    expect(host.offered(talking)).toEqual([])
  })

  it('scopes the live delegation, note and switching schemas to the root assistant, also for returning children', async () => {
    const host = fakeHost()
    const a = { provider: 'p', model: 'a' }
    const b = { provider: 'p', model: 'b' }
    let first = [a]
    const own = new OwnSubagents(temp(), async () => true, id => id === 'one' ? first : [b])
    own.setChildModels([a, b])
    own.start(host.context() as never)
    own.mount(host.context('dsh-assisstant') as never)
    own.mount(host.context('dsh-assisstant-worker') as never)
    const one = host.agent('one', 'dsh-assisstant')
    const two = host.agent('two', 'dsh-assisstant')
    const direct = host.agent('worker', 'dsh-assisstant-worker', { parentSession: 'one', origin: 'subagent' })
    for (const name of ['delegate', 'model_notes_set', 'switch_worker_model']) {
      const definition = host.tool(name, one)
      expect(host.tool(name, one)).toBe(definition)
      expect(definition.parameters.properties.model?.enum).toEqual(['p/a'])
      expect(host.tool(name, direct).parameters.properties.model?.enum).toEqual(['p/a'])
      expect(host.tool(name, two).parameters.properties.model?.enum).toEqual(['p/b'])
    }
    const request = { description: 'Research', prompt: 'Check the model.' }
    await expect(own.startWorker(one as never, { ...request, model: 'p/b' })).rejects.toThrow()
    await own.startWorker(one as never, request)
    expect(host.started[0]).toMatchObject({ agentOptions: a })
    const nested = host.agent('nested', 'dsh-assisstant-worker', { parentSession: host.started[0]?.childId })
    expect(host.tool('model_notes_set', nested).parameters.properties.model?.enum).toEqual(['p/a'])
    const old = host.tool('model_notes_set', direct)
    const pending = old.execute({ model: 'p/a', strengths: 'old', weaknesses: 'none' }, { agent: direct, signal: new AbortController().signal })
    first = [b]
    await expect(pending).rejects.toThrow(/no longer available/)
    expect(host.tool('delegate', one).parameters.properties.model?.enum).toEqual(['p/b'])
    expect(host.tool('delegate', two).parameters.properties.model?.enum).toEqual(['p/b'])
  })

  it('leaves the live model and effort to Desktop only for automatic research', async () => {
    const host = fakeHost()
    const checked = { provider: 'p', model: 'checked' }
    const own = new OwnSubagents(temp(), async () => true, () => [checked])
    own.setChildModels([checked])
    own.start(host.context() as never)
    own.mount(host.context('dsh-assisstant') as never)
    own.mount(host.context('dsh-assisstant-worker') as never)
    const parent = host.agent('one', 'dsh-assisstant')
    const task = { description: 'Research', prompt: 'Check p/checked.' }
    const id = await own.startWorker(parent, { ...task, inheritModel: true })
    // Leave both fields from parent.model.current() intact when Desktop creates the child.
    expect(host.started[0]).not.toHaveProperty('agentOptions')
    const child = host.agent(id, 'dsh-assisstant-worker', { parentSession: 'one' })
    expect(host.tool('model_notes_set', child).parameters.properties.model?.enum).toEqual(['p/checked'])
    const delegate = host.tool('delegate', parent)
    expect(delegate.parameters.properties).not.toHaveProperty('inheritModel')
    expect(delegate.parameters.properties.model?.enum).toEqual(['p/checked'])
    await delegate.execute({ ...task, inheritModel: true }, { agent: parent, signal: new AbortController().signal })
    expect(host.started[1]?.agentOptions).toEqual(checked)
  })

  it('keeps inactive notes unchanged even for an old tool, and expires them in memory and on disk', async () => {
    const host = fakeHost()
    const folder = temp()
    let listed = true
    const own = new OwnSubagents(folder, async () => listed)
    own.setChildModels([{ provider: 'p', model: 'a' }])
    own.start(host.context() as never)
    own.mount(host.context('dsh-assisstant') as never)
    const agent = host.agent('s1', 'dsh-assisstant')
    const tool = host.tool('model_notes_set', agent)
    const write = (strengths: string) => tool.execute({ model: 'p/a', strengths, weaknesses: 'none' }, { agent, signal: new AbortController().signal })
    await write('original')
    listed = false
    await expect(write('offline')).rejects.toThrow(/no longer available/)
    listed = true
    const pending = write('late')
    own.setChildModels([{ provider: 'p', model: 'b' }])
    await expect(pending).rejects.toThrow()
    expect(own.notes()).toMatchObject([{ model: 'p/a', strengths: 'original' }])
    own.removeNotes(['p/a'])
    expect(own.notes()).toEqual([])
    expect(JSON.parse(readFileSync(join(folder, 'model-notes.json'), 'utf8')).notes).toEqual([])
  })

  it('leaves no way in for an installed one: its presets stay claimed, and its tools are known by name', () => {
    const host = fakeHost()
    const release = claimOwnPresets()
    // An installed copy, serving every preset, while the own one is off.
    installed(host.context() as never, {} as never)
    expect(host.offered(host.agent('n1', 'standard'))).toContain('delegate')
    expect(host.offered(host.agent('s1', 'dsh-assisstant'))).toEqual([])
    expect(host.offered(host.agent('w1', 'dsh-assisstant-worker'))).toEqual([])
    release()
    expect(host.offered(host.agent('s1', 'dsh-assisstant'))).toContain('delegate')
    expect(host.registered().filter(tool => !DELEGATION_TOOLS.includes(tool))).toEqual([])
  })

  it('takes over the bindings of the assistant\'s own workers and the workers they started, and a copy of the model notes', () => {
    const shared = temp()
    const own = join(temp(), 'subagents')
    expect(adoptWorkers(shared, own, new Set(['s1']))).toBe(0)
    mkdirSync(join(shared, 'children'))
    const binding = (child: string, parent: string) => { writeFileSync(join(shared, 'children', `${child}.json`), JSON.stringify({ version: 1, child, parent, workspace: null, grants: [] })) }
    binding('w1', 's1')
    binding('h1', 'w1')
    binding('n1', 'normal')
    binding('loop', 'loop')
    writeFileSync(join(shared, 'children', 'broken.json'), '{')
    writeFileSync(join(shared, 'model-notes.json'), '{"notes":1}')
    expect(adoptWorkers(shared, own, new Set(['s1']))).toBe(2)
    expect(readdirSync(join(own, 'children')).sort()).toEqual(['h1.json', 'w1.json'])
    expect(readdirSync(join(shared, 'children')).sort()).toEqual(['broken.json', 'loop.json', 'n1.json'])
    expect(readFileSync(join(own, 'model-notes.json'), 'utf8')).toBe('{"notes":1}')
    expect(existsSync(join(shared, 'model-notes.json'))).toBe(true)
    writeFileSync(join(own, 'model-notes.json'), '{"notes":2}')
    expect(adoptWorkers(shared, own, new Set(['s1']))).toBe(0)
    expect(readFileSync(join(own, 'model-notes.json'), 'utf8')).toBe('{"notes":2}')
  })
})

describe('the assistant\'s own im-robot', () => {
  /** A stored, switched-off account, so nothing connects. */
  const account = (id: string) => JSON.stringify({
    version: 1, bindingId: id, channel: 'wechat', user: 'wx***1', sessionId: 's-mom', lastInputFromChat: false, channelState: {}, outbox: [], boundAt: 1,
    options: { sendMode: 'queue', commands: true, enabled: false },
  })
  const start = (directory: string) => {
    const ctx = new FakeContext({ credentials: {}, sessionController: {} })
    running.push(ctx)
    const statuses: string[] = []
    const robot = startWechat(ctx as never, { directory, status: (id, status) => { statuses.push(`${id}:${status.bound}`) }, choosingRoute: () => false })
    return { ctx, robot, statuses }
  }

  it('keeps its accounts in this package\'s folder and provides no service', async () => {
    expect(WECHAT_SERVICES).toEqual(['credentials', 'sessionController'])
    const directory = temp()
    writeFileSync(join(directory, 'mom.json'), account('mom'))
    const { ctx, robot, statuses } = start(directory)
    expect(robot.status('mom')).toMatchObject({ bound: true, user: 'wx***1' })
    expect(ctx.provided.size).toBe(0)
    robot.setBindingOptions('mom', { sendMode: 'steer', enabled: false })
    expect(statuses).toEqual(['mom:true'])
    expect(JSON.parse(readFileSync(join(directory, 'mom.json'), 'utf8')).options.sendMode).toBe('steer')
    ctx.dispose()
    expect(robot.status('mom').bound).toBe(false)
  })

  it('takes over the assistants\' accounts from an installed im-robot\'s folder, once, and leaves every other', () => {
    const shared = temp()
    const own = join(temp(), 'wechat')
    expect(adoptAccounts(shared, own, ['mom'])).toBe(0)
    for (const id of ['mom', 'someone']) writeFileSync(join(shared, `${id}.json`), account(id))
    expect(adoptAccounts(shared, own, ['mom', 'kid'])).toBe(1)
    expect(readdirSync(shared)).toEqual(['someone.json'])
    expect(start(own).robot.status('mom').bound).toBe(true)
    // One that came back later is not this package's any more.
    writeFileSync(join(shared, 'mom.json'), 'stale')
    expect(adoptAccounts(shared, own, ['mom'])).toBe(0)
    expect(readFileSync(join(own, 'mom.json'), 'utf8')).not.toBe('stale')
  })
})
