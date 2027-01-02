import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STOPPED_GRACE_MS, WorkLedger, launchId, startLines } from '../src/host/unfinished.ts'

const START = Date.parse('2026-11-05T12:00:00+08:00')
const COMPLETED = { reason: { kind: 'completed' } }
const CLOSED = { reason: { kind: 'aborted', reason: { kind: 'disposed' } } }
const stoppedBy = (kind: string) => ({ reason: { kind: 'aborted', reason: { kind } } })

/** Runs of the app over one folder. */
function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'dsa-work-'))
  const running = new Set<string>()
  const warnings: string[] = []
  const run = (launch: string, assistants: readonly string[] = ['r1']) => {
    const ledger = new WorkLedger({ now: () => Date.now(), running: id => running.has(id), warn: (message) => { warnings.push(message) }, directory, launch })
    for (const assistant of assistants) ledger.open(assistant)
    return ledger
  }
  return { directory, running, warnings, run }
}

beforeEach(() => { vi.useFakeTimers({ now: START }) })
afterEach(() => { vi.useRealTimers() })

describe('what was running when the app closed', () => {
  it('is told at the next start, by what each task was called, and once', () => {
    const { run } = setup()
    const first = run('one')
    // The host names a task just after its worker's first turn started.
    first.started('w1', 'r1', 'r1')
    first.nameTask('w1', '查高铁票')
    first.started('h1', 'r1', 'w1')
    first.started('w2', 'r1', 'r1')
    first.ended('w2', 'r1', COMPLETED)
    vi.setSystemTime(START + 60_000)
    first.alive()

    vi.setSystemTime(START + 3_600_000)
    const second = run('two')
    expect(second.report('r1')).toEqual({
      lastAlive: START + 60_000,
      own: false,
      workers: [{ id: 'w1', label: '查高铁票', since: START, nested: [{ id: 'h1', parent: 'w1', since: START }] }],
    })
    second.told('r1')
    expect(second.report('r1')).toBeUndefined()
    expect(run('three').report('r1')).toMatchObject({ own: false, workers: [] })
  })

  it('includes the conversation\'s own turn, and a worker that was only waiting for its nested workers', () => {
    const { run } = setup()
    const first = run('one')
    first.started('r1', 'r1')
    first.started('w1', 'r1', 'r1')
    first.started('h1', 'r1', 'w1')
    // Up to 0.2.2-rc.1 a worker ends its turn to wait.
    first.ended('w1', 'r1', COMPLETED)
    const report = run('two').report('r1')
    expect(report?.own).toBe(true)
    expect(report?.workers).toEqual([{ id: 'w1', nested: [{ id: 'h1', parent: 'w1', since: START }] }])
  })

  it('counts the turns closing the app stops, and not those someone stopped', () => {
    const { run } = setup()
    const first = run('one')
    for (const id of ['closed', 'closing', 'stopped']) first.started(id, 'r1', 'r1')
    first.ended('stopped', 'r1', stoppedBy('user'))
    vi.advanceTimersByTime(STOPPED_GRACE_MS)
    first.ended('closed', 'r1', CLOSED)
    first.ended('closing', 'r1', stoppedBy('parent'))
    first.dispose()
    vi.advanceTimersByTime(STOPPED_GRACE_MS)
    expect(run('two').report('r1')?.workers.map(worker => worker.id)).toEqual(['closed', 'closing'])
  })

  it('leaves out what is at work again before the assistant is told', () => {
    const { run, running } = setup()
    const first = run('one')
    for (const id of ['w1', 'w2', 'w3']) first.started(id, 'r1', 'r1')
    const second = run('two')
    second.started('w1', 'r1', 'r1')
    second.ended('w1', 'r1', COMPLETED)
    running.add('w2')
    expect(second.report('r1')?.workers.map(worker => worker.id)).toEqual(['w3'])
  })

  it('is still told after another close that came before the assistant was', () => {
    const { run } = setup()
    const first = run('one')
    first.nameTask('w1', '查高铁票')
    first.started('w1', 'r1', 'r1')
    run('two').dispose()
    expect(run('three').report('r1')?.workers).toEqual([{ id: 'w1', label: '查高铁票', since: START, nested: [] }])
  })

  it('survives a file nobody can read, and goes with a removed assistant', () => {
    const { directory, run } = setup()
    run('one').started('w1', 'r1', 'r1')
    writeFileSync(join(directory, 'r1.json'), '{')
    const second = run('two')
    expect(second.report('r1')).toEqual({ own: false, workers: [] })
    second.forget('r1')
    expect(readdirSync(directory)).toEqual([])
  })
})

describe('a start of the app', () => {
  it('is owed to every conversation that was there, and to none created since', () => {
    const { run } = setup()
    const ledger = run('one', ['r1', 'r2'])
    expect(ledger.report('r1')).toEqual({ own: false, workers: [] })
    expect(ledger.report('r2')).toBeDefined()
    ledger.started('new', 'new')
    expect(ledger.report('new')).toBeUndefined()
  })

  it('is told from a reload of the plugin, after which only cut work wakes an assistant', () => {
    const { run } = setup()
    run('one', ['r1', 'r2']).told('r1')
    const first = run('one', ['r1'])
    expect(first.report('r1')).toBeUndefined()
    first.started('w1', 'r1', 'r1')
    first.ended('w1', 'r1', CLOSED)
    first.dispose()
    const reloaded = run('one', ['r1', 'r2'])
    expect(reloaded.report('r1')?.workers.map(worker => worker.id)).toEqual(['w1'])
    // r2 had not been told when the plugin was reloaded.
    expect(reloaded.report('r2')).toBeDefined()
    expect(launchId()).toBe(launchId())
  })
})

describe('the files', () => {
  it('name at most a few hundred tasks and are written on every change', () => {
    const { directory, run } = setup()
    const ledger = run('one')
    for (let index = 0; index < 250; index += 1) ledger.nameTask(`w${index}`, `task ${index}`)
    ledger.started('w0', 'r1', 'r1')
    ledger.started('w249', 'r1', 'r1')
    const { work } = JSON.parse(readFileSync(join(directory, 'r1.json'), 'utf8')) as { work: unknown[] }
    expect(work).toEqual([{ id: 'w0', parent: 'r1', since: START }, { id: 'w249', parent: 'r1', label: 'task 249', since: START }])
  })

  it('are only logged when they cannot be written', () => {
    const { run, warnings, directory } = setup()
    const ledger = run('one')
    writeFileSync(join(directory, 'file'), '')
    const broken = new WorkLedger({ now: () => Date.now(), running: () => false, warn: (message) => { warnings.push(message) }, directory: join(directory, 'file'), launch: 'x' })
    broken.open('r1')
    expect(warnings[0]).toContain('could not write down what is running')
    ledger.dispose()
  })
})

describe('the note after a start', () => {
  it('is in English, names a worker waiting for the workers it started as such, and ends on the silent reply', () => {
    const text = startLines({ own: false, workers: [{ id: 'w1', nested: [{ id: 'h1', since: START }] }] }, 'Asia/Shanghai', '[silent]').join('\n')
    expect(text).toContain('w1, was waiting for the workers it started; the workers it started, h1, were cut off too, and it must wake them itself')
    expect(text).toContain('only when the message cannot reach it, `delegate` the task again')
    expect(text).toContain('kept in the host\'s WeChat outbox and sent automatically across restarts')
    expect(text).toContain('never resend files or replies just because an earlier turn had no delivery receipt')
    expect(text).not.toMatch(/\p{Script=Han}/u)
    expect(text.trim().endsWith('reply with exactly [silent].')).toBe(true)
  })
})
