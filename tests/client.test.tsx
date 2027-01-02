// @vitest-environment jsdom
/**
 * The browser half through its real registration path: the built bundle is
 * loaded as the page loads it, `apply(ctx)` runs as cordis runs it, and the
 * assistant page renders with real React over fake host services.
 */

import { writeTasks, parseTasks } from '../src/shared/tasks.ts'
import { writeSchedule } from '../src/shared/schedule-store.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as React from 'react'
import * as JsxRuntime from 'react/jsx-runtime'
import * as ReactDom from 'react-dom'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encode } from '../src/client/qr.tsx'
import { picturePath } from '../src/client/image-row.tsx'
import { workspacePath, type PanelActivityItem, type PathOp, type WorkspaceLocation } from '../src/client/host.ts'

type Component = (props: Record<string, unknown>) => React.ReactNode

/** A settings form whose snapshot changes on every mutation. */
function fakeForm(value: Record<string, unknown>) {
  let snapshot = { status: 'ready', value, writable: true, revision: 1 }
  const listeners = new Set<() => void>()
  const mutations: { ops: readonly PathOp[]; revision?: number }[] = []
  return {
    mutations,
    form: {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      mutate: async (ops: readonly PathOp[], revision?: number) => {
        mutations.push({ ops, ...(revision === undefined ? {} : { revision }) })
        const next = { ...snapshot.value }
        for (const op of ops) if (op.op === 'set') next[op.path[0] as string] = op.value
        snapshot = { ...snapshot, value: next, revision: snapshot.revision + 1 }
        for (const listener of listeners) listener()
        return true
      },
    },
  }
}

/** One observable value. */
function observable<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    set: (next: T) => { value = next; for (const listener of listeners) listener() },
  }
}

/** Fake `ctx.sessions`: which sessions the host's conversation view retains. */
function fakeSessions() {
  const mainView = observable<Record<string, Record<string, number>>>({})
  return {
    mainView,
    show: (sessionId: string | undefined) => { mainView.set(sessionId === undefined ? {} : { [sessionId]: { mainView: 1 } }) },
    sessions: {
      retainInfo: (id: string) => ({ getSnapshot: () => ({ retainedBy: mainView.getSnapshot()[id] ?? {} }), subscribe: mainView.subscribe }),
    },
  }
}

/** Fake `ctx.uiWorkspace`. */
function fakeWorkspace(...folders: string[]) {
  const opened: string[] = []
  const archived: { id: string; stopActivity?: boolean }[] = []
  const deleted: string[] = []
  const picked: string[] = [...folders]
  return {
    opened,
    archived,
    deleted,
    uiWorkspace: {
      pickDirectory: async (): Promise<string | null> => picked.shift() ?? null,
      archiveSession: async (id: string, options?: { readonly stopActivity?: boolean }) => { archived.push({ id, ...options }) },
      deleteSession: async (id: string): Promise<readonly string[]> => { deleted.push(id); return [id] },
      openSession: (id: string) => { opened.push(id) },
    },
  }
}

const mom = { id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }
function chooseTab(name: string): void {
  fireEvent.click(screen.getByRole('tab', { name }))
}

function loadMom(form: ReturnType<typeof fakeForm>['form'], extra: Record<string, unknown> = {}) {
  const fake = fakeSessions()
  const client = loadClient(form, { ...extra, sessions: fake.sessions })
  fake.show('s-mom')
  return client
}

function loadClient(form: ReturnType<typeof fakeForm>['form'], extra: Record<string, unknown> = {}) {
  const source = readFileSync(join(import.meta.dirname, '..', 'lib', 'client.js'), 'utf8')
  let registration: { id: string; factory: (require: (request: string) => unknown) => Record<string, unknown> } | undefined
  new Function('window', source)({ __ModuleLoader__: { load: (value: never) => { registration = value } } })
  if (registration === undefined) throw new Error('the bundle did not register itself')
  const exports = registration.factory((request) => {
    if (request === 'react') return React
    if (request === 'react/jsx-runtime') return JsxRuntime
    if (request === 'react-dom') return ReactDom
    throw new Error(`no module ${request}`)
  })
  const registrations: Record<string, unknown>[] = []
  const services: Record<string, unknown> = {
    slots: {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (options: Record<string, unknown>, component: unknown) => {
        const entry = { ...options, component }
        registrations.push(entry)
        return () => { registrations.splice(registrations.indexOf(entry), 1) }
      },
    },
    locale: { register: () => () => undefined },
    configForms: { get: () => form },
    ...extra,
  }
  const ctx = {
    get: (name: string) => services[name],
    effect: (execute: () => unknown) => { execute() },
    inject: (deps: string[], callback: (scope: unknown) => void) => { if (deps.every(dep => services[dep] !== undefined)) callback(ctx) },
  }
  ;(exports.apply as (ctx: unknown) => void)(ctx)
  const find = (name: string, key: string) => registrations.find(entry => entry.name === name && (entry.key ?? entry.id) === key)?.component as Component
  return { registrations, find }
}

afterEach(() => { cleanup() })

/** Let a settings page's waiting save run: it starts 600 ms after the last change. */
async function autosave(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
}

/** @returns the assistant list as stored now. */
function peopleOf(form: { getSnapshot(): { value?: Record<string, unknown> } }): unknown[] {
  return form.getSnapshot().value?.people as unknown[]
}

describe('the browser half', () => {
  it('registers the assistant page, its sidebar row, and the settings page', () => {
    const { registrations } = loadClient(fakeForm({}).form)
    expect(registrations.filter(entry => entry.name !== 'tool.call.toolview').map(entry => `${String(entry.name)}:${String(entry.key ?? entry.id)}`).sort()).toEqual([
      'main:dsh-assisstant', 'plugins.bundle.config:@starsharryzhu/dsh-assistant', 'sidebar.panellist:dsh-assisstant',
    ])
  })

  it('uses the packaged plugin icon in the sidebar without resizing the row', () => {
    const { find } = loadClient(fakeForm({}).form)
    const Icon = find('sidebar.panellist', 'dsh-assisstant')
    const { container } = render(<Icon size={20} />)
    const icon = container.querySelector('img')!
    expect([icon.width, icon.height]).toEqual([20, 20])
    expect(icon.src).toBe('data:image/png;base64,' + readFileSync(join(import.meta.dirname, '..', 'icon.png'), 'base64'))
  })

  it('asks to create an assistant while none exists, and cannot create one without a workspace folder', async () => {
    const { form, mutations } = fakeForm({ people: [] })
    const workspace = fakeWorkspace('/Users/x/记事')
    const { find } = loadClient(form, { uiWorkspace: workspace.uiWorkspace })
    const Page = find('main', 'dsh-assisstant')
    render(<Page />)
    expect(screen.getByText('创建一个助理')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('助理的名字'), { target: { value: ' 阿福 ' } })
    fireEvent.change(screen.getByLabelText('希望它怎么称呼你'), { target: { value: '妈妈' } })
    const create = screen.getByText('创建') as HTMLButtonElement
    expect(create.disabled).toBe(true)
    await act(async () => { fireEvent.submit(create.closest('form') as HTMLFormElement) })
    expect(mutations).toEqual([])
    expect(screen.getByText('还没有选。要先选一个文件夹才能创建。')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByText('选择文件夹…')) })
    expect(screen.getByText('/Users/x/记事')).toBeTruthy()
    expect(create.disabled).toBe(false)
    await act(async () => { fireEvent.click(create) })
    const people = (mutations[0]?.ops[0] as { op: string; value: { name: string; address?: string; cwd?: string }[] })
    expect(people.op).toBe('set')
    expect(people.value.map(({ name, address, cwd }) => ({ name, address, cwd }))).toEqual([{ name: '阿福', address: '妈妈', cwd: '/Users/x/记事' }])
  })

  it('imports from the empty assistant page and opens the fresh conversation after the host finishes', async () => {
    const { form, mutations } = fakeForm({ people: [] })
    const workspace = fakeWorkspace('/restored')
    const { find } = loadClient(form, { uiWorkspace: workspace.uiWorkspace })
    const Page = find('main', 'dsh-assisstant')
    vi.stubGlobal('__DSH_HOST_PATHS__', { pathFor: () => '/downloads/assistant.zip' })
    try {
      render(<Page />)
      fireEvent.click(screen.getByRole('button', { name: '导入助理' }))
      expect(screen.queryByLabelText('助理的名字')).toBeNull()
      const submit = screen.getByRole('button', { name: '导入助理' }) as HTMLButtonElement
      expect(submit.disabled).toBe(true)
      fireEvent.change(screen.getByLabelText('ZIP 文件'), { target: { files: [new File([], 'assistant.zip')] } })
      await act(async () => { fireEvent.click(screen.getByText('选择文件夹…')) })
      expect(submit.disabled).toBe(false)
      await act(async () => { fireEvent.click(submit) })
      const request = mutations[0]?.ops[0] as { path: string[]; value: { nonce: string } }
      expect(request.path).toEqual(['archiveRequest'])
      expect(request.value).toEqual({ action: 'import', nonce: expect.any(String), folder: '/restored', file: '/downloads/assistant.zip' })
      expect(submit.disabled).toBe(true)
      await act(async () => {
        await form.mutate([
          { op: 'set', path: ['archiveResult'], value: { nonce: request.value.nonce, personId: 'imported' } },
          { op: 'set', path: ['people'], value: [{ id: 'imported', name: '小管家', cwd: '/restored', sessionId: 's-imported' }] },
        ])
      })
      expect(workspace.opened).toContain('s-imported')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('opens the ZIP import form directly from an existing assistant menu', () => {
    const { form } = fakeForm({ people: [mom] })
    const selectPanel = vi.fn()
    const { find } = loadMom(form, { layout: { selectPanel } })
    const Switcher = find('conversation.session.header.actions', 'dsh-assisstant-switcher')
    const Page = find('main', 'dsh-assisstant')
    const { unmount } = render(<Switcher sessionId={mom.sessionId} />)
    fireEvent.click(screen.getByRole('button', { name: '切换助理' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '导入助理' }))
    expect(selectPanel).toHaveBeenCalledWith('dsh-assisstant')
    unmount()
    render(<Page />)
    expect(screen.getByLabelText('ZIP 文件')).toBeTruthy()
    expect(screen.queryByLabelText('助理的名字')).toBeNull()
  })

  it('exports the current assistant from settings, just left of delete, never from the title menu', async () => {
    const { form, mutations } = fakeForm({ people: [{ id: 'other', name: '小星', cwd: '/other', sessionId: 's-other' }, mom] })
    const workspace = fakeWorkspace('/downloads')
    const selectPanel = vi.fn()
    const { find } = loadMom(form, { uiWorkspace: workspace.uiWorkspace, layout: { selectPanel } })
    const Switcher = find('conversation.session.header.actions', 'dsh-assisstant-switcher')
    const Page = find('main', 'dsh-assisstant')
    const { unmount } = render(<Switcher sessionId={mom.sessionId} />)
    fireEvent.click(screen.getByRole('button', { name: '切换助理' }))
    const actions = screen.getAllByRole('menuitem').map(item => item.textContent?.trim())
    expect(actions).toEqual(['＋ 新建助理', '导入助理'])
    unmount()
    const Settings = find('conversation.view', 'dsh-assisstant-settings')
    const settings = render(<Settings sessionId={mom.sessionId} />)
    const button = screen.getByRole('button', { name: '导出助理' })
    expect(button.nextElementSibling).toBe(screen.getByRole('button', { name: '删除这个助理' }))
    fireEvent.click(button)
    expect(selectPanel).toHaveBeenCalledWith('dsh-assisstant')
    settings.unmount()
    render(<Page />)
    await act(async () => { fireEvent.click(screen.getByText('选择文件夹…')) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '导出助理' })) })
    expect(mutations[0]?.ops[0]).toEqual({
      op: 'set', path: ['archiveRequest'],
      value: { action: 'export', nonce: expect.any(String), folder: '/downloads', personId: mom.id },
    })
  })

  it('keeps the folder required when the chooser is cancelled or fails, and refuses another assistant\'s folder', async () => {
    const { form } = fakeForm({ people: [{ id: 'a1', name: '阿福', cwd: '/w', sessionId: 's-a1' }] })
    const workspace = fakeWorkspace('/w')
    const pick = workspace.uiWorkspace.pickDirectory
    const fake = fakeSessions()
    const layout = { panelInfo: observable({ activePanelId: null }), selectPanel: () => undefined }
    const { find } = loadClient(form, { uiWorkspace: workspace.uiWorkspace, sessions: fake.sessions, layout })
    fake.show('s-a1')
    const Switcher = find('conversation.session.header.actions', 'dsh-assisstant-switcher')
    const switcher = render(<Switcher sessionId="s-a1" />)
    fireEvent.click(screen.getByLabelText('切换助理'))
    fireEvent.click(screen.getByText(/新建助理/u))
    switcher.unmount()
    const Page = find('main', 'dsh-assisstant')
    render(<Page />)
    fireEvent.change(screen.getByLabelText('助理的名字'), { target: { value: '小管家' } })
    const create = screen.getByText('创建') as HTMLButtonElement
    workspace.uiWorkspace.pickDirectory = async () => { throw new Error('denied') }
    await act(async () => { fireEvent.click(screen.getByText('选择文件夹…')) })
    expect(screen.getByText('没能打开文件夹选择框，请再试一次。')).toBeTruthy()
    expect(create.disabled).toBe(true)
    workspace.uiWorkspace.pickDirectory = pick
    await act(async () => { fireEvent.click(screen.getByText('选择文件夹…')) })
    expect(screen.getByText('这个文件夹已经是「阿福」的工作区了，请换一个。')).toBeTruthy()
    expect(create.disabled).toBe(true)
    workspace.uiWorkspace.pickDirectory = async () => '/w/subfolder'
    await act(async () => { fireEvent.click(screen.getByText('选择文件夹…')) })
    expect(screen.getByText(/工作区重叠/u)).toBeTruthy()
    expect(create.disabled).toBe(true)
    workspace.uiWorkspace.pickDirectory = async () => '/w'
    await act(async () => { fireEvent.click(screen.getByText('选择文件夹…')) })
    expect(screen.getByText('/w')).toBeTruthy()
  })

  it('leaves the form of address out when it is empty', async () => {
    const { form, mutations } = fakeForm({ people: [] })
    const workspace = fakeWorkspace('/n')
    const { find } = loadClient(form, { uiWorkspace: workspace.uiWorkspace })
    const Page = find('main', 'dsh-assisstant')
    render(<Page />)
    fireEvent.change(screen.getByLabelText('助理的名字'), { target: { value: '阿福' } })
    await act(async () => { fireEvent.click(screen.getByText('选择文件夹…')) })
    await act(async () => { fireEvent.click(screen.getByText('创建')) })
    expect((mutations[0]?.ops[0] as { value: Record<string, unknown>[] }).value[0]).not.toHaveProperty('address')
  })

  it('opens the assistant last shown here when the sidebar row is clicked, else the first', async () => {
    localStorage.clear()
    const people = [{ id: 'a1', name: '阿福', cwd: '/w', sessionId: 's-a1' }, { id: 'a2', name: '小管家', cwd: '/n', sessionId: 's-a2' }]
    const { form } = fakeForm({ people })
    const workspace = fakeWorkspace()
    const fake = fakeSessions()
    const { find } = loadClient(form, { uiWorkspace: workspace.uiWorkspace, sessions: fake.sessions })
    const Page = find('main', 'dsh-assisstant')
    vi.useFakeTimers()
    try {
      const first = render(<Page />)
      act(() => { vi.advanceTimersByTime(0) })
      expect(workspace.opened).toEqual(['s-a1'])
      // While the page stays up, the host may have drawn it over the conversation: it asks again, a few times.
      act(() => { vi.advanceTimersByTime(10_000) })
      expect(workspace.opened.length).toBeGreaterThan(2)
      expect(new Set(workspace.opened)).toEqual(new Set(['s-a1']))
      first.unmount()
      const asked = workspace.opened.length
      act(() => { vi.advanceTimersByTime(10_000) })
      expect(workspace.opened).toHaveLength(asked)
      fake.show('s-a2')
      fake.show(undefined)
      render(<Page />)
      act(() => { vi.advanceTimersByTime(0) })
      expect(workspace.opened.at(-1)).toBe('s-a2')
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens a new assistant once its conversation exists, and offers to remove one that never gets one', async () => {
    const { form, mutations } = fakeForm({ people: [{ id: 'a1', name: '阿福', cwd: '/w' }] })
    const workspace = fakeWorkspace()
    const { find } = loadClient(form, { uiWorkspace: workspace.uiWorkspace })
    const Page = find('main', 'dsh-assisstant')
    render(<Page />)
    expect(workspace.opened).toEqual([])
    expect(screen.getByText('正在准备对话…')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByText('删除')) })
    expect((mutations.at(-1)?.ops[0] as { value: unknown[] }).value).toEqual([])
  })

  it('switches assistants and asks for a new one from the menu on the conversation\'s title', async () => {
    const { form } = fakeForm({ people: [{ id: 'a1', name: '阿福', cwd: '/w', sessionId: 's-a1' }, { id: 'a2', name: '小管家', cwd: '/n', sessionId: 's-a2' }, { id: 'a3', name: '新来的', cwd: '/m' }] })
    const workspace = fakeWorkspace()
    const fake = fakeSessions()
    const selected: (string | null)[] = []
    const layout = { panelInfo: observable({ activePanelId: null }), selectPanel: (id: string | null) => { selected.push(id) } }
    const { find, registrations } = loadClient(form, { uiWorkspace: workspace.uiWorkspace, sessions: fake.sessions, layout })
    const header = () => registrations.filter(entry => entry.name === 'conversation.session.header.actions')
    expect(header()).toEqual([])
    fake.show('s-a1')
    expect(header().map(entry => entry.order)).toEqual([-20])
    const Switcher = find('conversation.session.header.actions', 'dsh-assisstant-switcher')

    const other = render(<Switcher sessionId="s-other" />)
    expect(other.container.textContent).toBe('')
    other.unmount()

    render(<Switcher sessionId="s-a1" />)
    fireEvent.click(screen.getByLabelText('切换助理'))
    expect(screen.getByRole('menuitemradio', { name: /阿福/u }).getAttribute('aria-checked')).toBe('true')
    expect((screen.getByRole('menuitemradio', { name: /新来的/u }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('menuitemradio', { name: /小管家/u }))
    expect(workspace.opened).toEqual(['s-a2'])
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(screen.getByLabelText('切换助理'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(screen.getByLabelText('切换助理'))
    fireEvent.click(screen.getByText(/新建助理/u))
    expect(selected).toEqual(['dsh-assisstant'])
    const Page = find('main', 'dsh-assisstant')
    render(<Page />)
    expect(screen.getByText('创建一个助理')).toBeTruthy()
  })

  it('saves an assistant\'s own settings on its entry by themselves, leaving out what stays at the default', async () => {
    const { form, mutations } = fakeForm({ people: [{ id: 'a1', name: '阿福', address: '妈妈', cwd: '/w', sessionId: 's-a1' }, { id: 'a2', name: '小管家', cwd: '/n', sessionId: 's-a2', settings: { watchdogStallMinutes: 5 } }] })
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions })
    fake.show('s-a1')
    const Tab = find('conversation.view', 'dsh-assisstant-settings')
    render(<Tab sessionId="s-a1" />)
    expect(screen.queryByText('模型')).toBeNull()
    expect(screen.queryByText('余额提醒')).toBeNull()
    expect(screen.queryByText('保存')).toBeNull()
    expect(screen.getByText('改动会自动保存，立即生效。')).toBeTruthy()
    chooseTab('日程与任务')
    const watchdog = screen.getByLabelText('多少分钟没有进展就自动停下') as HTMLInputElement
    expect(watchdog.value).toBe('10')
    // A number waits until the field is left.
    fireEvent.focus(watchdog)
    fireEvent.change(watchdog, { target: { value: '120' } })
    await autosave()
    expect(mutations).toHaveLength(0)
    fireEvent.blur(watchdog)
    chooseTab('基本与工作区')
    // An emptied name is never saved, and leaving the field brings the stored one back.
    const name = screen.getByLabelText('助理的名字') as HTMLInputElement
    fireEvent.change(name, { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('希望它怎么称呼你'), { target: { value: '' } })
    await autosave()
    expect(mutations).toHaveLength(1)
    expect(peopleOf(form)).toEqual([
      { id: 'a1', name: '阿福', cwd: '/w', sessionId: 's-a1', settings: { watchdogStallMinutes: 120 } },
      { id: 'a2', name: '小管家', cwd: '/n', sessionId: 's-a2', settings: { watchdogStallMinutes: 5 } },
    ])
    expect(screen.getByText('已自动保存，立即生效。')).toBeTruthy()
    fireEvent.blur(name)
    expect(name.value).toBe('阿福')
    fireEvent.change(name, { target: { value: '大' } })
    fireEvent.change(name, { target: { value: '大福' } })
    await autosave()
    expect(mutations).toHaveLength(2)
    expect((peopleOf(form)[0] as { name: string }).name).toBe('大福')
  })

  it('picks the persona, the default never stored, and offers no birthday greeting', async () => {
    const { form, mutations } = fakeForm({ people: [{ id: 'a1', name: '阿福', cwd: '/w', sessionId: 's-a1' }] })
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions })
    fake.show('s-a1')
    const Tab = find('conversation.view', 'dsh-assisstant-settings')
    render(<Tab sessionId="s-a1" />)
    chooseTab('人设与画像')
    const persona = screen.getByLabelText('对话语气（persona）') as HTMLSelectElement
    expect(persona.value).toBe('assistant')
    expect([...persona.options].map(option => option.textContent)).toEqual(['助理'])
    expect(screen.getByText('温和、耐心、简短，用大白话')).toBeTruthy()
    expect(screen.queryByText(/生日/u)).toBeNull()
    fireEvent.change(persona, { target: { value: 'assistant' } })
    await autosave()
    expect(mutations).toHaveLength(0)
    expect(peopleOf(form)).toEqual([{ id: 'a1', name: '阿福', cwd: '/w', sessionId: 's-a1' }])
  })

  it('keeps what the host stores meanwhile, and saves what waits when the tab closes', async () => {
    const person = { id: 'a1', name: '阿福', cwd: '/w', sessionId: 's-a1' }
    const { form } = fakeForm({ people: [person] })
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions })
    fake.show('s-a1')
    const Tab = find('conversation.view', 'dsh-assisstant-settings')
    const { unmount } = render(<Tab sessionId="s-a1" />)
    fireEvent.change(screen.getByLabelText('希望它怎么称呼你'), { target: { value: '妈' } })
    // The assistant moves the daily brief from the chat while the edit waits.
    await act(async () => { await form.mutate([{ op: 'set', path: ['people'], value: [{ ...person, settings: { dailyBriefTime: '07:00' } }] }]) })
    chooseTab('日程与任务')
    expect((screen.getByLabelText('早上提示时间（如 08:00，留空关闭）') as HTMLInputElement).value).toBe('07:00')
    chooseTab('基本与工作区')
    expect((screen.getByLabelText('希望它怎么称呼你') as HTMLInputElement).value).toBe('妈')
    await autosave()
    expect(peopleOf(form)).toEqual([{ ...person, address: '妈', settings: { dailyBriefTime: '07:00' } }])
    fireEvent.change(screen.getByLabelText('希望它怎么称呼你'), { target: { value: '妈妈' } })
    unmount()
    await autosave()
    expect(peopleOf(form)).toEqual([{ ...person, address: '妈妈', settings: { dailyBriefTime: '07:00' } }])
  })

  it('puts an assistant\'s own settings back to the defaults after asking, keeping its name and temporary quiet hours', async () => {
    const until = Date.now() + 3_600_000
    const person = { id: 'a1', name: '阿福', address: '妈妈', cwd: '/w', sessionId: 's-a1' }
    const { form } = fakeForm({ people: [{ ...person, settings: { watchdogStallMinutes: 5, sandboxMode: 'read-only', takeover: 'some', takeoverPaths: ['/u/x'], tempQuietFrom: 1, tempQuietUntil: until } }] })
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions })
    fake.show('s-a1')
    const Tab = find('conversation.view', 'dsh-assisstant-settings')
    render(<Tab sessionId="s-a1" />)
    fireEvent.click(screen.getByText('恢复默认'))
    expect(screen.getByText('把「阿福」所有标签页的设置都恢复成默认值？员工模型和备选模型也会重置，名字、称呼、工作区和聊天权限不变。')).toBeTruthy()
    fireEvent.click(screen.getByText('取消'))
    expect(peopleOf(form)).toEqual([{ ...person, settings: { watchdogStallMinutes: 5, sandboxMode: 'read-only', takeover: 'some', takeoverPaths: ['/u/x'], tempQuietFrom: 1, tempQuietUntil: until } }])
    fireEvent.click(screen.getByText('恢复默认'))
    await act(async () => { fireEvent.click(screen.getAllByText('恢复默认').at(-1) as HTMLElement) })
    expect(peopleOf(form)).toEqual([{ ...person, settings: { tempQuietFrom: 1, tempQuietUntil: until } }])
    expect(screen.getByText('已恢复默认。')).toBeTruthy()
    chooseTab('日程与任务')
    expect((screen.getByLabelText('多少分钟没有进展就自动停下') as HTMLInputElement).value).toBe('10')
    expect((screen.getByText('恢复默认') as HTMLButtonElement).disabled).toBe(true)
  })

  it('leaves permission, effort and the primary model in the DSH composer', async () => {
    const { form, mutations } = fakeForm({ people: [{ ...mom, settings: { sandboxMode: 'read-only' } }] })
    const { find } = loadMom(form)
    const Settings = find('conversation.view', 'dsh-assisstant-settings')
    render(<Settings sessionId={mom.sessionId} />)
    expect(screen.queryByLabelText('权限')).toBeNull()
    expect(document.head.textContent).not.toContain('conversation.input.permission')
    fireEvent.change(screen.getByLabelText('希望它怎么称呼你'), { target: { value: '小草' } })
    await autosave()
    expect(JSON.stringify(mutations.at(-1))).not.toContain('sandboxMode')
  })

  it('takes over none, the ticked, or all standard workspaces from the settings tab, never one holding an assistant\'s folder, from a list that folds', async () => {
    const person = { id: 'a1', name: '阿福', cwd: '/u/Documents/assistant', sessionId: 's-a1' }
    const { form, mutations } = fakeForm({ people: [person] })
    const fake = fakeSessions()
    const list = observable({
      items: [
        { workspaceId: 'w1', path: '/u/SBU/CSE220', title: 'CSE220', sessionIds: [] },
        { workspaceId: 'w2', path: '/u/projects/site', title: 'site', sessionIds: [] },
        { workspaceId: 'w3', path: '/u/Documents', title: 'Documents', sessionIds: [] },
      ],
    })
    const { find } = loadClient(form, { sessions: fake.sessions, workspaces: { list } })
    fake.show('s-a1')
    const Tab = find('conversation.view', 'dsh-assisstant-settings')
    render(<Tab sessionId="s-a1" />)
    expect(screen.getByRole('heading', { name: '标准工作区' })).toBeTruthy()
    const box = (path: string) => screen.getByTitle(path).querySelector('input') as HTMLInputElement
    const states = () => ['/u/SBU/CSE220', '/u/projects/site', '/u/Documents'].map(path => [box(path).checked, box(path).disabled])
    const fold = () => screen.getByRole('button', { name: /^工作区列表/ })
    expect(screen.getByDisplayValue('不接管')).toBeTruthy()
    expect(screen.getByText('员工只在助理自己的工作区里干活。')).toBeTruthy()
    // Folded at first, with the count in its title.
    expect(fold().textContent).toBe('工作区列表（接管 0 个，共 3 个）')
    expect(fold().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTitle('/u/SBU/CSE220')).toBeNull()
    fireEvent.click(fold())
    expect(fold().getAttribute('aria-expanded')).toBe('true')
    expect(states()).toEqual([[false, true], [false, true], [false, true]])
    expect(screen.getByText('含有助理的文件夹，不能接管')).toBeTruthy()
    fireEvent.click(fold())
    expect(screen.queryByTitle('/u/SBU/CSE220')).toBeNull()
    // Picking the mode that needs ticking opens it.
    fireEvent.change(screen.getByDisplayValue('不接管'), { target: { value: 'some' } })
    expect(fold().getAttribute('aria-expanded')).toBe('true')
    expect(states()).toEqual([[false, false], [false, false], [false, true]])
    await act(async () => { fireEvent.click(box('/u/SBU/CSE220')) })
    expect((mutations.at(-1)?.ops[0] as { value: unknown[] }).value).toEqual([{ ...person, settings: { takeoverPaths: ['/u/SBU/CSE220'] } }])
    await autosave()
    expect(peopleOf(form)).toEqual([{ ...person, settings: { takeoverPaths: ['/u/SBU/CSE220'], takeover: 'some' } }])
    expect(states()).toEqual([[true, false], [false, false], [false, true]])
    expect(fold().textContent).toBe('工作区列表（接管 1 个，共 3 个）')
    await act(async () => { fireEvent.click(box('/u/SBU/CSE220')) })
    expect(peopleOf(form)).toEqual([{ ...person, settings: { takeover: 'some' } }])
    fireEvent.change(screen.getByDisplayValue('部分接管（勾选）'), { target: { value: 'all' } })
    expect(states()).toEqual([[true, true], [true, true], [false, true]])
    expect(fold().textContent).toBe('工作区列表（接管 2 个，共 3 个）')
    await autosave()
    expect(peopleOf(form)).toEqual([{ ...person, settings: { takeover: 'all' } }])
    // A workspace registered later shows at once.
    act(() => { list.set({ items: [...list.getSnapshot().items, { workspaceId: 'w4', path: '/u/AMS310', title: 'AMS310', sessionIds: [] }] }) })
    expect(box('/u/AMS310').checked).toBe(true)
    expect(fold().textContent).toBe('工作区列表（接管 3 个，共 4 个）')
    // A second environment using the same main directory needs no extra permission.
    act(() => { list.set({ items: [...list.getSnapshot().items, { workspaceId: 'w5', path: '/u/AMS310', title: 'duplicate', sessionIds: [] }] }) })
    expect(screen.queryByText('duplicate')).toBeNull()
    expect(fold().textContent).toBe('工作区列表（接管 3 个，共 4 个）')
  })

  it('deletes an assistant from its settings tab after an inline confirmation, and leaves its conversation', async () => {
    const { form, mutations } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const workspace = fakeWorkspace()
    const selected: (string | null)[] = []
    const layout = { panelInfo: observable({ activePanelId: null }), selectPanel: (id: string | null) => { selected.push(id) } }
    const fake = fakeSessions()
    const { find } = loadClient(form, { layout, uiWorkspace: workspace.uiWorkspace, sessions: fake.sessions })
    fake.show('s-mom')
    const Tab = find('conversation.view', 'dsh-assisstant-settings')
    render(<Tab sessionId="s-mom" />)
    fireEvent.click(screen.getByText('删除这个助理'))
    expect(screen.getByText(/永久删除对话及其员工会话.*清除微信收件箱.*历史备份.*assistant-readme.md/u)).toBeTruthy()
    fireEvent.click(screen.getByText('取消'))
    expect(mutations).toHaveLength(0)
    fireEvent.click(screen.getByText('删除这个助理'))
    await act(async () => { fireEvent.click(screen.getByText('删除')) })
    const request = () => form.getSnapshot().value.removalRequest as { nonce: string }
    expect(request()).toEqual({ personId: 'mom', sessionId: 's-mom', nonce: expect.any(String) })
    expect(workspace.deleted).toEqual([])
    expect(workspace.archived).toEqual([])
    await act(async () => { await form.mutate([{ op: 'set', path: ['removalResult'], value: { nonce: request().nonce, error: '权限不足' } }]) })
    expect(screen.getByRole('alert').textContent).toContain('权限不足')
    expect(peopleOf(form)).toEqual([mom])
    await act(async () => { fireEvent.click(screen.getByText('删除')) })
    await act(async () => { await form.mutate([{ op: 'set', path: ['people'], value: [] },
      { op: 'set', path: ['removalResult'], value: { nonce: request().nonce } }]) })
    expect(workspace.deleted).toEqual(['s-mom'])
    expect(workspace.archived).toEqual([])
    expect(selected.at(-1)).toBe('dsh-assisstant')
  })

  it('falls back to archiveSession with stopActivity when deleteSession is unsupported, but skips fallback on session/not-found', async () => {
    const { form } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const workspace = fakeWorkspace()
    workspace.uiWorkspace.deleteSession = async () => { throw Object.assign(new Error('unsupported'), { rpcError: { code: 'workspace/session-delete-unsupported' } }) }
    const selected: (string | null)[] = []
    const layout = { panelInfo: observable({ activePanelId: null }), selectPanel: (id: string | null) => { selected.push(id) } }
    const fake = fakeSessions()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const { find } = loadClient(form, { layout, uiWorkspace: workspace.uiWorkspace, sessions: fake.sessions })
      fake.show('s-mom')
      const Tab = find('conversation.view', 'dsh-assisstant-settings')
      render(<Tab sessionId="s-mom" />)
      fireEvent.click(screen.getByText('删除这个助理'))
      await act(async () => { fireEvent.click(screen.getByText('删除')) })
      const request = form.getSnapshot().value.removalRequest as { nonce: string }
      await act(async () => { await form.mutate([{ op: 'set', path: ['people'], value: [] }, { op: 'set', path: ['removalResult'], value: { nonce: request.nonce } }]) })
      expect(workspace.archived).toEqual([{ id: 's-mom', stopActivity: true }])
    } finally {
      warn.mockRestore()
    }

    const { form: form2 } = fakeForm({ people: [{ id: 'dad', name: '老爸', cwd: '/w2', sessionId: 's-dad' }] })
    const ws2 = fakeWorkspace()
    ws2.uiWorkspace.deleteSession = async () => { throw Object.assign(new Error('gone'), { rpcError: { code: 'session/not-found' } }) }
    const fake2 = fakeSessions()
    const { find: find2 } = loadClient(form2, { layout, uiWorkspace: ws2.uiWorkspace, sessions: fake2.sessions })
    fake2.show('s-dad')
    const Tab2 = find2('conversation.view', 'dsh-assisstant-settings')
    render(<Tab2 sessionId="s-dad" />)
    fireEvent.click(screen.getAllByText('删除这个助理').at(-1)!)
    await act(async () => { fireEvent.click(screen.getAllByText('删除').at(-1)!) })
    const req2 = form2.getSnapshot().value.removalRequest as { nonce: string }
    await act(async () => { await form2.mutate([{ op: 'set', path: ['people'], value: [] }, { op: 'set', path: ['removalResult'], value: { nonce: req2.nonce } }]) })
    expect(ws2.archived).toEqual([])
  })

  it('adds the task board, IM, and settings tabs and preserves native pickers while the conversation view shows an assistant conversation', () => {
    const { form } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const fake = fakeSessions()
    const { registrations } = loadClient(form, { sessions: fake.sessions })
    const views = () => registrations.filter(entry => entry.name === 'conversation.view').map(entry => entry.id)
    expect(views()).toEqual([])
    fake.show('s-other')
    expect(views()).toEqual([])
    expect(document.documentElement.hasAttribute('data-dsh-assisstant-session')).toBe(false)
    fake.show('s-mom')
    expect(views()).toEqual(['dsh-assisstant-board', 'dsh-assisstant-im', 'dsh-assisstant-settings'])
    // Right after the host's Chat (0) and Trajectory (10), before plugin tabs such as Context (20): the board first, then IM, then settings.
    const orders = registrations.filter(entry => entry.name === 'conversation.view').map(entry => entry.order as number)
    expect(orders.every(order => order > 10 && order < 20)).toBe(true)
    expect(orders).toEqual([...orders].sort((a, b) => a - b))
    expect(document.documentElement.getAttribute('data-dsh-assisstant-session')).toBe('s-mom')
    fake.show(undefined)
    expect(views()).toEqual([])
    expect(document.documentElement.hasAttribute('data-dsh-assisstant-session')).toBe(false)
  })

  it('hides both subagent displays in the assistant panel and restores them in an ordinary conversation', () => {
    const { form } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const fake = fakeSessions()
    loadClient(form, { sessions: fake.sessions })
    const { container } = render(
      <div data-session-panel="docked">
        <section data-session-panel-section="dsh-context">
          <div className="lc-psec-foot-body">
            {['工具', '命令', '技能', '子 Agent'].map((label, i) => (
              <span className="lc-psec-unit" key={label}><button>{label}</button>{i < 3 && <span className="lc-psec-sep">·</span>}</span>
            ))}
          </div>
        </section>
        <section data-session-panel-section="dsh-assisstant-tasks-done">已完成的任务</section>
        <section data-session-panel-section="subagents">子智能体</section>
      </div>,
    )
    const hidden = (el: Element) => getComputedStyle(el).display === 'none'
    const counters = () => [...container.querySelectorAll('.lc-psec-unit')].filter(el => !hidden(el)).length
    const separators = () => [...container.querySelectorAll('.lc-psec-sep')].filter(el => !hidden(el)).length
    fake.show('s-mom')
    expect(hidden(screen.getByText('子智能体'))).toBe(true)
    expect(hidden(screen.getByText('已完成的任务'))).toBe(false)
    expect(counters()).toBe(3)
    expect(separators()).toBe(2)
    fake.show('ordinary')
    expect(hidden(screen.getByText('子智能体'))).toBe(false)
    expect(counters()).toBe(4)
    expect(separators()).toBe(3)
  })

  it('shows the record tools\' calls under plain titles, and no other tool\'s', () => {
    const { registrations, find } = loadClient(fakeForm({}).form)
    expect(registrations.filter(entry => entry.name === 'tool.call.toolview').map(entry => entry.key)).toEqual([
      'add_schedule', 'delete_schedule', 'add_schedule_reminder', 'update_schedule_reminder', 'delete_schedule_reminder', 'list_update', 'memo_set', 'log_add', 'project_update', 'recall', 'profile_set', 'persona_set',
      'record_delete', 'im_route', 'wake_after', 'heartbeat_note', 'wake_cancel', 'quiet_set', 'brief_set', 'media_copy', 'schedule_image', 'task_set',
    ])
    const Row = find('tool.call.toolview', 'add_schedule')
    const settled = render(<Row toolName="add_schedule" phase="result" block={{ kind: 'ok', call: { argsRaw: '{"title":"看牙医","kind":"日程"}' } }} />)
    expect(settled.container.textContent).toBe('记日程：看牙医')
    settled.unmount()
    const preparing = render(<Row toolName="add_schedule" phase="preparing" block={{ argsRaw: '{"title":"看' }} />)
    expect(preparing.container.textContent).toBe('记日程')
    preparing.unmount()
  })

  it('finds the picture a result names, and where an earlier version\'s picture moved', () => {
    expect(picturePath([{ type: 'text', text: 'Saved .assistant/temp/日程-2026-12-12.png: …' }])).toBe('.assistant/temp/日程-2026-12-12.png')
    expect(picturePath([{ type: 'text', text: 'Saved exports/日程-2026-12-01.png: …' }])).toBe('.assistant/temp/日程-2026-12-01.png')
    expect(picturePath([{ type: 'text', text: 'nothing here' }])).toBeUndefined()
  })

  it('builds absolute local file paths and refuses missing roots and path traversal', () => {
    expect(workspacePath('/测试 目录/', '.assistant/tasks.json')).toBe('/测试 目录/.assistant/tasks.json')
    expect(workspacePath('/', '.assistant/tasks.json')).toBe('/.assistant/tasks.json')
    expect(workspacePath('C:\\Users\\Work', '.assistant/tasks.json')).toBe('C:\\Users\\Work\\.assistant\\tasks.json')
    expect(workspacePath(undefined, '.assistant/tasks.json')).toBeUndefined()
    expect(workspacePath('relative', '.assistant/tasks.json')).toBeUndefined()
    expect(workspacePath('/w', '.assistant/temp/../../elsewhere.png')).toBeUndefined()
  })

  it.each([
    { cwd: '/w/', kind: 'PNG Blob', type: 'image/png' },
    { cwd: undefined, kind: 'PNG Blob', type: 'image/png' },
    { cwd: '/w/', kind: 'untyped Blob', type: undefined },
    { cwd: undefined, kind: 'untyped Blob', type: undefined },
  ])('reads and opens a schedule picture by its absolute local path (row cwd $cwd, $kind)', async ({ cwd, type }) => {
    const reads: [string, WorkspaceLocation][] = []
    const workspaceFiles = {
      read: async () => ({ ok: false }),
      readBytes: async (sessionId: string, location: WorkspaceLocation) => {
        reads.push([sessionId, location])
        return { ok: true, value: { data: new Blob([new Uint8Array([137, 80, 78, 71])], type === undefined ? {} : { type }) } }
      },
    }
    const made: string[] = []
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => { made.push('blob:1'); return 'blob:1' })
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const fake = fakeSessions()
    const { find } = loadClient(fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] }).form, { sessions: fake.sessions, remote: { workspaceFiles }, 'remote:workspaceFiles': {} })
    fake.show('s-mom')
    const Row = find('tool.call.toolview', 'schedule_image')
    const opened: string[] = []
    const preparing = render(<Row toolName="schedule_image" phase="preparing" block={{ argsRaw: '' }} />)
    expect(preparing.container.textContent).toBe('画一周日程')
    expect(preparing.container.querySelector('img')).toBeNull()
    preparing.unmount()
    const done = render(<Row toolName="schedule_image" phase="result" cwd={cwd} openFile={(path: string) => { opened.push(path) }}
      block={{ isError: false, content: [{ type: 'text', text: '{"ok":true,"message":"Saved .assistant/temp/日程-2026-12-12.png: their schedule …"}' }] }} />)
    const image = await waitFor(() => {
      const found = done.container.querySelector('img')
      expect(found).not.toBeNull()
      return found as HTMLImageElement
    })
    expect(image.getAttribute('src')).toBe('blob:1')
    expect(create).toHaveBeenCalledTimes(1)
    const blob = create.mock.calls[0]?.[0]
    expect(blob).toBeInstanceOf(Blob)
    expect((blob as Blob).size).toBe(4)
    expect((blob as Blob).type).toBe('image/png')
    expect(reads).toEqual([['s-mom', { path: '/w/.assistant/temp/日程-2026-12-12.png' }]])
    fireEvent.click(image)
    expect(opened).toEqual(['/w/.assistant/temp/日程-2026-12-12.png'])
    done.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:1')
    create.mockRestore()
    revoke.mockRestore()
  })

  it('keeps WeChat preferences in the two-column IM view, independent of other assistants and tabs', async () => {
    const other = { ...mom, id: 'other', sessionId: 's-other' }
    const { form } = fakeForm({ people: [{ ...mom, settings: { compactRatio: 0.6 } }, other] })
    const { find } = loadMom(form)
    const Im = find('conversation.view', 'dsh-assisstant-im')
    const page = render(<Im sessionId="s-mom" />)
    expect(page.container.querySelectorAll('.dsa-im > .dsa-settings-column')).toHaveLength(2)
    fireEvent.click(screen.getByLabelText('回复已绑定的微信'))
    const days = screen.getByLabelText(/微信发来的图片和文件/u)
    fireEvent.change(days, { target: { value: '0' } })
    fireEvent.blur(days)
    await autosave()
    expect(peopleOf(form)).toEqual([{ ...mom, settings: { compactRatio: 0.6, wechatEnabled: false, wechatMediaDays: 0 } }, other])
    fireEvent.click(screen.getByText('恢复默认'))
    await act(async () => { fireEvent.click(screen.getByText('恢复默认')) })
    expect(peopleOf(form)).toEqual([{ ...mom, settings: { compactRatio: 0.6 } }, other])
  })

  it('binds WeChat from the IM tab', async () => {
    const { form, mutations } = fakeForm({ people: [{ id: 'mom', name: '阿福', address: '妈妈', cwd: '/w', sessionId: 's-mom' }] })
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions })
    fake.show('s-mom')
    const Im = find('conversation.view', 'dsh-assisstant-im')
    render(<Im sessionId="s-mom" />)
    expect(screen.getByText('未接入')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByText('接入微信')) })
    expect(mutations.at(-1)?.ops[0]).toMatchObject({ path: ['wechatRequest'], value: { personId: 'mom', action: 'bind' } })
    await act(async () => {
      await form.mutate([{ op: 'set', path: ['wechatState'], value: { mom: { status: 'qr', qr: 'https://ilinkai.weixin.qq.com/qr/abc', updatedAt: 1 } } }])
    })
    expect(screen.getByText('请用妈妈自己的微信扫一扫下面的二维码')).toBeTruthy()
  })

  it('shows a bound account\'s settings, keeps the fixed ones disabled, and sends option, diagnosis, and removal requests', async () => {
    const { form, mutations } = fakeForm({
      people: [{ id: 'mom', name: '阿福', cwd: '/Users/x/阿福', sessionId: 's-mom' }],
      wechatState: { mom: { status: 'bound', user: 'wx_abc***', connected: true, sendMode: 'queue', commands: true, updatedAt: 1,
        diagnosis: { ok: false, at: 2, checks: [{ label: '登录有效', ok: false, detail: '已过期' }] } } },
    })
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions })
    fake.show('s-mom')
    const Im = find('conversation.view', 'dsh-assisstant-im')
    render(<Im sessionId="s-mom" />)
    expect(screen.getByText('已连接')).toBeTruthy()
    expect(screen.getByText('wx_abc***')).toBeTruthy()
    expect(screen.queryByLabelText('权限')).toBeNull()
    expect((screen.getByRole('switch', { name: '空闲新开会话' }) as HTMLInputElement).disabled).toBe(true)
    for (const label of ['名称备注', '当前工作区', 'Agent 预设', '私聊准入']) expect(screen.queryByText(label)).toBeNull()
    expect(screen.queryByDisplayValue('跟对话输入框的选择一致')).toBeNull()
    expect(screen.getByText('✕ 登录有效：已过期')).toBeTruthy()

    await act(async () => { fireEvent.change(screen.getByDisplayValue('排队发送'), { target: { value: 'steer' } }) })
    expect(mutations.at(-1)?.ops[0]).toMatchObject({ value: { personId: 'mom', action: 'options', options: { sendMode: 'steer' } } })
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: '私聊命令', checked: true })) })
    expect(mutations.at(-1)?.ops[0]).toMatchObject({ value: { action: 'options', options: { commands: false } } })
    await act(async () => { fireEvent.click(screen.getByText('诊断连接')) })
    expect(mutations.at(-1)?.ops[0]).toMatchObject({ value: { action: 'diagnose' } })
    await act(async () => { fireEvent.click(screen.getByText('重新连接')) })
    expect(mutations.at(-1)?.ops[0]).toMatchObject({ value: { action: 'reconnect' } })
    fireEvent.click(screen.getByText('移除接入'))
    await act(async () => { fireEvent.click(screen.getAllByText('移除接入')[0] as HTMLElement) })
    expect(mutations.at(-1)?.ops[0]).toMatchObject({ value: { action: 'unbind' } })
  })

  it('omits permissions in IM without requesting the composer model directory', () => {
    const directoryFor = vi.fn()
    const { form } = fakeForm({ people: [mom], wechatState: { mom: { status: 'bound', user: 'wx', updatedAt: 1 } } })
    const { find } = loadMom(form, { modelDirectories: { directoryFor } })
    const Im = find('conversation.view', 'dsh-assisstant-im')
    render(<Im sessionId="s-mom" />)
    expect(screen.queryByLabelText('模型')).toBeNull()
    expect(screen.queryByLabelText('推理等级')).toBeNull()
    expect(screen.queryByLabelText('权限')).toBeNull()
    expect(directoryFor).not.toHaveBeenCalled()
  })

  it('lets a number be emptied and retyped, and corrects it when the field is left', async () => {
    const { form, mutations } = fakeForm({ people: [mom], compactRatio: 0.75, balanceCheckMinutes: 30, balanceThreshold: 10 })
    const { find } = loadMom(form)
    const Settings = find('conversation.view', 'dsh-assisstant-settings')
    render(<Settings sessionId="s-mom" />)
    chooseTab('模型与费用')
    const minutes = screen.getByLabelText('每隔几分钟查一次余额') as HTMLInputElement
    fireEvent.focus(minutes)
    fireEvent.change(minutes, { target: { value: '' } })
    expect(minutes.value).toBe('')
    fireEvent.change(minutes, { target: { value: '4' } })
    expect(minutes.value).toBe('4')
    fireEvent.change(minutes, { target: { value: '45' } })
    expect(minutes.value).toBe('45')
    fireEvent.blur(minutes)
    expect(minutes.value).toBe('45')

    fireEvent.focus(minutes)
    fireEvent.change(minutes, { target: { value: '' } })
    fireEvent.blur(minutes)
    expect(minutes.value).toBe('45')

    fireEvent.focus(minutes)
    fireEvent.change(minutes, { target: { value: '999999' } })
    fireEvent.blur(minutes)
    expect(minutes.value).toBe('10080')

    fireEvent.focus(minutes)
    fireEvent.change(minutes, { target: { value: '2.6' } })
    fireEvent.keyDown(minutes, { key: 'Enter' })
    fireEvent.blur(minutes)
    expect(minutes.value).toBe('3')

    const ratio = screen.getByLabelText('上下文达到多少时自动整理（%）') as HTMLInputElement
    fireEvent.focus(ratio)
    fireEvent.change(ratio, { target: { value: '5' } })
    expect(ratio.value).toBe('5')
    fireEvent.blur(ratio)
    expect(ratio.value).toBe('30')

    const threshold = screen.getByLabelText('余额低于多少元时提醒') as HTMLInputElement
    fireEvent.focus(threshold)
    fireEvent.change(threshold, { target: { value: '9.5' } })
    fireEvent.blur(threshold)
    expect(threshold.value).toBe('9.5')

    await autosave()
    expect(mutations).toHaveLength(1)
    expect(peopleOf(form)[0]).toMatchObject({ settings: { balanceCheckMinutes: 3, compactRatio: 0.3, balanceThreshold: 9.5 } })

    // A number half typed waits until the field is left, then goes in corrected.
    fireEvent.focus(minutes)
    fireEvent.change(minutes, { target: { value: '0' } })
    await autosave()
    expect(mutations).toHaveLength(1)
    fireEvent.blur(minutes)
    await autosave()
    expect(peopleOf(form)[0]).toMatchObject({ settings: { balanceCheckMinutes: 1 } })
  })

  it('keeps one save queue across categories and scopes model choices to this assistant', async () => {
    const { form, mutations } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const fake = fakeSessions()
    const models = { catalog: async () => ({ ok: true, value: { groups: [{ id: 'other', models: [{ id: 'sample' }] }] } }) }
    const { find } = loadClient(form, { sessions: fake.sessions, remote: { models }, 'remote:models': models })
    fake.show('s-mom')
    const View = find('conversation.view', 'dsh-assisstant-settings')
    const page = render(<View sessionId="s-mom" />)
    expect(screen.queryByLabelText('员工模型')).toBeNull()
    fireEvent.change(screen.getByLabelText('助理的名字'), { target: { value: '新名字' } })
    await act(async () => { chooseTab('模型与费用') })
    expect(screen.queryByText('删除这个助理')).toBeNull()
    fireEvent.click(screen.getByLabelText('员工模型'))
    fireEvent.click(screen.getByText('sample'))
    await act(async () => { chooseTab('基本与工作区') })
    expect((screen.getByLabelText('助理的名字') as HTMLInputElement).value).toBe('新名字')
    await autosave()
    expect(mutations.map(entry => entry.ops.map(op => op.path))).toEqual([[['people']]])
    expect(screen.getAllByRole('tab').map(element => element.textContent)).toEqual(['基本与工作区', '模型与费用', '日程与任务', '人设与画像'])
    expect(screen.queryByLabelText('回复已绑定的微信')).toBeNull()
    fireEvent.keyDown(screen.getByRole('tab', { name: '基本与工作区' }), { key: 'End' })
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: '人设与画像', selected: true }))
    expect(screen.getByLabelText('对话语气（persona）')).toBeTruthy()
    page.unmount()
    render(<View sessionId="s-mom" />)
    chooseTab('模型与费用')
    await waitFor(() => expect(screen.getByLabelText('员工模型').textContent).toContain('sample'))
  })

  it('keeps the assistant form and saved models when the remote throws and can retry without reopening', async () => {
    const { form, mutations } = fakeForm({ people: [mom], workerModels: [{ provider: 'local', model: 'saved' }] })
    const models = { catalog: vi.fn().mockImplementationOnce(() => { throw new Error('unavailable') })
      .mockResolvedValue({ ok: true, value: { groups: [{ id: 'local', models: [{ id: 'saved', name: 'Available' }] }] } }) }
    const { find } = loadMom(form, { remote: { models }, 'remote:models': models })
    const Settings = find('conversation.view', 'dsh-assisstant-settings')
    render(<Settings sessionId="s-mom" />)
    chooseTab('模型与费用')
    const retry = await screen.findByText('重试')
    expect(screen.getByText('余额提醒')).toBeTruthy()
    expect(screen.getByLabelText('员工模型').textContent).toBe('saved')
    fireEvent.click(retry)
    await screen.findByText('Available')
    expect(screen.queryByText('重试')).toBeNull()
    expect(mutations).toHaveLength(0)
  })

  it('corrects a daily brief time and keeps empty as off', () => {
    const { form } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions })
    fake.show('s-mom')
    const View = find('conversation.view', 'dsh-assisstant-settings')
    render(<View sessionId="s-mom" />)
    chooseTab('日程与任务')
    const time = screen.getByLabelText('早上提示时间（如 08:00，留空关闭）') as HTMLInputElement
    for (const [typed, shown] of [['8', '08:00'], ['7:30', '07:30'], ['0915', '09:15'], ['25:00', '09:15'], ['早上', '09:15'], ['', '']] as const) {
      fireEvent.focus(time)
      fireEvent.change(time, { target: { value: typed } })
      expect(time.value).toBe(typed)
      fireEvent.blur(time)
      expect(time.value).toBe(shown)
    }
  })

  it('sets completed task retention per assistant, including zero and restoring the default', async () => {
    const first = { id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }
    const second = { id: 'other', name: '阿明', cwd: '/n', sessionId: 's-other', settings: { completedTaskDays: 7 } }
    const { form } = fakeForm({ people: [first, second] })
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions })
    fake.show('s-mom')
    const View = find('conversation.view', 'dsh-assisstant-settings')
    render(<View sessionId="s-mom" />)
    chooseTab('日程与任务')
    const input = screen.getByLabelText(/已完成任务保留天数/u) as HTMLInputElement
    expect(input.value).toBe('90')
    for (const value of [0, 30, 90]) {
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: String(value) } })
      fireEvent.blur(input)
      await autosave()
      expect(peopleOf(form)).toEqual([value === 90 ? first : { ...first, settings: { completedTaskDays: value } }, second])
    }
  })

  it('edits the heartbeat and quiet hours, with 0 as off and bounds on the rest', () => {
    const { form } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions })
    fake.show('s-mom')
    const View = find('conversation.view', 'dsh-assisstant-settings')
    render(<View sessionId="s-mom" />)
    chooseTab('日程与任务')
    const beat = screen.getByLabelText('每隔几分钟唤醒一次助理（0 表示关闭）') as HTMLInputElement
    expect(beat.value).toBe('60')
    expect(screen.getByText(/每天从 00:00 起算/u).textContent).toContain('不足间隔的 10%')
    for (const [typed, shown] of [['0', '0'], ['3', '5'], ['99999', '1440'], ['30', '30']] as const) {
      fireEvent.focus(beat)
      fireEvent.change(beat, { target: { value: typed } })
      fireEvent.blur(beat)
      expect(beat.value).toBe(shown)
      expect(!!screen.queryByText(/所有定时心跳都落在勿扰时段内/u)).toBe(shown === '1440')
    }
    expect((screen.getByLabelText('没有到期的事时也唤醒模型（更主动，也更费钱）') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('勿扰开始（如 22:00，留空关闭）') as HTMLInputElement).value).toBe('22:00')
    expect((screen.getByLabelText('勿扰结束（如 08:00）') as HTMLInputElement).value).toBe('08:00')
    expect(screen.queryByText('取消临时勿扰')).toBeNull()
  })

  it('shows temporary quiet hours while they last, keeps them when a change is saved, and can end them', async () => {
    const until = Date.now() + 3_600_000
    const { form } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom', settings: { tempQuietFrom: 1, tempQuietUntil: until } }] })
    const value = () => form.getSnapshot().value as Record<string, unknown>
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions })
    fake.show('s-mom')
    const View = find('conversation.view', 'dsh-assisstant-settings')
    render(<View sessionId="s-mom" />)
    chooseTab('日程与任务')
    expect(screen.getByText(/临时勿扰到/u)).toBeTruthy()
    chooseTab('基本与工作区')
    fireEvent.change(screen.getByLabelText('希望它怎么称呼你'), { target: { value: '妈' } })
    await autosave()
    expect((value().people as { address?: string }[])[0]?.address).toBe('妈')
    expect((value().people as { settings?: unknown }[])[0]?.settings).toEqual({ tempQuietFrom: 1, tempQuietUntil: until })
    chooseTab('日程与任务')
    fireEvent.click(await screen.findByText('取消临时勿扰'))
    await waitFor(() => { expect((value().people as { settings?: unknown }[])[0]?.settings).toBeUndefined() })
  })

  it('asks where the user is when creating an assistant, and may be left empty', async () => {
    const { form } = fakeForm({ people: [] })
    const value = () => form.getSnapshot().value as Record<string, unknown>
    const workspace = fakeWorkspace('/w/a', '/w/b')
    const { find } = loadClient(form, { uiWorkspace: workspace.uiWorkspace })
    const Page = find('main', 'dsh-assisstant')
    render(<Page />)
    fireEvent.change(screen.getByLabelText('助理的名字'), { target: { value: '阿福' } })
    fireEvent.change(screen.getByLabelText('你在哪里'), { target: { value: ' 上海 ' } })
    fireEvent.click(screen.getByText('选择文件夹…'))
    await screen.findByText('/w/a')
    fireEvent.click(screen.getByText('创建'))
    await waitFor(() => { expect((value().people as { zoneHint?: string }[])[0]?.zoneHint).toBe('上海') })
  })

  it('leaves assistant conversations out of the session lists the sidebar reads, and whole for opening', () => {
    const { form } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const fake = fakeSessions()
    const row = { retainedBy: {} }
    const raw = { ids: ['s-mom', 's-other', 's-old'], byId: { 's-mom': row, 's-other': row, 's-old': { ...row, projectionValues: { agentPreset: 'dsh-assisstant' } } } }
    const list = { getSnapshot: () => raw, set: () => undefined }
    const workspaces = { getSnapshot: () => ({ items: [{ sessionIds: ['s-mom', 's-other'] }] }) }
    loadClient(form, { sessions: { ...fake.sessions, list }, workspaces: { list: workspaces } })
    expect(list.getSnapshot().ids).toEqual(['s-other'])
    expect(Object.keys(list.getSnapshot().byId)).toEqual(['s-mom', 's-other', 's-old'])
    expect(workspaces.getSnapshot().items[0]?.sessionIds).toEqual(['s-other'])
  })

  it('only points to assistant settings on both Plugins surfaces', () => {
    const { form } = fakeForm({ people: [mom], compactRatio: 0.75 })
    const { find } = loadClient(form)
    const Notice = find('plugins.bundle.config', '@starsharryzhu/dsh-assistant')
    for (const view of ['summary', 'page']) {
      const page = render(<Notice view={view} />)
      expect(page.container.textContent).toBe('设置项请移步对应助理的设置')
      expect(page.container.querySelector('button, input, select, textarea')).toBeNull()
      page.unmount()
    }
  })

  it('offers only an off-peak switch and ignores a legacy time range', async () => {
    const { form, mutations } = fakeForm({ people: [mom], peakHours: '10:30-11:30' })
    const { find } = loadMom(form)
    const Settings = find('conversation.view', 'dsh-assisstant-settings')
    render(<Settings sessionId="s-mom" />)
    chooseTab('模型与费用')
    expect(screen.queryByLabelText(/^DeepSeek 高峰时段/u)).toBeNull()
    fireEvent.click(screen.getByLabelText('不赶时间的整理放到 DeepSeek 谷价时段再做'))
    await autosave()
    expect(JSON.stringify(mutations.at(-1))).not.toContain('"peakHours"')
    expect(peopleOf(form)).toEqual([{ ...mom, settings: { offPeakWork: false } }])
  })

  it('enables one chat fallback, starts on DSH defaults and updates the effort list for a different model', async () => {
    const other = { id: 'second', name: '小星', sessionId: 's-2', cwd: '/w-2' }
    const { form } = fakeForm({ people: [mom, other] })
    const catalog = { default: { provider: 'p', model: 'chat', reasoningEffort: 'deep' }, groups: [
      { id: 'p', name: 'P', models: [{ id: 'chat', name: 'Chat', reasoning: { efforts: [{ id: 'deep', name: '深入' }] } }] },
      { id: 'p2', name: 'P2', models: [{ id: 'fast', name: 'Fast', reasoning: {
        defaultEffort: 'normal', efforts: [{ id: 'normal', name: '中' }, { id: 'high', name: '高' }],
      } }, { id: 'fixed', name: 'Fixed' }] },
    ] }
    const models = { catalog: vi.fn(async () => ({ ok: true, value: catalog })) }
    const { find } = loadMom(form, { remote: { models }, 'remote:models': models })
    const Settings = find('conversation.view', 'dsh-assisstant-settings')
    render(<Settings sessionId="s-mom" />)
    await act(async () => { chooseTab('模型与费用') })
    expect(models.catalog).toHaveBeenCalledTimes(1)
    const toggle = screen.getByRole('switch', { name: '启用备选模型', checked: false })
    const picker = screen.getByLabelText('备选模型') as HTMLSelectElement
    const effort = screen.getByLabelText('推理强度') as HTMLSelectElement
    expect(picker.disabled).toBe(true)
    expect(picker.selectedOptions[0].textContent).toContain('跟随 DSH 主模型 · Chat')
    expect(effort.value).toBe('deep')
    fireEvent.click(toggle)
    expect(picker.disabled).toBe(false)
    fireEvent.change(picker, { target: { value: JSON.stringify(['p2', 'fixed']) } })
    expect(effort.disabled).toBe(true)
    expect(effort.value).toBe('')
    fireEvent.change(picker, { target: { value: JSON.stringify(['p2', 'fast']) } })
    expect(effort.value).toBe('normal')
    fireEvent.change(effort, { target: { value: 'high' } })
    await autosave()
    const fallbackModel = { provider: 'p2', model: 'fast', reasoningEffort: 'high' }
    expect(peopleOf(form)).toEqual([{ ...mom, settings: { fallbackEnabled: true, fallbackModel } }, other])
    fireEvent.click(toggle)
    await autosave()
    expect(peopleOf(form)).toEqual([{ ...mom, settings: { fallbackModel } }, other])
    fireEvent.click(toggle)
    fireEvent.change(picker, { target: { value: '' } })
    await autosave()
    expect(peopleOf(form)).toEqual([{ ...mom, settings: { fallbackEnabled: true } }, other])
  })

  it('uses native switches for schedule settings including previously implicit off values', async () => {
    const { form } = fakeForm({ people: [mom] })
    const { find } = loadMom(form)
    const Settings = find('conversation.view', 'dsh-assisstant-settings')
    const page = render(<Settings sessionId="s-mom" />)
    chooseTab('日程与任务')
    expect(page.container.querySelector<HTMLElement>('.dsa-tab-indicator')?.style.transform).toBe('translateX(200%)')
    for (const name of ['每日简报', '每天定时勿扰', '定时唤醒助理', '自动清理已完成任务']) {
      fireEvent.click(screen.getByRole('switch', { name, checked: true }))
    }
    await autosave()
    expect(peopleOf(form)).toEqual([{ ...mom, settings: { dailyBriefTime: '', quietStart: '', quietEnd: '', heartbeatMinutes: 0, completedTaskDays: 0 } }])
    expect((screen.getByRole('switch', { name: /没有到期/ }) as HTMLInputElement).disabled).toBe(true)
    expect(page.container.querySelectorAll('input[type=checkbox]:not([role=switch])')).toHaveLength(0)
  })

  it('restores custom quiet hours when toggled off and back on', async () => {
    const { form } = fakeForm({ people: [{ ...mom, settings: { quietStart: '23:30', quietEnd: '06:45' } }] })
    const { find } = loadMom(form)
    const Settings = find('conversation.view', 'dsh-assisstant-settings')
    render(<Settings sessionId="s-mom" />)
    chooseTab('日程与任务')
    fireEvent.click(screen.getByRole('switch', { name: '每天定时勿扰', checked: true }))
    await autosave()
    expect(peopleOf(form)).toEqual([expect.objectContaining({
      settings: expect.objectContaining({ quietStart: '', quietEnd: '' }),
    })])
    fireEvent.click(screen.getByRole('switch', { name: '每天定时勿扰', checked: false }))
    await autosave()
    expect(peopleOf(form)).toEqual([expect.objectContaining({
      settings: expect.objectContaining({ quietStart: '23:30', quietEnd: '06:45' }),
    })])
  })

  it('chooses several worker models, with no way to run none', async () => {
    const { form, mutations } = fakeForm({ people: [mom] })
    const catalog = { groups: [{ id: 'deepseek-account', name: 'DeepSeek', models: [{ id: 'deepseek-flash', name: 'Flash' }, { id: 'deepseek-pro', name: 'Pro' }] }] }
    const remote = { models: { catalog: async () => ({ ok: true, value: catalog }) } }
    const { find } = loadMom(form, { remote, 'remote:models': remote.models })
    const Settings = find('conversation.view', 'dsh-assisstant-settings')
    render(<Settings sessionId="s-mom" />)
    chooseTab('模型与费用')
    await screen.findByText('Flash')
    expect(screen.getByText('员工模型')).toBeTruthy()
    expect(screen.queryByText('与对话相同')).toBeNull()
    expect(screen.queryByText('对话用的模型')).toBeNull()
    fireEvent.click(screen.getByLabelText('员工模型'))
    const flash = screen.getByRole('menuitemcheckbox', { name: 'Flash' }).querySelector('input') as HTMLInputElement
    const pro = screen.getByRole('menuitemcheckbox', { name: 'Pro' }).querySelector('input') as HTMLInputElement
    expect(flash.checked).toBe(true)
    expect(flash.disabled).toBe(true)
    fireEvent.click(pro)
    expect(screen.getByRole('menu')).toBeTruthy()
    expect(flash.disabled).toBe(false)
    await autosave()
    expect(mutations).toHaveLength(1)
    expect(peopleOf(form)).toEqual([{ ...mom, settings: { workerModels: [
      { provider: 'deepseek-account', model: 'deepseek-flash' }, { provider: 'deepseek-account', model: 'deepseek-pro' },
    ] } }])
  })

  it('inherits legacy settings once and restores just one assistant, including after a remount', async () => {
    const { form, mutations } = fakeForm({ people: [{ ...mom, settings: { wechatEnabled: false } }, { ...mom, id: 'second', sessionId: 's-second' }], compactRatio: 0.75, offPeakWork: false, workerModels: [{ provider: 'deepseek-account', model: 'deepseek-pro' }] })
    const { find } = loadMom(form)
    const Settings = find('conversation.view', 'dsh-assisstant-settings')
    const page = render(<Settings sessionId="s-mom" />)
    chooseTab('模型与费用')
    fireEvent.click(screen.getByText('恢复默认'))
    expect(screen.getByText(/^把「阿福」所有标签页的设置都恢复成默认值？/u)).toBeTruthy()
    fireEvent.click(screen.getByText('取消'))
    expect(mutations).toHaveLength(0)
    fireEvent.click(screen.getByText('恢复默认'))
    await act(async () => { fireEvent.click(screen.getAllByText('恢复默认').at(-1) as HTMLElement) })
    expect(mutations).toHaveLength(1)
    expect(peopleOf(form)[0]).toEqual({ ...mom, individualSettings: true, settings: { wechatEnabled: false } })
    expect(peopleOf(form)[1]).toMatchObject({ settings: { compactRatio: 0.75, offPeakWork: false, workerModels: [{ provider: 'deepseek-account', model: 'deepseek-pro' }] } })
    expect((screen.getByLabelText('上下文达到多少时自动整理（%）') as HTMLInputElement).value).toBe('50')
    expect(screen.getByText('已恢复默认。')).toBeTruthy()
    expect((screen.getByText('恢复默认') as HTMLButtonElement).disabled).toBe(true)
    page.unmount()
    render(<Settings sessionId="s-mom" />)
    chooseTab('模型与费用')
    expect((screen.getByLabelText('上下文达到多少时自动整理（%）') as HTMLInputElement).value).toBe('50')
    expect(screen.getByLabelText('员工模型').textContent).toBe('deepseek-flash')
  })

  it('encodes a QR code', () => {
    const encoded = encode('https://ilinkai.weixin.qq.com/qr/abc')
    expect(encoded?.size).toBeGreaterThanOrEqual(21)
    expect(encoded?.cells.length).toBeGreaterThan(50)
  })
})

/** Fake `ctx.remote.workspaceFiles` over a set of files; one that is not there reads as not found. */
function fakeFiles(initial: Record<string, string>) {
  const files: Record<string, string> = { ...initial }
  const reads: string[] = []
  return {
    files,
    reads,
    workspaceFiles: {
      read: async (sessionId: string, { path }: WorkspaceLocation) => {
        reads.push(`${sessionId}:${path}`)
        return path in files
          ? { ok: true, value: { text: files[path], eof: true } }
          : { ok: false, error: { code: 'workspace-file/not-found', message: `"${path}" does not exist` } }
      },
    },
  }
}

describe('the task board', () => {
  /** 2026-12-07 12:00 in Shanghai, a Monday. */
  const NOW = Date.parse('2026-12-07T04:00:00Z')
  const PROFILE = '# Profile\n\n- Time zone: Asia/Shanghai\n'
  const SCHEDULE = writeSchedule([
    { id: 'a1b2', title: '钢琴课', kind: '日程', repeat: { rule: { kind: 'weekly', weekdays: [3] }, time: '19:00' }, reminders: [{ id: 'r1c2', minutesBefore: 30, text: '提醒的话不画在日历上', wechat: false }] },
    { id: 'c3d4', title: '上个月的体检', kind: '日程', start: Date.parse('2026-11-20T02:00Z'), reminders: [] },
    { id: 'e5f6', title: '看牙医', kind: '日程', description: 'XX 口腔二楼 203，带医保卡', start: Date.parse('2026-12-10T06:00Z'), reminders: [] },
    { id: 'g7h8', title: '买新眼镜', kind: 'DDL', description: '先去验光', reminders: [] },
  ])
  const TASKS = writeTasks([
    { id: 'a1b2', title: '查一月去东京的机票', worker: 'session-w1', status: 'working', at: Date.parse('2026-12-07T03:05Z'), detail: '比较三家航司的直飞价格。' },
    { id: 'k3f9', title: '整理十二月账单', status: 'todo', at: Date.parse('2026-12-07T03:00Z'), detail: '' },
    { id: 'c7d8', title: '订酒店', worker: 'session-w0', status: 'done', at: Date.parse('2026-12-06T09:00Z'), detail: '' },
    { id: 'z9y8', title: '旧的事', status: 'archived', at: Date.parse('2026-11-20T09:00Z'), detail: '' },
  ])

  afterEach(() => {
    vi.useRealTimers()
    localStorage.clear()
  })

  /** @returns the board of the assistant 阿福, rendered, over the given files. */
  async function openBoard(initial: Record<string, string>, extra: Record<string, unknown> = {}) {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    const { form, mutations } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const fake = fakeSessions()
    // The board reads the assistant folder; the specs name its files by their names there.
    const files = fakeFiles(Object.fromEntries(Object.entries(initial).map(([name, text]) => [`/w/.assistant/${name}`, text])))
    const { find } = loadClient(form, { sessions: fake.sessions, remote: { workspaceFiles: files.workspaceFiles }, 'remote:workspaceFiles': {}, ...extra })
    fake.show('s-mom')
    const Board = find('conversation.view', 'dsh-assisstant-board')
    render(<Board sessionId="s-mom" />)
    return { files, mutations }
  }

  it('reads all workspace pages and keeps the previous calendar if a later page fails', async () => {
    const lines = SCHEDULE.trimEnd().split('\n')
    const offsets: number[] = []
    let failure: 'missing' | 'changed' | undefined
    const workspaceFiles = {
      read: async (_session: string, { path }: WorkspaceLocation, range: { offset?: number }) => {
        if (path !== '/w/.assistant/schedule.json') return { ok: true, value: { text: PROFILE, eof: true } }
        const offset = range.offset ?? 1
        offsets.push(offset)
        if (failure === 'missing' && offset > 1) return { ok: false, error: { code: 'workspace-file/not-found' } }
        const version = failure === 'changed' && offset > 1 ? 'other' : 'initial'
        const page = lines.slice(offset - 1, offset - 1 + 10)
        return { ok: true, value: { text: page.join('\n'), lines: page.length, offset, version, eof: offset + page.length > lines.length } }
      },
    }
    await openBoard({}, { remote: { workspaceFiles } })
    expect(await screen.findByText('2026年12月')).toBeTruthy()
    expect(offsets).toEqual(Array.from({ length: Math.ceil(lines.length / 10) }, (_, i) => 1 + 10 * i))
    expect(screen.getByText('14:00 看牙医')).toBeTruthy()
    for (const error of ['missing', 'changed'] as const) {
      failure = error
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(offsets.slice(-2)).toEqual([1, 11])
      expect(screen.getByText('14:00 看牙医')).toBeTruthy()
    }
    failure = undefined
    lines.splice(0, lines.length, ...SCHEDULE.replace('看牙医', '复诊').trimEnd().split('\n'))
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.getByText('14:00 复诊')).toBeTruthy()
  })

  it('shows this month\'s calendar in the user\'s zone, from the conversation\'s workspace', async () => {
    const { files } = await openBoard({ 'schedule.json': SCHEDULE, 'profile.md': PROFILE, 'tasks.json': TASKS })
    expect(await screen.findByText('2026年12月')).toBeTruthy()
    expect(files.reads).toEqual(['s-mom:/w/.assistant/schedule.json', 's-mom:/w/.assistant/tasks.json', 's-mom:/w/.assistant/profile.md'])
    expect(screen.getByText('14:00 看牙医')).toBeTruthy()
    expect(screen.getAllByText('19:00 钢琴课').length).toBeGreaterThan(0)
    expect(screen.getByText('12月7日 周一')).toBeTruthy()
    expect(screen.getByText('这天没有安排。')).toBeTruthy()
    expect(screen.getByText('买新眼镜')).toBeTruthy()
    expect(screen.queryByText(/提醒的话不画在日历上/u)).toBeNull()
    const wednesday = screen.getAllByRole('gridcell').find(cell => cell.textContent?.startsWith('9') && !(cell as HTMLButtonElement).disabled) as HTMLElement
    fireEvent.click(wednesday)
    expect(screen.getByText('12月9日 周三')).toBeTruthy()
    expect(screen.getByText('19:00 钢琴课（每周三）')).toBeTruthy()
    // A description shows under its title in the day's list and the undated one, never in the grid.
    expect(screen.getByText('先去验光')).toBeTruthy()
    expect(screen.queryByText('XX 口腔二楼 203，带医保卡')).toBeNull()
    const thursday = screen.getAllByRole('gridcell').find(cell => cell.textContent?.startsWith('10') && !(cell as HTMLButtonElement).disabled) as HTMLElement
    fireEvent.click(thursday)
    expect(screen.getAllByText('14:00 看牙医')).toHaveLength(2)
    expect(screen.getByText('XX 口腔二楼 203，带医保卡').className).toBe('dsa-item-description')
  })

  it('has no composer under the task board, IM, or settings tab: each view carries the class the stylesheet hides the composer\'s seat by', () => {
    const { form } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const fake = fakeSessions()
    const { find } = loadClient(form, { sessions: fake.sessions, remote: { workspaceFiles: fakeFiles({}).workspaceFiles }, 'remote:workspaceFiles': {} })
    fake.show('s-mom')
    for (const id of ['dsh-assisstant-board', 'dsh-assisstant-im', 'dsh-assisstant-settings']) {
      const View = find('conversation.view', id)
      const { container, unmount } = render(<View sessionId="s-mom" />)
      expect(container.firstElementChild?.classList.contains('dsa-view')).toBe(true)
      unmount()
    }
    const css = readFileSync(join(import.meta.dirname, '..', 'src', 'client', 'styles.css'), 'utf8')
    expect(css).toContain(":root[data-dsh-assisstant-session] [data-slot='conversation.session']:has(.dsa-view) ~ :has(> [data-slot='conversation.composer']) {\n  display: none;\n}")
  })

  it('highlights today, whichever day is chosen, and only in its own month', async () => {
    await openBoard({ 'schedule.json': SCHEDULE, 'profile.md': PROFILE })
    await screen.findByText('2026年12月')
    const current = () => screen.getAllByRole('gridcell').filter(cell => cell.getAttribute('aria-current') === 'date')
    expect(current().map(cell => cell.querySelector('.dsa-calendar-number')?.textContent)).toEqual(['7'])
    expect(current()[0]?.classList.contains('dsa-calendar-today')).toBe(true)
    const ninth = screen.getAllByRole('gridcell').find(cell => cell.textContent?.startsWith('9') && !(cell as HTMLButtonElement).disabled) as HTMLElement
    fireEvent.click(ninth)
    expect(ninth.getAttribute('aria-selected')).toBe('true')
    expect(current().map(cell => cell.querySelector('.dsa-calendar-number')?.textContent)).toEqual(['7'])
    fireEvent.click(screen.getByLabelText('上个月'))
    expect(current()).toEqual([])
    const css = readFileSync(join(import.meta.dirname, '..', 'src', 'client', 'styles.css'), 'utf8')
    expect(css).toContain('.dsa-calendar-today .dsa-calendar-number { font-weight: 700; color: #fff; background: var(--dsw-alias-state-business-primary, #4d6bfe); }')
  })

  it('goes back to last month, with what has passed, and no further either way than the twelve months', async () => {
    await openBoard({ 'schedule.json': SCHEDULE, 'profile.md': PROFILE })
    await screen.findByText('2026年12月')
    fireEvent.click(screen.getByLabelText('上个月'))
    expect(screen.getByText('2026年11月')).toBeTruthy()
    expect(screen.getByText('10:00 上个月的体检')).toBeTruthy()
    expect((screen.getByLabelText('上个月') as HTMLButtonElement).disabled).toBe(true)
    for (let step = 0; step < 11; step += 1) fireEvent.click(screen.getByLabelText('下个月'))
    expect(screen.getByText('2027年10月')).toBeTruthy()
    expect((screen.getByLabelText('下个月') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByText('今天'))
    expect(screen.getByText('2026年12月')).toBeTruthy()
  })

  it('shows a week, dates across and time down, and remembers the scale', async () => {
    const week = writeSchedule([
      { id: 'a1b2', title: '钢琴课', kind: '日程', repeat: { rule: { kind: 'weekly', weekdays: [3] }, time: '19:00' }, reminders: [] },
      { id: 'e5f6', title: '看牙医', kind: '日程', start: Date.parse('2026-12-10T01:30Z'), end: Date.parse('2026-12-10T02:30Z'), reminders: [{ id: 'r1c2', minutesBefore: 30, text: '提醒的话不画在周视图上', wechat: false }] },
      { id: 'k9m8', title: '组会', kind: '日程', start: Date.parse('2026-12-10T02:00Z'), end: Date.parse('2026-12-10T03:30Z'), reminders: [] },
      { id: 'p2q3', title: '回老家', kind: '日程', start: Date.parse('2026-12-11T16:00Z'), end: Date.parse('2026-12-14T15:59Z'), reminders: [] },
      { id: 'g7h8', title: '买新眼镜', kind: 'DDL', reminders: [] },
    ])
    await openBoard({ 'schedule.json': week, 'profile.md': PROFILE })
    await screen.findByText('2026年12月')
    fireEvent.click(screen.getByRole('tab', { name: '周' }))
    expect(localStorage.getItem('dsh-assisstant:board-scale')).toBe('week')
    expect(screen.getByText('12月7日 – 12月13日')).toBeTruthy()
    const heads = screen.getAllByRole('columnheader')
    expect(heads.map(head => head.textContent)).toEqual(['周一12/7', '周二12/8', '周三12/9', '周四12/10', '周五12/11', '周六12/12', '周日12/13'])
    expect(heads[0]?.getAttribute('aria-current')).toBe('date')
    // 09:30 and 10:00 overlap on Thursday, so they sit side by side; the trip spans Saturday and Sunday in the row above.
    const blocks = Array.from(document.querySelectorAll<HTMLElement>('.dsa-week-block'))
    const dentist = blocks.find(block => block.textContent?.includes('看牙医')) as HTMLElement
    const meeting = blocks.find(block => block.textContent?.includes('组会')) as HTMLElement
    expect(dentist.style.left).toBe('0%')
    expect(meeting.style.left).toBe('50%')
    expect(dentist.style.top).toBe(`${1.5 * 40}px`)
    expect(blocks.filter(block => block.textContent?.includes('钢琴课'))).toHaveLength(1)
    const trip = document.querySelector<HTMLElement>('.dsa-week-bar') as HTMLElement
    expect(trip.textContent).toContain('回老家')
    expect(trip.style.gridColumn).toBe('7 / 9')
    expect(screen.queryByText(/提醒的话不画在周视图上/u)).toBeNull()
    expect(screen.getByText('买新眼镜')).toBeTruthy()
    fireEvent.click(heads[3] as HTMLElement)
    expect(screen.getByText('12月10日 周四')).toBeTruthy()
    expect(screen.getByText('09:30–10:30 看牙医')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('上一周'))
    expect(screen.getByText('11月30日 – 12月6日')).toBeTruthy()
    // Last month's first is the window's first day: no week before the one holding it.
    for (let step = 0; step < 5; step += 1) fireEvent.click(screen.getByLabelText('上一周'))
    expect(screen.getByText('10月26日 – 11月1日')).toBeTruthy()
    expect((screen.getByLabelText('上一周') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByText('今天'))
    expect(screen.getByText('12月7日 – 12月13日')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: '月' }))
    expect(screen.getByText('2026年12月')).toBeTruthy()
  })

  it('explains a pending migration or an invalid task file instead of displaying an empty board', async () => {
    const { files } = await openBoard({ 'tasks.md': '待修复' })
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: '任务' })) })
    expect(screen.getByRole('alert').textContent).toContain('tasks.md')
    delete files.files['/w/.assistant/tasks.md']
    files.files['/w/.assistant/tasks.json'] = '{'
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(screen.getByRole('alert').textContent).toContain('tasks.json')
    files.files['/w/.assistant/tasks.json'] = TASKS
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('查一月去东京的机票')).toBeTruthy()
  })

  it('lists the tasks by status, retains legacy restore and delete actions without an archive button', async () => {
    const { mutations } = await openBoard({ 'tasks.json': TASKS, 'profile.md': PROFILE })
    fireEvent.click(await screen.findByRole('tab', { name: '任务' }))
    expect(screen.getByText('查一月去东京的机票')).toBeTruthy()
    expect(screen.getByText('比较三家航司的直飞价格。')).toBeTruthy()
    expect(screen.getByText('员工 session-w1 · 更新于 12/07 周一 11:05')).toBeTruthy()
    expect(screen.queryByText('旧的事')).toBeNull()
    const requests = () => mutations.flatMap(entry => entry.ops).filter(op => op.op === 'set' && op.path[0] === 'boardRequest').map(op => (op as { value: Record<string, unknown> }).value)
    expect(screen.queryByText('归档')).toBeNull()
    fireEvent.click(screen.getByText('已归档（1）'))
    expect(screen.getByText('旧的事')).toBeTruthy()
    fireEvent.click(screen.getByText('恢复'))
    expect(requests()[0]).toMatchObject({ action: 'unarchive', taskId: 'z9y8' })
    // Only finished tasks can be deleted, and deleting asks once more.
    expect(screen.getAllByText('删除')).toHaveLength(2)
    fireEvent.click(screen.getAllByText('删除')[0] as HTMLElement)
    expect(screen.getByText('删除任务「订酒店」？删除后找不回来。')).toBeTruthy()
    expect(requests()).toHaveLength(1)
    fireEvent.click(screen.getAllByText('删除')[0] as HTMLElement)
    expect(requests()[1]).toMatchObject({ action: 'delete', taskId: 'c7d8' })
    // The part shown is remembered in this browser.
    expect(localStorage.getItem('dsh-assisstant:board-part')).toBe('tasks')
  })

  it('opens a worker from its card, including late links, with separate actions and a balanced hub hold', async () => {
    const open = vi.fn()
    const release = vi.fn()
    const hold = vi.fn(() => release)
    const items = observable(new Map())
    await openBoard({ 'tasks.json': TASKS }, { sessionPanelActivities: { items, hold, register: () => () => undefined } })
    chooseTab('任务')
    await screen.findByText('订酒店')
    expect(hold).toHaveBeenCalledWith('s-mom')
    expect(screen.queryByRole('button', { name: /的员工对话/u })).toBeNull()
    act(() => items.set(new Map([['s-mom', new Map([['subagents', [{ id: 'session-w0', action: { kind: 'goto', onClick: open } }]]])]])))
    fireEvent.click(screen.getByRole('button', { name: '查看「订酒店」的员工对话' }))
    fireEvent.click(screen.getByText(/员工 session-w0/u))
    fireEvent.click(screen.getByText('删除'))
    fireEvent.click(screen.getByText('取消'))
    expect(open).toHaveBeenCalledTimes(2)
    act(() => items.set(new Map()))
    expect(screen.queryByRole('button', { name: /的员工对话/u })).toBeNull()
    chooseTab('日程')
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('offers 忽视 only on a failed task and refreshes it into Done with the original error', async () => {
    const error = { id: 'err1', title: '获取能力', worker: 'session-w2', at: Date.parse('2026-12-07T03:00Z'), detail: '错误：HTTP 403' }
    const { mutations, files } = await openBoard({ 'tasks.json': writeTasks([...parseTasks(TASKS), { ...error, status: 'error' }]), 'profile.md': PROFILE })
    fireEvent.click(await screen.findByRole('tab', { name: '任务' }))
    const button = screen.getByRole('button', { name: '忽视' })
    expect(button.closest('.dsa-task-error')?.textContent).toContain('获取能力')
    files.files['/w/.assistant/tasks.json'] = writeTasks([...parseTasks(TASKS), { ...error, status: 'done', ignored: true }])
    fireEvent.click(button)
    expect(mutations.at(-1)?.ops[0]).toMatchObject({ path: ['boardRequest'], value: { personId: 'mom', action: 'ignore', taskId: 'err1' } })
    expect((await screen.findByText('已忽视')).closest('.dsa-task-done')?.textContent).toContain('错误：HTTP 403')
    expect(screen.queryByRole('button', { name: '忽视' })).toBeNull()
  })

  it('reads the files again while it is open', async () => {
    const { files } = await openBoard({ 'profile.md': PROFILE })
    fireEvent.click(await screen.findByRole('tab', { name: '任务' }))
    expect(screen.getByText('还没有任务。助理把事情交给员工时，会记在这里。')).toBeTruthy()
    files.files['/w/.assistant/tasks.json'] = TASKS
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(await screen.findByText('查一月去东京的机票')).toBeTruthy()
  })

  it('says so when the workspace cannot be read', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    const { form } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const fake = fakeSessions()
    const { find } = loadClient(form, {
      sessions: fake.sessions,
      remote: { workspaceFiles: { read: async () => ({ ok: false, error: { code: 'workspace-file/outside-workspace', message: 'not allowed' } }) } },
      'remote:workspaceFiles': {},
    })
    fake.show('s-mom')
    const Board = find('conversation.view', 'dsh-assisstant-board')
    render(<Board sessionId="s-mom" />)
    expect(await screen.findByText('读不到工作区里的文件。原因：not allowed')).toBeTruthy()
  })
})

describe('the tasks in the host\'s Session panel', () => {
  const TASKS = writeTasks([
    { id: 'a1b2', title: '查一月去东京的机票', worker: 'session-worker-0001', status: 'working', at: Date.parse('2026-12-07T03:05Z'), detail: '比较三家航司的直飞价格。' },
    { id: 'b2c3', title: '比较保险', worker: 'session-w4', status: 'working', at: Date.parse('2026-12-07T03:01Z'), detail: '' },
    { id: 'e1e2', title: '下载发票', worker: 'session-w2', status: 'error', at: Date.parse('2026-12-07T02:00Z'), detail: 'Error: 403' },
    { id: 'k3f9', title: '整理十二月账单', status: 'todo', at: Date.parse('2026-12-07T03:00Z'), detail: '' },
    { id: 'c7d8', title: '订酒店', worker: 'session-w0', status: 'done', at: Date.parse('2026-12-06T09:00Z'), detail: '' },
    { id: 'z9y8', title: '旧的事', status: 'archived', at: Date.parse('2026-11-20T09:00Z'), detail: '' },
  ])

  type Observed = { getSnapshot(): readonly PanelActivityItem[]; subscribe(listener: () => void): () => void }
  type Activity = { id: string; order: number; showOnIsland: boolean; title: () => string; observe: (sessionId: string) => Observed }
  type WorkerRow = Pick<PanelActivityItem, 'id' | 'action'>
  const sections = (workers: WorkerRow[]) => new Map([['subagents', workers]])

  afterEach(() => { vi.useRealTimers() })

  /** @returns the sections the client registered, by id, and the files they read. */
  function panel(initial: Record<string, string>) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { form } = fakeForm({ people: [{ id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom' }] })
    const files = fakeFiles(Object.fromEntries(Object.entries(initial).map(([name, text]) => [`/w/.assistant/${name}`, text])))
    const registered: Activity[] = []
    const items = observable(new Map<string, ReturnType<typeof sections>>())
    const stopLinks = vi.fn()
    const subscribe = vi.fn((listener: () => void) => {
      const off = items.subscribe(listener)
      return () => { off(); stopLinks() }
    })
    const fake = fakeSessions()
    const { find } = loadClient(form, {
      sessions: fake.sessions,
      remote: { workspaceFiles: files.workspaceFiles },
      'remote:workspaceFiles': {},
      sessionPanelActivities: {
        items: { getSnapshot: items.getSnapshot, subscribe },
        register: (activity: Activity) => { registered.push(activity); return () => { registered.splice(registered.indexOf(activity), 1) } },
      },
    })
    fake.show('s-mom')
    return { registered, files, items, subscribe, stopLinks, find }
  }

  /** @returns each section observed for one session and subscribed, by its status. */
  function observeAll(registered: readonly Activity[], sessionId: string) {
    const observed = Object.fromEntries(registered.map(activity => [activity.id.replace('dsh-assisstant-tasks-', ''), activity.observe(sessionId)])) as Record<string, Observed>
    const stops = Object.values(observed).map(each => each.subscribe(() => undefined))
    return { observed, stop: () => { for (const stop of stops) stop() } }
  }

  it('is one section for each of the board\'s statuses, in its order, right above the host\'s subagents (order 200) and off the header\'s island', () => {
    const { registered } = panel({})
    expect(registered.map(activity => [activity.id, activity.order, activity.title()])).toEqual([
      ['dsh-assisstant-tasks-working', 190, '工作中的任务'],
      ['dsh-assisstant-tasks-todo', 191, '未开始的任务'],
      ['dsh-assisstant-tasks-error', 192, '报错的任务'],
      ['dsh-assisstant-tasks-done', 193, '已完成的任务'],
    ])
    expect(registered.every(activity => activity.showOnIsland === false)).toBe(true)
  })

  it('shares a single task poll across the mounted board and all sidebar sections', async () => {
    const { registered, files, find } = panel({ 'tasks.json': TASKS })
    const { stop } = observeAll(registered, 's-mom')
    const Board = find('conversation.view', 'dsh-assisstant-board')
    const ui = render(<Board sessionId="s-mom" />)
    await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
    expect(files.reads.filter(name => name.endsWith('tasks.json'))).toHaveLength(3)
    ui.unmount()
    stop()
    const reads = files.reads.length
    await vi.advanceTimersByTimeAsync(10000)
    expect(files.reads).toHaveLength(reads)
  })

  it('puts each task in its status\'s section, archived ones in none, from one reading of the file', async () => {
    const { registered, files } = panel({ 'tasks.json': TASKS })
    const { observed } = observeAll(registered, 's-mom')
    await vi.waitFor(() => { expect(observed.working?.getSnapshot()).toHaveLength(2) })
    expect(files.reads).toEqual(['s-mom:/w/.assistant/tasks.json'])
    const ids = (status: string) => observed[status]?.getSnapshot().map(item => item.id)
    expect([ids('working'), ids('todo'), ids('error'), ids('done')]).toEqual([['a1b2', 'b2c3'], ['k3f9'], ['e1e2'], ['c7d8']])
    expect(observed.working?.getSnapshot()[0]).toEqual({
      id: 'a1b2',
      status: 'running',
      text: '查一月去东京的机票',
      time: Date.parse('2026-12-07T03:05Z'),
      details: { title: '查一月去东京的机票', statusText: '工作中', description: ['比较三家航司的直飞价格。', '员工 session-worker…'] },
    })
    expect(observed.todo?.getSnapshot()[0]).toMatchObject({ status: 'waiting', time: null, details: { statusText: '未开始', description: [] } })
    expect(observed.error?.getSnapshot()[0]).toMatchObject({ status: 'failed', details: { statusText: '报错', description: ['Error: 403', '员工 session-w2'] } })
    expect(observed.done?.getSnapshot()[0]).toMatchObject({ status: 'done', details: { statusText: '完成' } })
  })

  it('opens the worker through its native action, matching the full id within this assistant only', async () => {
    const { registered, items, subscribe, stopLinks } = panel({ 'tasks.json': TASKS.replace('比较保险', '查一月去东京的机票') })
    const open = vi.fn()
    const worker = (id: string): WorkerRow => ({ id, action: { kind: 'goto', onClick: () => open(id) } })
    items.set(new Map([
      ['s-other', sections([worker('session-w4')])],
      ['s-mom', sections([worker('session-worker-0002'), worker('session-w2'), worker('session-worker-0001'), worker('session-w0')])],
    ]))
    const { observed, stop } = observeAll(registered, 's-mom')
    await vi.waitFor(() => { expect(observed.working.getSnapshot()).toHaveLength(2) })
    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(observed.working.getSnapshot()[1].action).toBeUndefined()
    expect(observed.todo.getSnapshot()[0].action).toBeUndefined()
    expect(open).not.toHaveBeenCalled()
    for (const status of ['working', 'error', 'done']) {
      const action = observed[status].getSnapshot()[0].action
      expect(action?.kind).toBe('goto')
      if (action?.kind === 'goto') action.onClick()
    }
    expect(open.mock.calls).toEqual([['session-worker-0001'], ['session-w2'], ['session-w0']])
    stop()
    expect(stopLinks).toHaveBeenCalledTimes(1)
  })

  it('follows late and removed worker links, ignoring timing changes, expand actions and its own notifications', async () => {
    const { registered, items, files } = panel({ 'tasks.json': TASKS })
    const { observed, stop } = observeAll(registered, 's-mom')
    await vi.waitFor(() => { expect(observed.working.getSnapshot()).toHaveLength(2) })
    const changed = vi.fn()
    const off = observed.working.subscribe(changed)
    const onClick = vi.fn()
    const update = () => items.set(new Map([['s-mom', sections([
      { id: 'session-worker-0001', action: { kind: 'goto', onClick } },
      { id: 'session-w4', action: { kind: 'expand' } },
    ])]]))
    update()
    const linked = observed.working.getSnapshot()
    expect(linked[0].action).toEqual({ kind: 'goto', onClick })
    expect(linked[1].action).toBeUndefined()
    update()
    items.set(new Map(items.getSnapshot()))
    expect(observed.working.getSnapshot()).toBe(linked)
    expect(changed).toHaveBeenCalledTimes(1)
    items.set(new Map())
    expect(observed.working.getSnapshot()[0].action).toBeUndefined()
    expect(changed).toHaveBeenCalledTimes(2)
    expect(files.reads).toHaveLength(1)
    off()
    stop()
  })

  it('does not attach a worker listener if the panel closed before the file arrived', async () => {
    const { registered, subscribe } = panel({ 'tasks.json': TASKS })
    observeAll(registered, 's-mom').stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('follows the file while the panel holds the session, and stops reading when it lets go', async () => {
    const { registered, files } = panel({ 'tasks.json': TASKS })
    const { observed, stop } = observeAll(registered, 's-mom')
    await vi.waitFor(() => { expect(observed.working?.getSnapshot()).toHaveLength(2) })
    const before = observed.working?.getSnapshot()
    await vi.advanceTimersByTimeAsync(5000)
    expect(observed.working?.getSnapshot()).toBe(before)
    expect(files.reads).toHaveLength(2)
    files.files['/w/.assistant/tasks.json'] = writeTasks([{ id: 'n1n2', title: '新的活', status: 'working', at: Date.parse('2026-12-07T04:00Z'), detail: '' }])
    await vi.advanceTimersByTimeAsync(5000)
    expect(observed.working?.getSnapshot().map(item => item.id)).toEqual(['n1n2'])
    expect(observed.done?.getSnapshot()).toEqual([])
    stop()
    const reads = files.reads.length
    await vi.advanceTimersByTimeAsync(20000)
    expect(files.reads).toHaveLength(reads)
  })

  it('reports nothing for any other session, or before there is a task, so the panel draws no section', async () => {
    const { registered, files } = panel({})
    const other = observeAll(registered, 's-someone-else').observed
    const mine = observeAll(registered, 's-mom').observed
    await vi.advanceTimersByTimeAsync(5000)
    for (const each of [...Object.values(other), ...Object.values(mine)]) expect(each.getSnapshot()).toEqual([])
    expect(files.reads.every(read => read.startsWith('s-mom:'))).toBe(true)
  })
})
