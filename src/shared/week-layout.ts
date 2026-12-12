/**
 * One week of the user's schedule laid out on a time grid, in their zone: seven
 * day columns, a time axis wide enough for every timed item (08:00 to 22:00 at
 * least), the whole-day and many-day items in a row above it, and items that
 * overlap side by side. Pure: the task board's week view and the schedule
 * picture both draw from it. Reminders are not part of the schedule it shows.
 * @module dsh-assisstant/shared/week-layout
 */

import { isAllDay, occurrenceEnd, occursOn } from './ddl.ts'
import type { DdlEntry } from './ddl.ts'
import { addDays, local, weekdayOf } from './time.ts'

/** Days in a week. */
export const WEEK_DAYS = 7

/** How long an item with a start and no end is drawn, in minutes. */
const DEFAULT_MINUTES = 60

/** How tall a deadline is drawn, in minutes of the axis. */
const DEADLINE_MINUTES = 30

/** The narrowest axis, in hours. */
const AXIS_FROM = 8
const AXIS_TO = 22

/** One day of the week. */
export interface WeekColumn {
  /** "YYYY-MM-DD". */
  readonly iso: string
  /** "12/12". */
  readonly label: string
  /** "周六". */
  readonly weekday: string
  readonly today: boolean
}

/** A timed item on one day. */
export interface WeekBlock {
  /** Its column. */
  readonly day: number
  readonly kind: string
  readonly title: string
  /** "09:30–10:30", "19:00", or "截止 14:00". */
  readonly label: string
  /** Minutes after that day's 00:00. */
  readonly start: number
  readonly end: number
  /** Side by side with what it overlaps: its place among `lanes`. */
  readonly lane: number
  readonly lanes: number
  /** Due at that time, rather than happening then. */
  readonly deadline: boolean
  readonly past: boolean
}

/** A whole-day, many-day, or date-only item, in the row above the grid. */
export interface WeekBar {
  /** First and last column it covers in this week. */
  readonly from: number
  readonly to: number
  readonly kind: string
  readonly title: string
  /** "", "至 12/26", "09:00 – 12/26 18:00", or "截止". */
  readonly label: string
  readonly past: boolean
}

/** The week as drawn. */
export interface WeekLayout {
  readonly days: readonly WeekColumn[]
  /** The axis, in whole hours: from its first hour up to its last. */
  readonly startHour: number
  readonly endHour: number
  readonly blocks: readonly WeekBlock[]
  readonly bars: readonly WeekBar[]
}

/** @returns minutes after 00:00 of "HH:MM". */
function minutesOf(time: string): number {
  const [hours, minutes] = time.split(':').map(Number) as [number, number]
  return hours * 60 + minutes
}

/** @returns the Monday of the week holding a date. */
export function weekStart(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number]
  return addDays(iso, 1 - (new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7))
}

/** A block before lanes are given. */
type Placed = Omit<WeekBlock, 'lane' | 'lanes'>

/** @returns the day's blocks side by side where they overlap. */
function inLanes(blocks: readonly Placed[]): WeekBlock[] {
  const sorted = [...blocks].sort((a, b) => a.start - b.start || b.end - a.end)
  const done: WeekBlock[] = []
  let group: { block: Placed; lane: number }[] = []
  let laneEnds: number[] = []
  let groupEnd = -1
  const close = (): void => {
    for (const { block, lane } of group) done.push({ ...block, lane, lanes: laneEnds.length })
    group = []
    laneEnds = []
  }
  for (const block of sorted) {
    if (block.start >= groupEnd) close()
    let lane = laneEnds.findIndex(end => end <= block.start)
    if (lane < 0) lane = laneEnds.push(block.end) - 1
    else laneEnds[lane] = block.end
    group.push({ block, lane })
    groupEnd = Math.max(groupEnd, block.end)
  }
  close()
  return done
}

/**
 * Lay out a week.
 * @param entries - the schedule.
 * @param first - its first day, "YYYY-MM-DD": a Monday on the board, today in the picture.
 * @param now - the current instant.
 * @param zone - the user's IANA zone.
 * @returns the layout.
 */
export function weekLayout(entries: readonly DdlEntry[], first: string, now: number, zone: string): WeekLayout {
  const today = local(now, zone).iso
  const days: WeekColumn[] = Array.from({ length: WEEK_DAYS }, (_, index) => {
    const iso = addDays(first, index)
    return { iso, label: `${Number(iso.slice(5, 7))}/${Number(iso.slice(8))}`, weekday: weekdayOf(iso), today: iso === today }
  })
  const last = (days[WEEK_DAYS - 1] as WeekColumn).iso
  const column = (iso: string): number => days.findIndex(day => day.iso === iso)
  const clamp = (iso: string): number => (iso < first ? 0 : iso > last ? WEEK_DAYS - 1 : column(iso))
  const placed: Placed[] = []
  const bars: WeekBar[] = []
  for (const entry of entries) {
    const { kind, title } = entry
    if (entry.repeat !== undefined) {
      const { time, endTime } = entry.repeat
      for (const [index, day] of days.entries()) {
        if (!occursOn(entry.repeat, day.iso)) continue
        const past = occurrenceEnd(entry.repeat, day.iso, zone) < now
        if (time === undefined) {
          bars.push({ from: index, to: index, kind, title, label: '', past })
          continue
        }
        const start = minutesOf(time)
        // An end before the start is on the next day: drawn up to midnight.
        const end = endTime === undefined ? Math.min(start + DEFAULT_MINUTES, 1440) : endTime > time ? Math.max(minutesOf(endTime), start + 15) : 1440
        placed.push({ day: index, kind, title, label: endTime === undefined ? time : `${time}–${endTime}`, start, end, deadline: false, past })
      }
      continue
    }
    if (entry.start === undefined) continue
    const from = local(entry.start, zone)
    const to = local(entry.end ?? entry.start, zone)
    if (to.iso < first || from.iso > last) continue
    const past = (entry.end ?? entry.start) < now
    if (isAllDay(entry, zone) || from.iso !== to.iso) {
      const label = isAllDay(entry, zone) ? (from.iso === to.iso ? '' : `至 ${to.short}`) : `${from.time} – ${to.short} ${to.time}`
      bars.push({ from: clamp(from.iso), to: clamp(to.iso), kind, title, label, past })
      continue
    }
    if (kind !== '日程' && entry.end === undefined) {
      if (from.time === '23:59') {
        bars.push({ from: column(from.iso), to: column(from.iso), kind, title, label: '截止', past })
        continue
      }
      const start = minutesOf(from.time)
      placed.push({ day: column(from.iso), kind, title, label: `截止 ${from.time}`, start, end: Math.min(start + DEADLINE_MINUTES, 1440), deadline: true, past })
      continue
    }
    const start = minutesOf(from.time)
    const end = entry.end === undefined ? Math.min(start + DEFAULT_MINUTES, 1440) : Math.max(minutesOf(to.time), start + 15)
    placed.push({ day: column(from.iso), kind, title, label: entry.end === undefined ? from.time : `${from.time}–${to.time}`, start, end, deadline: false, past })
  }
  const blocks = days.flatMap((_, index) => inLanes(placed.filter(block => block.day === index)))
  const startHour = Math.min(AXIS_FROM, ...blocks.map(block => Math.floor(block.start / 60)))
  const endHour = Math.max(AXIS_TO, ...blocks.map(block => Math.ceil(block.end / 60)))
  return { days, startHour, endHour: Math.min(endHour, 24), blocks, bars: bars.sort((a, b) => a.from - b.from || b.to - a.to) }
}
