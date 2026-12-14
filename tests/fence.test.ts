import { describe, expect, it } from 'vitest'
import { hidePreset } from '../src/host/hide-preset.ts'
import { blockMatcher, createToolFence } from '../src/host/tool-fence.ts'
import { FakeTools } from './helpers.ts'

describe('hiding the presets', () => {
  class Registry {
    async list() { return [{ id: 'standard' }, { id: 'dsh-assisstant' }, { id: 'dsh-assisstant-worker' }] }
    async resolve(id: string) { return { id } }
  }

  it('drops the hidden ids from list() through the prototype and restores it', async () => {
    const registry = new Registry()
    const restore = hidePreset(registry, ['dsh-assisstant', 'dsh-assisstant-worker'])
    expect((await registry.list()).map(row => row.id)).toEqual(['standard'])
    expect((await new Registry().list()).map(row => row.id)).toEqual(['standard'])
    expect(await registry.resolve('dsh-assisstant')).toEqual({ id: 'dsh-assisstant' })
    restore?.()
    expect((await registry.list()).map(row => row.id)).toHaveLength(3)
  })

  it('leaves a newer wrap in place on restore', async () => {
    const registry = new Registry()
    const restore = hidePreset(registry, ['dsh-assisstant'])
    const proto = Object.getPrototypeOf(registry) as Registry
    const ours = proto.list
    proto.list = async function () { return (await ours.call(this)).slice(0, 1) }
    restore?.()
    expect((await registry.list()).map(row => row.id)).toEqual(['standard'])
    proto.list = Registry.prototype.list
  })

  it('reports a registry without list()', () => {
    expect(hidePreset(Object.create(null) as never, ['x'])).toBeUndefined()
  })
})

describe('the tool fence', () => {
  it('denies the blocked global tools by name, before any plugin offers them, and by prefix, and follows registry changes', () => {
    const tools = new FakeTools()
    for (const name of ['delegate', 'ui_render', 'working_directory', 'team_task_list', 'compress', 'run_code']) tools.globals.add(name)
    const fence = createToolFence(tools, () => ['ui_render', 'working_directory', 'team_task_*', 'run_code', 'missing_tool'])
    tools.onChange = () => { fence.refresh() }
    expect(tools.visibleGlobals()).toEqual(['compress', 'delegate', 'run_code'])
    expect(fence.denied()).toEqual(['missing_tool', 'team_task_list', 'ui_render', 'working_directory'])

    tools.globals.add('late_global')
    tools.globals.add('team_task_create')
    fence.refresh()
    expect(tools.visibleGlobals()).toEqual(['compress', 'delegate', 'late_global', 'run_code'])
    expect(tools.restrictions).toHaveLength(1)

    fence.refresh()
    expect(tools.restrictions).toHaveLength(1)
    fence.dispose()
    expect(tools.restrictions).toHaveLength(0)
  })

  it('applies no restriction when only prefixes are blocked and nothing matches them', () => {
    const tools = new FakeTools()
    tools.globals.add('delegate')
    createToolFence(tools, () => ['web_*', 'univer_*'])
    expect(tools.restrictions).toHaveLength(0)
  })

  it('asks for the block list again at each refresh', () => {
    const tools = new FakeTools()
    tools.globals.add('delegate')
    const blocked: string[] = []
    const fence = createToolFence(tools, () => blocked)
    blocked.push('delegate')
    fence.refresh()
    expect(fence.denied()).toEqual(['delegate'])
    blocked.pop()
    fence.refresh()
    expect(tools.visibleGlobals()).toEqual(['delegate'])
  })

  it('matches exact names and starred prefixes only', () => {
    const matches = blockMatcher(['bash', 'univer_*'])
    expect(['bash', 'bash2', 'univer_new', 'univer', 'my_univer_x'].filter(matches)).toEqual(['bash', 'univer_new'])
  })
})
