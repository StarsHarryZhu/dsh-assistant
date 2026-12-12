import { describe, expect, it } from 'vitest'
import { SYSTEM_PREFIX, Watchdog } from '../src/host/watchdog.ts'

describe('the watchdog', () => {
  const setup = () => {
    let now = 0
    const cancelled: string[] = []
    const notes: { to: string; text: string }[] = []
    const leadNotes: { to: string; text: string }[] = []
    const dog = new Watchdog({
      now: () => now,
      stallMs: () => 10 * 60_000,
      cancel: (id) => { cancelled.push(id) },
      notify: (to, text) => { notes.push({ to, text }) },
      notifyLead: (to, text) => { leadNotes.push({ to, text }) },
    })
    return { dog, cancelled, notes, leadNotes, advance: (ms: number) => { now += ms } }
  }

  it('reports a quiet nested worker to the worker leading its task, and counts a nested worker\'s activity as its lead\'s', () => {
    const { dog, notes, leadNotes, advance } = setup()
    dog.observe('w1', 'worker', 'r1', 'turn/start')
    dog.observe('h1', 'worker', 'r1', 'turn/start', 'w1')
    dog.observe('h2', 'worker', 'r1', 'turn/start', 'w1')
    // The lead waits for its nested workers and records nothing of its own meanwhile.
    for (let minute = 0; minute < 15; minute++) {
      advance(60_000)
      dog.observe('h2', 'worker', 'r1', 'tool/call', 'w1')
    }
    expect(dog.tick()).toEqual(['h1'])
    expect(notes).toEqual([])
    expect(leadNotes).toHaveLength(1)
    expect(leadNotes[0]?.to).toBe('w1')
    expect(leadNotes[0]?.text).toMatch(/^\[assistant-system\] Watchdog: worker h1, which you started, has made no progress for 10 minutes/u)
    expect(leadNotes[0]?.text).toContain('interrupt_agent')
  })

  it('stops an assistant conversation stalled mid-turn once and tells it', () => {
    const { dog, cancelled, notes, advance } = setup()
    dog.observe('r1', 'assistant', 'r1', 'turn/start')
    advance(9 * 60_000)
    expect(dog.tick()).toEqual([])
    advance(2 * 60_000)
    expect(dog.tick()).toEqual(['r1'])
    expect(cancelled).toEqual(['r1'])
    expect(notes[0]?.to).toBe('r1')
    expect(notes[0]?.text.startsWith(SYSTEM_PREFIX)).toBe(true)
    advance(20 * 60_000)
    expect(dog.tick()).toEqual([])
  })

  it('reports a quiet worker to its assistant conversation once per stall, and ignores idle sessions', () => {
    const { dog, cancelled, notes, advance } = setup()
    dog.observe('r1', 'assistant', 'r1', 'turn/end')
    dog.observe('w1', 'worker', 'r1', 'turn/start')
    expect(dog.assistantOf('w1')).toBe('r1')
    advance(11 * 60_000)
    expect(dog.tick()).toEqual(['w1'])
    expect(cancelled).toEqual([])
    expect(notes).toHaveLength(1)
    expect(notes[0]?.to).toBe('r1')
    expect(dog.tick()).toEqual([])
    dog.observe('w1', 'worker', 'r1', 'tool/call')
    advance(11 * 60_000)
    expect(dog.tick()).toEqual(['w1'])
    dog.forget('w1')
    expect(dog.assistantOf('w1')).toBe('w1')
  })

  it('forgets a worker when its turn ends, and tracks it again when it is sent more work', () => {
    const { dog, notes, advance } = setup()
    dog.observe('r1', 'assistant', 'r1', 'turn/end')
    dog.observe('w1', 'worker', 'r1', 'turn/start')
    dog.observe('w1', 'worker', 'r1', 'turn/end')
    expect(dog.assistantOf('w1')).toBe('w1')
    // What a finished worker still records (its report going out, say) does not bring it back as running.
    dog.observe('w1', 'worker', 'r1', 'assistant/message')
    advance(11 * 60_000)
    expect(dog.tick()).toEqual([])
    dog.observe('w1', 'worker', 'r1', 'turn/start')
    advance(11 * 60_000)
    expect(dog.tick()).toEqual(['w1'])
    expect(notes[0]?.to).toBe('r1')
    // The assistant conversation itself stays known between its turns.
    expect(dog.assistantOf('r1')).toBe('r1')
  })

  it('uses the stall limit of the assistant a session belongs to', () => {
    let now = 0
    const cancelled: string[] = []
    const dog = new Watchdog({
      now: () => now,
      stallMs: assistant => (assistant === 'patient' ? 120 : 10) * 60_000,
      cancel: (id) => { cancelled.push(id) },
      notify: () => undefined,
      notifyLead: () => undefined,
    })
    dog.observe('patient', 'assistant', 'patient', 'turn/start')
    dog.observe('quick', 'assistant', 'quick', 'turn/start')
    now = 11 * 60_000
    expect(dog.tick()).toEqual(['quick'])
    now = 121 * 60_000
    expect(dog.tick()).toEqual(['patient'])
    expect(cancelled).toEqual(['quick', 'patient'])
  })
})
