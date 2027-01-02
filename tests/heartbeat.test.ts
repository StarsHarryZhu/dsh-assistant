import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Heartbeat, WINDOW_NUDGE, clearAutomationTasks, heartbeatText, nextHeartbeat } from '../src/host/heartbeat.ts'
import { deliverReminders } from '../src/host/reminder-delivery.ts'
import { parsePeakHours, peakSpanAt } from '../src/shared/peak.ts'
import type { PeakWindow } from '../src/shared/peak.ts'
import { ASSISTANT_DEFAULTS } from '../src/shared/settings.ts'
import type { AssistantSettings, Person } from '../src/shared/settings.ts'
import type { StartReport } from '../src/host/unfinished.ts'
import { writeSchedule } from '../src/shared/schedule-store.ts'
import type { ScheduleItem } from '../src/shared/schedule-store.ts'

const ZONE = 'Asia/Shanghai'
/** An instant by its Shanghai wall clock. */
const at = (text: string): number => Date.parse(`${text}:00+08:00`)
const MINUTE = 60_000

/** A heartbeat over fake services, ticked by hand. */
function setup(settings: Partial<AssistantSettings> = {}, options: { now?: string; directory?: string; items?: ScheduleItem[] } = {}) {
  const person: Person = { id: 'mom', name: '阿福', cwd: '/w', sessionId: 's-mom', settings }
  const world = {
    now: at(options.now ?? '2026-11-05T12:00'),
    items: options.items ?? [] as ScheduleItem[],
    /** What went out as reminders: "MM-DDTHH:MM|text+text" by the Shanghai clock. */
    reminders: [] as string[],
    running: false,
    chat: false,
    people: [person],
    notes: [] as string[],
    pruned: [] as string[],
    warnings: [] as string[],
    failPrune: false,
    /** When WeChat stops taking the assistant's messages; undefined while unknown. */
    windowClosesAt: undefined as number | undefined,
    /** What went straight to WeChat: "HH:MM|text" by the Shanghai clock. */
    chats: [] as string[],
    failChat: false,
    /** DeepSeek's peak hours; none by default. */
    peak: [] as PeakWindow[],
    /** What a start of the app left to tell; undefined when nothing. */
    start: undefined as StartReport | undefined,
    /** What the records hold; undefined while nothing is recorded. */
    records: undefined as string | undefined,
    /** Per note, whether its turn may reach the user in quiet hours. */
    reach: [] as boolean[],
    /** The profile's text; undefined while there is none. */
    profile: undefined as string | undefined,
  }
  const directory = options.directory ?? mkdtempSync(join(tmpdir(), 'dsa-heartbeat-'))
  const make = () => new Heartbeat({
    now: () => world.now,
    people: () => world.people,
    zoneFor: () => ZONE,
    read: path => (path === '/w/.assistant/schedule.json' ? writeSchedule(world.items) : path === '/w/.assistant/profile.md' ? world.profile : undefined),
    remind: (_person, _sessionId, due) => {
      world.reminders.push(`${new Date(world.now + 8 * 3_600_000).toISOString().slice(5, 16)}|${due.map(entry => entry.reminder.text).join('+')}`)
    },
    running: () => world.running,
    chatConnected: () => world.chat,
    sendNote: (_sessionId, text, reachQuiet) => {
      world.notes.push(text)
      world.reach.push(reachQuiet)
    },
    start: () => world.start,
    startTold: () => { world.start = undefined },
    tidy: () => world.records,
    prune: (person) => {
      if (world.failPrune) throw new Error('disk gone')
      world.pruned.push(`${person.id}@${new Date(world.now).toISOString().slice(0, 16)}`)
    },
    chatWindow: () => world.windowClosesAt,
    sendChat: (_person, text) => {
      if (world.failChat) throw new Error('not bound')
      world.chats.push(`${new Date(world.now + 8 * 3_600_000).toISOString().slice(5, 16)}|${text}`)
    },
    warn: (message) => { world.warnings.push(message) },
    inPeak: time => peakSpanAt(world.peak, time) !== undefined,
    directory,
  })
  const beat = make()
  /** Tick every minute up to a wall-clock time. */
  const until = (text: string, instance = beat) => {
    const end = at(text)
    while (world.now < end) {
      world.now += MINUTE
      instance.tick()
    }
  }
  beat.tick()
  return { world, beat, make, until, directory, person }
}

let ids = 0
/** One timed item, with a reminder a lead before it whose text is its title; no reminder at a lead below 0. */
const item = (when: string, title: string, lead = 30, fields: Partial<ScheduleItem> = {}): ScheduleItem => {
  ids += 1
  return { id: `i${ids}`, title, kind: '日程', start: at(when), reminders: lead < 0 ? [] : [{ id: `r${ids}`, minutesBefore: lead, text: title, wechat: false }], ...fields }
}

describe('starting up', () => {
  it('owes nothing for the time before it, whatever the hour', () => {
    const { world, beat } = setup({}, { now: '2026-11-05T15:00' })
    expect(world.notes).toEqual([])
    world.now += MINUTE
    beat.tick()
    expect(world.notes).toEqual([])
  })

  it('skips an assistant with no conversation or folder yet', () => {
    const { world, beat } = setup()
    world.people = [{ id: 'new', name: '新' }, { id: 'nofolder', name: '无', sessionId: 's' }]
    world.now += 120 * MINUTE
    expect(beat.tick()).toEqual([])
  })
})

describe('the daily brief', () => {
  it('comes once a day at its time, even when today is free', () => {
    const { world, until } = setup({ heartbeatMinutes: 0, quietStart: '', quietEnd: '' }, { now: '2026-11-05T07:00' })
    until('2026-11-05T07:59')
    expect(world.notes).toEqual([])
    until('2026-11-05T08:00')
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('nothing is planned for today')
    until('2026-11-05T23:00')
    expect(world.notes).toHaveLength(1)
    until('2026-11-06T08:00')
    expect(world.notes).toHaveLength(2)
  })

  it('lists today\'s plans, and leaves out what repeats every day', () => {
    const items = [item('2026-11-05T14:30', '看牙医', -1), item('2026-11-07T10:00', '远的', -1), item('2026-11-05T21:00', '吃药', -1, { start: undefined, repeat: { rule: { kind: 'daily' }, time: '21:00' } })]
    const { world, until } = setup({ heartbeatMinutes: 0, quietStart: '', quietEnd: '' }, { now: '2026-11-05T07:00', items })
    until('2026-11-05T08:00')
    expect(world.notes[0]).toContain('Daily brief')
    expect(world.notes[0]).toContain('14:30 看牙医')
    expect(world.notes[0]).not.toContain('远的')
    expect(world.notes[0]).not.toContain('吃药')
  })

  it('stays off when its time is empty or malformed', () => {
    for (const dailyBriefTime of ['', '8点', '25:00']) {
      const { world, until } = setup({ heartbeatMinutes: 0, quietStart: '', quietEnd: '', dailyBriefTime }, { now: '2026-11-05T07:00' })
      until('2026-11-05T12:00')
      expect(world.notes).toEqual([])
    }
  })

  it('catches up when the computer was off, and does not repeat after a restart', () => {
    const { world, make, directory } = setup({ heartbeatMinutes: 0, quietStart: '', quietEnd: '' }, { now: '2026-11-04T20:00' })
    world.now = at('2026-11-05T10:30')
    const later = make()
    later.tick()
    expect(world.notes).toHaveLength(1)
    world.now += MINUTE
    make().tick()
    expect(world.notes).toHaveLength(1)
    expect(existsSync(join(directory, 'mom.json'))).toBe(true)
  })
})

describe('reminders', () => {
  const quietFree = { heartbeatMinutes: 0, quietStart: '', quietEnd: '', dailyBriefTime: '' }

  it('are sent at their time, once, without waking the model', () => {
    const { world, until } = setup(quietFree, { items: [item('2026-11-05T14:30', '看牙医')] })
    until('2026-11-05T13:59')
    expect(world.reminders).toEqual([])
    until('2026-11-05T14:00')
    expect(world.reminders).toEqual(['11-05T14:00|看牙医'])
    until('2026-11-05T16:00')
    expect(world.reminders).toHaveLength(1)
    expect(world.notes).toEqual([])
  })

  it('go out together in one minute, and what else is due waits for the next', () => {
    const items = [item('2026-11-05T14:30', '看牙医'), item('2026-11-05T14:40', '取快递', 40)]
    const { world, until } = setup({ ...quietFree, dailyBriefTime: '14:00' }, { items })
    until('2026-11-05T14:00')
    expect(world.reminders).toEqual(['11-05T14:00|看牙医+取快递'])
    expect(world.notes).toEqual([])
    until('2026-11-05T14:01')
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('Daily brief')
  })

  it('follow the file: a moved item at its new time, a deleted one never', () => {
    const { world, until } = setup(quietFree, { items: [item('2026-11-05T14:30', '看牙医')] })
    until('2026-11-05T13:00')
    world.items = [item('2026-11-05T17:00', '看牙医')]
    until('2026-11-05T14:30')
    expect(world.reminders).toEqual([])
    until('2026-11-05T16:30')
    expect(world.reminders).toHaveLength(1)
    world.items = [item('2026-11-05T19:00', '开会')]
    until('2026-11-05T18:00')
    world.items = []
    until('2026-11-05T19:00')
    expect(world.reminders).toHaveLength(1)
  })

  it('come for each time an item repeats', () => {
    const { world, until } = setup(quietFree, { items: [item('2026-11-05T19:00', '吃药', 30, { start: undefined, repeat: { rule: { kind: 'daily' }, time: '19:00' } })] })
    until('2026-11-05T18:30')
    expect(world.reminders).toEqual(['11-05T18:30|吃药'])
    until('2026-11-06T18:30')
    expect(world.reminders).toEqual(['11-05T18:30|吃药', '11-06T18:30|吃药'])
  })

  it('catch up after the computer slept, while the item is still ahead', () => {
    const { world, beat } = setup(quietFree, { items: [item('2026-11-05T14:30', '还来得及'), item('2026-11-05T13:00', '已经过了')] })
    world.now = at('2026-11-05T14:10')
    beat.tick()
    expect(world.reminders).toEqual(['11-05T14:10|还来得及'])
  })

  it('wait for a running turn, and then come', () => {
    const { world, until } = setup(quietFree, { items: [item('2026-11-05T14:30', '看牙医')] })
    until('2026-11-05T13:59')
    world.running = true
    until('2026-11-05T14:05')
    expect(world.reminders).toEqual([])
    world.running = false
    until('2026-11-05T14:06')
    expect(world.reminders).toEqual(['11-05T14:06|看牙医'])
  })
})

describe('quiet hours', () => {
  const quiet = { heartbeatMinutes: 60, dailyBriefTime: '', heartbeatIdleWake: true }

  it('stop heartbeats, which resume when they end', () => {
    const { world, until } = setup(quiet, { now: '2026-11-05T21:30' })
    until('2026-11-05T22:30')
    const before = world.notes.length
    until('2026-11-06T07:59')
    expect(world.notes).toHaveLength(before)
    until('2026-11-06T08:00')
    expect(world.notes).toHaveLength(before + 1)
  })

  it('move a reminder of an event ahead of their end to their end', () => {
    const { world, until } = setup({ ...quiet, heartbeatMinutes: 0 }, { now: '2026-11-05T21:00', items: [item('2026-11-06T08:15', '早会')] })
    until('2026-11-06T07:59')
    expect(world.reminders).toEqual([])
    until('2026-11-06T08:00')
    expect(world.reminders).toEqual(['11-06T08:00|早会'])
  })

  it('move a reminder of an event inside them to the evening before', () => {
    const { world, until } = setup({ ...quiet, heartbeatMinutes: 0 }, { now: '2026-11-05T21:00', items: [item('2026-11-06T06:00', '赶早班')] })
    until('2026-11-05T21:58')
    expect(world.reminders).toEqual([])
    until('2026-11-06T10:00')
    expect(world.reminders).toEqual(['11-05T21:59|赶早班'])
  })

  it('give nothing for an event inside them added too late to move', () => {
    const { world, until } = setup({ ...quiet, heartbeatMinutes: 0 }, { now: '2026-11-05T22:30' })
    world.items = [item('2026-11-06T01:00', '半夜的事')]
    until('2026-11-06T10:00')
    expect(world.reminders).toEqual([])
  })

  it('let through a reminder the user asked for at that moment', () => {
    const flight = item('2026-11-06T03:00', '赶飞机', 60)
    const { world, until } = setup({ ...quiet, heartbeatMinutes: 0 }, { now: '2026-11-05T22:30', items: [{ ...flight, reminders: flight.reminders.map(reminder => ({ ...reminder, throughQuiet: true as const })) }] })
    until('2026-11-06T02:00')
    expect(world.reminders).toEqual(['11-06T02:00|赶飞机'])
    expect(world.notes).toEqual([])
  })

  it('hold the daily brief until they end', () => {
    const { world, until } = setup({ ...quiet, heartbeatMinutes: 0, dailyBriefTime: '07:00' }, { now: '2026-11-05T21:00' })
    until('2026-11-06T07:59')
    expect(world.notes).toEqual([])
    until('2026-11-06T08:00')
    expect(world.notes[0]).toContain('Daily brief')
  })

  it('hold a wake-up until they end, unless the user asked for that moment', () => {
    const { world, beat, until } = setup({ ...quiet, heartbeatMinutes: 0 }, { now: '2026-11-05T23:00' })
    beat.addWake('mom', { at: at('2026-11-06T02:00'), reason: '查一下', throughQuiet: false })
    beat.addWake('mom', { at: at('2026-11-06T03:00'), reason: '叫他赶飞机', throughQuiet: true })
    until('2026-11-06T02:59')
    expect(world.notes).toEqual([])
    until('2026-11-06T03:00')
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('叫他赶飞机')
    expect(world.notes[0]).toContain('during their quiet hours')
    expect(world.notes[0]).not.toContain('查一下')
    until('2026-11-06T08:00')
    expect(world.notes[1]).toContain('查一下')
    expect(beat.wakes('mom')).toEqual([])
  })

  it('hold a wake-up for off-peak hours through quiet hours and then through the peak', () => {
    const { world, beat, until } = setup({ quietStart: '22:00', quietEnd: '09:30', heartbeatMinutes: 0, dailyBriefTime: '' }, { now: '2026-11-05T23:00' })
    world.peak = parsePeakHours('09:00-12:00,14:00-18:00') ?? []
    beat.addWake('mom', { at: at('2026-11-06T03:00'), reason: '整理旧笔记', throughQuiet: false, offPeak: true })
    until('2026-11-06T11:59')
    expect(world.notes).toEqual([])
    until('2026-11-06T12:00')
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('整理旧笔记 (this waited for off-peak hours: start it now)')
  })

  it('include temporary ones', () => {
    const { world, until } = setup({ ...quiet, quietStart: '', quietEnd: '', tempQuietFrom: at('2026-11-05T13:00'), tempQuietUntil: at('2026-11-05T15:00') })
    until('2026-11-05T13:00')
    const before = world.notes.length
    until('2026-11-05T14:59')
    expect(world.notes).toHaveLength(before)
    until('2026-11-05T15:00')
    expect(world.notes).toHaveLength(before + 1)
  })
})

describe('DeepSeek peak hours', () => {
  it('hold only the wake-ups set for off-peak hours, which survive a restart', () => {
    const { world, beat, until, make } = setup({ heartbeatMinutes: 0 }, { now: '2026-11-05T13:00' })
    world.peak = parsePeakHours('09:00-12:00,14:00-18:00') ?? []
    beat.addWake('mom', { at: at('2026-11-05T14:30'), reason: '查快递', throughQuiet: false })
    beat.addWake('mom', { at: at('2026-11-05T14:30'), reason: '整理项目文档', throughQuiet: false, offPeak: true })
    until('2026-11-05T14:30')
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('查快递')
    expect(world.notes[0]).not.toContain('整理项目文档')
    const again = make()
    expect(again.wakes('mom')).toEqual([{ id: expect.any(String), at: at('2026-11-05T14:30'), reason: '整理项目文档', throughQuiet: false, offPeak: true }])
    until('2026-11-05T17:59', again)
    expect(world.notes).toHaveLength(1)
    until('2026-11-05T18:00', again)
    expect(world.notes).toHaveLength(2)
    expect(world.notes[1]).toContain('整理项目文档 (this waited for off-peak hours: start it now)')
  })

  it('hold nothing on a weekend or when no peak hours are set', () => {
    const { world, beat, until } = setup({ heartbeatMinutes: 0 }, { now: '2026-11-07T10:00' })
    world.peak = parsePeakHours('09:00-12:00,14:00-18:00') ?? []
    beat.addWake('mom', { at: at('2026-11-07T10:30'), reason: '周末整理', throughQuiet: false, offPeak: true })
    until('2026-11-07T10:30')
    expect(world.notes).toHaveLength(1)
    world.peak = []
    beat.addWake('mom', { at: at('2026-11-07T10:40'), reason: '没有高峰', throughQuiet: false, offPeak: true })
    until('2026-11-07T10:40')
    expect(world.notes).toHaveLength(2)
  })
})

describe('the heartbeat itself', () => {
  const plain = { quietStart: '', quietEnd: '', dailyBriefTime: '' }

  it('wakes the model at its interval, saying nothing is due', () => {
    const { world, until } = setup({ ...plain, heartbeatMinutes: 30 })
    until('2026-11-05T12:29')
    expect(world.notes).toEqual([])
    until('2026-11-05T12:30')
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toMatch(/^\[assistant-system\] Heartbeat 1\. /u)
    expect(world.notes[0]).toContain('Nothing is due')
    expect(world.notes[0]).toContain('reply with exactly [silent] and nothing else: not a line saying that nothing is due')
    until('2026-11-05T13:00')
    expect(world.notes).toHaveLength(2)
    expect(world.notes[1]).toContain('Heartbeat 2. ')
  })

  it('reaches the model with nothing due only while the setting is on', () => {
    const { world, beat, until } = setup({ ...plain, heartbeatMinutes: 30, heartbeatIdleWake: false })
    beat.addWake('mom', { at: at('2026-11-05T14:00'), reason: '回头看看', throughQuiet: false })
    until('2026-11-05T13:59')
    expect(world.notes).toEqual([])
    until('2026-11-05T14:00')
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).not.toContain('Nothing is due')
  })

  it('is off at 0, while other reasons still wake', () => {
    const { world, beat, until } = setup({ ...plain, heartbeatMinutes: 0 })
    beat.addWake('mom', { at: at('2026-11-05T15:00'), reason: '回头看看', throughQuiet: false })
    until('2026-11-05T14:59')
    expect(world.notes).toEqual([])
    until('2026-11-05T15:00')
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('Heartbeats are off.')
  })

  it('merges what is due in one minute into one note, and counts as the heartbeat', () => {
    const { world, beat, until } = setup({ ...plain, heartbeatMinutes: 60, dailyBriefTime: '13:00' })
    beat.addWake('mom', { at: at('2026-11-05T13:00'), reason: '回头看看', throughQuiet: false })
    until('2026-11-05T13:00')
    const merged = world.notes.at(-1) as string
    expect(world.notes.filter(note => note.includes('Daily brief'))).toHaveLength(1)
    expect(merged).toContain('Daily brief')
    expect(merged).toContain('回头看看')
    expect(merged).not.toContain('Nothing is due')
  })

  it('tells how to reach the user, by whether a chat app is connected', () => {
    const { world, until } = setup({ ...plain, heartbeatMinutes: 30 })
    until('2026-11-05T12:30')
    expect(world.notes[0]).toContain('Write what they must see as your reply')
    world.chat = true
    until('2026-11-05T13:00')
    expect(world.notes[1]).toContain('call `im_route` with send true before you write it')
  })

  it('says when the next one comes, past quiet hours', () => {
    const text = heartbeatText({ now: at('2026-11-05T21:30'), zone: ZONE, nextBeat: at('2026-11-06T08:00'), wakes: [], chat: false, inQuiet: false })
    expect(text).toContain('Local time 2026-11-05 周四 21:30 (Asia/Shanghai)')
    expect(text).toContain('Next heartbeat around 11/06 周五 08:00')
    expect(text).toContain('Do not resend replies or files that were already routed with `im_route`')
  })
})

describe('heartbeats on a fixed local clock', () => {
  const plain = { quietStart: '', quietEnd: '', dailyBriefTime: '', heartbeatMinutes: 60 }
  const times = (notes: string[]) => notes.map(note => /Local time (\S+) \S+ (\d\d:\d\d)/u.exec(note)?.[2])

  it('keeps clock slots after a late creation, extra wakes, a brief and a busy turn', () => {
    const { world, beat, until, person } = setup({ ...plain, heartbeatMinutes: 30, dailyBriefTime: '12:25' }, { now: '2026-11-05T12:07' })
    beat.addWake('mom', { at: at('2026-11-05T12:20'), reason: 'check', throughQuiet: false })
    until('2026-11-05T12:25')
    expect(beat.addNote(person, 1, 'Next.')).toMatchObject({ at: at('2026-11-05T12:30') })
    until('2026-11-05T12:59')
    expect(world.notes[2]).toContain('Next.')
    world.running = true
    until('2026-11-05T13:02')
    world.running = false
    until('2026-11-05T13:30')
    expect(times(world.notes)).toEqual(['12:20', '12:25', '12:30', '13:03', '13:30'])
  })

  it.each([
    [60, '22:59', '01:00', ['23:00', '00:00', '01:00']],
    [100, '23:19', '01:40', ['23:20', '00:00', '01:40']],
    [110, '23:49', '01:50', ['23:50', '01:50']],
    [1440, '23:59', '00:01', ['00:00']],
  ] as const)('handles midnight with a %i minute interval', (heartbeatMinutes, start, end, expected) => {
    const { world, beat, person, until } = setup({ ...plain, heartbeatMinutes }, { now: '2026-11-05T' + start })
    const last = beat.addNote(person, expected.length, 'Final.')
    const day = '2026-11-06T'
    expect(last?.at).toBe(at(day + expected.at(-1)))
    until(day + end)
    expect(times(world.notes)).toEqual(expected)
    expect(world.notes.at(-1)).toContain('Final.')
  })

  it.each([
    ['12:53', '13:00'],
    ['12:54', '13:00'],
    ['12:55', '14:00'],
    ['12:59', '14:00'],
  ])('skips the next slot only below 10%% after a %s restart wake', (start, expected) => {
    const date = '2026-11-05T'
    const { world, beat, make, person, until } = setup(plain, { now: date + '09:00' })
    world.now = at(date + start)
    world.start = { own: false, workers: [] }
    beat.tick()
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('Wake-up.')
    expect(world.notes[0]).toContain('Next heartbeat around 11/05 周四 ' + expected)
    const restored = make()
    expect(restored.addNote(person, 1, 'After restart.')).toEqual({ beat: 1, at: at(date + expected) })
    until(date + '14:00', restored)
    expect(times(world.notes)).toEqual(expected === '13:00' ? [start, '13:00', '14:00'] : [start, '14:00'])
    expect(world.notes[1]).toContain('After restart.')
  })

  it('merges a restart right on a slot and keeps the following slot', () => {
    const { world, beat, until } = setup(plain)
    world.now = at('2026-11-05T13:00')
    world.start = { own: false, workers: [] }
    beat.tick()
    beat.tick()
    until('2026-11-05T14:00')
    expect(times(world.notes)).toEqual(['13:00', '14:00'])
    expect(world.notes[0]).toContain('This app has just started')
    expect(world.notes[0]).toContain('Heartbeat 1.')
  })

  it('uses the real gap to a scheduled minute and preserves a separate wake at a skipped slot', () => {
    const settings = { ...ASSISTANT_DEFAULTS, ...plain, heartbeatMinutes: 5 }
    const next = at('2026-11-05T13:00')
    for (const gap of [29_999, 30_000, 30_001]) {
      expect(nextHeartbeat(settings, ZONE, next - gap, next - gap)).toBe(gap < 30_000 ? next + 5 * MINUTE : next)
    }
    const { world, beat, until } = setup(plain, { now: '2026-11-05T12:57' })
    world.start = { own: false, workers: [] }
    beat.addWake('mom', { at: next, reason: 'Important.', throughQuiet: false })
    until('2026-11-05T13:00')
    expect(world.notes.at(-1)).toContain('Important.')
    expect(world.notes.at(-1)).toContain('Next heartbeat around 11/05 周四 14:00')
  })

  it('skips quiet times without re-anchoring at quiet end, even when all slots are quiet', () => {
    const { world, beat, person, until } = setup({ ...plain, quietStart: '12:45', quietEnd: '13:15' })
    expect(beat.addNote(person, 1, 'After quiet.')?.at).toBe(at('2026-11-05T14:00'))
    until('2026-11-05T14:00')
    expect(times(world.notes)).toEqual(['14:00'])
    const daily = { ...ASSISTANT_DEFAULTS, heartbeatMinutes: 1440 }
    expect(nextHeartbeat(daily, ZONE, world.now)).toBeUndefined()
    const untilDay = at('2026-11-08T09:12')
    expect(nextHeartbeat({ ...daily, ...plain, tempQuietUntil: untilDay }, ZONE, world.now)).toBe(at('2026-11-08T10:00'))
  })

  it('uses local midnight, skips nonexistent clock times and never doubles a repeated hour', () => {
    const settings = { ...ASSISTANT_DEFAULTS, ...plain }
    const zone = 'America/New_York'
    expect(nextHeartbeat(settings, 'Asia/Kathmandu', Date.parse('2026-12-16T18:14Z'))).toBe(Date.parse('2026-12-16T18:15Z'))
    expect(nextHeartbeat({ ...settings, heartbeatMinutes: 120 }, zone, Date.parse('2026-03-08T05:01Z'))).toBe(Date.parse('2026-03-08T08:00Z'))
    expect(nextHeartbeat(settings, zone, Date.parse('2026-11-01T05:00Z'))).toBe(Date.parse('2026-11-01T07:00Z'))
  })
})

describe('clearing what is over', () => {
  it('happens once a local day, quiet hours or not, and a failure is only logged', () => {
    const { world, until } = setup({ quietStart: '22:00', quietEnd: '08:00', heartbeatMinutes: 0 }, { now: '2026-11-05T21:00' })
    until('2026-11-05T23:00')
    expect(world.pruned).toEqual(['mom@2026-11-05T13:01'])
    until('2026-11-06T00:01')
    expect(world.pruned).toEqual(['mom@2026-11-05T13:01', 'mom@2026-11-05T16:00'])
    world.failPrune = true
    until('2026-11-07T00:00')
    expect(world.warnings.join()).toContain('could not clear what is over of 阿福: Error: disk gone')
    world.warnings.length = 0
    until('2026-11-07T00:30')
    expect(world.warnings).toEqual([])
  })
})

describe('keeping WeChat open', () => {
  const quietDefaults = { heartbeatMinutes: 0, dailyBriefTime: '' }

  it('asks the user once, straight on WeChat, two hours before it stops taking messages', () => {
    const { world, until, make } = setup(quietDefaults)
    world.windowClosesAt = at('2026-11-05T18:00')
    until('2026-11-05T15:59')
    expect(world.chats).toEqual([])
    until('2026-11-05T16:00')
    expect(world.chats).toEqual([`11-05T16:00|${WINDOW_NUDGE}`])
    until('2026-11-05T17:59')
    // Nor again after a restart, and the model is not woken for it.
    const again = make()
    world.now += MINUTE
    again.tick()
    expect(world.chats).toHaveLength(1)
    expect(world.notes).toEqual([])
  })

  it('waits for an idle turn and rechecks whether the window still needs a nudge', () => {
    for (const renewed of [true, false]) {
      const { world, until } = setup(quietDefaults)
      world.windowClosesAt = at('2026-11-05T18:00')
      world.running = true
      until('2026-11-05T16:00')
      expect(world.chats).toEqual([])
      if (renewed) world.windowClosesAt = at('2026-11-06T18:00')
      world.running = false
      until('2026-11-05T16:01')
      expect(world.chats).toEqual(renewed ? [] : [`11-05T16:01|${WINDOW_NUDGE}`])
    }
  })

  it('asks half an hour before quiet hours that hold that moment', () => {
    const { world, until } = setup(quietDefaults)
    world.windowClosesAt = at('2026-11-06T01:00')
    until('2026-11-05T21:29')
    expect(world.chats).toEqual([])
    until('2026-11-05T21:30')
    expect(world.chats.map(chat => chat.split('|')[0])).toEqual(['11-05T21:30'])
  })

  it('asks before quiet hours whenever the window would close in them or within two hours after', () => {
    // Quiet hours are 22:00–08:00. Each close maps to the moment the ask comes.
    const cases: [string, string][] = [
      ['2026-11-05T22:30', '11-05T20:30'],
      ['2026-11-05T23:00', '11-05T21:00'],
      ['2026-11-06T03:00', '11-05T21:30'],
      ['2026-11-06T09:59', '11-05T21:30'],
      ['2026-11-06T10:30', '11-06T08:30'],
    ]
    for (const [closes, asked] of cases) {
      const { world, until } = setup(quietDefaults)
      world.windowClosesAt = at(closes)
      until(closes)
      expect(world.chats.map(chat => chat.split('|')[0]), closes).toEqual([asked])
    }
  }, 20_000)

  it('never asks once it has closed or inside quiet hours, and asks again for each new window', () => {
    const { world, until } = setup(quietDefaults)
    world.windowClosesAt = at('2026-11-05T11:00')
    until('2026-11-05T13:00')
    expect(world.chats).toEqual([])
    // Closing at 01:30, the ask belongs at 21:30 (23:30 is in quiet hours); from 23:00 on it is all quiet, so none comes.
    world.windowClosesAt = at('2026-11-06T01:30')
    world.now = at('2026-11-05T23:00')
    until('2026-11-06T01:30')
    expect(world.chats).toEqual([])
    // They wrote again: a new window, and a new ask.
    world.windowClosesAt = at('2026-11-07T10:00')
    until('2026-11-07T08:00')
    expect(world.chats.map(chat => chat.split('|')[0])).toEqual(['11-07T08:00'])
  })

  it('logs a send it could not make, without trying again', () => {
    const { world, until } = setup(quietDefaults)
    world.failChat = true
    world.windowClosesAt = at('2026-11-05T15:00')
    until('2026-11-05T14:00')
    expect(world.chats).toEqual([])
    expect(world.warnings.filter(line => line.includes('write on WeChat'))).toHaveLength(1)
  })
})

describe('notes for later heartbeats', () => {
  const plain = { quietStart: '', quietEnd: '', dailyBriefTime: '', heartbeatMinutes: 60 }

  it('come with the n-th heartbeat from now, once, whether or not idle heartbeats reach the model', () => {
    for (const heartbeatIdleWake of [true, false]) {
      const { world, beat, person, until } = setup({ ...plain, heartbeatIdleWake })
      expect(beat.addNote(person, 1, 'Look at the parcel.')).toEqual({ beat: 1, at: at('2026-11-05T13:00') })
      expect(beat.addNote(person, 3, 'Draft part two.')).toEqual({ beat: 3, at: at('2026-11-05T15:00') })
      expect(beat.notes('mom').map(note => note.beat)).toEqual([1, 3])
      until('2026-11-05T13:00')
      expect(world.notes.at(-1)).toContain('You left yourself this note for this heartbeat.')
      expect(world.notes.at(-1)).toContain('- Look at the parcel.')
      expect(world.notes.at(-1)).not.toContain('Draft part two.')
      expect(world.notes.at(-1)).not.toContain('Nothing is due')
      until('2026-11-05T14:00')
      expect(world.notes.filter(note => note.includes('You left yourself'))).toHaveLength(1)
      until('2026-11-05T15:00')
      expect(world.notes.at(-1)).toContain('Heartbeat 3. ')
      expect(world.notes.at(-1)).toContain('- Draft part two.')
      expect(beat.notes('mom')).toEqual([])
      expect(world.notes).toHaveLength(heartbeatIdleWake ? 3 : 2)
    }
  })

  it('count what else wakes the model as a heartbeat, survive a restart, and can be cancelled by their words', () => {
    const { world, beat, person, make, until } = setup(plain)
    beat.addNote(person, 1, 'Look at the parcel.')
    beat.addNote(person, 2, 'Draft part two.')
    beat.addWake('mom', { at: at('2026-11-05T12:20'), reason: '回头看看', throughQuiet: false })
    const after = make()
    expect(after.cancelWakes('mom', 'part two')).toEqual(['Draft part two.'])
    until('2026-11-05T12:20', after)
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('回头看看')
    expect(world.notes[0]).toContain('- Look at the parcel.')
  })

  it('skip quiet hours in the estimate, and wait through a wake-up that comes in them', () => {
    const { world, beat, person, until } = setup({ ...plain, quietStart: '22:00', quietEnd: '08:00' }, { now: '2026-11-05T20:30' })
    expect(beat.addNote(person, 3, 'Next day.')).toEqual({ beat: 3, at: at('2026-11-06T09:00') })
    beat.addNote(person, 2, 'In the morning.')
    beat.addWake('mom', { at: at('2026-11-06T03:00'), reason: '赶飞机', throughQuiet: true })
    until('2026-11-06T03:00')
    expect(world.notes.at(-1)).toContain('赶飞机')
    expect(world.notes.at(-1)).toMatch(/^\[assistant-system\] Wake-up\. /u)
    expect(world.notes.at(-1)).not.toContain('In the morning.')
    expect(world.reach.at(-1)).toBe(true)
    until('2026-11-06T08:00')
    expect(world.notes.at(-1)).toContain('In the morning.')
  })

  it('are limited in number', () => {
    const { beat, person } = setup()
    for (let index = 0; index < 50; index += 1) expect(beat.addNote(person, 5, `n${index}`)).toBeDefined()
    expect(beat.addNote(person, 5, 'one more')).toBeUndefined()
  })
})

describe('a start of the app', () => {
  const CUT: StartReport = { lastAlive: at('2026-11-05T11:00'), own: true, workers: [{ id: 'w1', label: '查高铁票', since: at('2026-11-05T10:50'), nested: [{ id: 'h1', parent: 'w1', label: 'prices', since: at('2026-11-05T10:55') }] }] }

  it('wakes the assistant once, naming what was cut off and how to go on, without counting as a heartbeat', () => {
    const { world, beat, person, until } = setup({ quietStart: '', quietEnd: '', dailyBriefTime: '', heartbeatMinutes: 60 })
    world.start = CUT
    beat.addNote(person, 1, 'Look at the parcel.')
    until('2026-11-05T12:01')
    expect(world.notes).toHaveLength(1)
    const note = world.notes[0] as string
    expect(note).toMatch(/^\[assistant-system\] Wake-up\. /u)
    expect(note).toContain('This app has just started; it last ran until 11/05 周四 11:00.')
    expect(note).toContain('Your own last turn was cut off')
    expect(note).toContain('- w1 "查高铁票", at work since 11/05 周四 10:50; the workers it started, h1 "prices", were cut off too')
    expect(note).toContain('`send_message`')
    expect(note).toContain('reply with exactly [silent]')
    expect(note).not.toContain('Nothing is due')
    expect(note).not.toContain('Look at the parcel.')
    expect(note).toContain('Next heartbeat around 11/05 周四 13:00')
    until('2026-11-05T12:59')
    expect(world.notes).toHaveLength(1)
    until('2026-11-05T13:00')
    expect(world.notes.at(-1)).toContain('Heartbeat 1. ')
    expect(world.notes.at(-1)).toContain('Look at the parcel.')
  })

  it('wakes it with nothing cut off too, to look for what it promised, and with heartbeats off', () => {
    const { world, until } = setup({ quietStart: '', quietEnd: '', dailyBriefTime: '', heartbeatMinutes: 0, heartbeatIdleWake: false })
    world.start = { own: false, workers: [] }
    until('2026-11-05T12:01')
    expect(world.notes[0]).toContain('This app has just started. ')
    expect(world.notes[0]).toContain('- No worker was cut off at its work.')
    expect(world.notes[0]).toContain('anything you promised')
  })

  it('waits for a running turn, and goes into one note with what else is due', () => {
    const { world, beat, until } = setup({ quietStart: '', quietEnd: '', dailyBriefTime: '', heartbeatMinutes: 60 })
    world.start = CUT
    world.running = true
    beat.addWake('mom', { at: at('2026-11-05T12:02'), reason: '回头看看', throughQuiet: false })
    until('2026-11-05T12:02')
    expect(world.notes).toEqual([])
    world.running = false
    until('2026-11-05T12:03')
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('This app has just started')
    expect(world.notes[0]).toContain('回头看看')
  })

  it('puts work back on its way in quiet hours, where its turn may not reach the user', () => {
    const { world, until } = setup({ quietStart: '22:00', quietEnd: '08:00' }, { now: '2026-11-05T21:59' })
    world.start = CUT
    world.running = true
    until('2026-11-05T22:30')
    world.running = false
    until('2026-11-05T22:31')
    expect(world.notes.at(-1)).toContain('It is quiet hours now: put the work back on its way and tell them nothing yet.')
    expect(world.notes.at(-1)).toContain('Next heartbeat around 11/06 周五 08:00')
    expect(world.reach.at(-1)).toBe(false)
  })
})

describe('tidying the records', () => {
  const plain = { quietStart: '', quietEnd: '', dailyBriefTime: '', heartbeatMinutes: 60 }
  const tidied = (notes: readonly string[]) => notes.filter(note => note.includes('Tidy your records now')).length

  it('comes once a local day with a heartbeat that has nothing for the user, idle wake or not, showing what is there', () => {
    const { world, beat, until } = setup({ ...plain, heartbeatIdleWake: false })
    world.records = 'Memos:\n- 钥匙: 鞋柜'
    beat.addWake('mom', { at: at('2026-11-05T13:00'), reason: '回头看看', throughQuiet: false })
    until('2026-11-05T13:59')
    expect(tidied(world.notes)).toBe(0)
    until('2026-11-05T14:00')
    expect(world.notes.at(-1)).toContain('delete everything that is over with the tools first, and write your reply only after that')
    expect(world.notes.at(-1)).toContain('- 钥匙: 鞋柜')
    expect(world.notes.at(-1)).toContain('reply with exactly [silent]')
    until('2026-11-05T23:59')
    expect(tidied(world.notes)).toBe(1)
    until('2026-11-06T02:00')
    expect(tidied(world.notes)).toBe(2)
  })

  it('asks for nothing while nothing is recorded', () => {
    const { world, until } = setup({ ...plain, heartbeatIdleWake: false })
    until('2026-11-06T12:00')
    expect(world.notes).toEqual([])
  })

  it('waits for off-peak hours, but not for days', () => {
    const { world, until } = setup(plain)
    world.records = 'Memos:\n- 钥匙: 鞋柜'
    // The first time it has waited long enough already.
    world.peak = parsePeakHours('00:00-23:59') as PeakWindow[]
    until('2026-11-05T13:00')
    expect(tidied(world.notes)).toBe(1)
    until('2026-11-06T23:00')
    expect(tidied(world.notes)).toBe(1)
    // 11/07 is a Saturday, which has no peak.
    until('2026-11-07T02:00')
    expect(tidied(world.notes)).toBe(2)
    until('2026-11-08T02:00')
    expect(tidied(world.notes)).toBe(3)
    until('2026-11-10T23:00')
    expect(tidied(world.notes)).toBe(3)
    until('2026-11-11T01:30')
    expect(tidied(world.notes)).toBe(4)
  })

  it('goes with whatever wakes the model while heartbeats are off, and with a start of the app', () => {
    const off = setup({ ...plain, heartbeatMinutes: 0, dailyBriefTime: '13:00' })
    off.world.records = 'Memos:\n- 钥匙: 鞋柜'
    off.until('2026-11-05T13:00')
    expect(off.world.notes[0]).toContain('Daily brief')
    expect(tidied(off.world.notes)).toBe(1)
    const started = setup(plain)
    started.world.records = 'Memos:\n- 钥匙: 鞋柜'
    started.world.start = { own: false, workers: [] }
    started.until('2026-11-05T12:01')
    expect(tidied(started.world.notes)).toBe(1)
  })

  it('is skipped, not fatal, when the records cannot be read', () => {
    const { world, until } = setup(plain)
    Object.defineProperty(world, 'records', { get: () => { throw new Error('no disk') } })
    until('2026-11-05T13:00')
    expect(world.notes).toHaveLength(1)
    expect(world.warnings.join()).toContain('could not read the records of 阿福: Error: no disk')
  })
})

describe('wake-ups', () => {
  it('survive a restart, and can be cancelled by words in their reason', () => {
    const { world, beat, make, until } = setup({ heartbeatMinutes: 0, dailyBriefTime: '', quietStart: '', quietEnd: '' })
    beat.addWake('mom', { at: at('2026-11-05T15:00'), reason: '查快递', throughQuiet: false })
    beat.addWake('mom', { at: at('2026-11-05T14:00'), reason: '问问结果', throughQuiet: false })
    const after = make()
    expect(after.wakes('mom').map(wake => wake.reason)).toEqual(['问问结果', '查快递'])
    expect(after.cancelWakes('mom', '没有这个')).toEqual([])
    expect(after.cancelWakes('mom', '快递')).toEqual(['查快递'])
    until('2026-11-05T16:00', after)
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('问问结果')
  })

  it('are limited in number', () => {
    const { beat } = setup()
    for (let index = 0; index < 50; index += 1) expect(beat.addWake('mom', { at: at('2026-11-06T15:00'), reason: `r${index}`, throughQuiet: false })).toBeDefined()
    expect(beat.addWake('mom', { at: at('2026-11-06T15:00'), reason: 'one more', throughQuiet: false })).toBeUndefined()
  })
})

describe('the state file', () => {
  it('is forgotten with the assistant', () => {
    const { beat, directory } = setup()
    expect(existsSync(join(directory, 'mom.json'))).toBe(true)
    beat.forget('mom')
    expect(existsSync(join(directory, 'mom.json'))).toBe(false)
  })

  it('forgets given reminders once their events are long past', () => {
    const { world, until, directory } = setup({ heartbeatMinutes: 0, dailyBriefTime: '', quietStart: '', quietEnd: '' }, { items: [item('2026-11-05T14:30', '看牙医')] })
    until('2026-11-05T14:00')
    expect(Object.keys(JSON.parse(readFileSync(join(directory, 'mom.json'), 'utf8')).reminded)).toHaveLength(1)
    world.items = []
    until('2026-11-06T20:00')
    expect(JSON.parse(readFileSync(join(directory, 'mom.json'), 'utf8')).reminded).toEqual({})
  })

  it('starts over from a file nobody can read', () => {
    const { world } = setup({}, { directory: mkdtempSync(join(tmpdir(), 'dsa-heartbeat-')) })
    expect(world.warnings).toEqual([])
  })
})

describe('clearing the automation tasks earlier versions left', () => {
  it('deletes active and ended tasks for the assistant through the public catalog and edit APIs', async () => {
    const calls: string[] = []
    const schedule = {
      stopSessionTasks: () => { throw new Error('The host owns its session-stop lifecycle') },
      catalog: async () => [
        { id: 'live', status: 'active', target: { kind: 'session', sessionId: 's-mom' } },
        { id: 'done', status: 'ended', target: { kind: 'session', sessionId: 's-mom' } },
        { id: 'other', target: { kind: 'session', sessionId: 's-dad' } },
        { id: 'fresh', target: { kind: 'new_once' } },
      ],
      edit: async (request: { action: string; id: string }, actor?: string) => { calls.push(`${request.action}:${request.id}:${actor}`) },
    }
    await clearAutomationTasks(schedule, 's-mom')
    expect(calls).toEqual(['delete:live:s-mom', 'delete:done:s-mom'])
  })

  it('leaves an empty catalog alone', async () => {
    const calls: string[] = []
    await clearAutomationTasks({
      catalog: async () => [],
      edit: async (request, actor) => { calls.push(`${request.action}:${request.id}:${actor}`) },
    }, 's-mom')
    expect(calls).toEqual([])
  })
})

describe('the schedule moved from ddl.md', () => {
  it('is told once, at the next look outside quiet hours, and survives a restart until then', () => {
    const { world, make, until, beat, person } = setup({ heartbeatMinutes: 0, dailyBriefTime: '', reminderLeadMinutes: 45 }, { now: '2026-11-05T22:10' })
    beat.recordImport(person)
    until('2026-11-05T22:30')
    expect(world.notes).toEqual([])
    const later = make()
    until('2026-11-06T08:00', later)
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('Their schedule has moved')
    expect(world.notes[0]).toContain('their usual is 45 minutes before')
    until('2026-11-06T12:00', later)
    expect(world.notes).toHaveLength(1)
  })
})

describe('heartbeat handoffs and checkpoints', () => {
  const settings = { heartbeatMinutes: 0, quietStart: '', quietEnd: '', dailyBriefTime: '' }
  const a = { id: 'a', sessionId: 'sa', cwd: '/a', name: 'a', settings }
  const b = { ...a, id: 'b', sessionId: 'sb', cwd: '/b', name: 'b' }
  const world = () => ({
    directory: mkdtempSync(join(tmpdir(), 'dsa-beat-ack-')),
    now: () => at('2026-12-18T10:00'),
    people: () => [a, b], zoneFor: () => ZONE, running: () => false, chatConnected: () => false,
    sendNote: vi.fn(), read: () => undefined, warn: vi.fn(),
  })

  function weeklyReminder() {
    const deps = world()
    const start = deps.now()
    let now = start
    const chat = vi.fn()
    const app = vi.fn(async () => {})
    const read = () => writeSchedule([{
      id: 'i1', title: 'class', kind: '日程', repeat: { rule: { kind: 'weekly', weekdays: [1] }, time: '10:01' },
      reminders: [{ id: 'r1', minutesBefore: 3 * 1440, wechat: true, text: 'class' }],
    }])
    const make = () => new Heartbeat({ ...deps, people: () => [a], now: () => now, read,
      remind: (person, _session, due, delivery) => deliverReminders(person.cwd, due, delivery,
        { app, chat, boundAt: 0, now: () => now, warn: deps.warn }) })
    const advance = async (beat: Heartbeat, minutes: number) => {
      now += minutes * MINUTE
      beat.tick()
      await new Promise(resolve => setImmediate(resolve))
    }
    return { deps, start, app, chat, make, advance }
  }

  it('delivers a delayed repeat once per channel even after another restart and resumes other work', async () => {
    const { deps, start, app, chat, make, advance } = weeklyReminder()
    const first = make()
    first.observe(a)
    first.addWake(a.id, { at: start + MINUTE, reason: 'pending work', throughQuiet: false })
    await advance(first, 1440 + 2)
    expect(app).toHaveBeenCalledOnce()
    const second = make()
    for (let i = 0; i < 5; i++) await advance(second, 1)
    expect(chat).toHaveBeenCalledOnce()
    expect(app).toHaveBeenCalledOnce()
    expect(deps.sendNote).toHaveBeenCalledOnce()
    await advance(second, 6 * 1440 - 6)
    expect(app).toHaveBeenCalledTimes(2)
    expect(chat).toHaveBeenCalledTimes(2)
  })

  it('retains a partial handoff across a day asleep until the reminder cursor catches up', async () => {
    const { app, chat, make, advance } = weeklyReminder()
    app.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
    const beat = make()
    beat.observe(a)
    for (const minutes of [1, 1441, 1, 4]) await advance(beat, minutes)
    expect(chat).toHaveBeenCalledOnce()
    expect(app).toHaveBeenCalledTimes(3)
  })

  it('does not extend an absolute reminder indefinitely when the host keeps rejecting it', async () => {
    const deps = world()
    let now = deps.now()
    const at = now + MINUTE
    const read = () => writeSchedule([{ id: 'i1', title: 'later', kind: '日程',
      reminders: [{ id: 'r1', at, text: 'remind', wechat: false }] }])
    const remind = vi.fn(async () => [] as string[])
    const beat = new Heartbeat({ ...deps, read, remind, people: () => [a], now: () => now })
    beat.observe(a)
    for (const minutes of [1, 1, 1438, 6, 6]) {
      now += minutes * MINUTE
      beat.tick()
      await new Promise(resolve => setImmediate(resolve))
    }
    expect(remind).toHaveBeenCalledTimes(3)
  })

  it('retries a failed at-start reminder on the next clock minute despite timer jitter, then expires it', async () => {
    const deps = world()
    const start = deps.now() + MINUTE
    let now = deps.now()
    const read = () => writeSchedule([{ id: 'i1', title: 'meeting', kind: '日程', start,
      reminders: [{ id: 'r1', minutesBefore: 0, text: 'meeting', wechat: false }] }])
    const remind = vi.fn(async () => [] as string[])
    const make = () => new Heartbeat({ ...deps, read, remind, people: () => [a], now: () => now })
    const first = make()
    first.observe(a)
    now = start + 300
    first.tick()
    await new Promise(resolve => setImmediate(resolve))
    const next = make()
    now = start + MINUTE + 5
    next.tick()
    await new Promise(resolve => setImmediate(resolve))
    expect(remind).toHaveBeenCalledTimes(2)
    now += 5 * MINUTE
    next.tick()
    expect(remind).toHaveBeenCalledTimes(2)
  })

  it('does not let a synchronous failure skip the next assistant', () => {
    const deps = world()
    const beat = new Heartbeat({ ...deps, zoneFor: person => { if (person === a) throw new Error('unavailable'); return ZONE } })
    beat.observe(b)
    beat.addWake(b.id, { at: deps.now(), reason: 'do it', throughQuiet: false })
    expect(beat.tick()).toEqual(['sb'])
    expect(deps.warn).toHaveBeenCalledWith(expect.stringContaining('unavailable'))
    expect(deps.sendNote).toHaveBeenCalledOnce()
  })

  it('does not consume a scheduled wake or a beat note until the host accepts it', async () => {
    const deps = world()
    const beat = new Heartbeat(deps)
    beat.observe(a)
    beat.addWake(a.id, { at: deps.now(), reason: 'deliver me', throughQuiet: false })
    beat.addNote(a, 1, 'and me')
    deps.sendNote.mockRejectedValueOnce(new Error('try again'))
    beat.tick()
    beat.tick()
    expect(deps.sendNote).toHaveBeenCalledOnce()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(beat.wakes(a.id)).toHaveLength(1)
    expect(beat.notes(a.id)).toHaveLength(1)
    const restart = new Heartbeat(deps)
    restart.tick()
    expect(deps.sendNote).toHaveBeenCalledTimes(2)
    expect(restart.wakes(a.id)).toEqual([])
    expect(restart.notes(a.id)).toEqual([])
  })

  it('coalesces idle checkpoints but flushes the last observed minute', () => {
    const deps = world()
    let now = deps.now()
    const beat = new Heartbeat({ ...deps, people: () => [a], now: () => now })
    beat.observe(a)
    const cursor = () => JSON.parse(readFileSync(join(deps.directory, 'a.json'), 'utf8')).lastCheckedAt
    const start = cursor()
    for (let n = 0; n < 14; n++) { now += MINUTE; beat.tick() }
    expect(cursor()).toBe(start)
    now += MINUTE
    beat.tick()
    expect(cursor()).toBe(now)
    now += MINUTE
    beat.tick()
    beat.flush()
    expect(cursor()).toBe(now)
    expect(deps.sendNote).not.toHaveBeenCalled()
  })
})
