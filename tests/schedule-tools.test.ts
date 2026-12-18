/**
 * The schedule over `schedule.json`: its tools end to end over real files, the
 * reminders due at each look, the view the assistant reads, and the move from `ddl.md`.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dueReminders, itemsFromDdl, markSent, pruneSchedule, scheduleView } from '../src/host/records/calendar.ts'
import { RecordStore } from '../src/host/records/store.ts'
import { recordTools } from '../src/host/records/tools.ts'
import { parseSchedule, writeSchedule } from '../src/shared/schedule-store.ts'
import type { ScheduleItem } from '../src/shared/schedule-store.ts'
import { DEFAULTS } from '../src/shared/settings.ts'
import type { SharedSettings } from '../src/host/service.ts'

const NOW = Date.parse('2026-11-02T12:00:00Z')
const ZONE = 'America/New_York'
const NO_QUIET = { quietStart: '', quietEnd: '' }

type Tool = { name: string; execute(args: unknown, exec: unknown): Promise<{ ok: boolean; message: string }> }

function setup(options: { quiet?: { quietStart: string; quietEnd: string }; chat?: boolean; fromUser?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsa-schedule-'))
  const tools = recordTools('assistant', {
    target: () => ({ store: new RecordStore(root), zone: ZONE, assistant: { reminderLeadMinutes: 30, ...NO_QUIET, ...options.quiet }, chat: options.chat ?? true, fromUser: options.fromUser ?? true }),
    settings: () => DEFAULTS as SharedSettings,
  }) as Tool[]
  const call = (name: string, args: Record<string, unknown>) => (tools.find(tool => tool.name === name) as Tool).execute(args, {})
  const items = () => parseSchedule(readFileSync(join(root, 'schedule.json'), 'utf8'))
  return { root, call, items }
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }) })
afterEach(() => { vi.useRealTimers() })

describe('add_schedule', () => {
  it('stores a local time as UTC, with the reminders given and when each is sent', async () => {
    const { call, items } = setup()
    const result = await call('add_schedule', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30', description: '带医保卡', reminders: [{ minutes_before: 30, text: '半小时后看牙医，记得带医保卡。', wechat: true }, { date: '2026-11-04', time: '20:00', text: '明天下午看牙医。' }] })
    expect(result.ok).toBe(true)
    expect(result.message).toMatch(/^Recorded: #[a-z0-9]{4} 11\/05 周四 14:30 · 日程 · 看牙医 — Description: 带医保卡\./u)
    expect(result.message).toMatch(/Reminder #[a-z0-9]{4}: It will be sent at 11\/05 周四 14:00, in the app and on WeChat\./u)
    expect(result.message).toContain('It will be sent at 11/04 周三 20:00, in the app only.')
    const [item] = items()
    expect(item).toMatchObject({ title: '看牙医', kind: '日程', description: '带医保卡', start: Date.parse('2026-11-05T19:30Z') })
    expect(item?.reminders.map(reminder => [reminder.minutesBefore, reminder.at, reminder.wechat])).toEqual([[30, undefined, true], [undefined, Date.parse('2026-11-05T01:00Z'), false]])
    expect(new Set([item?.id, ...item?.reminders.map(reminder => reminder.id) ?? []]).size).toBe(3)
  })

  it('keeps the details in one line of description apart from the short title, and gives both back', async () => {
    const { call, items } = setup()
    const added = await call('add_schedule', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30', description: ' XX 口腔二楼 203\n带医保卡和上次的片子 ', reminders: [] })
    expect(added.message).toContain('· 看牙医 — Description: XX 口腔二楼 203 带医保卡和上次的片子.')
    const [item] = items()
    expect(item?.title).toBe('看牙医')
    expect(item?.description).toBe('XX 口腔二楼 203 带医保卡和上次的片子')
    expect((await call('recall', { query: '片子' })).message).toContain('看牙医 — Description: XX 口腔二楼 203 带医保卡和上次的片子')
    expect((await call('delete_schedule', { match: `#${item?.id}` })).message).toContain('— Description: XX 口腔二楼 203 带医保卡和上次的片子')
    // An empty one is left out, and one too long records nothing.
    await call('add_schedule', { title: '交房租', kind: 'DDL', date: '2026-11-06', description: '   ' })
    expect(items()[0]).not.toHaveProperty('description')
    const long = await call('add_schedule', { title: '搬家', kind: '日程', date: '2026-11-07', description: '箱'.repeat(501) })
    expect(long.ok).toBe(false)
    expect(long.message).toContain('at most 500 characters')
    expect(items().map(entry => entry.title)).toEqual(['交房租'])
  })

  it('asks for the usual reminder of a timed item that has none, and not of one without a time', async () => {
    const { call } = setup()
    expect((await call('add_schedule', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30' })).message).toContain('It has no reminder yet; they usually want one 30 minutes before')
    expect((await call('add_schedule', { title: '回老家', kind: '日程', date: '2026-11-07' })).message).not.toContain('no reminder yet')
    expect((await call('add_schedule', { title: '买新眼镜', kind: 'DDL' })).message).not.toContain('no reminder yet')
  })

  it('applies the default times, and keeps a to-do with no date', async () => {
    const { call, items } = setup()
    await call('add_schedule', { title: '交水电费', kind: 'DDL', date: '2026-11-06' })
    await call('add_schedule', { title: '回老家', kind: '日程', date: '2026-11-07' })
    await call('add_schedule', { title: '买新眼镜', kind: 'DDL' })
    expect(items().map(item => [item.title, item.start, item.end])).toEqual([
      ['交水电费', Date.parse('2026-11-07T04:59Z'), undefined],
      ['回老家', Date.parse('2026-11-07T05:00Z'), Date.parse('2026-11-08T04:59Z')],
      ['买新眼镜', undefined, undefined],
    ])
  })

  it('records each kind of repeat in local time, with a reminder before each time', async () => {
    const { call, items } = setup()
    const result = await call('add_schedule', { title: '钢琴课', kind: '日程', repeat: 'weekly', weekdays: [1, 3], time: '19:00', reminders: [{ minutes_before: 30, text: '钢琴课半小时后开始。' }] })
    expect(result.message).toContain('It will be sent 30 minutes before each time, in the app only; next at 11/02 周一 18:30. One that falls in quiet hours comes before or after them.')
    await call('add_schedule', { title: '交房租', kind: 'DDL', repeat: 'monthly', date: '2026-11-05' })
    expect(items().map(item => item.repeat)).toEqual([{ rule: { kind: 'weekly', weekdays: [1, 3] }, time: '19:00' }, { rule: { kind: 'monthly', day: 5 }, from: '2026-11-05' }])
  })

  it('gives a repeat each time\'s end and the days it repeats between', async () => {
    const { call, items } = setup()
    const result = await call('add_schedule', { title: '钢琴课', kind: '日程', repeat: 'weekly', date: '2026-11-03', end_date: '2026-12-15', time: '14:00', end_time: '15:30' })
    expect(result.message).toMatch(/^Recorded: #[a-z0-9]{4} 每周二 14:00–15:30，2026-11-03 至 2026-12-15 · 日程 · 钢琴课\./u)
    await call('add_schedule', { title: '夜班', kind: '日程', repeat: 'weekly', weekdays: [5], time: '22:00', end_time: '06:00', end_date: '2026-11-30' })
    expect(items().map(item => item.repeat)).toEqual([
      { rule: { kind: 'weekly', weekdays: [2] }, time: '14:00', endTime: '15:30', from: '2026-11-03', until: '2026-12-15' },
      { rule: { kind: 'weekly', weekdays: [5] }, time: '22:00', endTime: '06:00', until: '2026-11-30' },
    ])
  })

  it('refuses what is wrong without writing anything', async () => {
    const { call, root } = setup({ chat: false, fromUser: false })
    const refused = async (args: Record<string, unknown>) => (await call('add_schedule', { title: 'x', kind: '日程', ...args })).message
    expect(await refused({ date: '2020-01-01' })).toContain('has already passed')
    expect(await refused({ date: '2026-13-40' })).toContain('is wrong')
    expect(await refused({ time: '10:00' })).toContain('A time needs a date too')
    expect(await refused({ date: '2026-11-05', time: '10:00', reminders: [{ minutes_before: 30, text: 'x', wechat: true }] })).toContain('WeChat is not connected')
    expect(await refused({ date: '2026-11-05', time: '10:00', reminders: [{ minutes_before: 30, text: 'x', through_quiet: true }] })).toContain('through_quiet is only for a moment the user asks for')
    expect(await refused({ date: '2026-11-05', time: '10:00', reminders: [{ minutes_before: 30, text: '' }] })).toContain('needs its text')
    expect(await refused({ date: '2026-11-05', time: '10:00', reminders: [{ minutes_before: 30, text: '<keep>a' }] })).toContain('Every <keep> needs its </keep>')
    expect(await refused({ date: '2026-11-05', time: '10:00', reminders: [{ minutes_before: 30, date: '2026-11-04', time: '10:00', text: 'x' }] })).toContain('not both')
    expect(await refused({ date: '2026-11-02', time: '07:20', reminders: [{ minutes_before: 30, text: 'x' }] })).toContain('has already passed, so no reminder was set')
    expect(await refused({ reminders: [{ minutes_before: 30, text: 'x' }] })).toContain('has no date, so a reminder cannot come before it')
    expect(await refused({ repeat: 'daily', time: '09:00', reminders: [{ date: '2026-11-04', time: '10:00', text: 'x' }] })).toContain('use minutes_before')
    expect(await refused({ repeat: 'daily', end_time: '10:00' })).toContain('needs the time it starts')
    expect(await refused({ repeat: 'daily', time: '10:00', end_time: '10:00' })).toContain('It ends when it starts')
    expect(await refused({ repeat: 'weekly', date: '2026-11-10', end_date: '2026-11-09' })).toContain('end date is before its first date')
    expect(await refused({ repeat: 'daily', end_date: '2026-11-01' })).toContain('stopped repeating on 2026-11-01')
    expect(() => readFileSync(join(root, 'schedule.json'))).toThrow()
  })

  it('says where quiet hours move a reminder, and that one moved too late is not sent', async () => {
    const { call } = setup({ quiet: { quietStart: '22:00', quietEnd: '08:00' } })
    expect((await call('add_schedule', { title: '早会', kind: '日程', date: '2026-11-05', time: '08:15', reminders: [{ minutes_before: 30, text: '早会' }] })).message)
      .toContain('11/05 周四 07:45 falls in quiet hours, so it will be sent at 11/05 周四 08:00 instead, in the app only.')
    expect((await call('add_schedule', { title: '航班', kind: '日程', date: '2026-11-05', time: '03:00', reminders: [{ minutes_before: 60, text: '起床赶飞机', through_quiet: true }] })).message)
      .toContain('It will be sent at 11/05 周四 02:00, in the app only.')
  })
})

describe('delete_schedule and the reminder tools', () => {
  it('deletes an item by its id or title, giving back everything it had', async () => {
    const { call, items } = setup()
    await call('add_schedule', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30', reminders: [{ minutes_before: 30, text: '该出门了', wechat: true }] })
    await call('add_schedule', { title: '看牙医', kind: '日程', date: '2026-11-12', time: '14:30' })
    expect((await call('delete_schedule', { match: '看牙医' })).message).toContain('"看牙医" matches 2 items; give its #id:')
    const deleted = await call('delete_schedule', { match: '看牙医', on: '2026-11-05' })
    expect(deleted.message).toMatch(/^Deleted: #[a-z0-9]{4} 11\/05 周四 14:30 · 日程 · 看牙医\. Its reminders went with it:\n- #[a-z0-9]{4} 30 min before \(11\/05 周四 14:00\) · app \+ WeChat: "该出门了"$/u)
    const [left] = items()
    expect((await call('delete_schedule', { match: `#${left?.id}` })).ok).toBe(true)
    expect(items()).toEqual([])
    expect((await call('delete_schedule', { match: '看牙医' })).message).toContain('The schedule is empty.')
  })

  it('adds, changes, and deletes one reminder, keeping what is not given', async () => {
    const { call, items } = setup()
    await call('add_schedule', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30' })
    const added = await call('add_schedule_reminder', { schedule: '看牙医', minutes_before: 60, text: '一小时后看牙医。' })
    expect(added.message).toMatch(/^Reminder set #[a-z0-9]{4} on #[a-z0-9]{4} 11\/05 周四 14:30 · 日程 · 看牙医\. It will be sent at 11\/05 周四 13:30, in the app only\.$/u)
    const id = items()[0]?.reminders[0]?.id as string
    const changed = await call('update_schedule_reminder', { reminder: `#${id}`, wechat: true })
    expect(changed.message).toContain('It will be sent at 11/05 周四 13:30, in the app and on WeChat.')
    expect(items()[0]?.reminders[0]).toMatchObject({ id, minutesBefore: 60, text: '一小时后看牙医。', wechat: true })
    await call('update_schedule_reminder', { reminder: id, date: '2026-11-05', time: '12:00' })
    expect(items()[0]?.reminders[0]).toMatchObject({ id, at: Date.parse('2026-11-05T17:00Z') })
    expect(items()[0]?.reminders[0]?.minutesBefore).toBeUndefined()
    expect((await call('delete_schedule_reminder', { reminder: id })).ok).toBe(true)
    expect(items()[0]?.reminders).toEqual([])
    expect((await call('delete_schedule_reminder', { reminder: id })).message).toContain(`No reminder is #${id}.`)
  })

  it('gives an undated to-do a reminder at a fixed moment only', async () => {
    const { call } = setup()
    await call('add_schedule', { title: '买新眼镜', kind: 'DDL' })
    expect((await call('add_schedule_reminder', { schedule: '买新眼镜', minutes_before: 10, text: 'x' })).ok).toBe(false)
    expect((await call('add_schedule_reminder', { schedule: '买新眼镜', date: '2026-11-03', time: '18:00', text: '下班顺路配眼镜。' })).message).toContain('It will be sent at 11/03 周二 18:00, in the app only.')
  })
})

describe('reminders due', () => {
  it('keeps the short scan after temporary quiet has expired and still catches a long quiet period ending now', () => {
    const now = Date.parse('2026-12-18T17:00Z')
    const time = vi.fn(() => '12:00')
    const repeated: ScheduleItem = { id: 'i', title: 'class', kind: '日程',
      repeat: { rule: { kind: 'daily' }, get time() { return time() } },
      reminders: [{ id: 'r', minutesBefore: 30 * 1440, text: 'class', wechat: false }] }
    const scan = (tempQuietUntil?: number) => dueReminders([repeated], { ...NO_QUIET,
      tempQuietFrom: now - 40 * 86400000, tempQuietUntil }, now - 60_000, now, ZONE, () => false)
    expect(scan()).toHaveLength(1)
    const regular = time.mock.calls.length
    time.mockClear()
    expect(scan(now - 10 * 86400000)).toHaveLength(1)
    expect(time).toHaveBeenCalledTimes(regular)
    expect(scan(now).length).toBeGreaterThan(10)
  })

  const item = (fields: Partial<ScheduleItem>): ScheduleItem => ({ id: 'i1', title: '看牙医', kind: '日程', reminders: [], ...fields })
  const keys = (items: ScheduleItem[], from: number, now: number, quiet = NO_QUIET, sent = new Set<string>()) => dueReminders(items, quiet, from, now, ZONE, key => sent.has(key)).map(due => due.key)

  it('come once in the minute their time falls in', () => {
    const start = Date.parse('2026-11-05T19:30Z')
    const items = [item({ start, reminders: [{ id: 'r1', minutesBefore: 30, text: 'a', wechat: false }, { id: 'r2', at: start - 3_600_000, text: 'b', wechat: true }] })]
    expect(keys(items, start - 31 * 60_000, start - 30 * 60_000)).toEqual([`r1|${start - 1_800_000}`])
    expect(keys(items, start - 61 * 60_000, start - 30 * 60_000)).toEqual([`r2|${start - 3_600_000}`, `r1|${start - 1_800_000}`])
    expect(keys(items, start - 31 * 60_000, start - 30 * 60_000, NO_QUIET, new Set([`r1|${start - 1_800_000}`]))).toEqual([])
    const sent = [item({ start, reminders: [{ id: 'r1', minutesBefore: 30, text: 'a', wechat: false, sentAt: 1 }] })]
    expect(keys(sent, start - 31 * 60_000, start - 30 * 60_000)).toEqual([])
  })

  it('come before each time of a repeat, and from 00:00 when it has no time', () => {
    const weekly = item({ repeat: { rule: { kind: 'weekly', weekdays: [3] }, time: '19:00' }, reminders: [{ id: 'r1', minutesBefore: 30, text: 'a', wechat: false }] })
    const wednesday = Date.parse('2026-11-04T23:30Z')
    expect(keys([weekly], wednesday - 60_000, wednesday)).toEqual([`r1|${wednesday}`])
    expect(keys([weekly], wednesday + 6 * 86_400_000, wednesday + 7 * 86_400_000)).toEqual([`r1|${wednesday + 7 * 86_400_000}`])
    const birthday = item({ repeat: { rule: { kind: 'yearly', month: 11, day: 6 } }, reminders: [{ id: 'r2', minutesBefore: 240, text: 'b', wechat: false }] })
    const evening = Date.parse('2026-11-06T05:00Z') - 4 * 3_600_000
    expect(keys([birthday], evening - 60_000, evening)).toEqual([`r2|${evening}`])
  })

  it('come only for the times between a repeat\'s first and last date', () => {
    const weekly = item({ repeat: { rule: { kind: 'weekly', weekdays: [3] }, time: '19:00', from: '2026-11-11', until: '2026-11-18' }, reminders: [{ id: 'r1', minutesBefore: 30, text: 'a', wechat: false }] })
    const wednesday = Date.parse('2026-11-04T23:30Z')
    const week = 7 * 86_400_000
    expect([0, 1, 2, 3].map(weeks => keys([weekly], wednesday + weeks * week - 60_000, wednesday + weeks * week).length)).toEqual([0, 1, 1, 0])
  })

  it('move out of quiet hours, unless they go through them', () => {
    const quiet = { quietStart: '22:00', quietEnd: '08:00' }
    const start = Date.parse('2026-11-05T13:15Z')
    const moved = [item({ start, reminders: [{ id: 'r1', minutesBefore: 30, text: 'a', wechat: false }] })]
    expect(keys(moved, start - 31 * 60_000, start - 30 * 60_000, quiet)).toEqual([])
    expect(keys(moved, start - 16 * 60_000, start - 15 * 60_000, quiet)).toEqual([`r1|${start - 1_800_000}`])
    const through = [item({ start, reminders: [{ id: 'r1', minutesBefore: 30, text: 'a', wechat: false, throughQuiet: true }] })]
    expect(keys(through, start - 31 * 60_000, start - 30 * 60_000, quiet)).toEqual([`r1|${start - 1_800_000}`])
  })

  it('are marked sent when they come once', () => {
    const text = writeSchedule([item({ start: NOW + 86_400_000, reminders: [{ id: 'r1', minutesBefore: 30, text: 'a', wechat: false }] })])
    expect(parseSchedule(markSent(text, ['r1'], NOW))[0]?.reminders[0]?.sentAt).toBe(NOW)
    expect(markSent(text, ['r9'], NOW)).toBeUndefined()
  })
})

describe('the schedule file', () => {
  it('drops what is malformed and keeps the rest', () => {
    const text = JSON.stringify({ version: 1, items: [
      { id: 'a', title: '好的', kind: '日程', start: 1, reminders: [{ id: 'r', minutesBefore: 5, text: 'x', wechat: true }, { id: 'bad', text: 'no time', wechat: true }] },
      { id: 'a', title: '同一个 id', kind: '日程', reminders: [] },
      { id: 'b', title: '', kind: '日程' },
      { id: 'c', title: '坏的重复', kind: '日程', repeat: { rule: { kind: 'weekly', weekdays: [9] } } },
      { id: 'd', title: '重复带固定时刻', kind: '日程', repeat: { rule: { kind: 'daily' } }, reminders: [{ id: 'r2', at: 5, text: 'x', wechat: false }] },
    ] })
    const items = parseSchedule(text)
    expect(items.map(entry => entry.id)).toEqual(['a', 'd'])
    expect(items[0]?.reminders.map(reminder => reminder.id)).toEqual(['r'])
    expect(items[1]?.reminders).toEqual([])
    // What earlier versions wrote as a note reads as the description.
    const old = parseSchedule(JSON.stringify({ version: 1, items: [{ id: 'e', title: '看牙医', kind: '日程', note: '带医保卡', reminders: [] }, { id: 'f', title: '交房租', kind: 'DDL', description: '转给房东', note: '旧的', reminders: [] }] }))
    expect(old.map(entry => [entry.description, 'note' in entry])).toEqual([['带医保卡', false], ['转给房东', false]])
    expect(parseSchedule('not json')).toEqual([])
    expect(parseSchedule(undefined)).toEqual([])
  })

  it('loses what ended before the first of last month, reminders and all', () => {
    const text = writeSchedule([
      { id: 'a', title: '旧的', kind: '日程', start: Date.parse('2026-10-01T03:59Z'), reminders: [{ id: 'r', minutesBefore: 5, text: 'x', wechat: false }] },
      { id: 'b', title: '上个月的', kind: '日程', start: Date.parse('2026-10-01T04:00Z'), reminders: [] },
    ])
    expect(parseSchedule(pruneSchedule(text, NOW, ZONE)).map(entry => entry.title)).toEqual(['上个月的'])
    expect(pruneSchedule(pruneSchedule(text, NOW, ZONE), NOW, ZONE)).toBeUndefined()
    const repeats = writeSchedule([
      { id: 'c', title: '上学期的课', kind: '日程', repeat: { rule: { kind: 'daily' }, until: '2026-09-30' }, reminders: [] },
      { id: 'd', title: '上个月停的课', kind: '日程', repeat: { rule: { kind: 'daily' }, until: '2026-10-01' }, reminders: [] },
    ])
    expect(parseSchedule(pruneSchedule(repeats, NOW, ZONE)).map(entry => entry.title)).toEqual(['上个月停的课'])
  })

  it('is shown to the assistant with every item\'s id and reminders', () => {
    const view = scheduleView([
      { id: 'a1b2', title: '钢琴课', kind: '日程', repeat: { rule: { kind: 'weekly', weekdays: [3] }, time: '19:00' }, reminders: [{ id: 'r1c2', minutesBefore: 30, text: '钢琴课半小时后开始。', wechat: true }] },
      { id: 'c3d4', title: '看牙医', kind: '日程', description: '带医保卡', start: Date.parse('2026-11-05T19:30Z'), reminders: [] },
      { id: 'e5f6', title: '体检', kind: '日程', start: Date.parse('2026-10-20T14:00Z'), reminders: [] },
      { id: 'g7h8', title: '买新眼镜', kind: 'DDL', reminders: [{ id: 'r3c4', at: Date.parse('2026-11-03T23:00Z'), text: '配眼镜', wechat: false, sentAt: NOW }] },
    ], NOW, ZONE)
    expect(view).toContain('Repeating:\n- #a1b2 每周三 19:00 · 日程 · 钢琴课\n  Reminders:\n  - #r1c2 30 min before each time · app + WeChat: "钢琴课半小时后开始。"')
    expect(view).toContain('From today on:\n- #c3d4 11/05 周四 14:30 · 日程 · 看牙医 — Description: 带医保卡\n  Reminders: none')
    expect(view).toContain('To do, with no date:\n- #g7h8 未定日期 · DDL · 买新眼镜\n  Reminders:\n  - #r3c4 11/03 周二 18:00 · app only · sent 11/02 周一 07:00: "配眼镜"')
    expect(view).toContain('1 past item stays for the task board\'s calendar')
    expect(view).not.toContain('体检')
    const ended = scheduleView([{ id: 'i9j0', title: '游泳课', kind: '日程', repeat: { rule: { kind: 'daily' }, time: '18:00', until: '2026-11-01' }, reminders: [] }], NOW, ZONE)
    expect(ended).not.toContain('游泳课')
    expect(ended).toContain('1 past item stays')
    expect(scheduleView([], NOW, ZONE)).toContain('Nothing is recorded yet.')
  })

  it('takes over what ddl.md held, without done items and without reminders', () => {
    const items = itemsFromDdl('# DDL 与行程\n\n## 重复\n\n- 每周三 19:00 · 日程 · 钢琴课\n\n## 待完成\n\n- [ ] 2026-11-05T19:30Z · 日程 · 看牙医（带医保卡）\n- [ ] 2026-11-06T19:30Z · 日程 · 不要提醒的（不提醒）\n- [ ] 无日期 · DDL · 买新眼镜\n\n## 已完成\n\n- [x] 2026-11-01T10:00Z · DDL · 交了的（完成 2026-11-01T09:00Z）\n')
    expect(items.map(item => [item.title, item.start, item.repeat?.rule.kind, item.reminders.length])).toEqual([
      ['钢琴课', undefined, 'weekly', 0],
      ['看牙医（带医保卡）', Date.parse('2026-11-05T19:30Z'), undefined, 0],
      ['不要提醒的', Date.parse('2026-11-06T19:30Z'), undefined, 0],
      ['买新眼镜', undefined, undefined, 0],
    ])
    expect(new Set(items.map(item => item.id)).size).toBe(4)
  })
})

describe('safe schedule changes', () => {
  const item = { id: 'old1', title: 'old', kind: '日程', start: 0, reminders: [] }
  it.each([
    { version: 2, items: [item] },
    { version: 1, items: [item, item] },
    { version: 1, items: [item, { broken: true }] },
    { version: 1, items: [{ ...item, reminders: [{ id: 'r', text: 'lost' }] }] },
    { version: 1, items: [{ ...item, reminders: [{ id: 'old1', text: 'lost', at: 1, wechat: false }] }] },
  ])('does not write over an unsupported or lossy schedule %#', async value => {
    const { root, call } = setup()
    const path = join(root, 'schedule.json')
    const text = JSON.stringify(value)
    writeFileSync(path, text)
    expect((await call('add_schedule', { title: 'new', kind: '日程' })).ok).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe(text)
    expect(() => pruneSchedule(text, NOW, ZONE)).toThrow('schedule.json')
    expect(() => markSent(text, ['r'], NOW)).toThrow('schedule.json')
  })

  it('validates a replacement before committing the delete and add together', async () => {
    const { items, call } = setup()
    const original = { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30', reminders: [{ minutes_before: 30, text: '该出发了' }] }
    await call('add_schedule', original)
    const before = items()
    const change = { ...original, replace_id: '#' + before[0]!.id, date: '2026-11-06' }
    for (const invalid of [{ time: '26:12' }, { replace_id: '#bad' }, { reminders: undefined }, { reminders: [{ text: 'missing time' }] }]) {
      expect((await call('add_schedule', JSON.parse(JSON.stringify({ ...change, ...invalid })))).ok).toBe(false)
      expect(items()).toEqual(before)
    }
    expect((await call('add_schedule', change)).ok).toBe(true)
    expect(items()).toMatchObject([{ title: '看牙医', start: Date.parse('2026-11-06T19:30Z'), reminders: [{ text: '该出发了' }] }])
  })

  it('keeps the 30-day lead accurate across DST and a delayed check', () => {
    const event = Date.parse('2026-11-10T15:00Z')
    const due = event - 30 * 86400000
    const daily = { ...item, start: undefined, repeat: { rule: { kind: 'daily' as const }, time: '10:00' },
      reminders: [{ id: 'r', text: 'soon', minutesBefore: 43200, wechat: false }] }
    expect(dueReminders([daily], NO_QUIET, due - 60000, due + 60000, ZONE, () => false).map(r => r.key)).toEqual([`r|${due}`])
    expect(dueReminders([daily], NO_QUIET, due - 3 * 86400000, due, ZONE, () => false)).toHaveLength(3)
  })
})
