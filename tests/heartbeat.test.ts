import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Heartbeat, WINDOW_NUDGE, birthdayNote, clearAutomationTasks, heartbeatText } from '../src/host/heartbeat.ts'
import { parsePeakHours, peakSpanAt } from '../src/shared/peak.ts'
import type { PeakWindow } from '../src/shared/peak.ts'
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
    /** The schedule moves from ddl.md at the next look. */
    migrate: false,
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
    migrate: () => {
      const moved = world.migrate
      world.migrate = false
      return moved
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
  it('stops and deletes them as that session, from the catalog of every task', async () => {
    const calls: string[] = []
    await clearAutomationTasks({
      stopSessionTasks: async (sessionId) => { calls.push(`stop:${sessionId}`) },
      catalog: async () => [
        { id: 'done', target: { kind: 'session', sessionId: 's-mom' } },
        { id: 'other', target: { kind: 'session', sessionId: 's-dad' } },
        { id: 'fresh', target: { kind: 'new_once' } },
      ],
      edit: async (request, actor) => { calls.push(`${request.action}:${request.id}:${actor}`) },
    }, 's-mom')
    expect(calls).toEqual(['stop:s-mom', 'delete:done:s-mom'])
  })

  it('deletes them when the host offers no way to stop a session\'s active tasks', async () => {
    const calls: string[] = []
    await clearAutomationTasks({
      catalog: async () => [{ id: 'done', target: { kind: 'session', sessionId: 's-mom' } }],
      edit: async (request, actor) => { calls.push(`${request.action}:${request.id}:${actor}`) },
    }, 's-mom')
    expect(calls).toEqual(['delete:done:s-mom'])
  })
})

describe('the schedule moved from ddl.md', () => {
  it('is told once, at the next look outside quiet hours, and survives a restart until then', () => {
    const { world, make, until } = setup({ heartbeatMinutes: 0, dailyBriefTime: '', reminderLeadMinutes: 45 }, { now: '2026-11-05T22:10' })
    world.migrate = true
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

describe('the birthday greeting', () => {
  const profile = (birthday: string): string => `# Profile\n\n- Time zone: Asia/Shanghai\n- Birthday: ${birthday}\n`

  it('is off unless switched on', () => {
    const { world, until } = setup({ heartbeatMinutes: 0, dailyBriefTime: '' }, { now: '2026-03-07T23:50' })
    world.profile = profile('1958-03-08')
    until('2026-03-08T12:00')
    expect(world.notes).toEqual([])
  })

  it('comes at 00:00 through quiet hours, alone and once a year, with the age', () => {
    const { world, beat, until, make } = setup({ birthdayGreeting: true, dailyBriefTime: '' }, { now: '2026-03-07T23:50' })
    world.profile = profile('1958-03-08')
    until('2026-03-07T23:59')
    expect(world.notes).toEqual([])
    until('2026-03-08T00:00')
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).toContain('Birthday. Local time 2026-03-08')
    expect(world.notes[0]).toContain('they turn 68')
    expect(world.notes[0]).not.toContain('Heartbeat')
    expect(world.reach).toEqual([true])
    until('2026-03-08T23:59')
    // Remembered across a restart: one greeting a year.
    const again = make()
    world.now += MINUTE
    again.tick()
    expect(world.notes.filter(note => note.includes('Birthday.'))).toHaveLength(1)
    world.now = at('2027-03-07T23:59')
    beat.tick()
    world.now = at('2027-03-08T00:00')
    beat.tick()
    expect(world.notes.filter(note => note.includes('Birthday.'))).toHaveLength(2)
    expect(world.notes.at(-1)).toContain('they turn 69')
  })

  it('comes later that day when the app was closed at midnight, never the day after, and waits for a running turn', () => {
    const { world, beat } = setup({ birthdayGreeting: true, heartbeatMinutes: 0, dailyBriefTime: '' }, { now: '2026-03-07T20:00' })
    world.profile = profile('03-08')
    world.now = at('2026-03-08T09:30')
    world.running = true
    beat.tick()
    expect(world.notes).toEqual([])
    world.running = false
    world.now += MINUTE
    beat.tick()
    expect(world.notes).toHaveLength(1)
    expect(world.notes[0]).not.toContain('they turn')
    expect(world.reach).toEqual([false])

    const late = setup({ birthdayGreeting: true, heartbeatMinutes: 0, dailyBriefTime: '' }, { now: '2026-03-07T20:00' })
    late.world.profile = profile('03-08')
    late.world.now = at('2026-03-09T00:05')
    late.beat.tick()
    expect(late.world.notes).toEqual([])
  })

  it('needs a recorded birthday, and falls on 28 February for 29 February in other years', () => {
    const { world, until } = setup({ birthdayGreeting: true, heartbeatMinutes: 0, dailyBriefTime: '' }, { now: '2027-02-27T23:58' })
    until('2027-02-28T00:05')
    expect(world.notes).toEqual([])
    world.profile = profile('02-29')
    until('2027-02-28T00:06')
    expect(world.notes).toHaveLength(1)
    world.profile = profile('not a date')
    until('2027-03-01T01:00')
    expect(world.notes).toHaveLength(1)
  })

  it('asks for a greeting drawn from what is known, routed to WeChat when it is connected', () => {
    const chat = birthdayNote({ now: at('2026-03-08T00:00'), zone: ZONE, age: 68, chat: true })
    expect(chat).toContain('`recall`')
    expect(chat).toContain('Never invent anything')
    expect(chat).toContain('`im_route` with send true')
    expect(birthdayNote({ now: at('2026-03-08T00:00'), zone: ZONE, chat: false })).toContain('stays in the app')
  })
})
