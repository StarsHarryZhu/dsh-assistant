/**
 * The task board's file, the conversation's edits of it, and the user's requests from the board.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoardRequests } from '../src/host/board.ts'
import { boardAction, editTasks, openTasksText } from '../src/host/records/tasks.ts'
import { RecordStore } from '../src/host/records/store.ts'
import { recordTools } from '../src/host/records/tools.ts'
import { startLines } from '../src/host/unfinished.ts'
import { recordToolTitle } from '../src/shared/record-tools.ts'
import { DEFAULTS, readBoardRequest } from '../src/shared/settings.ts'
import type { Person } from '../src/shared/settings.ts'
import { MAX_TASK_DETAIL, newTaskId, parseTasks, taskDetail, taskTitle, writeTasks } from '../src/shared/tasks.ts'
import type { Task } from '../src/shared/tasks.ts'

const NOW = Date.parse('2026-12-07T15:00:00Z')

const FILE = `# 任务

> 助理维护：交给员工的工作。已完成的任务可以在「任务看板」里归档或删除。

## 工作中

- [#a1b2] 查一月去东京的机票 · 员工 session-w1 · 更新 2026-12-07T10:05Z
  比较三家航司 1 月 10 日前后的直飞价格。
  先看全日空。

## 未开始

- [#k3f9] 整理十二月账单 · 更新 2026-12-07T10:00Z

## 已完成

- [#c7d8] 订酒店 · 员工 session-w0 · 完成 2026-12-06T09:00Z
  订好了新宿的酒店。

## 已归档

- [#z9y8] 旧的事 · 完成 2026-11-20T09:00Z
`

/** @returns a number source that walks through the given values. */
function sequence(...values: number[]): () => number {
  let index = 0
  return () => values[index++ % values.length] as number
}

describe('tasks.md', () => {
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

  it('reads the 小帮手 that earlier versions wrote for 员工, and writes 员工', () => {
    const old = FILE.replaceAll(' · 员工 ', ' · 小帮手 ').replace('交给员工的工作', '交给小帮手的工作')
    expect(parseTasks(old)).toEqual(parseTasks(FILE))
    expect(writeTasks(parseTasks(old))).toBe(FILE)
  })

  it('skips what is not a task, a task outside a section, and a repeated id', () => {
    const text = '- [#aaaa] 不在任何一节 · 更新 2026-12-07T10:00Z\n## 工作中\n- [#bbbb] 好的 · 更新 2026-12-07T10:00Z\n- [#bbbb] 重复的 · 更新 2026-12-07T10:00Z\n  不属于任何任务\n- 随手写的一行\n- [#cccc] 时间不对 · 更新 明天\n## 别的\n- [#dddd] 别的节 · 更新 2026-12-07T10:00Z\n'
    expect(parseTasks(text).map(task => task.title)).toEqual(['好的'])
    expect(parseTasks(text)[0]?.detail).toBe('')
    expect(parseTasks(undefined)).toEqual([])
  })

  it('puts the newest first in each section', () => {
    const task = (id: string, at: number): Task => ({ id, title: id, status: 'todo', detail: '', at })
    const text = writeTasks([task('old1', 1_000_000), task('new1', 2_000_000)])
    expect(text.indexOf('new1')).toBeLessThan(text.indexOf('old1'))
  })

  it('keeps titles on one line without the field separator, and details within their limit', () => {
    expect(taskTitle('  查 · 机票\n下周 ')).toBe('查 - 机票 下周')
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

describe('the conversation\'s edits', () => {
  it('adds a planned task, and a working one when it names its worker', () => {
    const planned = editTasks(undefined, { action: 'add', title: '整理账单' }, NOW, () => 0)
    expect(planned.ok && planned.task).toMatchObject({ id: '0000', status: 'todo', title: '整理账单', at: NOW })
    const handed = editTasks(planned.ok ? planned.text : '', { action: 'add', title: '查机票', worker: 'session-w1', detail: '比较价格' }, NOW, sequence(0.5))
    expect(handed.ok && handed.task).toMatchObject({ status: 'working', worker: 'session-w1', detail: '比较价格' })
    expect(handed.ok && parseTasks(handed.text)).toHaveLength(2)
    expect(editTasks(undefined, { action: 'add', title: ' ' }, NOW)).toEqual({ ok: false, message: 'A new task needs a title.' })
  })

  it('changes a task found by its id or title, keeping what is not given', () => {
    const byId = editTasks(FILE, { action: 'change', match: '#K3F9', status: 'working', worker: 'session-w2' }, NOW)
    expect(byId.ok && byId.task).toMatchObject({ id: 'k3f9', title: '整理十二月账单', status: 'working', worker: 'session-w2', at: NOW })
    const byTitle = editTasks(FILE, { action: 'change', match: '东京', status: 'done', detail: '最便宜的是 1 月 9 日的全日空。' }, NOW)
    expect(byTitle.ok && byTitle.task).toMatchObject({ id: 'a1b2', status: 'done', worker: 'session-w1', detail: '最便宜的是 1 月 9 日的全日空。' })
    const cleared = editTasks(FILE, { action: 'change', match: 'a1b2', worker: '' }, NOW)
    expect(cleared.ok && cleared.task.worker).toBeUndefined()
  })

  it('says which tasks a match could mean, and when none', () => {
    const several = editTasks(FILE, { action: 'change', match: '的', status: 'done' }, NOW)
    expect(several.ok).toBe(false)
    expect(!several.ok && several.message).toContain('Several tasks match')
    const none = editTasks(FILE, { action: 'remove', match: '不存在' }, NOW)
    expect(!none.ok && none.message).toContain('No task matches "不存在". There are: #a1b2')
  })

  it('leaves finished tasks for the user to archive or delete, and archived ones alone', () => {
    expect(editTasks(FILE, { action: 'remove', match: 'c7d8' }, NOW)).toMatchObject({ ok: false })
    expect(editTasks(FILE, { action: 'change', match: 'z9y8', status: 'working' }, NOW)).toMatchObject({ ok: false })
    expect(editTasks(FILE, { action: 'remove', match: 'z9y8' }, NOW)).toMatchObject({ ok: false })
    const reopened = editTasks(FILE, { action: 'change', match: 'c7d8', status: 'working' }, NOW)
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
    expect(text).toContain('1 done task stays for the user to archive.')
  })
})

describe('the user\'s requests from the board', () => {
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
    writeFileSync(join(cwd, 'tasks.md'), FILE)
    const people: Person[] = [{ id: 'p1', name: '阿福', cwd }]
    const warnings: string[] = []
    const board = new BoardRequests({ people: () => people, warn: (message) => { warnings.push(message) } })
    const statusOf = (id: string) => parseTasks(readFileSync(join(cwd, 'tasks.md'), 'utf8')).find(task => task.id === id)?.status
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
    }) as Tool[]
    return { root, tools, tool: tools.find(tool => tool.name === 'task_set') }
  }

  it('belongs to the conversation alone', () => {
    expect(setup().tool).toBeDefined()
    expect(setup('worker').tool).toBeUndefined()
  })

  it('writes tasks.md in the workspace and says what is open', async () => {
    const { root, tool } = setup()
    const added = await (tool as Tool).execute({ action: 'add', title: '查机票', worker: 'session-w1', detail: '比较三家' }, {})
    expect(added.ok).toBe(true)
    expect(added.message).toMatch(/^Added: #[a-z0-9]{4} working "查机票" \(worker session-w1\)\. Open on the board:/u)
    const file = readFileSync(join(root, 'tasks.md'), 'utf8')
    expect(file).toContain('## 工作中\n\n- [#')
    expect(file).toContain('查机票 · 员工 session-w1 · 更新 2026-12-07T15:00Z\n  比较三家')
    const done = await (tool as Tool).execute({ action: 'change', match: '查机票', status: 'done', detail: '最便宜的是全日空。' }, {})
    expect(done.message).toContain('No task on the board is open. 1 done task stays for the user to archive.')
    expect((await (tool as Tool).execute({ action: 'remove', match: '查机票' }, {})).ok).toBe(false)
  })

  it('titles its card with the task', () => {
    expect(recordToolTitle('task_set', { action: 'add', title: '查机票' })).toBe('更新任务看板：查机票')
    expect(recordToolTitle('task_set', { action: 'change', match: '#a1b2' })).toBe('更新任务看板：#a1b2')
  })
})

describe('the note after a start of the app', () => {
  it('names the tasks the board still marks as working', () => {
    const text = startLines({ own: false, workers: [], working: ['#a1b2 working "查机票" (worker session-w1)'] }, 'Asia/Shanghai', '[silent]').join('\n')
    expect(text).toContain('Your task board still marks these as working: #a1b2 working "查机票" (worker session-w1).')
    expect(text).toContain('`task_set`')
    expect(startLines({ own: false, workers: [] }, 'Asia/Shanghai', '[silent]').join('\n')).not.toContain('task board')
  })
})
