import { writeSchedule } from '../src/shared/schedule-store.ts'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DELEGATION_TOOLS } from '../src/host/own-subagents.ts'
import { DENIED_TOOLS, NO_DELEGATION, PERSONA_SECTION, SECTION, apply, balanceText, channelText, deliveryContext, heartbeatContext, permissionText, settleSections } from '../src/policy.ts'
import { DEFAULT_PERSONA, PERSONAS, personaOf } from '../src/shared/personas.ts'
import { parsePeakHours } from '../src/shared/peak.ts'
import { apply as applyCompactor, due } from '../src/compactor.ts'
import type { SharedSettings } from '../src/host/service.ts'
import type { Person, SandboxMode } from '../src/shared/settings.ts'
import { WAIT_TOOL } from '../src/host/nested-workers.ts'
import { FakeContext, FakeTools, fakeAgent, fakeService, fakeSession, own } from './helpers.ts'

/** Global tools seen on the user's Desktop plugin set (2026-11-30), plus host tools a profile could make global. */
const GLOBALS = [
  'delegate', 'delegate_fork', 'answer_write_request', 'grant_write_access', 'revoke_write_access', 'request_write_access', 'model_notes_set', 'switch_child_model',
  'compress', 'decompress', 'search_context', 'acp_status', 'acp_cache', 'acp_read_original_image',
  'mnemon_recall', 'mnemon_remember', 'univer_new', 'univer_execute', 'agy_image', 'ui_render', 'working_directory', 'team_task_create', 'team_task_list',
  'bash', 'pwsh', 'job_output', 'terminal_open', 'write', 'edit', 'apply_patch', 'office_convert', 'web_fetch', 'web_search',
  'enter_worktree', 'exit_worktree', 'change_host', 'cua', 'cua_run_code', 'document_convert', 'document_recalculate',
  'session_send_message', 'session_search', 'session_trace', 'session_event_search', 'session_event_trace', 'session_event_read',
  'subagent', 'subagent_fork', 'list_subagent_models', 'schedule_create', 'schedule_list', 'ask_user_question', 'run_code', 'brand_new_plugin_tool',
]

function mount(role: 'assistant' | 'worker', options: { cwd?: string; settings?: Partial<SharedSettings>; people?: Person[]; services?: Record<string, unknown> } = {}) {
  const sections: { name: string; order: number; text: string | ((assembly: unknown) => string) }[] = []
  const contexts: { name: string; text: (assembly: unknown) => string }[] = []
  const commands: { name: string; handler: (input: { agent: unknown }) => { kind: string; text: string } }[] = []
  const tools = new FakeTools()
  for (const name of GLOBALS) tools.globals.add(name)
  // Both presets mount subagent-control, whose tools land in the preset's scope.
  for (const name of ['send_message', 'interrupt_agent', 'list_agents', 'wait_agent']) tools.presetRows.add(name)
  const cwd = options.cwd ?? '/nowhere'
  const service = fakeService(options.settings, options.people ?? [{ id: 'mom', name: '阿福', address: '妈妈', cwd, sessionId: 'r1' }])
  const agents = new Map<string, ReturnType<typeof fakeAgent>>()
  const ctx = new FakeContext({
    systemPrompt: {
      section: (entry: (typeof sections)[number]) => { sections.push(entry); return () => undefined },
      context: (entry: { name: string; text: (assembly: unknown) => string }) => { contexts.push(entry); return () => undefined },
    },
    tools,
    agents: { get: (id: string) => agents.get(id), list: () => agents.values() },
    dshAssisstant: service,
    commands: { register: (command: (typeof commands)[number]) => { commands.push(command); return () => undefined } },
    ...options.services,
  })
  tools.onChange = () => { ctx.emit('tools/change') }
  apply(ctx as never, { role })
  return { ctx, sections, contexts, commands, tools, service, agents }
}

describe('the assistant policy', () => {
  it('installs the complete prompt, its contexts, its tools, and /ddl', () => {
    const { sections, contexts, tools, commands } = mount('assistant')
    expect(sections.map(section => section.name)).toEqual([SECTION.assistant, PERSONA_SECTION])
    expect(sections[0]?.text).toContain('records yourself, everything else to workers')
    expect(contexts.map(context => context.name)).toEqual([
      'dsh-assisstant:calendar', 'dsh-assisstant:workspace', 'dsh-assisstant:schedule', 'dsh-assisstant:balance', 'dsh-assisstant:channel', 'dsh-assisstant:permission', 'dsh-assisstant:takeover', 'dsh-assisstant:delegation', 'dsh-assisstant:tasks', 'dsh-assisstant:failure', 'dsh-assisstant:off-peak', 'dsh-assisstant:heartbeat',
    ])
    expect(tools.scoped.map(tool => tool.name).sort()).toEqual(['add_schedule', 'add_schedule_reminder', 'balance_check', 'brief_set', 'delete_schedule', 'delete_schedule_reminder', 'heartbeat_note', 'im_route', 'list_update', 'log_add', 'media_copy', 'memo_set', 'persona_set', 'profile_set', 'project_update', 'quiet_set', 'recall', 'record_delete', 'schedule_image', 'task_set', 'update_schedule_reminder', 'wake_after', 'wake_cancel'])
    expect(commands.map(command => command.name)).toEqual(['ddl'])
  })

  it('gets every global tool except its block list, a new plugin\'s included', () => {
    const { tools } = mount('assistant')
    expect(tools.visibleGlobals()).toEqual([
      'acp_cache', 'acp_read_original_image', 'acp_status', 'answer_write_request', 'brand_new_plugin_tool', 'compress', 'decompress', 'delegate',
      'grant_write_access', 'mnemon_recall', 'mnemon_remember', 'model_notes_set', 'request_write_access', 'revoke_write_access', 'run_code',
      'search_context', 'switch_child_model',
    ])
    tools.globals.add('another_new_tool')
    tools.globals.add('univer_print_pdf')
    tools.onChange?.()
    expect(tools.visibleGlobals()).toContain('another_new_tool')
    expect(tools.visibleGlobals()).not.toContain('univer_print_pdf')
    expect(DENIED_TOOLS.assistant).toContain('bash')
  })

  it('checks agent-local tools before dispatch only in the assistant preset, never blocking its own scoped tools', () => {
    const { ctx, tools } = mount('assistant')
    const [check] = tools.guards
    for (const name of ['cua_run_code', 'enter_worktree', 'terminal_send', 'session_send_message', 'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view']) {
      expect(check({ name })).toContain(name)
    }
    for (const name of ['delegate', 'send_message', 'compress', 'brand_new_plugin_tool', 'schedule_image', ...tools.scoped.map(tool => tool.name)]) {
      expect(check({ name }), name).toBeUndefined()
    }
    expect(mount('worker').tools.guards.size).toBe(0)
    ctx.dispose()
    expect(tools.guards.size).toBe(0)
  })

  it('gets no installed complete-subagent\'s tools while its own is off, for both roles, and tells the conversation why', () => {
    const off = { delegating: false, changed: [] as (() => void)[] }
    const services = (service: ReturnType<typeof fakeService>) => Object.assign(service, {
      delegating: () => off.delegating,
      mountDelegation: (_preset: unknown, changed: () => void) => { off.changed.push(changed) },
    })
    const [assistant, worker] = (['assistant', 'worker'] as const).map(role => mount(role, {
      services: { dshAssisstant: services(fakeService({}, [{ id: 'mom', name: '阿福', cwd: '/nowhere', sessionId: 'r1' }])) },
    }))
    const told = () => assistant?.contexts.find(context => context.name === 'dsh-assisstant:delegation')?.text({ agent: fakeAgent(fakeSession('r1')) })
    for (const side of [assistant, worker]) for (const tool of DELEGATION_TOOLS) expect(side?.tools.visibleGlobals(), tool).not.toContain(tool)
    expect(worker?.tools.visibleGlobals()).toContain('bash')
    expect(told()).toBe(NO_DELEGATION)
    off.delegating = true
    for (const changed of off.changed) changed()
    expect(assistant?.tools.visibleGlobals()).toContain('delegate')
    expect(worker?.tools.visibleGlobals()).toContain('request_write_access')
    expect(told()).toBe('')
  })

  it('tells the conversation what error ended its last turn, word for word, until a turn goes well', () => {
    const { ctx, contexts } = mount('assistant')
    const root = fakeAgent(fakeSession('r1'))
    const told = (agent = root): string => contexts.find(context => context.name === 'dsh-assisstant:failure')?.text({ agent }) ?? 'missing'
    const end = (reason: unknown, session = root.session): void => { ctx.emit('session/event', session, { type: 'turn/end', data: { turn: 1, reason } }) }
    const quota = { kind: 'error', error: { code: 'AGY_ERROR', message: 'All Antigravity accounts are unavailable (1 quota-exhausted)' } }
    expect(told()).toBe('')
    end(quota)
    expect(told()).toMatch(/^# Your last turn failed\n\nYour last turn ended in an error at /u)
    expect(told()).toContain('\nAGY_ERROR: All Antigravity accounts are unavailable (1 quota-exhausted)\n')
    expect(told()).toContain('such as a reminder that was due')
    end({ kind: 'error', error: { code: 'SERVER', status: 502, message: 'x'.repeat(3000) } })
    expect(told()).toContain('Your last 2 turns ended in an error, the latest at ')
    expect(told()).toContain(`\nSERVER, HTTP 502: ${'x'.repeat(1480)}`)
    expect(told().length).toBeLessThan(2500)
    // A worker's failure is not the conversation's, and neither is another conversation's.
    end({ kind: 'completed' }, fakeSession('w1', { parentSession: 'r1' }))
    expect(told()).toContain('2 turns')
    expect(told(fakeAgent(fakeSession('r2')))).toBe('')
    end({ kind: 'completed' })
    expect(told()).toBe('')
    end({ kind: 'error' })
    expect(told()).toContain('the host gave no words for it')
    expect(mount('worker').contexts.map(context => context.name)).not.toContain('dsh-assisstant:failure')
  })

  it('makes the standard workspaces it took over writable for its conversation alone, follows the settings, and tells it', async () => {
    const registered: { session: unknown; folder: string; live: boolean }[] = []
    const sandboxPolicy = {
      registerWritableRoot: (session: unknown, folder: string) => {
        const entry = { session, folder, live: true }
        registered.push(entry)
        return () => { entry.live = false }
      },
    }
    let taken = [{ path: '/u/SBU/CSE220', title: 'CSE220' }]
    const service = Object.assign(fakeService({}, [{ id: 'mom', name: '阿福', cwd: '/nowhere', sessionId: 'r1' }]), { takenOver: () => taken })
    const { ctx, contexts } = mount('assistant', { services: { dshAssisstant: service, sandboxPolicy } })
    const live = (session: unknown) => registered.filter(entry => entry.live && entry.session === session).map(entry => entry.folder)
    const root = fakeAgent(fakeSession('r1'))
    const child = fakeAgent(fakeSession('w1', { parentSession: 'r1' }))
    ctx.emit('agent/created', { agent: root })
    ctx.emit('agent/created', { agent: child })
    expect(live(root.session)).toEqual(['/u/SBU/CSE220'])
    expect(live(child.session)).toEqual([])
    const told = (): string => contexts.find(context => context.name === 'dsh-assisstant:takeover')?.text({ agent: root }) ?? 'missing'
    expect(told()).toContain('- CSE220: /u/SBU/CSE220')
    // A change of the settings reaches the conversation before its next step.
    taken = [{ path: '/u/projects/site', title: 'site' }]
    const hooks = ctx.listeners.get('agent/pre-step') as unknown as ((input: unknown, next: () => Promise<{ kind: string }>) => Promise<{ kind: string }>)[]
    for (const hook of hooks) await hook({ agent: root }, async () => ({ kind: 'continue' }))
    expect(live(root.session)).toEqual(['/u/projects/site'])
    expect(told()).toContain('- site: /u/projects/site')
    taken = []
    expect(told()).toBe('')
    ctx.emit('agent/disposed', { agent: root })
    expect(registered.filter(entry => entry.live)).toEqual([])
    expect(mount('worker').contexts.map(context => context.name)).not.toContain('dsh-assisstant:takeover')
  })

  it('never overwrites native session permission, approval or model choices', async () => {
    const { ctx, agents } = mount('assistant')
    const root = fakeAgent(fakeSession('r1'))
    const child = fakeAgent(fakeSession('w1', { parentSession: 'r1' }))
    agents.set('r1', root)
    ctx.emit('agent/created', { agent: root })
    ctx.emit('agent/created', { agent: child })
    expect(root.session.appended).toEqual([])
    expect(root.selections).toEqual([])
    expect(child.session.appended).toEqual([])
    expect(child.selections).toEqual([])

    ctx.emit('session/event', root.session, { type: 'model/selection', data: { provider: 'x', model: 'y', reasoningEffort: 'low' } })
    await Promise.resolve()
    expect(root.selections).toEqual([])
    expect(root.session.appended).toHaveLength(0)

    root.session.appended.length = 0
    ctx.emit('session/event', root.session, { type: 'sandbox/mode', data: { mode: 'workspace-write' } })
    ctx.emit('session/event', root.session, { type: 'approval/policy', data: { policy: 'on-request' } })
    await Promise.resolve()
    expect(root.session.appended).toEqual([])
  })

  it('shows the schedule from schedule.json and prints its week on /ddl', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsa-policy-'))
    writeFileSync(own(cwd, 'schedule.json'), writeSchedule([{ id: 'a1b2', title: '测试日程', kind: '日程', start: Date.now() + 3_600_000, reminders: [] }]))
    const { contexts, commands } = mount('assistant', { cwd })
    const agent = fakeAgent(fakeSession('r1', { cwd }))
    const schedule = contexts.find(context => context.name === 'dsh-assisstant:schedule')?.text({ agent }) ?? ''
    expect(schedule).toContain('#a1b2')
    expect(schedule).toContain('测试日程')
    expect(schedule).toContain('Reminders: none')
    expect(commands[0]?.handler({ agent }).text).toContain('测试日程')
    const workspace = contexts.find(context => context.name === 'dsh-assisstant:workspace')?.text({ agent }) ?? ''
    expect(workspace).toContain('Your name is 阿福')
    expect(workspace).toContain('asked to be called 妈妈')
  })

  it('shows what is open on the task board, and nothing finished', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsa-policy-tasks-'))
    const agent = fakeAgent(fakeSession('r1', { cwd }))
    const { contexts } = mount('assistant', { cwd })
    const board = (): string => contexts.find(context => context.name === 'dsh-assisstant:tasks')?.text({ agent }) ?? 'missing'
    expect(board()).toContain('No task on the board is open.')
    writeFileSync(own(cwd, 'tasks.json'), JSON.stringify({ version: 1, items: [
      { id: 'a1b2', title: '查机票', status: 'working', worker: 'w1', at: 1, detail: '比较三家航司' },
      { id: 'c3d4', title: '订酒店', status: 'done', at: 0, detail: '' },
    ] }))
    expect(board()).toContain('#a1b2 working "查机票" (worker w1)')
    expect(board()).not.toContain('订酒店')
    expect(board()).toContain('1 done task stays on the board.')
  })

  it('says when nothing is recorded yet', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsa-policy-empty-'))
    const { contexts } = mount('assistant', { cwd })
    const agent = fakeAgent(fakeSession('r1', { cwd }))
    const schedule = contexts.find(context => context.name === 'dsh-assisstant:schedule')?.text({ agent }) ?? ''
    expect(schedule).toContain('Nothing is recorded yet.')
  })

  it('writes a record into the user\'s folder, for the conversation and for a worker in a subfolder', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsa-policy-records-'))
    const assistant = mount('assistant', { cwd })
    const session = fakeSession('r1', { cwd: '/elsewhere' })
    const call = (tools: FakeTools, name: string, args: unknown, agent: unknown) =>
      (tools.scoped.find(tool => tool.name === name) as unknown as { execute(args: unknown, exec: unknown): Promise<{ ok: boolean }> }).execute(args, { agent })
    expect((await call(assistant.tools, 'memo_set', { key: '钥匙', value: '鞋柜' }, fakeAgent(session))).ok).toBe(true)
    expect(readFileSync(own(cwd, 'memo.md'), 'utf8')).toContain('钥匙：鞋柜')
    const workers = mount('worker', { cwd })
    workers.agents.set('r1', fakeAgent(session))
    const child = fakeAgent(fakeSession('w1', { parentSession: 'r1', cwd: join(cwd, 'projects', '装修') }))
    expect((await call(workers.tools, 'memo_set', { key: '师傅', value: '老李' }, child)).ok).toBe(true)
    expect(readFileSync(own(cwd, 'memo.md'), 'utf8')).toContain('师傅：老李')
    const lost = fakeAgent(fakeSession('w2', { parentSession: 'gone', cwd: '/elsewhere' }))
    expect((await call(workers.tools, 'memo_set', { key: 'x', value: 'y' }, lost)).ok).toBe(false)
  })

  it('follows the live DSH session policy in the prompt and media tool without writing events', async () => {
    let mode: SandboxMode = 'workspace-write'
    const root = fakeAgent(fakeSession('r1'))
    const sandboxPolicy = { resolve: ({ session }: { session: unknown }) => {
      if (session !== root.session) throw new Error('wrong session')
      return { mode }
    } }
    const { ctx, contexts, tools } = mount('assistant', { services: { sandboxPolicy } })
    ctx.emit('agent/created', { agent: root })
    const text = () => contexts.find(context => context.name === 'dsh-assisstant:permission')?.text({ agent: root })
    expect(text()).toBe('')
    mode = 'danger-full-access'
    expect(text()).toContain('full access to this computer')
    mode = 'read-only'
    expect(text()).toContain('chat composer')
    const tool = tools.scoped.find(t => t.name === 'media_copy') as unknown as { execute(args: unknown, exec: unknown): Promise<{ message: string }> }
    expect((await tool.execute({ file: 'test', to: 'docs' }, { agent: root })).message).toContain('read-only')
    expect(root.session.appended).toEqual([])
    expect(permissionText('read-only')).toContain('deny write-access requests')
  })

  it('fails closed if the host cannot resolve the file policy', () => {
    const { ctx, contexts } = mount('assistant', { services: { sandboxPolicy: { resolve() { throw new Error('sandbox unavailable') } } } })
    const root = fakeAgent(fakeSession('r1'))
    expect(contexts.find(c => c.name === 'dsh-assisstant:permission')?.text({ agent: root })).toContain('read-only')
    expect(ctx.warnings.join(' ')).toContain('sandbox unavailable')
  })

  it('tells the conversation DeepSeek\'s peak hours only while work waits for off-peak hours', () => {
    const { contexts, service } = mount('assistant')
    const context = contexts.find(entry => entry.name === 'dsh-assisstant:off-peak')
    const agent = fakeAgent(fakeSession('r1'))
    expect(context?.text({ agent })).toBe('')
    service.peakWindows = () => parsePeakHours('09:00-12:00,14:00-18:00')
    expect(context?.text({ agent })).toContain('# DeepSeek peak hours')
    expect(context?.text({ agent })).toContain('Follow "Off-peak work" in your instructions.')
  })

  it('registers the record tools in the preset\'s scope, never as global tools', () => {
    const { tools } = mount('assistant')
    expect([...tools.globals]).not.toContain('add_schedule')
    expect(tools.scoped.map(tool => tool.name)).toContain('add_schedule')
  })

  it('adds the balance reminder only when due, and only for a reply to the user', () => {
    const service = fakeService({ balanceThreshold: 10, balanceReminder: '余额 {balance}' })
    expect(balanceText(service)).toBe('')
    service.setBalance({ status: 'known', yuan: 3, checkedAt: 0 })
    expect(balanceText(service)).toContain('余额 3.00')
    expect(balanceText(service)).toContain('next reply to a message from the user')
  })

  it('describes only the messages claimed for the open turn before context assembly', () => {
    const { ctx, service } = mount('assistant')
    const agent = fakeAgent(fakeSession('r1'))
    const channel = () => channelText(service, 'r1')
    const claim = (source: unknown) => ctx.emit('agent/inbox/claimed', { agent, message: { source } })
    expect(channel()).toBe('')
    service.chatConnected = () => true
    expect(channelText(service, 'other')).toBe('')
    service.replies.follow('r1', { type: 'turn/start' })
    claim({ kind: 'user', rpcId: 'im-robot:mom:1', clientTimeZone: 'Asia/Shanghai' })
    expect(channel()).toContain('goes back there by itself')
    expect(channel()).toContain('100 characters')
    expect(channel()).toContain('<keep> and </keep>')
    expect(service.turnFromUser('r1')).toBe(false)
    service.replies.follow('r1', { type: 'turn/end' })
    service.replies.follow('r1', { type: 'turn/start' })
    expect(channel()).toContain('No WeChat message')
    claim({ kind: 'subagent-settled', senderSessionId: 'w' })
    expect(channel()).toContain('worker report')
    expect(channel()).not.toContain('goes back there by itself')
    claim({ kind: 'user' })
    expect(channel()).toContain('without WeChat markers')
  })

  it('surfaces WeChat outbox and recent delivery receipts in channelText', () => {
    const { service } = mount('assistant')
    service.chatConnected = () => true
    expect(deliveryContext(undefined, 'Asia/Shanghai')).toBe('')
    expect(deliveryContext({ queued: [], recent: [], awaitingMessage: false }, 'Asia/Shanghai')).toBe('')

    const sentAt = Date.parse('2027-01-02T11:42:00+08:00')
    const heldUntil = Date.parse('2027-01-03T08:00:00+08:00')
    service.chatDelivery = () => ({
      queued: [
        { kind: 'file', label: '日程-2027-01-02.png', file: '/w/week.png', createdAt: sentAt, notBefore: heldUntil, failures: 0 },
      ],
      recent: [
        { kind: 'file', label: '日程-2027-01-02.png', file: '/w/week.png', at: sentAt, status: 'sent' },
        { kind: 'text', label: '这是这周的日程表。', at: sentAt, status: 'sent' },
        { kind: 'file', label: 'old.pdf', file: '/w/old.pdf', at: sentAt - 60_000, status: 'failed', error: 'file is gone' },
      ],
      awaitingMessage: false,
    })
    const text = channelText(service, 'r1', 'Asia/Shanghai')
    expect(text).toContain('WeChat outbox: 1 queued (file 日程-2027-01-02.png (held until 01/03 08:00)).')
    expect(text).toContain('do not resend them')
    expect(text).toContain('Recent WeChat deliveries: 01/02 11:42 sent file 日程-2027-01-02.png; 01/02 11:42 sent text "这是这周的日程表。"; 01/02 11:41 FAILED (file is gone) file old.pdf.')

    const waiting = deliveryContext({
      queued: [{ kind: 'file', label: '日程-2027-01-02.png', createdAt: sentAt, failures: 0 }],
      recent: [],
      awaitingMessage: true,
    }, 'Asia/Shanghai')
    expect(waiting).toContain('waiting for user reply')
    expect(waiting).toContain('reopen the reply window; do not resend')
  })

  it('falls back to the proposed step inputs before the host refreshes the runtime context', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsa-claim-'))
    const { ctx, service } = mount('assistant', { cwd })
    const agent = fakeAgent(fakeSession('r1', { cwd }))
    service.chatConnected = () => true
    service.replies.follow('r1', { type: 'turn/start' })
    const message = { source: { kind: 'user', rpcId: 'im-robot:mom:2' } }
    ctx.emit('agent/inbox/inserted', { agent, message })
    expect(channelText(service, 'r1')).toContain('No WeChat message')
    await Promise.all(ctx.emit('agent/pre-step', { agent, messages: [message] }, async () => ({ kind: 'enter', messages: [message] })))
    expect(channelText(service, 'r1')).toContain('goes back there by itself')
    expect(service.turnFromUser('r1')).toBe(false)
  })

  it('shows the heartbeat, the quiet hours, and the wake-ups as they stand', () => {
    const service = fakeService()
    const person = { id: 'mom', name: '阿福', settings: { heartbeatMinutes: 30, quietStart: '23:00', quietEnd: '07:00', tempQuietUntil: Date.now() + 3_600_000 } }
    service.wakes = () => [{ id: 'w', at: Date.parse('2026-11-05T06:40:00Z'), reason: '叫他起床', throughQuiet: false }]
    const text = heartbeatContext(service, person, 'Asia/Shanghai')
    expect(text).toContain('every 30 minutes')
    expect(text).toContain('Daily quiet hours: 23:00–07:00.')
    expect(text).toContain('Temporary quiet hours: until')
    expect(text).toContain('11/05 周四 14:40: 叫他起床')
    expect(heartbeatContext(fakeService(), { id: 'a', name: 'a', settings: { heartbeatMinutes: 0, quietStart: '' } }, 'UTC')).toContain('Daily quiet hours: none.')
  })

  it('tells the time in the user\'s zone every ten minutes, whatever other hooks decide', async () => {
    const { ctx, agents, service } = mount('assistant')
    const agent = fakeAgent(fakeSession('r1'))
    agents.set('r1', agent)
    const [hook] = ctx.listeners.get('agent/pre-step') as unknown as ((input: unknown, next: () => Promise<{ kind: string; messages?: unknown[] }>) => Promise<{ kind: string; messages?: { source: { kind: string; form: string }; content: { text: string }[] }[] }>)[]
    const pass = async () => ({ kind: 'continue', messages: [] })
    const first = await hook!({ agent }, pass)
    expect(first.messages?.[0]?.source).toMatchObject({ kind: 'dsh-assisstant-clock', form: 'snapshot' })
    expect(first.messages?.[0]?.content[0]?.text).toContain('(America/New_York,')
    expect((await hook!({ agent }, pass)).messages).toEqual([])
    expect(await hook!({ agent }, async () => ({ kind: 'reject' }))).toEqual({ kind: 'reject' })
    // A newly recorded zone shows at once.
    service.zoneFor = () => 'Asia/Tokyo'
    expect((await hook!({ agent }, pass)).messages?.[0]?.content[0]?.text).toContain('(Asia/Tokyo,')
  })

  it('keeps only its own prompt sections: its persona and its prompt', () => {
    expect(settleSections({ sections: [{ name: 'persona' }, { name: PERSONA_SECTION }, { name: SECTION.assistant }] }, 'assistant').sections).toEqual([{ name: PERSONA_SECTION }, { name: SECTION.assistant }])
    expect(settleSections({ sections: [{ name: PERSONA_SECTION }, { name: SECTION.worker }] }, 'worker').sections).toEqual([{ name: SECTION.worker }])
  })

  it('talks in the persona its settings picked, ahead of its prompt, and in the default one for any other id', () => {
    const people: Person[] = [
      { id: 'mom', name: '阿福', cwd: '/w1', sessionId: 'r1', settings: { persona: 'assistant' } },
      { id: 'dad', name: '小新', cwd: '/w2', sessionId: 'r2', settings: { persona: 'gone' as never } },
    ]
    const { sections } = mount('assistant', { people })
    const persona = sections.find(section => section.name === PERSONA_SECTION)
    expect(persona?.order).toBeLessThan(sections.find(section => section.name === SECTION.assistant)?.order as number)
    const text = (sessionId: string | undefined) => (persona?.text as (assembly: unknown) => string)(sessionId === undefined ? undefined : { agent: fakeAgent(fakeSession(sessionId)) })
    for (const id of ['r1', 'r2', undefined]) {
      expect(text(id)).toContain('# Persona: assistant (助理)')
      expect(text(id)).toContain('warm, patient, and brief')
    }
    expect(PERSONAS.map(entry => entry.id)).toContain(DEFAULT_PERSONA)
    for (const entry of PERSONAS) expect(readFileSync(new URL(`../src/host/personas/${entry.id}.md`, import.meta.url), 'utf8')).toMatch(/^# Persona: /u)
    expect(personaOf('gone').id).toBe(DEFAULT_PERSONA)
  })

  it('gives a worker no persona', () => {
    const { sections } = mount('worker')
    expect(sections.map(section => section.name)).toEqual([SECTION.worker])
  })
})

describe('the worker policy', () => {
  it('leaves a worker on the model delegate chose, and its permissions alone', async () => {
    const { ctx, agents } = mount('worker')
    const worker = fakeAgent(fakeSession('w1', { parentSession: 'r1' }))
    agents.set('w1', worker)
    ctx.emit('agent/created', { agent: worker })
    ctx.emit('session/event', worker.session, { type: 'model/selection', data: { provider: 'x', model: 'y', reasoningEffort: 'max' } })
    await Promise.resolve()
    expect(worker.selections).toEqual([])
    expect(worker.session.appended).toEqual([])
  })

  it('installs its prompt and its contexts, and gets every global tool', () => {
    const { sections, contexts, tools, commands } = mount('worker')
    expect(sections.map(section => section.name)).toEqual([SECTION.worker])
    expect(sections[0]?.text).toContain('background worker')
    expect(contexts.map(context => context.name)).toEqual(['dsh-assisstant:calendar', 'dsh-assisstant:workspace'])
    // Nothing is fenced off for a worker, and nothing filters its tools.
    expect(DENIED_TOOLS.worker).toEqual([])
    expect(tools.visibleGlobals()).toEqual([...GLOBALS].sort())
    expect(tools.scoped.map(tool => tool.name).sort()).toEqual(['add_schedule', 'add_schedule_reminder', 'delete_schedule', 'delete_schedule_reminder', 'list_update', 'log_add', 'memo_set', 'project_update', 'recall', 'update_schedule_reminder'])
    expect(commands).toEqual([])
  })
})

describe('a turn holding the user\'s message', () => {
  /** The assistant conversation r1, live, whose steering the spec can read. */
  function conversation(fromUser: boolean) {
    const mounted = mount('assistant')
    Object.assign(mounted.service, { turnFromUser: () => fromUser })
    const steers: { source: { kind: string }; content: { text: string }[] }[] = []
    const agent = { ...fakeAgent(fakeSession('r1')), steer: (message: (typeof steers)[number]) => { steers.push(message) } }
    const event = (type: string, text?: string) => mounted.service.replies.follow('r1', { type, data: text === undefined ? {} : { message: { content: [{ type: 'text', text }] } } })
    const stopping = () => mounted.ctx.emit('agent/turn-stopping', { agent, turn: 1 })
    return { steers, event, stopping }
  }

  it('is sent back once to answer when it would end on the silent reply', () => {
    const { steers, event, stopping } = conversation(true)
    event('turn/start')
    event('assistant/message', '[silent]')
    stopping()
    stopping()
    expect(steers).toHaveLength(1)
    expect(steers[0]?.source.kind).toBe('host-note')
    expect(steers[0]?.content[0]?.text).toContain('This turn holds a message from the user, and you have not answered it')
  })

  it('is let be once it answered, and so is a turn without the user\'s message', () => {
    const answered = conversation(true)
    answered.event('turn/start')
    answered.event('assistant/message', '好的，记下了。')
    answered.stopping()
    expect(answered.steers).toEqual([])
    const heartbeat = conversation(false)
    heartbeat.event('turn/start')
    heartbeat.event('assistant/message', '[silent]')
    heartbeat.stopping()
    expect(heartbeat.steers).toEqual([])
  })
})

describe('a worker with workers of its own', () => {
  /** A live worker of the conversation r1, or a nested worker of a worker, whose steering the spec can read. */
  function worker(mounted: ReturnType<typeof mount>, id: string, parent: string) {
    const steers: { content: { text: string }[] }[] = []
    const restricted: unknown[] = []
    const agent = {
      ...fakeAgent(fakeSession(id, { parentSession: parent })),
      status: 'idle',
      steers,
      restricted,
      steer: (message: (typeof steers)[number]) => { steers.push(message) },
      ctx: { tools: { restrict: (filter: unknown) => { restricted.push(filter); return () => undefined } } },
    }
    mounted.agents.set(id, agent as never)
    mounted.ctx.emit('agent/created', { agent })
    return agent
  }

  it('is never filtered, and neither are its nested workers', () => {
    const mounted = mount('worker')
    const w = worker(mounted, 'w1', 'r1')
    const h = worker(mounted, 'h1', 'w1')
    expect(w.restricted).toEqual([])
    expect(h.restricted).toEqual([])
  })

  it('is kept in a turn that would close while the workers it started work, to wait, where the host has wait_agent, a few times at most', () => {
    const mounted = mount('worker')
    const w = worker(mounted, 'w1', 'r1')
    const stopping = () => mounted.ctx.emit('agent/turn-stopping', { agent: w, turn: 1 })
    stopping()
    expect(w.steers).toEqual([])
    const nested = worker(mounted, 'h1', 'w1')
    stopping()
    expect(w.steers).toHaveLength(1)
    expect(w.steers[0]?.content[0]?.text).toContain('The workers you started, h1, are still working')
    expect(w.steers[0]?.content[0]?.text).toContain(WAIT_TOOL)
    for (let step = 0; step < 5; step++) stopping()
    expect(w.steers).toHaveLength(3)
    // A nested worker that finishes gives the worker fresh nudges; with none left working, its turn closes.
    const other = worker(mounted, 'h2', 'w1')
    mounted.ctx.emit('session/event', nested.session, { type: 'turn/end' })
    stopping()
    expect(w.steers).toHaveLength(4)
    expect(w.steers[3]?.content[0]?.text).toContain('The workers you started, h2, are still working')
    mounted.ctx.emit('session/event', other.session, { type: 'turn/end' })
    stopping()
    expect(w.steers).toHaveLength(4)
  })

  it('ends its turn on a host without wait_agent, where the reports of the workers it started start new turns', () => {
    const mounted = mount('worker')
    mounted.tools.presetRows.delete(WAIT_TOOL)
    const w = worker(mounted, 'w1', 'r1')
    worker(mounted, 'h1', 'w1')
    mounted.ctx.emit('agent/turn-stopping', { agent: w, turn: 1 })
    expect(w.steers).toEqual([])
  })

  it('is not kept from the session\'s turn/end notice, which reaches it only after the host has settled the worker', () => {
    const mounted = mount('worker')
    const w = worker(mounted, 'w1', 'r1')
    worker(mounted, 'h1', 'w1')
    mounted.ctx.emit('session/event', w.session, { type: 'turn/end' })
    expect(w.steers).toEqual([])
  })
})

describe('the compactor', () => {
  it('compacts an assistant conversation after a turn that reached the ratio', async () => {
    expect(due({ pressureTokens: 75, contextWindow: 100 }, 0.75)).toBe(true)
    expect(due({ pressureTokens: 74, contextWindow: 100 }, 0.75)).toBe(false)
    expect(due({ pressureTokens: 1, contextWindow: 0 }, 0.75)).toBe(false)

    const compacted: string[] = []
    let pressure = 80
    const root = fakeAgent(fakeSession('r1'))
    const ctx = new FakeContext({
      compaction: { compactNow: async (agent: { id: string }) => { compacted.push(agent.id) } },
      tokenMeter: { contextPressure: () => ({ pressureTokens: pressure, contextWindow: 100 }) },
      agents: { get: (id: string) => (id === 'r1' ? root : undefined), list: () => [root] },
      dshAssisstant: fakeService({ compactRatio: 0.75 }),
    })
    applyCompactor(ctx as never)
    ctx.emit('session/event', root.session, { type: 'turn/end' })
    ctx.emit('session/event', fakeSession('w1', { parentSession: 'r1' }), { type: 'turn/end' })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(compacted).toEqual(['r1'])
    pressure = 10
    ctx.emit('session/event', root.session, { type: 'turn/end' })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(compacted).toEqual(['r1'])
  })

  it('waits for no compaction service, and does nothing while the group has none (billion-context switches it off)', async () => {
    const { inject } = await import('../src/compactor.ts')
    expect(inject).not.toContain('compaction')
    const root = fakeAgent(fakeSession('r1'))
    const ctx = new FakeContext({
      tokenMeter: { contextPressure: () => ({ pressureTokens: 99, contextWindow: 100 }) },
      agents: { get: (id: string) => (id === 'r1' ? root : undefined), list: () => [root] },
      dshAssisstant: fakeService({ compactRatio: 0.75 }),
    })
    applyCompactor(ctx as never)
    ctx.emit('session/event', root.session, { type: 'turn/end' })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(ctx.warnings).toEqual([])
  })

  it('does not compact before the host has recorded the pressure', () => {
    expect(due({}, 0.75)).toBe(false)
    expect(due({ pressureTokens: 80 }, 0.75)).toBe(false)
    expect(due({ contextWindow: 100 }, 0.75)).toBe(false)
  })
})
