import { describe, expect, it } from 'vitest'
import { blockMatcher, createToolFence } from '../src/host/tool-fence.ts'
import { FakeTools } from './helpers.ts'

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
