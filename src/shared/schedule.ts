/**
 * The task board's calendar: the schedule placed on the days of one month, in
 * the user's zone. One-off items show on every day they span, repeating ones on
 * every day their rule falls on, and nothing shows outside the calendar's window.
 * @module dsh-assisstant/shared/schedule
 */

import { isAllDay, occurrenceEnd, occursOn, repeatText } from './ddl.ts'
import type { DdlEntry } from './ddl.ts'
import { addDays, local } from './time.ts'

/** One item on one day. */
export interface DayItem {
  /** `DDL`, `日程`, or `项目`. */
  readonly kind: string
  readonly title: string
  /** What the title leaves out, when the item has it. */
  readonly description?: string
  /** Its local `HH:MM` on this day; undefined when it takes the whole day, or goes on from an earlier one. */
  readonly time?: string
  /** Its local `HH:MM` end, when it starts on this day and ends later the same day. */
  readonly end?: string
  /** "MM/DD HH:MM" of its end, on its first day, when it ends on another day. */
  readonly until?: string
  /** Its rule and when it stops ("每周三，12/20 止"), for a repeating item. */
  readonly repeat?: string
  readonly done: boolean
  /** Whether it is over: it ended, or on this day fell, before now. */
  readonly past: boolean
  /** Whether it began on an earlier day. */
  readonly continued: boolean
}

/** One day of the grid. */
export interface MonthDay {
  /** "YYYY-MM-DD". */
  readonly iso: string
  readonly day: number
  /** Whether it belongs to the month shown, not a neighbour filling the first or last week. */
  readonly inMonth: boolean
  readonly today: boolean
  readonly items: readonly DayItem[]
}

/** @returns "YYYY-MM" of a month that many months away. */
export function addMonths(month: string, months: number): string {
  const [year, number] = month.split('-').map(Number) as [number, number]
  const index = year * 12 + number - 1 + months
  return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`
}

/** @returns the ISO weekday of a date, Monday 1 through Sunday 7. */
function weekday(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7
}

/** @returns one item's sort key within a day: whole-day ones first, then by time. */
function order(item: DayItem): string {
  return item.time === undefined ? '' : item.time
}

/**
 * Place the schedule on the weeks of one month, Monday first.
 * @param entries - the parsed `ddl.md`.
 * @param month - "YYYY-MM".
 * @param window - the days the calendar may show, `from` inclusive and `to` exclusive.
 * @param now - the current instant.
 * @param zone - the user's IANA zone.
 * @returns the weeks, each of seven days.
 */
export function monthGrid(entries: readonly DdlEntry[], month: string, window: { readonly from: string; readonly to: string }, now: number, zone: string): MonthDay[][] {
  const first = `${month}-01`
  const next = `${addMonths(month, 1)}-01`
  const start = addDays(first, 1 - weekday(first))
  const end = addDays(next, (8 - weekday(next)) % 7)
  const today = local(now, zone).iso
  const days = new Map<string, DayItem[]>()
  for (let iso = start; iso < end; iso = addDays(iso, 1)) days.set(iso, [])
  const shown = (iso: string): DayItem[] | undefined => (iso >= window.from && iso < window.to ? days.get(iso) : undefined)

  for (const entry of entries) {
    if (entry.repeat !== undefined) {
      const { time, endTime } = entry.repeat
      // An end before the start is on the next day, so only its start is shown.
      const sameDay = time !== undefined && endTime !== undefined && endTime > time
      for (const [iso] of days) {
        if (!occursOn(entry.repeat, iso)) continue
        shown(iso)?.push({
          kind: entry.kind,
          title: entry.title,
          ...(entry.description === undefined ? {} : { description: entry.description }),
          ...(time === undefined ? {} : { time }),
          ...(sameDay ? { end: endTime } : {}),
          repeat: repeatText(entry.repeat),
          done: false,
          past: occurrenceEnd(entry.repeat, iso, zone) < now,
          continued: false,
        })
      }
      continue
    }
    if (entry.start === undefined) continue
    const from = local(entry.start, zone)
    const to = local(entry.end ?? entry.start, zone)
    const allDay = isAllDay(entry, zone)
    const past = (entry.end ?? entry.start) < now
    for (let iso = from.iso < start ? start : from.iso; iso <= to.iso && iso < end; iso = addDays(iso, 1)) {
      const continued = iso !== from.iso
      shown(iso)?.push({
        kind: entry.kind,
        title: entry.title,
        ...(entry.description === undefined ? {} : { description: entry.description }),
        ...(allDay || continued ? {} : { time: from.time }),
        ...(!allDay && !continued && entry.end !== undefined && to.iso === from.iso && to.time > from.time ? { end: to.time } : {}),
        ...(!continued && to.iso !== from.iso ? { until: allDay ? to.short : `${to.short} ${to.time}` } : {}),
        done: entry.done === true,
        past,
        continued,
      })
    }
  }

  const weeks: MonthDay[][] = []
  for (const [iso, items] of days) {
    if (weekday(iso) === 1) weeks.push([])
    items.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0))
    ;(weeks[weeks.length - 1] as MonthDay[]).push({ iso, day: Number(iso.slice(8)), inMonth: iso >= first && iso < next, today: iso === today, items })
  }
  return weeks
}

/**
 * @param entries - the parsed `ddl.md`.
 * @returns the items without a date, open ones first.
 */
export function undatedItems(entries: readonly DdlEntry[]): DdlEntry[] {
  return entries
    .filter(entry => entry.start === undefined && entry.repeat === undefined)
    .sort((a, b) => Number(a.done) - Number(b.done))
}
