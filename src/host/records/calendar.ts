/**
 * Edits of `schedule.json` behind the schedule tools: local dates and times come
 * in, UTC instants go out, and each item carries the reminders the assistant
 * wrote. Pure: text in, text out. Also what is due to be sent, the view the
 * assistant reads, what is over, and the move from the Markdown `ddl.md`.
 * @module dsh-assisstant/host/records/calendar
 */

import { isDeepStrictEqual } from 'node:util'
import { CLOCK_TIME, addDays, calendarWindow, local, whenText, zonedToUtc } from '../../shared/time.ts'
import { describeEntry, isAllDay, occurrenceEnd, occursOn, parseDdl } from '../../shared/ddl.ts'
import type { DdlEntry, Repeat, RepeatRule } from '../../shared/ddl.ts'
import { MAX_MINUTES_BEFORE, SCHEDULE_VERSION, scheduleItems, scheduleIds, writeSchedule } from '../../shared/schedule-store.ts'
import type { Reminder, ScheduleItem } from '../../shared/schedule-store.ts'
import { newTaskId, taskIdOf } from '../../shared/tasks.ts'
import { quietSpanAt, remindAt } from '../quiet.ts'
import type { QuietSettings } from '../quiet.ts'
import { matching, oneLine } from './text.ts'

/** Ends a `ddl.md` title the user did not want a reminder for. */
const MUTED_MARK = '（不提醒）'

/** How many candidates a miss or an ambiguous match lists. */
const MAX_CANDIDATES = 10

/** How many dated items ahead the assistant's view lists. */
const MAX_VIEW_ITEMS = 80

/** The longest reminder text, in characters. */
export const MAX_REMINDER_TEXT = 1000

/** The longest an item's description may be, in characters. */
export const MAX_DESCRIPTION_CHARS = 500

/** How many days ahead repeating items are looked at, beyond a reminder's lead. */
const REPEAT_HORIZON_DAYS = 2

const MINUTE_MS = 60_000
const DATE = /^\d{4}-\d{2}-\d{2}$/u

export type RepeatName = RepeatRule['kind']

/** A new item, in the user's local time. */
export interface CalendarItem {
  /** Atomic delete-and-add, keyed by the original item id. */
  readonly replaceId?: string
  readonly title: string
  readonly kind: string
  readonly description?: string | undefined
  readonly date?: string | undefined
  readonly time?: string | undefined
  readonly endDate?: string | undefined
  readonly endTime?: string | undefined
  readonly repeat?: RepeatName | undefined
  /** ISO weekdays of a weekly repeat; defaults to the weekday of `date`. */
  readonly weekdays?: readonly number[] | undefined
}

/** A reminder as a tool gives it, in the user's local time. Omitted fields keep an edited reminder's values. */
export interface ReminderInput {
  readonly minutesBefore?: number | undefined
  readonly date?: string | undefined
  readonly time?: string | undefined
  readonly text?: string | undefined
  readonly wechat?: boolean | undefined
  readonly throughQuiet?: boolean | undefined
}

/** What a reminder's checks need to know of the call. */
export interface ReminderContext {
  readonly now: number
  readonly zone: string
  /** Whether WeChat can take it now. */
  readonly chat: boolean
  /** Whether the call's turn holds a message from the user, which alone can ask for quiet hours. */
  readonly fromUser: boolean
  readonly quiet: QuietSettings
}

/** The outcome: the new text and the item touched, or why not. */
export type ScheduleResult =
  | { readonly ok: true; readonly text: string; readonly item: ScheduleItem; readonly reminder?: Reminder }
  | { readonly ok: false; readonly message: string }

/** @returns whether the text is a real calendar date. */
function validDate(text: string): boolean {
  if (!DATE.test(text)) return false
  const [year, month, day] = text.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** Readers can skip broken entries for display. Writers must account for every field and id. */
export function scheduleForChange(text: string | undefined): ScheduleItem[] {
  if (text === undefined) return []
  const invalid = new Error('Cannot safely update schedule.json. Check its format, version and duplicate IDs. The original file was left intact.')
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw invalid
  }
  if (parsed?.version !== SCHEDULE_VERSION || !Array.isArray(parsed.items)
    || Object.keys(parsed).some(key => key !== 'version' && key !== 'items')) throw invalid
  const items = scheduleItems(parsed)
  if (items.length !== parsed.items.length || scheduleIds(items).size !== items.reduce((n, item) => n + 1 + item.reminders.length, 0)) throw invalid
  for (const [index, item] of items.entries()) {
    const raw = parsed.items[index]
    // The previous format stored description as note. Permit only lossless conversions.
    if (raw.note !== undefined && raw.description === undefined) {
      raw.description = raw.note
      delete raw.note
    }
    if (raw.reminders === undefined) raw.reminders = []
    if (!isDeepStrictEqual(raw, item)) throw invalid
    if ((item.repeat?.from && !validDate(item.repeat.from)) || (item.repeat?.until && !validDate(item.repeat.until))) throw invalid
    if (!item.repeat && item.start === undefined && item.reminders.some(r => r.minutesBefore !== undefined)) throw invalid
  }
  return items
}

/** @returns the first thing wrong with the given dates and times, if any. */
export function invalidTiming(item: Partial<CalendarItem>): string | undefined {
  for (const date of [item.date, item.endDate]) {
    if (date !== undefined && !validDate(date)) return `The date "${date}" is wrong; write it as YYYY-MM-DD.`
  }
  for (const time of [item.time, item.endTime]) {
    if (time !== undefined && !CLOCK_TIME.test(time)) return `The time "${time}" is wrong; write it as 24-hour HH:MM.`
  }
  return undefined
}

/**
 * The stored times of a one-off item. A DDL with a date but no time is due
 * 23:59; a 日程 with a date but no time is all day; an end date alone ends 23:59.
 */
function timesOf(item: CalendarItem, zone: string): { start?: number; end?: number } {
  if (item.date === undefined) return {}
  const start = zonedToUtc(item.date, item.time ?? (item.kind === '日程' ? '00:00' : '23:59'), zone)
  const endDate = item.endDate ?? (item.endTime !== undefined ? item.date : undefined)
  if (endDate !== undefined) return { start, end: zonedToUtc(endDate, item.endTime ?? '23:59', zone) }
  if (item.time === undefined && item.kind === '日程') return { start, end: zonedToUtc(item.date, '23:59', zone) }
  return { start }
}

/**
 * The repeat of an item, or why it has none it can use. Its date is the first
 * day it may fall on and its end date the last; its time and end time are each
 * time's, an end before the start being on the next day.
 */
function repeatOf(item: CalendarItem, today: string): Repeat | string {
  if (item.endTime !== undefined && item.time === undefined) return 'An end time needs the time it starts too.'
  if (item.endTime !== undefined && item.endTime === item.time) return 'It ends when it starts: give an end time after the start (an earlier one is on the next day).'
  if (item.endDate !== undefined && item.date !== undefined && item.endDate < item.date) return 'Its end date is before its first date.'
  if (item.endDate !== undefined && item.endDate < today) return `It stopped repeating on ${item.endDate}, before today, so nothing was recorded. Check the date and the year.`
  const time = {
    ...(item.time === undefined ? {} : { time: item.time }),
    ...(item.endTime === undefined ? {} : { endTime: item.endTime }),
    ...(item.date === undefined ? {} : { from: item.date }),
    ...(item.endDate === undefined ? {} : { until: item.endDate }),
  }
  if (item.repeat === 'daily') return { rule: { kind: 'daily' }, ...time }
  if (item.repeat === 'weekly' && item.weekdays !== undefined && item.weekdays.length > 0) {
    if (item.weekdays.some(day => !Number.isInteger(day) || day < 1 || day > 7)) return 'weekdays take 1 (Monday) to 7 (Sunday).'
    return { rule: { kind: 'weekly', weekdays: [...new Set(item.weekdays)].sort((a, b) => a - b) }, ...time }
  }
  if (item.date === undefined) return 'A repeating item needs a date, which fixes its weekday or day of the month (daily items excepted).'
  const [year, month, day] = item.date.split('-').map(Number) as [number, number, number]
  if (item.repeat === 'weekly') return { rule: { kind: 'weekly', weekdays: [new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7] }, ...time }
  if (item.repeat === 'monthly') return { rule: { kind: 'monthly', day }, ...time }
  return { rule: { kind: 'yearly', month, day }, ...time }
}

/** @returns a new id for an item or a reminder, not taken in the file. */
function freshId(items: readonly ScheduleItem[], random: () => number): string {
  return newTaskId(scheduleIds(items), random)
}

/** @returns the item's line for the model, title and description: "#a1b2 11/05 周四 14:30 · 日程 · 看牙医 — Description: 带医保卡，二楼 203". */
export function itemLine(item: ScheduleItem, zone: string): string {
  return `#${item.id} ${describeEntry(item, zone)}${item.description === undefined ? '' : ` — Description: ${item.description}`}`
}

/** @returns the instant an item's reminder is meant for, before quiet hours move it; for a repeating item, at that occurrence. */
function momentOf(reminder: Reminder, event: number): number {
  return reminder.minutesBefore === undefined ? reminder.at as number : event - reminder.minutesBefore * MINUTE_MS
}

/** @returns the instants a reminder could be due for, near now: its item's occurrences (or its own instant). */
function eventsOf(item: ScheduleItem, reminder: Reminder, now: number, zone: string, since?: number): number[] {
  if (item.repeat === undefined) return [item.start ?? reminder.at as number]
  const { repeat } = item
  const today = local(now, zone).iso
  const lead = (reminder.minutesBefore ?? 0) * MINUTE_MS
  const days = REPEAT_HORIZON_DAYS + Math.ceil(lead / 86_400_000)
  // Jump close to the event implied by the lead, with room for daily quiet hours and DST.
  const first = since === undefined ? -1 : Math.max(-1, Math.floor((since + lead - now) / 86_400_000) - 2)
  const events: number[] = []
  for (let offset = first; offset <= days; offset += 1) {
    const day = addDays(today, offset)
    if (occursOn(repeat, day)) events.push(zonedToUtc(day, repeat.time ?? '00:00', zone))
  }
  return events
}

/** @returns when a reminder is sent for an event: its moment, or where quiet hours move it unless it goes through them. */
function sendAt(reminder: Reminder, event: number, quiet: QuietSettings, zone: string): number {
  const moment = momentOf(reminder, event)
  return reminder.throughQuiet === true ? moment : remindAt(quiet, event, (event - moment) / MINUTE_MS, zone)
}

/** One reminder whose time has come. */
export interface DueReminder {
  /** What it is remembered by once sent: the reminder and the moment it was meant for. */
  readonly key: string
  readonly intendedAt: number
  /** Delivery time after adjusting for quiet hours. */
  readonly at: number
  readonly item: ScheduleItem
  readonly reminder: Reminder
}

/**
 * The reminders whose time came after one look and up to another.
 * @param items - the schedule.
 * @param quiet - the assistant's quiet hours.
 * @param from - the last look, exclusive.
 * @param now - this look.
 * @param zone - the user's IANA zone.
 * @param sent - whether a key was already sent.
 * @param retries - previously attempted occurrences whose retry minute has arrived.
 * @returns them in time order.
 */
export function dueReminders(items: readonly ScheduleItem[], quiet: QuietSettings, from: number, now: number, zone: string, sent: (key: string) => boolean, retries?: ReadonlySet<string>): DueReminder[] {
  const due: DueReminder[] = []
  // Temporary quiet can merge into daily quiet. Only look back through it while
  // its end could still move an older reminder into this check.
  const until = quiet.tempQuietUntil
  const span = until === undefined ? undefined : quietSpanAt(quiet, until - 1, zone)
  const earliest = span && span.end > from ? Math.min(span.start, from) : from
  const retryIds = retries?.size ? new Set(Array.from(retries, key => key.slice(0, key.lastIndexOf('|')))) : undefined
  for (const item of items) {
    for (const reminder of item.reminders) {
      if (reminder.sentAt !== undefined) continue
      const since = retryIds?.has(reminder.id) ? undefined : reminder.throughQuiet ? from : earliest
      for (const event of eventsOf(item, reminder, now, zone, since)) {
        const intendedAt = momentOf(reminder, event)
        const key = `${reminder.id}|${intendedAt}`
        const retry = retries?.has(key) === true
        // Keep the first attempt's deadline. A failed handoff gets the whole
        // following clock minute so timer jitter cannot eliminate its retry.
        if (reminder.minutesBefore !== undefined && event + MINUTE_MS < now
          && (!retry || Math.floor(now / MINUTE_MS) > Math.floor(event / MINUTE_MS) + 1)) continue
        const at = sendAt(reminder, event, quiet, zone)
        if ((at > from || retry) && at <= now && !sent(key)) due.push({ key, intendedAt, item, reminder, at })
      }
    }
  }
  return due.sort((a, b) => a.at - b.at)
}

/** @returns how a reminder reads to the model: "#r1c2 30 min before (11/05 周四 14:00) · app + WeChat: "…"". */
export function reminderLine(item: ScheduleItem, reminder: Reminder, zone: string): string {
  const when = reminder.minutesBefore === undefined
    ? whenText(reminder.at as number, zone)
    : `${reminder.minutesBefore} min before${item.repeat !== undefined ? ' each time' : item.start === undefined ? '' : ` (${whenText((item.start) - reminder.minutesBefore * MINUTE_MS, zone)})`}`
  const channel = reminder.wechat ? 'app + WeChat' : 'app only'
  const extra = [reminder.throughQuiet === true ? 'through quiet hours' : '', reminder.sentAt === undefined ? '' : `sent ${whenText(reminder.sentAt, zone)}`].filter(Boolean)
  return `#${reminder.id} ${when} · ${channel}${extra.length === 0 ? '' : ` · ${extra.join(' · ')}`}: ${JSON.stringify(reminder.text)}`
}

/**
 * When a reminder will be sent, for a tool's result.
 * @returns a sentence.
 */
function sendSentence(item: ScheduleItem, reminder: Reminder, ctx: ReminderContext): string {
  const channel = reminder.wechat ? 'in the app and on WeChat' : 'in the app only'
  if (item.repeat !== undefined) {
    const next = eventsOf(item, reminder, ctx.now, ctx.zone).map(event => sendAt(reminder, event, ctx.quiet, ctx.zone)).find(at => at > ctx.now)
    return `It will be sent ${reminder.minutesBefore} minutes before each time, ${channel}${next === undefined ? '' : `; next at ${whenText(next, ctx.zone)}`}${reminder.throughQuiet === true ? '' : '. One that falls in quiet hours comes before or after them'}.`
  }
  const event = item.start ?? reminder.at as number
  const moment = momentOf(reminder, event)
  const at = sendAt(reminder, event, ctx.quiet, ctx.zone)
  if (at === moment) return `It will be sent at ${whenText(at, ctx.zone)}, ${channel}.`
  return at > ctx.now
    ? `${whenText(moment, ctx.zone)} falls in quiet hours, so it will be sent at ${whenText(at, ctx.zone)} instead, ${channel}.`
    : `${whenText(moment, ctx.zone)} falls in quiet hours, and moving it before them is too late, so it will not be sent. If they want it then anyway, set through_quiet in a turn where they asked.`
}

/** @returns why a reminder's text cannot be sent as it is, if it cannot. */
function invalidText(text: string): string | undefined {
  if (text === '') return 'A reminder needs its text: what they will read, in their language.'
  if ([...text].length > MAX_REMINDER_TEXT) return `A reminder may be ${MAX_REMINDER_TEXT} characters at most.`
  let open = false
  for (const tag of text.match(/<\/?keep>/gu) ?? []) {
    if ((tag === '<keep>') === open) return 'Every <keep> needs its </keep>, and they do not nest.'
    open = !open
  }
  return open ? 'Every <keep> needs its </keep>, and they do not nest.' : undefined
}

/** @returns the reminder made from the input over an earlier one, or why it cannot be. */
function makeReminder(item: ScheduleItem, input: ReminderInput, ctx: ReminderContext, id: string, base?: Reminder): Reminder | string {
  const givesMinutes = input.minutesBefore !== undefined
  const givesMoment = input.date !== undefined || input.time !== undefined
  if (givesMinutes && givesMoment) return 'Give minutes_before, or date and time, not both.'
  const invalid = invalidTiming(input)
  if (invalid !== undefined) return invalid
  let timing: Pick<Reminder, 'minutesBefore' | 'at'>
  if (givesMinutes) {
    const minutes = input.minutesBefore as number
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_MINUTES_BEFORE) return `minutes_before is a whole number from 0 to ${MAX_MINUTES_BEFORE}.`
    if (item.start === undefined && item.repeat === undefined) return 'This item has no date, so a reminder cannot come before it: give the reminder a date and time.'
    timing = { minutesBefore: minutes }
  } else if (givesMoment) {
    if (item.repeat !== undefined) return 'A repeating item\'s reminder comes before each time: use minutes_before.'
    if (input.date === undefined || input.time === undefined) return 'A reminder at a fixed moment needs both date and time.'
    timing = { at: zonedToUtc(input.date, input.time, ctx.zone) }
  } else if (base !== undefined) {
    timing = base.minutesBefore === undefined ? { at: base.at as number } : { minutesBefore: base.minutesBefore }
  } else {
    return 'Say when it comes: minutes_before, or date and time.'
  }
  const text = (input.text ?? base?.text ?? '').trim()
  const badText = invalidText(text)
  if (badText !== undefined) return badText
  const wechat = input.wechat ?? base?.wechat ?? false
  if (wechat && !ctx.chat && input.wechat === true) return 'WeChat is not connected for them, so a reminder can only show in the app: set wechat false.'
  const throughQuiet = input.throughQuiet ?? base?.throughQuiet === true
  if (input.throughQuiet === true && !ctx.fromUser) return 'through_quiet is only for a moment the user asks for, and no message of theirs is in this turn. Leave it out.'
  const reminder: Reminder = { id, ...timing, text, wechat, ...(throughQuiet ? { throughQuiet: true } : {}) }
  if (item.repeat === undefined && momentOf(reminder, item.start ?? reminder.at as number) <= ctx.now) {
    return `${whenText(momentOf(reminder, item.start ?? reminder.at as number), ctx.zone)} has already passed, so no reminder was set.`
  }
  return reminder
}

/** @returns the item a reference names: its id, or its title (narrowed by a date it falls on), or why none. */
function findItem(items: readonly ScheduleItem[], match: string, on: string | undefined, zone: string): ScheduleItem | string {
  const id = taskIdOf(match)
  const byId = id === undefined ? undefined : items.find(item => item.id === id)
  if (byId !== undefined) return byId
  if (on !== undefined && !validDate(on)) return `The date "${on}" is wrong; write it as YYYY-MM-DD.`
  const found = matching(items, match, item => item.title).filter(item => on === undefined || fallsOn(item, on, zone))
  if (found.length === 1) return found[0] as ScheduleItem
  const listed = (found.length === 0 ? items : found).slice(0, MAX_CANDIDATES).map(item => `- ${itemLine(item, zone)}`)
  if (found.length === 0) return [`Nothing matches "${match}".`, ...(listed.length === 0 ? ['The schedule is empty.'] : ['What is there:', ...listed])].join('\n')
  return [`"${match}" matches ${found.length} items; give its #id:`, ...listed].join('\n')
}

/**
 * Add an item, with the reminders given for it.
 * @param text - the file, undefined when absent.
 * @param item - the new item, in local time.
 * @param reminders - its reminders.
 * @param ctx - the call's time, zone, and channels.
 * @param random - for new ids.
 * @returns the outcome, and the sentences on when each reminder will be sent.
 */
export function addSchedule(text: string | undefined, item: CalendarItem, reminders: readonly ReminderInput[], ctx: ReminderContext, random: () => number = Math.random): ScheduleResult & { readonly sentences?: readonly string[] } {
  const invalid = invalidTiming(item)
  if (invalid !== undefined) return { ok: false, message: invalid }
  const title = oneLine(item.title)
  if (title === '') return { ok: false, message: 'The title is empty.' }
  const items = scheduleForChange(text)
  const replacing = item.replaceId === undefined ? undefined : taskIdOf(item.replaceId)
  if (item.replaceId !== undefined && (!replacing || !items.some(entry => entry.id === replacing))) {
    return { ok: false, message: 'No item has that #id. Check the current schedule. Nothing was changed.' }
  }
  const description = item.description === undefined ? '' : oneLine(item.description)
  if ([...description].length > MAX_DESCRIPTION_CHARS) return { ok: false, message: `A description holds at most ${MAX_DESCRIPTION_CHARS} characters, so nothing was recorded. Keep what matters for the item; longer material goes in a memo or a project.` }
  const base = { id: freshId(items, random), title, kind: item.kind, ...(description === '' ? {} : { description }) }
  let made: ScheduleItem
  if (item.repeat !== undefined) {
    const repeat = repeatOf(item, local(ctx.now, ctx.zone).iso)
    if (typeof repeat === 'string') return { ok: false, message: repeat }
    made = { ...base, repeat, reminders: [] }
  } else {
    if (item.date === undefined && (item.time !== undefined || item.endDate !== undefined || item.endTime !== undefined)) {
      return { ok: false, message: 'A time needs a date too. An item with no date takes no time.' }
    }
    const times = timesOf(item, ctx.zone)
    if (times.start !== undefined && (times.end ?? times.start) < ctx.now) {
      return { ok: false, message: `${item.date} ${item.time ?? ''} has already passed, so nothing was recorded. Check the date and the year.` }
    }
    if (times.start !== undefined && times.end !== undefined && times.end < times.start) return { ok: false, message: 'The end is before the start.' }
    made = { ...base, ...times, reminders: [] }
  }
  const sentences: string[] = []
  const added: Reminder[] = []
  for (const input of reminders) {
    const reminder = makeReminder(made, input, ctx, freshId([...items, { ...made, reminders: added }], random))
    if (typeof reminder === 'string') return { ok: false, message: `Nothing was recorded: a reminder is wrong. ${reminder}` }
    added.push(reminder)
    sentences.push(`Reminder #${reminder.id}: ${sendSentence(made, reminder, ctx)}`)
  }
  made = { ...made, reminders: added }
  return { ok: true, text: writeSchedule([...items.filter(entry => entry.id !== replacing), made]), item: made, sentences }
}

/**
 * Delete an item with its reminders: it is done, cancelled, or about to be added again changed.
 * @param text - the file.
 * @param match - its #id or title.
 * @param on - a local date it falls on, to tell same-named items apart.
 * @param zone - the user's IANA zone.
 * @returns the outcome, with the item as it was.
 */
export function deleteSchedule(text: string | undefined, match: string, on: string | undefined, zone: string): ScheduleResult {
  const items = scheduleForChange(text)
  const found = findItem(items, match, on, zone)
  if (typeof found === 'string') return { ok: false, message: found }
  return { ok: true, text: writeSchedule(items.filter(item => item !== found)), item: found }
}

/** What to do to a reminder. */
export type ReminderEdit =
  | { readonly action: 'add'; readonly schedule: string; readonly on?: string | undefined; readonly input: ReminderInput }
  | { readonly action: 'update'; readonly reminder: string; readonly input: ReminderInput }
  | { readonly action: 'delete'; readonly reminder: string }

/**
 * Add, change, or delete one reminder.
 * @param text - the file.
 * @param edit - which and how.
 * @param ctx - the call's time, zone, and channels.
 * @param random - for a new id.
 * @returns the outcome, with the item and the reminder, and when it will be sent.
 */
export function editReminder(text: string | undefined, edit: ReminderEdit, ctx: ReminderContext, random: () => number = Math.random): ScheduleResult & { readonly sentence?: string } {
  const items = scheduleForChange(text)
  let item: ScheduleItem
  let old: Reminder | undefined
  if (edit.action === 'add') {
    const found = findItem(items, edit.schedule, edit.on, ctx.zone)
    if (typeof found === 'string') return { ok: false, message: found }
    item = found
  } else {
    const id = taskIdOf(edit.reminder)
    const owner = items.find(entry => entry.reminders.some(reminder => reminder.id === id))
    if (owner === undefined) return { ok: false, message: `No reminder is #${edit.reminder.replace(/^#/u, '')}. The schedule view lists every reminder with its #id.` }
    item = owner
    old = owner.reminders.find(reminder => reminder.id === id)
  }
  let reminders: Reminder[]
  let reminder: Reminder | undefined
  if (edit.action === 'delete') {
    reminders = item.reminders.filter(entry => entry !== old)
  } else {
    const made = makeReminder(item, edit.input, ctx, old?.id ?? freshId(items, random), old)
    if (typeof made === 'string') return { ok: false, message: made }
    reminder = made
    reminders = old === undefined ? [...item.reminders, made] : item.reminders.map(entry => (entry === old ? made : entry))
  }
  const changed = { ...item, reminders }
  return {
    ok: true,
    text: writeSchedule(items.map(entry => (entry === item ? changed : entry))),
    item: changed,
    ...(reminder === undefined ? {} : { reminder, sentence: sendSentence(changed, reminder, ctx) }),
    ...(old === undefined || edit.action !== 'delete' ? {} : { reminder: old }),
  }
}

/**
 * Mark reminders that come once as sent.
 * @param text - the file.
 * @param ids - the reminders sent.
 * @param at - when.
 * @returns the new text, or undefined when none of them is there.
 */
export function markSent(text: string | undefined, ids: readonly string[], at: number): string | undefined {
  return markSentItems(scheduleForChange(text), new Set(ids), at)
}

/** A delayed acknowledgement must only apply to the version that entered the queue. */
export function markSentItems(items: readonly ScheduleItem[], ids: ReadonlySet<string>, at: number): string | undefined {
  let changed = false
  const next = items.map((item) => {
    if (item.repeat !== undefined || !item.reminders.some(reminder => ids.has(reminder.id))) return item
    changed = true
    return { ...item, reminders: item.reminders.map(reminder => (ids.has(reminder.id) ? { ...reminder, sentAt: at } : reminder)) }
  })
  return changed ? writeSchedule(next) : undefined
}

/**
 * Remove dated items that ended before the first of last month, and repeating
 * ones that stopped before it, which the task board's calendar no longer shows;
 * their reminders go with them.
 * @param text - the file.
 * @param now - the current instant.
 * @param zone - the user's IANA zone.
 * @returns the new text, or undefined when nothing is over.
 */
export function pruneSchedule(text: string | undefined, now: number, zone: string): string | undefined {
  const items = scheduleForChange(text)
  const { from } = calendarWindow(now, zone)
  const keepFrom = zonedToUtc(from, '00:00', zone)
  const kept = items.filter(item => (item.repeat?.until ?? from) >= from && (item.start === undefined || (item.end ?? item.start) >= keepFrom))
  return kept.length === items.length ? undefined : writeSchedule(kept)
}

/** @returns whether an item is over by now: a one-off one ended, or a repeating one's last time did. */
function passed(item: ScheduleItem, now: number, zone: string): boolean {
  if (item.repeat?.until !== undefined) return occurrenceEnd(item.repeat, item.repeat.until, zone) < now
  return item.start !== undefined && (item.end ?? item.start) < now
}

/**
 * The schedule as the assistant reads it each turn: every item with its #id and
 * its reminders, in the user's time.
 * @param items - the schedule.
 * @param now - the current instant, or the start of today to keep the text the same all day.
 * @param zone - the user's IANA zone.
 * @returns the context's text.
 */
export function scheduleView(items: readonly ScheduleItem[], now: number, zone: string): string {
  const lines = ['# Schedule (in the user\'s time)', '', 'Only the schedule tools change it. Under each item are its reminders: the host sends each at its time, word for word, in the app or on WeChat too; an item with none gets none. Answer schedule questions from this view.']
  const block = (heading: string, list: readonly ScheduleItem[]): void => {
    if (list.length === 0) return
    lines.push('', heading)
    for (const item of list) {
      lines.push(`- ${itemLine(item, zone)}`)
      lines.push(item.reminders.length === 0 ? '  Reminders: none' : `  Reminders:\n${item.reminders.map(reminder => `  - ${reminderLine(item, reminder, zone)}`).join('\n')}`)
    }
  }
  const gone = new Set(items.filter(item => passed(item, now, zone)))
  const ahead = items.filter(item => item.start !== undefined && !gone.has(item))
  block('Repeating:', items.filter(item => item.repeat !== undefined && !gone.has(item)))
  block('From today on:', ahead.slice(0, MAX_VIEW_ITEMS))
  if (ahead.length > MAX_VIEW_ITEMS) lines.push(`(${ahead.length - MAX_VIEW_ITEMS} more later: recall finds them.)`)
  block('To do, with no date:', items.filter(item => item.start === undefined && item.repeat === undefined))
  const over = gone.size
  if (over > 0) lines.push('', `${over} past item${over === 1 ? ' stays' : 's stay'} for the task board's calendar until last month is over; they need nothing from you.`)
  if (items.length === 0) lines.push('', 'Nothing is recorded yet.')
  return lines.join('\n')
}

/**
 * The items of a Markdown `ddl.md` from earlier versions, without its done ones
 * and with no reminders, which it left to the host.
 * @param text - the old file.
 * @param taken - items already in `schedule.json`, whose ids the new ones keep clear of.
 * @param random - for new ids.
 * @returns the items.
 */
export function itemsFromDdl(text: string, taken: readonly ScheduleItem[] = [], random: () => number = Math.random): ScheduleItem[] {
  const items: ScheduleItem[] = []
  for (const entry of parseDdl(text)) {
    if (entry.done === true) continue
    const title = entry.title.endsWith(MUTED_MARK) ? entry.title.slice(0, -MUTED_MARK.length) : entry.title
    if (title.trim() === '') continue
    items.push({
      id: freshId([...taken, ...items], random),
      title,
      kind: entry.kind,
      ...(entry.start === undefined ? {} : { start: entry.start }),
      ...(entry.end === undefined ? {} : { end: entry.end }),
      ...(entry.repeat === undefined ? {} : { repeat: entry.repeat }),
      reminders: [],
    })
  }
  return items
}

/** @returns whether the item falls on a local date. */
function fallsOn(entry: DdlEntry, date: string, zone: string): boolean {
  if (entry.repeat !== undefined) return occursOn(entry.repeat, date)
  if (entry.start === undefined) return false
  return local(entry.start, zone).iso <= date && date <= local(entry.end ?? entry.start, zone).iso
}

/**
 * @param entry - an entry.
 * @param zone - the user's IANA zone.
 * @returns whether it has a clock time a reminder can lead: not all day, and
 * not a date-only deadline stored as 23:59.
 */
export function hasClockTime(entry: DdlEntry, zone: string): boolean {
  if (entry.repeat !== undefined) return entry.repeat.time !== undefined
  if (entry.start === undefined || isAllDay(entry, zone)) return false
  return entry.kind === '日程' || local(entry.start, zone).time !== '23:59'
}
