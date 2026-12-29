/**
 * The task board's file, the conversation's edits of it, and the user's requests from the board.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { legacyTasks } from '../src/host/task-migration.ts'
import { BoardRequests } from '../src/host/board.ts'
import { boardAction, editTasks, followWorker, openTasksText } from '../src/host/records/tasks.ts'
import type { WorkState } from '../src/host/records/tasks.ts'
import { RecordStore } from '../src/host/records/store.ts'
import { recordTools } from '../src/host/records/tools.ts'
import { startLines } from '../src/host/unfinished.ts'
import { recordToolTitle } from '../src/shared/record-tools.ts'
import { DEFAULTS, readBoardRequest } from '../src/shared/settings.ts'
import type { Person } from '../src/shared/settings.ts'
import { MAX_TASK_DETAIL, newTaskId, parseTasks, taskDetail, taskTitle, writeTasks } from '../src/shared/tasks.ts'
import type { Task } from '../src/shared/tasks.ts'
import { own } from './helpers.ts'

const NOW = Date.parse('2026-12-07T15:00:00Z')

const LEGACY = `# 任务

> 助理维护：交给员工的工作。已完成的任务按助理设置保留，也可以在「任务看板」里删除。

## 工作中

- [#a1b2] 查一月去东京的机票 · 员工 session-w1 · 更新 2026-12-07T10:05Z
  比较三家航司 1 月 10 日前后的直飞价格。
  先看全日空。

## 未开始

- [#k3f9] 整理十二月账单 · 更新 2026-12-07T10:00Z

## 报错

## 已完成

- [#c7d8] 订酒店 · 员工 session-w0 · 完成 2026-12-06T09:00Z
  订好了新宿的酒店。

## 已归档

- [#z9y8] 旧的事 · 完成 2026-11-20T09:00Z
`

const FILE = writeTasks(legacyTasks(LEGACY))

/** @returns a number source that walks through the given values. */
function sequence(...values: number[]): () => number {
  let index = 0
  return () => values[index++ % values.length] as number
}

describe('tasks.json', () => {
  it('reads every section, with workers and details', () => {
    const tasks = parseTasks(FILE)
    expect(tasks.map(task => [task.id, task.status])).toEqual([['a1b2', 'working'], ['k3f9', 'todo'], ['c7d8', 'done'], ['z9y8', 'archived']])
    expect(tasks[0]).toEqual({ id: 'a1b2', title: '查一月去东京的机票', status: 'working', worker: 'session-w1', detail: '比较三家航司 1 月 10 日前后的直飞价格。\n先看全日空。', at: Date.parse('2026-12-07T10:05:00Z') })
    expect(tasks[1]?.worker).toBeUndefined()
    expect(tasks[1]?.detail).toBe('')
  })

  it('writes what it reads back the same', () => {
    expect(writeTasks(parseTasks(FILE))).toBe(FILE)
  })

  it('imports earlier worker names and preserves the full precision of new timestamps', () => {
    const old = LEGACY.replaceAll(' · 员工 ', ' · 小帮手 ').replace('交给员工的工作', '交给小帮手的工作')
    expect(legacyTasks(old)).toEqual(parseTasks(FILE))
    expect(JSON.parse(FILE)).toEqual({ version: 1, items: parseTasks(FILE) })
    const current = { ...parseTasks(FILE)[0]!, at: NOW + 999, title: '查 · 机票' }
    expect(parseTasks(writeTasks([current]))).toEqual([current])
  })

  it('refuses to overwrite malformed data, newer versions, unknown fields or duplicate ids', () => {
    const task = parseTasks(FILE)[0]!
    for (const text of ['{', '', LEGACY, JSON.stringify({ version: 2, items: [] }),
      ...[[task, task], [{ ...task, status: 'stale' }], [{ ...task, newField: 1 }], [{ ...task, at: null }]]
        .map(items => JSON.stringify({ version: 1, items }))]) {
      expect(parseTasks(text)).toEqual([])
      expect(() => editTasks(text, { action: 'add', title: 'new' }, NOW)).toThrow(/tasks.json/u)
      expect(() => boardAction(text, 'delete', task.id)).toThrow(/tasks.json/u)
    }
    expect(parseTasks(undefined)).toEqual([])
  })

  it('puts the newest first in each section', () => {
    const task = (id: string, at: number): Task => ({ id, title: id, status: 'todo', detail: '', at })
    const text = writeTasks([task('old1', 1_000_000), task('new1', 2_000_000)])
    expect(text.indexOf('new1')).toBeLessThan(text.indexOf('old1'))
  })

  it('keeps titles on one line including punctuation, and details within their limit', () => {
    expect(taskTitle('  查 · 机票\n下周 ')).toBe('查 · 机票 下周')
    expect(taskDetail('  第一行 \n\n  第二行\n')).toBe('第一行\n第二行')
    const long = taskDetail('字'.repeat(MAX_TASK_DETAIL + 50))
    expect([...long]).toHaveLength(MAX_TASK_DETAIL)
    expect(long.endsWith('…')).toBe(true)
  })

  it('gives a new id that is not taken', () => {
    expect(newTaskId(new Set(), () => 0)).toBe('0000')
    expect(newTaskId(new Set(['0000']), sequence(0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5))).toBe('iiii')
  })
})

describe('the assistant\'s edits', () => {
  it('adds a planned task, and a working one when it names its worker', () => {
    const planned = editTasks(undefined, { action: 'add', title: '整理账单' }, NOW, () => 0)
    expect(planned.ok && planned.task).toMatchObject({ id: '0000', status: 'todo', title: '整理账单', at: NOW })
    const handed = editTasks(planned.ok ? planned.text : '', { action: 'add', title: '查机票', worker: 'session-w1', detail: '比较价格' }, NOW, sequence(0.5))
    expect(handed.ok && handed.task).toMatchObject({ status: 'working', worker: 'session-w1', detail: '比较价格' })
    expect(handed.ok && parseTasks(handed.text)).toHaveLength(2)
    expect(editTasks(undefined, { action: 'add', title: ' ' }, NOW)).toEqual({ ok: false, message: 'A new task needs a title.' })
  })

  it('changes a task found by its id or title, keeping what is not given', () => {
    const byId = editTasks(FILE, { action: 'change', match: '#K3F9', worker: 'session-w2' }, NOW)
    expect(byId.ok && byId.task).toMatchObject({ id: 'k3f9', title: '整理十二月账单', status: 'working', worker: 'session-w2', at: NOW })
    const byTitle = editTasks(FILE, { action: 'change', match: '东京', detail: '最便宜的是 1 月 9 日的全日空。' }, NOW)
    expect(byTitle.ok && byTitle.task).toMatchObject({ id: 'a1b2', status: 'working', worker: 'session-w1', detail: '最便宜的是 1 月 9 日的全日空。' })
    // Without its worker a working task is not worked on any more.
    const cleared = editTasks(FILE, { action: 'change', match: 'a1b2', worker: '' }, NOW)
    expect(cleared.ok && cleared.task).toMatchObject({ status: 'todo' })
    expect(cleared.ok && cleared.task.worker).toBeUndefined()
  })

  it('gives a task the state its worker is already in, and lets the assistant set only todo', () => {
    const states: Record<string, WorkState> = { 'session-done': { status: 'done' }, 'session-bad': { status: 'error', note: '员工出错了，没有做完。' } }
    const stateOf = (worker: string) => states[worker]
    const late = editTasks(FILE, { action: 'add', title: '订酒店', worker: 'session-done' }, NOW, () => 0.9, stateOf)
    expect(late.ok && late.task.status).toBe('done')
    const failed = editTasks(FILE, { action: 'change', match: 'k3f9', worker: 'session-bad', detail: '整理账单' }, NOW, undefined, stateOf)
    expect(failed.ok && failed.task).toMatchObject({ status: 'error', detail: '整理账单\n错误：员工出错了，没有做完。' })
    expect(failed.ok && parseTasks(failed.text).find(task => task.id === 'k3f9')).toEqual(failed.ok && failed.task)
    const back = editTasks(failed.ok ? failed.text : '', { action: 'change', match: 'k3f9', status: 'todo' }, NOW)
    expect(back.ok && back.task.status).toBe('todo')
  })

  it('says which tasks a match could mean, and when none', () => {
    const several = editTasks(FILE, { action: 'change', match: '的', detail: 'x' }, NOW)
    expect(several.ok).toBe(false)
    expect(!several.ok && several.message).toContain('Several tasks match')
    const none = editTasks(FILE, { action: 'remove', match: '不存在' }, NOW)
    expect(!none.ok && none.message).toContain('No task matches "不存在". There are: #a1b2')
  })

  it('leaves done and failed tasks for the user to archive or delete, and archived ones alone', () => {
    expect(editTasks(FILE, { action: 'remove', match: 'c7d8' }, NOW)).toMatchObject({ ok: false })
    const withError = writeTasks(parseTasks(FILE).map(task => (task.id === 'c7d8' ? { ...task, status: 'error' as const } : task)))
    expect(editTasks(withError, { action: 'remove', match: 'c7d8' }, NOW)).toMatchObject({ ok: false })
    expect(editTasks(FILE, { action: 'change', match: 'z9y8', status: 'todo' }, NOW)).toMatchObject({ ok: false })
    expect(editTasks(FILE, { action: 'remove', match: 'z9y8' }, NOW)).toMatchObject({ ok: false })
    const renamed = editTasks(FILE, { action: 'change', match: 'c7d8', title: '酒店预订' }, NOW)
    expect(renamed.ok && renamed.task.at).toBe(Date.parse('2026-12-06T09:00Z'))
    // Handing a done task to a worker again opens it again.
    const reopened = editTasks(FILE, { action: 'change', match: 'c7d8', worker: 'session-w9' }, NOW)
    expect(reopened.ok && reopened.task.status).toBe('working')
    const dropped = editTasks(FILE, { action: 'remove', match: 'k3f9' }, NOW)
    expect(dropped.ok && parseTasks(dropped.text).map(task => task.id)).toEqual(['a1b2', 'c7d8', 'z9y8'])
  })

  it('lists what is open for the model, and how many are done', () => {
    expect(openTasksText(undefined)).toBe('No task on the board is open.')
    const text = openTasksText(FILE)
    expect(text).toContain('- #a1b2 working "查一月去东京的机票" (worker session-w1)')
    expect(text).toContain('- #k3f9 todo "整理十二月账单"')
    expect(text).not.toContain('订酒店')
    expect(text).toContain('1 done task stays on the board.')
    const withError = writeTasks(parseTasks(FILE).map(task => (task.id === 'c7d8' ? { ...task, status: 'error' as const, detail: '订新宿的酒店\n错误：员工被中途停下了，没有做完。' } : task)))
    expect(openTasksText(withError)).toContain('Failed (retry with a new worker, or tell the user; the user may dismiss them):\n- #c7d8 error "订酒店" (worker session-w0): 员工被中途停下了，没有做完。')
  })

  it('moves a task with its worker, keeping one reason at the end of its detail', () => {
    const task: Task = { id: 'a1b2', title: '查机票', status: 'working', worker: 'w1', detail: '比较价格\n错误：旧的原因', at: 0 }
    expect(followWorker(task, { status: 'error', note: '新的原因' }, NOW)).toEqual({ ...task, status: 'error', detail: '比较价格\n错误：新的原因', at: NOW })
    expect(followWorker(task, { status: 'done' }, NOW)).toEqual({ ...task, status: 'done', detail: '比较价格', at: NOW })
    const long = followWorker({ ...task, detail: '字'.repeat(MAX_TASK_DETAIL) }, { status: 'error', note: '原因' }, NOW)
    expect([...long.detail]).toHaveLength(MAX_TASK_DETAIL)
    expect(long.detail.endsWith('\n错误：原因')).toBe(true)
  })
})

describe('the user\'s requests from the board', () => {
  it('ignores only failures and keeps the worker and error in Done through archive and restore', () => {
    const request = { personId: 'p1', action: 'ignore', taskId: 'c7d8', nonce: 'n1' }
    expect(readBoardRequest(request)).toEqual(request)
    for (const id of ['a1b2', 'k3f9', 'c7d8', 'z9y8']) expect(boardAction(FILE, 'ignore', id)).toBeUndefined()
    const failed = writeTasks(parseTasks(FILE).map(task => task.id === 'c7d8' ? { ...task, status: 'error' as const, detail: '错误：HTTP 403' } : task))
    const done = boardAction(failed, 'ignore', 'c7d8', NOW)
    const expected = { status: 'done', ignored: true, worker: 'session-w0', detail: '错误：HTTP 403', at: NOW }
    expect(parseTasks(done).find(task => task.id === 'c7d8')).toMatchObject(expected)
    expect(openTasksText(done)).not.toContain('HTTP 403')
    expect(boardAction(done, 'ignore', 'c7d8')).toBeUndefined()
    const restored = boardAction(boardAction(done, 'archive', 'c7d8'), 'unarchive', 'c7d8')
    expect(parseTasks(restored).find(task => task.id === 'c7d8')).toMatchObject(expected)
    expect(editTasks(restored, { action: 'change', match: 'c7d8', status: 'todo' }, NOW)).toMatchObject({ ok: false })
  })

  it('archives a failed task and restores it among the failed', () => {
    const withError = writeTasks(parseTasks(FILE).map(task => (task.id === 'c7d8' ? { ...task, status: 'error' as const } : task)))
    const archived = boardAction(withError, 'archive', 'c7d8')
    expect(parseTasks(archived).find(task => task.id === 'c7d8')).toMatchObject({ status: 'archived', failed: true })
    expect(parseTasks(boardAction(archived, 'unarchive', 'c7d8')).find(task => task.id === 'c7d8')?.status).toBe('error')
  })

  it('archives only what is done, restores only what is archived, and deletes anything', () => {
    const archived = boardAction(FILE, 'archive', 'c7d8')
    expect(parseTasks(archived).find(task => task.id === 'c7d8')?.status).toBe('archived')
    expect(boardAction(FILE, 'archive', 'a1b2')).toBeUndefined()
    expect(parseTasks(boardAction(FILE, 'unarchive', 'z9y8')).find(task => task.id === 'z9y8')?.status).toBe('done')
    expect(boardAction(FILE, 'unarchive', 'c7d8')).toBeUndefined()
    expect(parseTasks(boardAction(FILE, 'delete', 'a1b2')).map(task => task.id)).toEqual(['k3f9', 'c7d8', 'z9y8'])
    expect(boardAction(FILE, 'delete', 'none')).toBeUndefined()
  })

  it('are read only when well formed', () => {
    expect(readBoardRequest({ personId: 'p1', action: 'archive', taskId: 'c7d8', nonce: 'n1' })).toEqual({ personId: 'p1', action: 'archive', taskId: 'c7d8', nonce: 'n1' })
    expect(readBoardRequest({ personId: 'p1', action: 'move', taskId: 'c7d8', nonce: 'n1' })).toBeUndefined()
    expect(readBoardRequest({ personId: 'p1', action: 'delete', nonce: 'n1' })).toBeUndefined()
    expect(readBoardRequest('archive')).toBeUndefined()
  })

  it('are carried out once each, never one that was there at start', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsa-board-'))
    writeFileSync(own(cwd, 'tasks.json'), FILE)
    const people: Person[] = [{ id: 'p1', name: '阿福', cwd }]
    const warnings: string[] = []
    const board = new BoardRequests({ people: () => people, warn: (message) => { warnings.push(message) } })
    const statusOf = (id: string) => parseTasks(readFileSync(own(cwd, 'tasks.json'), 'utf8')).find(task => task.id === id)?.status
    board.seen({ personId: 'p1', action: 'delete', taskId: 'c7d8', nonce: 'old' })
    board.handle({ personId: 'p1', action: 'delete', taskId: 'c7d8', nonce: 'old' })
    expect(statusOf('c7d8')).toBe('done')
    board.handle({ personId: 'p1', action: 'archive', taskId: 'c7d8', nonce: 'n1' })
    expect(statusOf('c7d8')).toBe('archived')
    board.handle({ personId: 'p1', action: 'unarchive', taskId: 'c7d8', nonce: 'n2' })
    board.handle({ personId: 'p1', action: 'unarchive', taskId: 'c7d8', nonce: 'n2' })
    expect(statusOf('c7d8')).toBe('done')
    board.handle({ personId: 'nobody', action: 'delete', taskId: 'c7d8', nonce: 'n3' })
    expect(statusOf('c7d8')).toBe('done')
    expect(warnings).toHaveLength(1)
  })
})

describe('task_set', () => {
  type Tool = { name: string; execute(args: unknown, exec: unknown): Promise<{ ok: boolean; message: string }>; presentCall?(args: Record<string, unknown>): { title: string } }
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }) })
  afterEach(() => { vi.useRealTimers() })

  const setup = (role: 'assistant' | 'worker' = 'assistant') => {
    const root = mkdtempSync(join(tmpdir(), 'dsa-task-set-'))
    const tools = recordTools(role, {
      target: () => ({ store: new RecordStore(root), zone: 'Asia/Shanghai', assistant: { reminderLeadMinutes: 30, quietStart: '', quietEnd: '' } }),
      settings: () => DEFAULTS as never,
      workState: worker => (worker === 'session-done' ? { status: 'done' } : undefined),
    }) as Tool[]
    return { root, tools, tool: tools.find(tool => tool.name === 'task_set') }
  }

  it('belongs to the conversation alone', () => {
    expect(setup().tool).toBeDefined()
    expect(setup('worker').tool).toBeUndefined()
  })

  it('writes tasks.json in the workspace and says what is open', async () => {
    const { root, tool } = setup()
    const added = await (tool as Tool).execute({ action: 'add', title: '查机票', worker: 'session-w1', detail: '比较三家' }, {})
    expect(added.ok).toBe(true)
    expect(added.message).toMatch(/^Added: #[a-z0-9]{4} working "查机票" \(worker session-w1\)\. Open on the board:/u)
    const file = readFileSync(join(root, 'tasks.json'), 'utf8')
    expect(JSON.parse(file).items[0]).toMatchObject({ title: '查机票', status: 'working', worker: 'session-w1', at: NOW, detail: '比较三家' })
    // A worker the host has already seen finish leaves its task done at once.
    const late = await (tool as Tool).execute({ action: 'add', title: '订酒店', worker: 'session-done' }, {})
    expect(late.message).toMatch(/^Added: #[a-z0-9]{4} done "订酒店"/u)
    expect(late.message).toContain('1 done task stays on the board.')
    expect((await (tool as Tool).execute({ action: 'remove', match: '订酒店' }, {})).ok).toBe(false)
    expect((await (tool as Tool).execute({ action: 'remove', match: '查机票' }, {})).ok).toBe(true)
  })

  it('titles its card with the task', () => {
    expect(recordToolTitle('task_set', { action: 'add', title: '查机票' })).toBe('更新任务看板：查机票')
    expect(recordToolTitle('task_set', { action: 'change', match: '#a1b2' })).toBe('更新任务看板：#a1b2')
  })
})

describe('the note after a start of the app', () => {
  it('names the tasks the board still marks as working', () => {
    const text = startLines({ own: false, workers: [], working: ['#a1b2 working "查机票" (worker session-w1)'] }, 'Asia/Shanghai', '[silent]').join('\n')
    expect(text).toContain('Your task board still marks these as working: #a1b2 working "查机票" (worker session-w1). A worker you wake moves its task by itself')
    expect(text).toContain('`task_set`')
    expect(startLines({ own: false, workers: [] }, 'Asia/Shanghai', '[silent]').join('\n')).not.toContain('task board')
  })
})
