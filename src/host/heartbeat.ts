/**
 * The heartbeat: everything an assistant does on its own, without the host's
 * automation tasks. Checked once a minute per assistant, it wakes the assistant
 * conversation with one note when something is due:
 *
 * - the daily brief at its set time, every day, even when today is free;
 * - a timed item's reminder at its lead time, read from `ddl.md` each time, so a
 *   changed or cancelled item needs nothing kept in step;
 * - a wake-up the model set for itself (`wake_after`);
 * - the heartbeat itself every `heartbeatMinutes`, which reaches the model only
 *   while `heartbeatIdleWake` is on when nothing else is due;
 * - a note the model left itself for that heartbeat (`heartbeat_note`): heartbeats
 *   are numbered, so a plan can be laid out over the coming ones;
 * - once after every start of the app, what was cut off when it closed (see
 *   unfinished.ts);
 * - once a day, with a heartbeat of its own, the tidying of the records (see
 *   records/tidy.ts);
 * - on the user's birthday, when the assistant's birthday greeting is on, once
 *   at the first look from 00:00, with nothing else: the greeting the model
 *   writes from what it knows of them. It is no heartbeat, and neither quiet
 *   hours nor peak hours hold it back, since the user asked for it at midnight.
 *
 * Inside quiet hours nothing fires but a wake-up the user asked to come through
 * them and the one after a start, which puts work back on its way and tells the
 * user nothing; a reply routed to the chat app in them waits in im-robot's outbox
 * until they end. Once a day it also has old files of the chat inbox and expired
 * records removed.
 *
 * WeChat stops taking the assistant's messages about a day after the user's
 * last message there, so shortly before that (or before quiet hours holding
 * that moment) the host itself, without the model, asks them on WeChat to write
 * once more; once per window, and never after it closed.
 * Each assistant's state is a file in the plugin's data folder, so a restart
 * repeats nothing and misses nothing that is still ahead.
 * @module dsh-assisstant/host/heartbeat
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assistantSettings, folderName } from '../shared/settings.ts'
import type { AssistantSettings, Person } from '../shared/settings.ts'
import { CLOCK_TIME, addDays, local, weekdayOf, whenText } from '../shared/time.ts'
import { todayItems } from '../shared/ddl.ts'
import { nudgeAt, quietSpanAt } from './quiet.ts'
import { ASSISTANT_FOLDER, CALENDAR_FILE, PROFILE_FILE } from '../shared/files.ts'
import { parseSchedule } from '../shared/schedule-store.ts'
import { dueReminders } from './records/calendar.ts'
import { BIRTHDAY_FIELD, birthdayOn, parseBirthday, profileField } from './records/profile.ts'
import type { DueReminder } from './records/calendar.ts'
import type { ScheduleLike } from './types.ts'
import { startLines } from './unfinished.ts'
import type { StartReport } from './unfinished.ts'
import { SYSTEM_PREFIX } from './watchdog.ts'
import { SILENT_REPLY } from '../shared/silent.ts'

/**
 * Remove a session's automation tasks, which earlier versions used for reminders and the heartbeat replaces.
 * Each change is made as that session, so its own agent is not told about it.
 * @param schedule - the host's schedule service.
 * @param sessionId - the assistant conversation.
 */
export async function clearAutomationTasks(schedule: ScheduleLike, sessionId: string): Promise<void> {
  await schedule.stopSessionTasks?.(sessionId)
  const left = (await schedule.catalog()).filter(task => task.target?.kind !== undefined && task.target.sessionId === sessionId)
  for (const task of left) await schedule.edit({ id: task.id, action: 'delete' }, sessionId)
}

/** A time the model asked to be woken. */
export interface WakeRequest {
  readonly id: string
  /** Epoch milliseconds. */
  readonly at: number
  readonly reason: string
  /** The user asked for exactly this moment, so quiet hours do not hold it back. */
  readonly throughQuiet: boolean
  /** Work that can wait: DeepSeek's peak hours hold it back as well. */
  readonly offPeak?: boolean
}

/** A note the model left itself for a later heartbeat. */
export interface BeatNote {
  readonly id: string
  /** The number of the heartbeat it comes with. */
  readonly beat: number
  readonly text: string
}

/** What is kept about one assistant between ticks and restarts. */
interface HeartbeatState {
  /** Up to when reminders have been looked at. */
  lastCheckedAt?: number
  lastBeatAt?: number
  /** The local date of the latest daily brief. */
  briefDate?: string
  /** The local date the chat inbox and the records were last cleared of what is over. */
  prunedDate?: string
  /** The local date the model was last asked to tidy the records. */
  tidiedDate?: string
  /** The close of the chat reply window the user was last asked to keep open. */
  nudgedFor?: number
  /** Reminders already sent: reminder id and the moment it was for → that moment. */
  reminded: Record<string, number>
  /** The schedule moved from `ddl.md`, and the model is still to be told. */
  migrated?: true
  /** The local year of the latest birthday greeting. */
  birthdayYear?: number
  wakes: WakeRequest[]
  /** The number of the latest heartbeat. */
  beats: number
  notes: BeatNote[]
}

/** What the heartbeat needs from the plugin. */
export interface HeartbeatDeps {
  now(): number
  people(): readonly Person[]
  /** The user's IANA zone. */
  zoneFor(person: Person): string
  /** A file's text, undefined when absent. */
  read(path: string): string | undefined
  /** Whether the assistant conversation is running a turn. */
  running(sessionId: string): boolean
  /** Whether a chat app is connected and switched on for this assistant. */
  chatConnected(person: Person): boolean
  /**
   * Send a note into the assistant conversation.
   * @param reachQuiet - quiet hours are on, and the turn may reach the user in them.
   */
  sendNote(sessionId: string, text: string, reachQuiet: boolean): void
  /** Send reminders whose time has come, word for word, without the model: in the app, and on WeChat for those that say so. */
  remind?(person: Person, sessionId: string, due: readonly DueReminder[]): void
  /** Make the assistant folder where it is missing; called first on every look, so one deleted by accident comes back within a minute. */
  prepare?(person: Person): void
  /** Move a Markdown schedule from earlier versions into `schedule.json`; true when it did now. */
  migrate?(person: Person): boolean
  /** Remove the assistant's old chat inbox files and the records that are over; called once a day. */
  prune?(person: Person): void
  /** What the records hold, for the model to tidy; undefined when nothing is recorded. */
  tidy?(person: Person): string | undefined
  /** What this assistant is still to be told after a start of the app; undefined when nothing. */
  start?(person: Person): StartReport | undefined
  /** The assistant has been told. */
  startTold?(person: Person): void
  /** When the chat app stops taking the assistant's messages, while one is connected and that is known. */
  chatWindow?(person: Person): number | undefined
  /** Send text straight to the chat app, without the model; throws when it cannot. */
  sendChat?(person: Person, text: string): void
  /** Whether DeepSeek's peak hours hold back work that can wait at this instant. */
  inPeak?(at: number): boolean
  warn(message: string): void
  /** The folder of the state files. */
  directory: string
}

const MINUTE_MS = 60_000

/** A tick can run a little early; a beat that is this close counts as due. */
const BEAT_TOLERANCE_MS = 5000

/** How long a sent reminder is remembered after the moment it was for. */
const REMINDED_KEEP_MS = 86_400_000

/** Most wake-ups one assistant may have waiting. */
export const MAX_WAKES = 50

/** Most notes for later heartbeats one assistant may have waiting. */
export const MAX_NOTES = 50

/** The furthest heartbeat a note may be for, counted from now. */
export const MAX_NOTE_BEATS = 500

/** For how many days the tidying waits for an off-peak heartbeat before it comes with any. */
const TIDY_PATIENCE_DAYS = 2

/** What the user reads on WeChat shortly before it stops taking the assistant's messages: in their language. */
export const WINDOW_NUDGE = '快一天没在微信里聊了。微信规定超过一天没说话，我就没法先给你发消息。回我一句就好，之后的提醒和日程才能照常发过来。'

/** What one note says. */
export interface NoteParts {
  readonly now: number
  readonly zone: string
  /** The heartbeat's number; undefined between two heartbeats, as for the wake-up after a start or one through quiet hours. */
  readonly beat?: number | undefined
  /** When the next heartbeat comes, or undefined when they are off. */
  readonly nextBeat: number | undefined
  /** Set for the daily brief: today's labels, empty when today is free. */
  readonly brief?: readonly string[] | undefined
  /** Set once after the schedule moved from `ddl.md`: the usual reminder lead, in minutes. */
  readonly migrated?: number | undefined
  readonly wakes: readonly WakeRequest[]
  /** What the model left itself for this heartbeat. */
  readonly notes?: readonly string[] | undefined
  /** What a start of the app left to tell. */
  readonly start?: StartReport | undefined
  /** What the records hold, when they are to be tidied now. */
  readonly tidy?: string | undefined
  /** Whether a chat app is connected. */
  readonly chat: boolean
  /** Whether quiet hours are on now, which only a wake-up the user asked for and the one after a start come through. */
  readonly inQuiet: boolean
}

/**
 * The note that wakes an assistant. In English: only the model reads it.
 * @param parts - what is due.
 * @returns the system note.
 */
export function heartbeatText(parts: NoteParts): string {
  const { iso, time } = local(parts.now, parts.zone)
  const next = parts.nextBeat === undefined ? 'Heartbeats are off.' : `Next heartbeat around ${whenText(parts.nextBeat, parts.zone)}.`
  const lines = [`${SYSTEM_PREFIX} ${parts.beat === undefined ? 'Wake-up.' : `Heartbeat ${parts.beat}.`} Local time ${iso} ${weekdayOf(iso)} ${time} (${parts.zone}). ${next}`]
  const notes = parts.notes ?? []
  const due = parts.brief !== undefined || parts.wakes.length > 0 || parts.migrated !== undefined
    || notes.length > 0 || parts.start !== undefined || parts.tidy !== undefined
  if (parts.start !== undefined) {
    lines.push('', ...startLines(parts.start, parts.zone, SILENT_REPLY))
    if (parts.inQuiet) lines.push('It is quiet hours now: put the work back on its way and tell them nothing yet. What they need to hear waits until quiet hours end, with `wake_after` when nothing else will bring it up.')
  }
  if (parts.brief !== undefined) {
    if (parts.brief.length === 0) {
      lines.push('', 'Daily brief: nothing is planned for today. Say so in one short, warm sentence.')
    } else {
      lines.push('', 'Daily brief: their plans for today, in their local time. Remind them in one or two warm, plain sentences of what they have to do, the most pressing first, without listing every detail.', ...parts.brief.map(item => `- ${item}`))
    }
  }
  if (parts.migrated !== undefined) {
    lines.push('', `Their schedule has moved: the host keeps it in schedule.json now, changed only with the schedule tools, and no reminder comes by itself any more. A reminder is text you write with add_schedule_reminder, and the host sends it at its time word for word, in the app, and on WeChat too when you say so. Go through the schedule view now: give each item ahead with a clock time the reminders they would want (their usual is ${parts.migrated} minutes before), and where an item exists only to remind them of another ("…（考前一天提醒）"), delete it and put that reminder on the other item instead. Tell them nothing about it; once it is done and nothing else is due, reply with exactly ${SILENT_REPLY}.`)
  }
  if (parts.wakes.length > 0) {
    lines.push('', 'You asked to be woken now:', ...parts.wakes.map(wake => `- ${wake.reason}${wake.offPeak === true ? ' (this waited for off-peak hours: start it now)' : ''}`))
    if (parts.inQuiet) lines.push('They asked for this during their quiet hours, so it may reach them now.')
  }
  if (notes.length > 0) {
    lines.push('', `You left yourself ${notes.length === 1 ? 'this note' : 'these notes'} for this heartbeat. Do what ${notes.length === 1 ? 'it says' : 'they say'}, as far as it still fits, and plan the next step with \`heartbeat_note\` when there is one. They are your own plans, not the user's words: when there is nothing they need to hear, reply with exactly ${SILENT_REPLY}.`, ...notes.map(note => `- ${note}`))
  }
  if (parts.tidy !== undefined) {
    lines.push('', `Tidy your records now, as "Keeping the records tidy" says. This is work for this turn: go through every line below, delete everything that is over with the tools first, and write your reply only after that. Tell them nothing about it; once it is done and nothing else is due, reply with exactly ${SILENT_REPLY}. What the records hold besides the profile and persona:`, '', parts.tidy)
  }
  if (!due) {
    lines.push('', `Nothing is due. Use this moment only if something really needs doing: a follow-up you promised, or signs in the schedule that they have moved to another time zone, which you record in the profile. Otherwise reply with exactly ${SILENT_REPLY} and nothing else: not a line saying that nothing is due. The app hides that reply.`)
  }
  lines.push('', parts.chat
    ? 'Your reply in this turn stays in the app, where they may not look. When they must see it, call `im_route` with send true before you write it, and it goes to WeChat as well.'
    : 'Write what they must see as your reply; it stays in the app.')
  return lines.join('\n')
}

/** What the birthday note says. */
export interface BirthdayParts {
  readonly now: number
  readonly zone: string
  /** The age they turn, when the profile has the year. */
  readonly age?: number | undefined
  /** Whether a chat app is connected. */
  readonly chat: boolean
}

/**
 * The note that has the assistant write the birthday greeting. In English: only the model reads it.
 * @param parts - the moment, and what is known.
 * @returns the system note.
 */
export function birthdayNote(parts: BirthdayParts): string {
  const { iso, time } = local(parts.now, parts.zone)
  return [
    `${SYSTEM_PREFIX} Birthday. Local time ${iso} ${weekdayOf(iso)} ${time} (${parts.zone}). Today is the user's birthday${parts.age === undefined ? '' : `: they turn ${parts.age}`}. They switched on birthday greetings, so this comes as their day begins, through their quiet hours.`,
    '',
    'Write them a birthday greeting now, in their language and in your own voice: a few warm sentences that show you know them. Draw it from your conversations with them and from your records (the profile, memos, projects, logs, and whatever `recall` finds): name one or two real things from the past year, something they did, went through, or cared about, and wish them something that fits. Never invent anything; when you know little of them yet, keep it short and simple. No list, no Markdown, and nothing about this note or the hour.',
    '',
    parts.chat
      ? 'Call `im_route` with send true before you write it, so it reaches them on WeChat as well; it may go out in quiet hours, since they asked for it.'
      : 'Write it as your reply; it stays in the app, where they will find it.',
  ].join('\n')
}

/** @returns a state read from anything, keeping only what is well formed. */
function readState(value: unknown): HeartbeatState {
  const record = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
  const number = (field: unknown): number | undefined => (typeof field === 'number' && Number.isFinite(field) ? field : undefined)
  const lastCheckedAt = number(record.lastCheckedAt)
  const lastBeatAt = number(record.lastBeatAt)
  const reminded = record.reminded !== null && typeof record.reminded === 'object' ? record.reminded as Record<string, number> : {}
  const wakes = (Array.isArray(record.wakes) ? record.wakes as WakeRequest[] : [])
    .filter(wake => typeof wake?.id === 'string' && typeof wake.at === 'number' && typeof wake.reason === 'string')
    .map(wake => ({ id: wake.id, at: wake.at, reason: wake.reason, throughQuiet: wake.throughQuiet === true, ...wake.offPeak === true ? { offPeak: true } : {} }))
  const notes = (Array.isArray(record.notes) ? record.notes as BeatNote[] : [])
    .filter(note => typeof note?.id === 'string' && Number.isInteger(note.beat) && typeof note.text === 'string')
    .map(note => ({ id: note.id, beat: note.beat, text: note.text }))
  return {
    ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
    ...(lastBeatAt === undefined ? {} : { lastBeatAt }),
    ...(typeof record.briefDate === 'string' ? { briefDate: record.briefDate } : {}),
    ...(typeof record.prunedDate === 'string' ? { prunedDate: record.prunedDate } : {}),
    ...(typeof record.tidiedDate === 'string' ? { tidiedDate: record.tidiedDate } : {}),
    ...(number(record.nudgedFor) === undefined ? {} : { nudgedFor: number(record.nudgedFor) }),
    ...(record.migrated === true ? { migrated: true } : {}),
    ...(Number.isInteger(record.birthdayYear) ? { birthdayYear: record.birthdayYear as number } : {}),
    reminded,
    wakes,
    beats: number(record.beats) ?? 0,
    notes,
  }
}

/** Decides, per assistant and per minute, whether to wake it. */
export class Heartbeat {
  private readonly states = new Map<string, HeartbeatState>()

  constructor(private readonly deps: HeartbeatDeps) {}

  private pathOf(personId: string): string {
    return join(this.deps.directory, `${folderName(personId)}.json`)
  }

  private stateOf(personId: string): HeartbeatState {
    const known = this.states.get(personId)
    if (known !== undefined) return known
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.pathOf(personId), 'utf8'))
    } catch {
      // No file yet, or one nobody can read: start over.
    }
    const state = readState(parsed)
    this.states.set(personId, state)
    return state
  }

  private save(personId: string): void {
    try {
      mkdirSync(this.deps.directory, { recursive: true })
      const target = this.pathOf(personId)
      const temporary = `${target}.tmp`
      writeFileSync(temporary, `${JSON.stringify(this.stateOf(personId), null, 2)}\n`)
      renameSync(temporary, target)
    } catch (error) {
      this.deps.warn(`could not store the heartbeat of ${personId}: ${String(error)}`)
    }
  }

  /** @returns the wake-ups an assistant has waiting, soonest first. */
  wakes(personId: string): readonly WakeRequest[] {
    return [...this.stateOf(personId).wakes].sort((a, b) => a.at - b.at)
  }

  /**
   * Add a wake-up.
   * @returns the new wake-up, or undefined when too many are waiting.
   */
  addWake(personId: string, wake: Omit<WakeRequest, 'id'>): WakeRequest | undefined {
    const state = this.stateOf(personId)
    if (state.wakes.length >= MAX_WAKES) return undefined
    const added = { id: randomUUID(), ...wake }
    state.wakes.push(added)
    this.save(personId)
    return added
  }

  /** @returns the notes an assistant left itself for later heartbeats, soonest first. */
  notes(personId: string): readonly BeatNote[] {
    return [...this.stateOf(personId).notes].sort((a, b) => a.beat - b.beat)
  }

  /**
   * Leave a note for a later heartbeat.
   * @param person - the assistant.
   * @param after - for which one: 1 is the next.
   * @param text - the note.
   * @returns the heartbeat's number and about when it comes (undefined while heartbeats are off), or undefined when too many are waiting.
   */
  addNote(person: Person, after: number, text: string): { beat: number; at: number | undefined } | undefined {
    const state = this.stateOf(person.id)
    if (state.notes.length >= MAX_NOTES) return undefined
    const beat = state.beats + after
    state.notes.push({ id: randomUUID(), beat, text })
    this.save(person.id)
    const settings = assistantSettings(person)
    const zone = this.deps.zoneFor(person)
    let at = this.nextBeat(settings, state.lastBeatAt ?? this.deps.now(), zone, this.deps.now())
    for (let step = 1; step < after && at !== undefined; step += 1) at = this.nextBeat(settings, at, zone)
    return { beat, at }
  }

  /**
   * Remove the wake-ups and heartbeat notes that contain the words.
   * @returns what those removed said.
   */
  cancelWakes(personId: string, match: string): string[] {
    const state = this.stateOf(personId)
    const words = match.trim().toLowerCase()
    const wakes = state.wakes.filter(wake => wake.reason.toLowerCase().includes(words))
    const notes = state.notes.filter(note => note.text.toLowerCase().includes(words))
    if (wakes.length === 0 && notes.length === 0) return []
    state.wakes = state.wakes.filter(wake => !wakes.includes(wake))
    state.notes = state.notes.filter(note => !notes.includes(note))
    this.save(personId)
    return [...wakes.map(wake => wake.reason), ...notes.map(note => note.text)]
  }

  /** Forget a removed assistant. */
  forget(personId: string): void {
    this.states.delete(personId)
    try {
      rmSync(this.pathOf(personId), { force: true })
    } catch (error) {
      this.deps.warn(`could not remove the heartbeat of ${personId}: ${String(error)}`)
    }
  }

  /**
   * Check every assistant; call this once a minute.
   * @returns the session ids woken.
   */
  tick(): string[] {
    const woken: string[] = []
    for (const person of this.deps.people()) {
      if (person.sessionId === undefined || person.cwd === undefined) continue
      if (this.tickOne(person, person.sessionId, person.cwd)) woken.push(person.sessionId)
    }
    return woken
  }

  private tickOne(person: Person, sessionId: string, cwd: string): boolean {
    const now = this.deps.now()
    const settings = assistantSettings(person)
    const zone = this.deps.zoneFor(person)
    const state = this.stateOf(person.id)
    const today = local(now, zone)

    try {
      this.deps.prepare?.(person)
    } catch (error) {
      this.deps.warn(`could not make the assistant folder of ${person.name}: ${String(error)}`)
    }
    if (this.migrate(person)) {
      state.migrated = true
      this.save(person.id)
    }

    if (state.lastCheckedAt === undefined) {
      // A new assistant, or the first run of this version: nothing is owed for the time before it.
      state.lastCheckedAt = now
      state.lastBeatAt = now
      if (briefPassed(settings, today.time)) state.briefDate = today.iso
      this.save(person.id)
      return false
    }

    if (state.prunedDate !== today.iso && this.deps.prune !== undefined) {
      state.prunedDate = today.iso
      this.save(person.id)
      try {
        this.deps.prune(person)
      } catch (error) {
        this.deps.warn(`could not clear what is over of ${person.name}: ${String(error)}`)
      }
    }

    const quiet = quietSpanAt(settings, now, zone) !== undefined
    if (!quiet) this.nudgeIfClosing(person, settings, state, now, zone)
    if (this.deps.running(sessionId)) return false

    // Reminders need no model: they go out alone, and whatever else is due waits for the next minute.
    const items = parseSchedule(this.deps.read(join(cwd, ASSISTANT_FOLDER, CALENDAR_FILE)))
    const reminders = dueReminders(items, settings, state.lastCheckedAt, now, zone, key => key in state.reminded)
    if (reminders.length > 0 && this.deps.remind !== undefined) {
      for (const reminder of reminders) state.reminded[reminder.key] = Number(reminder.key.split('|')[1])
      this.saveQuietly(person.id, state, now)
      this.deps.remind(person, sessionId, reminders)
      return true
    }

    // The birthday greeting comes alone, as soon as the day has begun: the user asked for it at midnight, so quiet hours
    // and peak hours do not hold it, and whatever else is due waits for the next minute.
    const birthday = settings.birthdayGreeting ? this.birthdayToday(person, cwd, today.iso, state) : undefined
    if (birthday !== undefined) {
      state.birthdayYear = Number(today.iso.slice(0, 4))
      this.saveQuietly(person.id, state, now)
      this.deps.sendNote(sessionId, birthdayNote({ now, zone, age: birthday.age, chat: this.deps.chatConnected(person) }), quiet)
      return true
    }

    // A wake-up for work that can wait waits out a peak, as everything but the user's own does with quiet hours.
    const peak = this.deps.inPeak?.(now) === true
    const wakes = state.wakes.filter(wake => wake.at <= now && (!quiet || wake.throughQuiet) && !(peak && wake.offPeak === true))
    const start = this.deps.start?.(person)
    if (quiet && wakes.length === 0 && start === undefined) return false

    const brief = !quiet && briefPassed(settings, today.time) && state.briefDate !== today.iso
      ? todayItems(items, new Date(now), zone)
      : undefined
    const migrated = !quiet && state.migrated === true
    const beatDue = !quiet && settings.heartbeatMinutes > 0
      && now - (state.lastBeatAt ?? 0) >= settings.heartbeatMinutes * MINUTE_MS - BEAT_TOLERANCE_MS

    if (!quiet) state.lastCheckedAt = now
    const due = brief !== undefined || migrated || wakes.length > 0
    // A wake-up through quiet hours is no heartbeat: the plans laid for one wait for the day.
    const beat = beatDue || (due && !quiet) ? state.beats + 1 : undefined
    if (beat !== undefined) state.beats = beat
    if (due || beatDue) state.lastBeatAt = now
    const notes = beat === undefined ? [] : state.notes.filter(note => note.beat <= beat)
    // Tidying goes with a quiet moment, not with what the user is about to read, unless nothing else ever comes.
    const tidyFits = !quiet && state.tidiedDate !== today.iso
      && (settings.heartbeatMinutes > 0 ? !due && (beatDue || start !== undefined) : due || start !== undefined)
      && (!peak || state.tidiedDate === undefined || state.tidiedDate < addDays(today.iso, -TIDY_PATIENCE_DAYS))
    const tidy = tidyFits ? this.tidyView(person) : undefined
    if (tidyFits) state.tidiedDate = today.iso
    if (!due && notes.length === 0 && start === undefined && tidy === undefined && !(beatDue && settings.heartbeatIdleWake)) {
      this.saveQuietly(person.id, state, now)
      return false
    }

    if (brief !== undefined) state.briefDate = today.iso
    if (migrated) delete state.migrated
    state.wakes = state.wakes.filter(wake => !wakes.includes(wake))
    state.notes = state.notes.filter(note => !notes.includes(note))
    this.saveQuietly(person.id, state, now)
    if (start !== undefined) this.deps.startTold?.(person)
    this.deps.sendNote(sessionId, heartbeatText({
      now,
      zone,
      beat,
      nextBeat: this.nextBeat(settings, state.lastBeatAt ?? now, zone, now),
      brief,
      ...(migrated ? { migrated: settings.reminderLeadMinutes } : {}),
      wakes,
      notes: notes.map(note => note.text),
      start,
      tidy,
      chat: this.deps.chatConnected(person),
      inQuiet: quiet,
    }), quiet && wakes.length > 0)
    return true
  }

  /** @returns the age turned today (none without a year) when today is the user's birthday and they have had no greeting this year yet. */
  private birthdayToday(person: Person, cwd: string, iso: string, state: HeartbeatState): { age?: number } | undefined {
    const year = Number(iso.slice(0, 4))
    if (state.birthdayYear === year) return undefined
    let value: string | undefined
    try {
      value = profileField(this.deps.read(join(cwd, ASSISTANT_FOLDER, PROFILE_FILE)), BIRTHDAY_FIELD)
    } catch (error) {
      this.deps.warn(`could not read the profile of ${person.name}: ${String(error)}`)
      return undefined
    }
    const birthday = value === undefined ? undefined : parseBirthday(value, year)
    if (birthday === undefined) return undefined
    const on = birthdayOn(birthday, iso)
    return on === false ? undefined : on
  }

  /** @returns whether the schedule moved from `ddl.md` now; a failure is logged and tried again next minute. */
  private migrate(person: Person): boolean {
    try {
      return this.deps.migrate?.(person) === true
    } catch (error) {
      this.deps.warn(`could not move the schedule of ${person.name}: ${String(error)}`)
      return false
    }
  }

  /** @returns what the records hold for the model to tidy, or nothing when they are empty or cannot be read. */
  private tidyView(person: Person): string | undefined {
    try {
      return this.deps.tidy?.(person)
    } catch (error) {
      this.deps.warn(`could not read the records of ${person.name}: ${String(error)}`)
      return undefined
    }
  }

  /**
   * Ask the user on the chat app to write once more when it is about to stop
   * taking the assistant's messages: once per window, from its moment until it
   * closes, and only outside quiet hours (the caller checks those).
   */
  private nudgeIfClosing(person: Person, settings: AssistantSettings, state: HeartbeatState, now: number, zone: string): void {
    if (this.deps.chatWindow === undefined || this.deps.sendChat === undefined) return
    let closesAt: number | undefined
    try {
      closesAt = this.deps.chatWindow(person)
    } catch (error) {
      this.deps.warn(`could not read ${person.name}'s WeChat window: ${String(error)}`)
      return
    }
    if (closesAt === undefined || closesAt <= now || state.nudgedFor === closesAt) return
    if (now < nudgeAt(settings, closesAt, zone)) return
    state.nudgedFor = closesAt
    this.save(person.id)
    try {
      this.deps.sendChat(person, WINDOW_NUDGE)
    } catch (error) {
      this.deps.warn(`could not ask ${person.name}'s user to write on WeChat: ${String(error)}`)
    }
  }

  /** Store the state, forgetting reminders of events long past. */
  private saveQuietly(personId: string, state: HeartbeatState, now: number): void {
    for (const [key, event] of Object.entries(state.reminded)) {
      if (event + REMINDED_KEEP_MS < now) delete state.reminded[key]
    }
    this.save(personId)
  }

  /** @returns when the heartbeat after one at `last` fires, not before `from`: after quiet hours when it falls inside them. */
  private nextBeat(settings: AssistantSettings, last: number, zone: string, from = last): number | undefined {
    if (settings.heartbeatMinutes <= 0) return undefined
    const next = Math.max(last + settings.heartbeatMinutes * MINUTE_MS, from)
    return quietSpanAt(settings, next, zone)?.end ?? next
  }

}

/** @returns whether today's brief time has come, when a brief is set at all. */
function briefPassed(settings: AssistantSettings, time: string): boolean {
  const target = settings.dailyBriefTime.trim()
  return CLOCK_TIME.test(target) && time >= target
}
