/**
 * The schedule's shapes and text views in the user's time zone, without calling
 * a model: `/ddl` shows the week, the daily brief lists today, and tool results
 * and searches name an item. The entries are `schedule.json`'s items
 * (schedule-store.ts); the parser of the Markdown `ddl.md` that earlier
 * versions kept stays for moving it into that file.
 *
 * `ddl.md` line formats:
 * - one item: `- [ ] 2026-10-28T18:00Z · 日程 · 标题（备注）`, a span
 *   `start – end`, or `无日期` for the time; a done line starts `- [x]` and ends
 *   `（完成 …）`. Times are UTC.
 * - a repeating item: `- 每周一三 19:00 · 日程 · 标题`, with 每天, 每周<days>,
 *   每月<n>日, or 每年<m>月<n>日, and an optional time in the user's
 *   own clock, so it follows them across zones.
 * @module dsh-assisstant/shared/ddl
 */

import { addDays, local, localDays, weekdayOf, zonedToUtc } from './time.ts'
import type { LocalDay } from './time.ts'

/** How an item repeats. Weekdays are ISO: Monday 1 through Sunday 7. */
export type RepeatRule =
  | { readonly kind: 'daily' }
  | { readonly kind: 'weekly'; readonly weekdays: readonly number[] }
  | { readonly kind: 'monthly'; readonly day: number }
  | { readonly kind: 'yearly'; readonly month: number; readonly day: number }

/**
 * A repeating item: its rule, each time's optional local start and end
 * (`HH:MM`; an end before the start is on the next day), and the local dates
 * it repeats between, both included, when it does not go on for good.
 */
export interface Repeat {
  readonly rule: RepeatRule
  readonly time?: string
  readonly endTime?: string
  /** The first date it may fall on, "YYYY-MM-DD". */
  readonly from?: string
  /** The last date it may fall on, "YYYY-MM-DD". */
  readonly until?: string
}

/** One schedule item: an item of `schedule.json`, or a parsed line of `ddl.md`. */
export interface DdlEntry {
  /** Only `ddl.md` marks items done; `schedule.json` deletes them. */
  readonly done?: boolean
  /** Start (or the only time), epoch ms; undefined for an undated or repeating entry. */
  readonly start?: number
  /** End of a span, epoch ms. */
  readonly end?: number
  /** Set on a repeating entry, which is never done. */
  readonly repeat?: Repeat
  /** `DDL`, `日程`, or `项目` (anything else is read as DDL). */
  readonly kind: string
  readonly title: string
  /** What the title leaves out; only `schedule.json` has it. */
  readonly description?: string
}

const UTC_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})Z$/u
const LINE = /^- \[( |x|X)\] (.+?) · ([^·]+?) · (.+)$/u
const REPEAT_LINE = /^- (每天|每周[一二三四五六日]+|每月\d{1,2}日|每年\d{1,2}月\d{1,2}日)(?: (\d{2}:\d{2}))? · ([^·]+?) · (.+)$/u
const DONE_SUFFIX = /（完成 [^）]*）\s*$/u

/** The Chinese weekday characters, Monday first. */
const WEEKDAY_CHARS = '一二三四五六日'

/** @returns how a repeat rule reads in the file and to the user: "每周一三". */
export function ruleText(rule: RepeatRule): string {
  switch (rule.kind) {
    case 'daily': return '每天'
    case 'weekly': return `每周${[...rule.weekdays].sort((a, b) => a - b).map(day => WEEKDAY_CHARS[day - 1]).join('')}`
    case 'monthly': return `每月${rule.day}日`
    case 'yearly': return `每年${rule.month}月${rule.day}日`
  }
}

/** @returns the rule the text names, or undefined when out of range. */
function parseRule(text: string): RepeatRule | undefined {
  if (text === '每天') return { kind: 'daily' }
  if (text.startsWith('每周')) {
    return { kind: 'weekly', weekdays: [...new Set([...text.slice(2)].map(char => WEEKDAY_CHARS.indexOf(char) + 1))].sort((a, b) => a - b) }
  }
  const yearly = /^每年(\d+)月(\d+)日$/u.exec(text)
  if (yearly !== null) {
    const month = Number(yearly[1])
    const day = Number(yearly[2])
    return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { kind: 'yearly', month, day } : undefined
  }
  const day = Number(/^每月(\d+)日$/u.exec(text)?.[1])
  return day >= 1 && day <= 31 ? { kind: 'monthly', day } : undefined
}

/**
 * @param rule - a repeat rule.
 * @param iso - a local date, "YYYY-MM-DD".
 * @returns whether the rule falls on that date. A day the month does not have is skipped.
 */
export function repeatsOn(rule: RepeatRule, iso: string): boolean {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number]
  switch (rule.kind) {
    case 'daily': return true
    case 'weekly': return rule.weekdays.includes(new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7)
    case 'monthly': return rule.day === day
    case 'yearly': return rule.month === month && rule.day === day
  }
}

/**
 * @param repeat - a repeating item's repeat.
 * @param iso - a local date, "YYYY-MM-DD".
 * @returns whether it happens on that date: its rule falls on it, between its first and last date.
 */
export function occursOn(repeat: Repeat, iso: string): boolean {
  return (repeat.from === undefined || iso >= repeat.from) && (repeat.until === undefined || iso <= repeat.until) && repeatsOn(repeat.rule, iso)
}

/**
 * @param repeat - a repeating item's repeat.
 * @param iso - a local date it occurs on.
 * @param zone - the user's IANA zone.
 * @returns when that time is over, UTC ms: its end (the next day's, for an end
 * before the start), else its start, else that day's 23:59.
 */
export function occurrenceEnd(repeat: Repeat, iso: string, zone: string): number {
  const { time, endTime } = repeat
  if (time === undefined) return zonedToUtc(iso, '23:59', zone)
  if (endTime === undefined) return zonedToUtc(iso, time, zone)
  return zonedToUtc(endTime > time ? iso : addDays(iso, 1), endTime, zone)
}

/** @returns each time's local hours: "19:00–20:30", "19:00", or "" with no time. */
export function repeatHours(repeat: Repeat): string {
  if (repeat.time === undefined) return ''
  return repeat.endTime === undefined ? repeat.time : `${repeat.time}–${repeat.endTime}`
}

/** @returns the dates it repeats between, as the model reads them: "，2026-09-01 至 2026-12-20", "，2026-09-01 起", "，2026-12-20 止", or "". */
function repeatRange(repeat: Repeat): string {
  if (repeat.from !== undefined && repeat.until !== undefined) return `，${repeat.from} 至 ${repeat.until}`
  if (repeat.from !== undefined) return `，${repeat.from} 起`
  if (repeat.until !== undefined) return `，${repeat.until} 止`
  return ''
}

/** @returns its rule and when it stops, as the user reads them beside a day's item: "每周三，12/20 止". */
export function repeatText(repeat: Repeat): string {
  return `${ruleText(repeat.rule)}${repeat.until === undefined ? '' : `，${repeat.until.slice(5, 7)}/${repeat.until.slice(8, 10)} 止`}`
}

/** @returns the UTC instant, or undefined when the text is not `YYYY-MM-DDTHH:MMZ`. */
function parseUtc(text: string): number | undefined {
  const match = UTC_TIME.exec(text.trim())
  if (match === null) return undefined
  const [, year, month, day, hour, minute] = match.map(Number) as [number, number, number, number, number, number]
  const value = Date.UTC(year, month - 1, day, hour, minute)
  // Date.UTC rolls an out-of-range field over; a real time reads back the same.
  const date = new Date(value)
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day && date.getUTCHours() === hour && date.getUTCMinutes() === minute
    ? value
    : undefined
}

/**
 * Parse `ddl.md`.
 * @param text - the file.
 * @returns every well-formed entry in file order; other lines are skipped.
 */
export function parseDdl(text: string): DdlEntry[] {
  const entries: DdlEntry[] = []
  for (const raw of text.split('\n')) {
    const repeating = REPEAT_LINE.exec(raw.trim())
    if (repeating !== null) {
      const [, ruleName, time, kind, title] = repeating as unknown as [string, string, string | undefined, string, string]
      const rule = parseRule(ruleName)
      if (rule !== undefined) entries.push({ done: false, repeat: time === undefined ? { rule } : { rule, time }, kind: kind.trim(), title: title.trim() })
      continue
    }
    const match = LINE.exec(raw.trim())
    if (match === null) continue
    const [, mark, time, kind, rest] = match as unknown as [string, string, string, string, string]
    const title = rest.replace(DONE_SUFFIX, '').trim()
    if (title === '') continue
    const done = mark !== ' '
    if (time.trim() === '无日期') {
      entries.push({ done, kind: kind.trim(), title })
      continue
    }
    const [from, to] = time.split('–').map(part => part.trim())
    const start = parseUtc(from ?? '')
    if (start === undefined) continue
    const end = to === undefined ? undefined : parseUtc(to)
    entries.push({ done, start, ...(end === undefined ? {} : { end }), kind: kind.trim(), title })
  }
  return entries
}

/** @returns the symbol for a kind. */
function symbol(kind: string): string {
  if (kind === '日程') return '📅'
  if (kind === '项目') return '📁'
  return '📝'
}

/** An entry placed on one local day of the window. */
interface Placed {
  readonly entry: DdlEntry
  readonly day: string
  readonly label: string
  readonly allDay: boolean
  /** The instant it sorts by within the day. */
  readonly at: number
}

/** @returns how the entry reads on the day it is listed: "📅 09:00 组会（至 10/31）". */
function placeLabel(entry: DdlEntry, zone: string, day: string): { label: string; allDay: boolean } {
  const start = local(entry.start as number, zone)
  const end = entry.end === undefined ? undefined : local(entry.end, zone)
  const allDay = entry.kind === '日程' && end !== undefined && start.time === '00:00' && end.time === '23:59'
  const startedEarlier = start.iso < day
  const time = allDay || startedEarlier ? '全天' : start.time
  const until = end !== undefined && end.iso !== day ? `（至 ${end.short}）` : ''
  return { label: `${symbol(entry.kind)} ${time} ${entry.title}${until}`, allDay: allDay || startedEarlier }
}

/** @returns a repeating entry placed on one day: "📅 19:00–20:30 钢琴课（每周三，12/20 止）". */
function placeRepeat(entry: DdlEntry, day: string, zone: string): Placed {
  const repeat = entry.repeat as Repeat
  const time = repeatHours(repeat) || '全天'
  return {
    entry,
    day,
    label: `${symbol(entry.kind)} ${time} ${entry.title}（${repeatText(repeat)}）`,
    allDay: repeat.time === undefined,
    at: zonedToUtc(day, repeat.time ?? '00:00', zone),
  }
}

/** The window's days and the open entries placed on them. */
interface Week {
  readonly days: readonly LocalDay[]
  readonly placed: readonly Placed[]
  readonly undated: readonly DdlEntry[]
  readonly later: number
}

/** @returns the open entries of the next seven local days, placed on their first day inside the window. */
function week(entries: readonly DdlEntry[], now: Date, zone: string): Week {
  const days = localDays(now, zone, 6)
  const first = (days[0] as LocalDay).iso
  const last = (days[days.length - 1] as LocalDay).iso
  const placed: Placed[] = []
  let later = 0
  for (const entry of entries) {
    if (entry.repeat !== undefined) {
      for (const { iso } of days) if (occursOn(entry.repeat, iso)) placed.push(placeRepeat(entry, iso, zone))
      continue
    }
    if (entry.done || entry.start === undefined) continue
    const startDay = local(entry.start, zone).iso
    const endDay = entry.end === undefined ? startDay : local(entry.end, zone).iso
    if (endDay < first) continue
    if (startDay > last) {
      later += 1
      continue
    }
    const day = startDay < first ? first : startDay
    placed.push({ entry, day, at: entry.start, ...placeLabel(entry, zone, day) })
  }
  placed.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)
    || Number(b.allDay) - Number(a.allDay)
    || a.at - b.at)
  return { days, placed, undated: entries.filter(entry => !entry.done && entry.start === undefined && entry.repeat === undefined), later }
}

/**
 * The plain-text week view `/ddl` shows: one block per day, then undated
 * items, items done this week, and how many open items come later.
 * @param entries - the parsed file.
 * @param now - the current instant.
 * @param zone - the user's IANA zone.
 * @returns Markdown.
 */
export function weekView(entries: readonly DdlEntry[], now: Date, zone: string): string {
  const { days, placed, undated, later } = week(entries, now, zone)
  const first = days[0] as LocalDay
  const last = days[days.length - 1] as LocalDay
  const lines = [`**未来一周 · ${first.short} ${first.weekday} – ${last.short} ${last.weekday}**`, '']
  for (const [index, day] of days.entries()) {
    const items = placed.filter(item => item.day === day.iso)
    const heading = `${day.short} ${day.weekday}${index === 0 ? '（今天）' : ''}`
    if (items.length === 0) {
      lines.push(`- ${heading} · 无`)
      continue
    }
    lines.push(`- ${heading}`)
    for (const item of items) lines.push(`  - ${item.label}`)
  }
  if (undated.length > 0) {
    lines.push('', '**未定日期**')
    for (const entry of undated) lines.push(`- ${symbol(entry.kind)} ${entry.title}`)
  }
  const doneThisWeek = entries.filter((entry) => {
    if (!entry.done) return false
    if (entry.start === undefined) return true
    const day = local(entry.start, zone).iso
    return day >= first.iso && day <= last.iso
  })
  lines.push('', '**已完成**')
  if (doneThisWeek.length === 0) {
    lines.push('- 暂无')
  } else {
    for (const entry of doneThisWeek) {
      if (entry.start === undefined) {
        lines.push(`- 未定日期 · ${symbol(entry.kind)} ${entry.title}`)
        continue
      }
      const at = local(entry.start, zone)
      const weekday = days.find(day => day.iso === at.iso)?.weekday ?? ''
      lines.push(`- ${at.short} ${weekday} ${symbol(entry.kind)} ${at.time} ${entry.title}`)
    }
  }
  if (later > 0) lines.push('', `一周之后还有 ${later} 项待完成。`)
  return lines.join('\n')
}

/**
 * @param entry - a one-off entry with a start.
 * @param zone - the user's IANA zone.
 * @returns whether it is a whole-day 日程, stored as 00:00–23:59 local.
 */
export function isAllDay(entry: DdlEntry, zone: string): boolean {
  if (entry.kind !== '日程' || entry.start === undefined || entry.end === undefined) return false
  return local(entry.start, zone).time === '00:00' && local(entry.end, zone).time === '23:59'
}

/**
 * One entry on one line, in the user's time, as tool results and
 * searches show it: "11/05 周四 14:30 · 日程 · 看牙医".
 * @param entry - the entry.
 * @param zone - the user's IANA zone.
 * @returns the line.
 */
export function describeEntry(entry: DdlEntry, zone: string): string {
  const tail = `${entry.kind} · ${entry.title}`
  if (entry.repeat !== undefined) {
    const hours = repeatHours(entry.repeat)
    return `${ruleText(entry.repeat.rule)}${hours === '' ? '' : ` ${hours}`}${repeatRange(entry.repeat)} · ${tail}`
  }
  if (entry.start === undefined) return `未定日期 · ${tail}`
  const start = local(entry.start, zone)
  const allDay = isAllDay(entry, zone)
  const from = `${start.short} ${weekdayOf(start.iso)}${allDay ? ' 全天' : ` ${start.time}`}`
  if (entry.end === undefined) return `${from} · ${tail}`
  const end = local(entry.end, zone)
  if (allDay) return `${end.iso === start.iso ? from : `${from} 至 ${end.short} ${weekdayOf(end.iso)}`} · ${tail}`
  return `${from}–${end.iso === start.iso ? end.time : `${end.short} ${end.time}`} · ${tail}`
}

/**
 * Today's open items, as the daily brief lists them. Items repeating every day
 * stay out: they have their own reminders, and would make every day a brief day.
 * @param entries - the parsed file.
 * @param now - the current instant.
 * @param zone - the user's IANA zone.
 * @returns one label per item, empty when today is free.
 */
export function todayItems(entries: readonly DdlEntry[], now: Date, zone: string): string[] {
  const { days, placed } = week(entries, now, zone)
  const today = (days[0] as LocalDay).iso
  return placed.filter(item => item.day === today && item.entry.repeat?.rule.kind !== 'daily').map(item => item.label)
}
