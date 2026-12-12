import { describe, expect, it } from 'vitest'
import type { DdlEntry } from '../src/shared/ddl.ts'
import { weekLayout, weekStart } from '../src/shared/week-layout.ts'

const ZONE = 'Asia/Shanghai'
/** 2026-12-09 12:00 in Shanghai, a Wednesday. */
const NOW = Date.parse('2026-12-09T04:00:00Z')
const at = (local: string): number => Date.parse(`${local}:00+08:00`)
const item = (fields: Partial<DdlEntry> & { title: string }): DdlEntry => ({ kind: '日程', done: false, ...fields }) as DdlEntry

describe('the week layout', () => {
  it('starts a board week on Monday', () => {
    expect(weekStart('2026-12-09')).toBe('2026-12-07')
    expect(weekStart('2026-12-07')).toBe('2026-12-07')
    expect(weekStart('2026-12-13')).toBe('2026-12-07')
    expect(weekStart('2027-01-01')).toBe('2026-12-28')
  })

  it('lays out seven days in the user\'s zone, with today marked', () => {
    const layout = weekLayout([], '2026-12-07', NOW, ZONE)
    expect(layout.days.map(day => `${day.label} ${day.weekday}${day.today ? ' *' : ''}`)).toEqual([
      '12/7 周一', '12/8 周二', '12/9 周三 *', '12/10 周四', '12/11 周五', '12/12 周六', '12/13 周日',
    ])
    expect([layout.startHour, layout.endHour]).toEqual([8, 22])
  })

  it('puts overlapping items side by side and the rest full width', () => {
    const layout = weekLayout([
      item({ title: 'A', start: at('2026-12-08T09:00'), end: at('2026-12-08T10:30') }),
      item({ title: 'B', start: at('2026-12-08T10:00'), end: at('2026-12-08T11:00') }),
      item({ title: 'C', start: at('2026-12-08T10:15') }),
      item({ title: 'D', start: at('2026-12-08T11:00'), end: at('2026-12-08T12:00') }),
      item({ title: 'E', start: at('2026-12-08T14:00'), end: at('2026-12-08T15:00') }),
    ], '2026-12-07', NOW, ZONE)
    const lanes = Object.fromEntries(layout.blocks.map(block => [block.title, `${block.lane}/${block.lanes}`]))
    // A frees its lane at 10:30, but C (10:15–11:15) still overlaps B, so A to D share one group of three lanes.
    expect(lanes).toEqual({ A: '0/3', B: '1/3', C: '2/3', D: '0/3', E: '0/1' })
    const a = layout.blocks.find(block => block.title === 'A')
    expect(a).toMatchObject({ day: 1, start: 540, end: 630, label: '09:00–10:30', past: true })
    expect(layout.blocks.find(block => block.title === 'C')).toMatchObject({ end: 675, label: '10:15' })
  })

  it('widens the axis for early and late items, up to midnight', () => {
    const layout = weekLayout([
      item({ title: '赶高铁', start: at('2026-12-10T06:30'), end: at('2026-12-10T07:30') }),
      item({ title: '夜宵', start: at('2026-12-11T23:15') }),
    ], '2026-12-07', NOW, ZONE)
    expect([layout.startHour, layout.endHour]).toEqual([6, 24])
    expect(layout.blocks.find(block => block.title === '夜宵')?.end).toBe(1440)
  })

  it('draws whole-day and many-day items in the row above, cut to the week', () => {
    const layout = weekLayout([
      item({ title: '回老家', start: at('2026-12-12T00:00'), end: at('2026-12-15T23:59') }),
      item({ title: '出差', start: at('2026-12-05T09:00'), end: at('2026-12-08T18:00') }),
      item({ title: '体检', start: at('2026-12-09T00:00'), end: at('2026-12-09T23:59') }),
      item({ title: '上周的事', start: at('2026-12-02T10:00') }),
    ], '2026-12-07', NOW, ZONE)
    expect(layout.bars.map(bar => `${bar.title} ${bar.from}-${bar.to} ${bar.label}`)).toEqual([
      '出差 0-1 09:00 – 12/08 18:00', '体检 2-2 ', '回老家 5-6 至 12/15',
    ])
    expect(layout.blocks).toEqual([])
  })

  it('shows a deadline at its time, or above the grid when it is due by the end of the day', () => {
    const layout = weekLayout([
      item({ title: '交论文', kind: 'DDL', start: at('2026-12-09T14:00') }),
      item({ title: '交水电费', kind: 'DDL', start: at('2026-12-10T23:59') }),
    ], '2026-12-07', NOW, ZONE)
    expect(layout.blocks).toMatchObject([{ title: '交论文', day: 2, label: '截止 14:00', deadline: true, start: 840, end: 870, past: false }])
    expect(layout.bars).toMatchObject([{ title: '交水电费', from: 3, to: 3, label: '截止' }])
  })

  it('repeats an item on each day its rule names, and leaves undated items out', () => {
    const layout = weekLayout([
      item({ title: '钢琴课', repeat: { rule: { kind: 'weekly', weekdays: [3, 6] }, time: '19:00' } }),
      item({ title: '吃药', repeat: { rule: { kind: 'daily' } } }),
      item({ title: '买新眼镜', kind: 'DDL' }),
    ], '2026-12-07', NOW, ZONE)
    expect(layout.blocks.map(block => `${block.title} ${block.day} ${block.label}`)).toEqual(['钢琴课 2 19:00', '钢琴课 5 19:00'])
    expect(layout.bars.filter(bar => bar.title === '吃药').map(bar => bar.from)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(layout.bars.some(bar => bar.title === '买新眼镜')).toBe(false)
  })

  it('draws each time of a repeat to its end, and only between its first and last date', () => {
    const layout = weekLayout([
      item({ title: '钢琴课', repeat: { rule: { kind: 'daily' }, time: '14:00', endTime: '15:30', from: '2026-12-08', until: '2026-12-10' } }),
      item({ title: '夜班', repeat: { rule: { kind: 'weekly', weekdays: [5] }, time: '22:00', endTime: '06:00' } }),
    ], '2026-12-07', NOW, ZONE)
    expect(layout.blocks.map(block => `${block.title} ${block.day} ${block.label} ${block.start}-${block.end} ${block.past}`)).toEqual([
      '钢琴课 1 14:00–15:30 840-930 true',
      '钢琴课 2 14:00–15:30 840-930 false',
      '钢琴课 3 14:00–15:30 840-930 false',
      '夜班 4 22:00–06:00 1320-1440 false',
    ])
  })

  it('starts from any day for the picture: today and the six after it', () => {
    const layout = weekLayout([item({ title: '看牙医', start: at('2026-12-15T09:30') })], '2026-12-09', NOW, ZONE)
    expect(layout.days.map(day => day.label)).toEqual(['12/9', '12/10', '12/11', '12/12', '12/13', '12/14', '12/15'])
    expect(layout.blocks).toMatchObject([{ title: '看牙医', day: 6 }])
  })
})
