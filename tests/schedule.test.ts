/**
 * The task board's calendar: the schedule placed on the days of a month.
 */
import { describe, expect, it } from 'vitest'
import { parseDdl } from '../src/shared/ddl.ts'
import { addMonths, monthGrid, undatedItems } from '../src/shared/schedule.ts'
import type { MonthDay } from '../src/shared/schedule.ts'
import { calendarWindow } from '../src/shared/time.ts'

const ZONE = 'Asia/Shanghai'
/** 2026-12-07 12:00 in Shanghai, a Monday. */
const NOW = Date.parse('2026-12-07T04:00:00Z')
const WINDOW = calendarWindow(NOW, ZONE)

const FILE = `# DDL 与行程

## 重复

- 每周三 19:00 · 日程 · 钢琴课
- 每月1日 · DDL · 交房租

## 待完成

- [ ] 2026-10-31T02:00Z · 日程 · 窗口外的事
- [ ] 2026-11-20T02:00Z · 日程 · 上个月的体检
- [x] 2026-12-01T10:00Z · DDL · 交报告（完成 2026-12-01T09:00Z）
- [ ] 2026-12-10T06:00Z · 日程 · 看牙医
- [ ] 2026-12-10T01:00Z – 2026-12-10T02:30Z · 日程 · 组会
- [ ] 2026-12-24T16:00Z – 2026-12-26T15:59Z · 日程 · 圣诞假期
- [ ] 2026-12-31T14:00Z – 2027-01-01T03:00Z · 日程 · 跨年
- [ ] 无日期 · DDL · 买新眼镜

## 已完成

- [x] 无日期 · DDL · 办好的事（完成 2026-12-05T10:00Z）
`

const entries = parseDdl(FILE)

/** @returns the day of the grid, which must be there. */
function dayOf(weeks: MonthDay[][], iso: string): MonthDay {
  const day = weeks.flat().find(entry => entry.iso === iso)
  if (day === undefined) throw new Error(`${iso} is not in the grid`)
  return day
}

describe('monthGrid', () => {
  it('lays a month out in whole weeks, Monday first', () => {
    const weeks = monthGrid(entries, '2026-12', WINDOW, NOW, ZONE)
    expect(weeks).toHaveLength(5)
    expect(weeks.every(week => week.length === 7)).toBe(true)
    expect(weeks[0]?.[0]?.iso).toBe('2026-11-30')
    expect(weeks[4]?.[6]?.iso).toBe('2027-01-03')
    expect(dayOf(weeks, '2026-11-30').inMonth).toBe(false)
    expect(dayOf(weeks, '2026-12-07').today).toBe(true)
    // A month that starts on a Monday and ends on a Sunday takes no neighbour.
    const february = monthGrid([], '2027-02', WINDOW, NOW, ZONE)
    expect(february).toHaveLength(4)
    expect(february[0]?.[0]?.iso).toBe('2027-02-01')
  })

  it('places one-off items on their local day, earliest first after whole-day ones', () => {
    const tenth = dayOf(monthGrid(entries, '2026-12', WINDOW, NOW, ZONE), '2026-12-10')
    expect(tenth.items.map(item => [item.time, item.title])).toEqual([['09:00', '组会'], ['14:00', '看牙医']])
    expect(tenth.items[1]).toMatchObject({ kind: '日程', done: false, past: false, continued: false })
  })

  it('marks what is over, and what was done', () => {
    const weeks = monthGrid(entries, '2026-12', WINDOW, NOW, ZONE)
    expect(dayOf(weeks, '2026-12-01').items.find(item => item.title === '交报告')).toMatchObject({ done: true, past: true })
    expect(dayOf(weeks, '2026-12-02').items.find(item => item.title === '钢琴课')?.past).toBe(true)
    expect(dayOf(weeks, '2026-12-09').items.find(item => item.title === '钢琴课')?.past).toBe(false)
  })

  it('shows a span on every day of it, its end on its first day', () => {
    const weeks = monthGrid(entries, '2026-12', WINDOW, NOW, ZONE)
    const holiday = (iso: string) => dayOf(weeks, iso).items.find(item => item.title === '圣诞假期')
    expect(holiday('2026-12-24')).toBeUndefined()
    expect(holiday('2026-12-25')).toMatchObject({ continued: false, until: '12/26' })
    expect(holiday('2026-12-25')?.time).toBeUndefined()
    expect(holiday('2026-12-26')).toMatchObject({ continued: true })
    expect(dayOf(weeks, '2026-12-31').items.find(item => item.title === '跨年')).toMatchObject({ time: '22:00', until: '01/01 11:00' })
    expect(dayOf(weeks, '2027-01-01').items.find(item => item.title === '跨年')?.continued).toBe(true)
  })

  it('repeats on every day its rule falls on, the past month included', () => {
    const november = monthGrid(entries, '2026-11', WINDOW, NOW, ZONE)
    const piano = november.flat().filter(day => day.items.some(item => item.title === '钢琴课')).map(day => day.iso)
    expect(piano).toEqual(['2026-11-04', '2026-11-11', '2026-11-18', '2026-11-25', '2026-12-02'])
    expect(dayOf(november, '2026-11-01').items.find(item => item.title === '交房租')).toMatchObject({ repeat: '每月1日', past: true })
    expect(dayOf(november, '2026-11-20').items.map(item => item.title)).toContain('上个月的体检')
  })

  it('shows a repeat only between its first and last date, with each time\'s end', () => {
    const term = [{ kind: '日程', title: '钢琴课', repeat: { rule: { kind: 'weekly', weekdays: [2] }, time: '14:00', endTime: '15:30', from: '2026-12-08', until: '2026-12-22' } }] as const
    const december = monthGrid(term, '2026-12', WINDOW, NOW, ZONE)
    expect(december.flat().filter(day => day.items.length > 0).map(day => day.iso)).toEqual(['2026-12-08', '2026-12-15', '2026-12-22'])
    expect(dayOf(december, '2026-12-08').items[0]).toMatchObject({ time: '14:00', end: '15:30', repeat: '每周二，12/22 止', past: false })
  })

  it('shows nothing outside the calendar\'s twelve months', () => {
    const november = monthGrid(entries, '2026-11', WINDOW, NOW, ZONE)
    expect(dayOf(november, '2026-10-31').items).toEqual([])
    expect(dayOf(november, '2026-10-28').items).toEqual([])
    // The last month shown ends on a Sunday in 2027, so the window's far edge is the grid's.
    const october = monthGrid(entries, '2027-10', WINDOW, NOW, ZONE)
    expect(october.flat().at(-1)?.iso).toBe('2027-10-31')
    expect(dayOf(october, '2027-10-01').items.map(item => item.title)).toEqual(['交房租'])
    const late = monthGrid(entries, '2027-10', { from: WINDOW.from, to: '2027-10-15' }, NOW, ZONE)
    expect(dayOf(late, '2027-10-20').items).toEqual([])
  })
})

describe('the calendar\'s other parts', () => {
  it('steps months across years', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2026-01', -1)).toBe('2025-12')
    expect(addMonths('2026-11', 11)).toBe('2027-10')
  })

  it('lists the undated items, open ones first', () => {
    expect(undatedItems(entries).map(entry => [entry.title, entry.done])).toEqual([['买新眼镜', false], ['办好的事', true]])
  })
})
