import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { own } from './helpers.ts'
import { describe, expect, it } from 'vitest'

import { STATE_KEPT_MS, TaskTracker, settledState, watchSettlements } from '../src/host/task-status.ts'
import { parseTasks, writeTasks } from '../src/shared/tasks.ts'
import type { Task } from '../src/shared/tasks.ts'

/** The host's notice of a settled worker, as 0.2.2 words it. */
function notice(worker: string, opening: string, report?: string) {
  return {
    role: 'user',
    content: [
      { type: 'text', text: `Background subagent ${worker} ${opening}` },
      ...report === undefined ? [{ type: 'text', text: 'It left no closing message.' }] : [{ type: 'text', text: 'Its closing message:' }, { type: 'text', text: report }],
    ],
    source: { kind: 'subagent-settled', form: 'notice', summary: opening, senderSessionId: worker },
  }
}
const FINISHED = 'finished and will do no further work unless you send it more.'

describe('a settled worker', () => {
  it('follows a finished report\'s status line', () => {
    expect(settledState(notice('w1', FINISHED, 'Status: done\nResult: 订好了。'))).toEqual({ worker: 'w1', state: { status: 'done' } })
    expect(settledState(notice('w1', FINISHED, '**Status:** nothing to do\nResult: 不用做。'))?.state).toEqual({ status: 'done' })
    expect(settledState(notice('w1', FINISHED, 'Status: blocked\nDecision needed: 订哪家？'))?.state).toEqual({ status: 'working' })
    expect(settledState(notice('w1', FINISHED, 'Status: failed\nResult: 没订上。\nError: HTTP 403 Forbidden'))?.state).toEqual({ status: 'error', note: 'HTTP 403 Forbidden' })
    expect(settledState(notice('w1', FINISHED, 'Status: failed\nResult: 没订上。'))?.state).toEqual({ status: 'error', note: '员工没能做完。' })
    // No status line, or no closing message at all: it finished.
    expect(settledState(notice('w1', FINISHED, '订好了。'))?.state).toEqual({ status: 'done' })
    expect(settledState(notice('w1', 'finished. It cannot receive follow-up messages.'))?.state).toEqual({ status: 'done' })
  })

  it('fails when it did not finish, saying how in the user\'s language', () => {
    expect(settledState(notice('w1', 'failed before it finished.'))?.state).toEqual({ status: 'error', note: '员工出错了，没有做完。' })
    expect(settledState(notice('w1', 'was stopped before it finished.'))?.state).toEqual({ status: 'error', note: '员工被中途停下了，没有做完。' })
    expect(settledState(notice('w1', 'ran out of room before it finished.'))?.state).toEqual({ status: 'error', note: '员工的上下文用完了，没有做完。' })
    expect(settledState(notice('w1', 'declined the task.'))?.state).toEqual({ status: 'error', note: '员工拒绝了这个任务。' })
    expect(settledState(notice('w1', 'ended abnormally (weird) before it finished.'))?.state).toEqual({ status: 'error', note: '员工异常结束了，没有做完。' })
  })

  it('is no other message', () => {
    expect(settledState({ role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })).toBeUndefined()
    expect(settledState(null)).toBeUndefined()
    expect(settledState({ source: { kind: 'subagent-settled', senderSessionId: 'w1' }, content: [{ type: 'text', text: 'Something new.' }] })).toBeUndefined()
  })
})

describe('the tracker', () => {
  const task = (id: string, worker: string | undefined, status: Task['status'] = 'working'): Task => ({ id, title: id, status, ...(worker === undefined ? {} : { worker }), detail: '查价格', at: 0 })
  const setup = (tasks: Task[]) => {
    const folder = mkdtempSync(join(tmpdir(), 'dsa-task-status-'))
    writeFileSync(own(folder, 'tasks.json'), writeTasks(tasks))
    let now = 1_200_000
    const warnings: string[] = []
    const tracker = new TaskTracker({ now: () => now, warn: (message) => { warnings.push(message) }, folderOf: id => (id === 'r1' ? folder : undefined) })
    const read = () => Object.fromEntries(parseTasks(readFileSync(own(folder, 'tasks.json'), 'utf8')).map(entry => [entry.id, entry]))
    return { tracker, read, warnings, advance: (ms: number) => { now += ms } }
  }

  it('moves every task of a worker as it works and ends, and leaves archived ones and other workers\' alone', () => {
    const { tracker, read } = setup([task('aaaa', 'w1', 'todo'), task('bbbb', 'w1', 'done'), task('cccc', 'w1', 'archived'), task('dddd', 'w2', 'todo')])
    tracker.started('r1', 'w1')
    expect([read().aaaa?.status, read().bbbb?.status, read().cccc?.status, read().dddd?.status]).toEqual(['working', 'working', 'archived', 'todo'])
    tracker.observe('r1', notice('w1', 'failed before it finished.'))
    expect(read().aaaa).toMatchObject({ status: 'error', detail: "查价格\n错误：员工出错了，没有做完。", at: 1_200_000 })
    // Woken again and done, the reason goes.
    tracker.started('r1', 'w1')
    tracker.observe('r1', notice('w1', FINISHED, 'Status: done'))
    expect(read().aaaa).toMatchObject({ status: 'done', detail: '查价格' })
    expect(read().cccc?.status).toBe('archived')
  })

  it('does not reopen an ignored failure when its worker reports again', () => {
    const ignored = { ...task('aaaa', 'w1', 'done'), ignored: true as const, detail: '错误：原始错误' }
    const { tracker, read } = setup([ignored])
    tracker.started('r1', 'w1')
    tracker.observe('r1', notice('w1', 'failed before it finished.'))
    expect(read().aaaa).toEqual(ignored)
  })

  it('keeps a worker\'s last state for a task named after it, for a while', () => {
    const { tracker, advance } = setup([])
    tracker.observe('r1', notice('w1', FINISHED, 'Status: done'))
    tracker.started('r1', 'w2')
    expect(tracker.stateOf('w1')).toEqual({ status: 'done' })
    advance(STATE_KEPT_MS + 1)
    expect(tracker.stateOf('w1')).toBeUndefined()
    // One that is still working is kept.
    expect(tracker.stateOf('w2')).toEqual({ status: 'working' })
  })

  it('touches nothing for a session that is no assistant, or a workspace without a board', () => {
    const { tracker, warnings } = setup([])
    tracker.started('other', 'w1')
    expect(warnings).toEqual([])
    const bare = new TaskTracker({ now: () => 0, warn: () => undefined, folderOf: () => mkdtempSync(join(tmpdir(), 'dsa-no-board-')) })
    expect(() => bare.started('r1', 'w1')).not.toThrow()
  })
})

describe('watching the messages an assistant is handed', () => {
  it('shows each one first and passes it on unchanged, and puts the methods back', () => {
    const delivered: unknown[] = []
    const agent = { followup: (message: unknown) => { delivered.push(['followup', message]) }, steer: (message: unknown) => { delivered.push(['steer', message]) } }
    const seen: unknown[] = []
    const stop = watchSettlements(agent as never, (message) => { seen.push(message); throw new Error('ignored') })
    expect(watchSettlements(agent as never, () => undefined)).toBeTypeOf('function')
    agent.followup('a')
    agent.steer('b')
    expect(seen).toEqual(['a', 'b'])
    expect(delivered).toEqual([['followup', 'a'], ['steer', 'b']])
    stop()
    agent.followup('c')
    expect(seen).toEqual(['a', 'b'])
    expect(delivered.at(-1)).toEqual(['followup', 'c'])
  })

  it('keeps a message from the assistant when asked to', () => {
    const delivered: unknown[] = []
    const agent = { followup: (message: unknown) => { delivered.push(message); return 'sent' }, steer: (message: unknown) => { delivered.push(message) } }
    watchSettlements(agent as never, message => message === 'research report')
    expect(agent.followup('research report')).toBeUndefined()
    expect(agent.followup('a report for the user')).toBe('sent')
    expect(delivered).toEqual(['a report for the user'])
  })
})
