/**
 * Edits of `schedule.json` behind the schedule tools: local dates and times come
 * in, UTC instants go out, and each item carries the reminders the assistant
 * wrote. Pure: text in, text out. Also what is due to be sent, the view the
 * assistant reads, what is over, and the move from the Markdown `ddl.md`.
 * @module dsh-assisstant/host/records/calendar
 */
import type { DdlEntry, RepeatRule } from '../../shared/ddl.ts';
import type { Reminder, ScheduleItem } from '../../shared/schedule-store.ts';
import type { QuietSettings } from '../quiet.ts';
/** The longest reminder text, in characters. */
export declare const MAX_REMINDER_TEXT = 1000;
/** The longest an item's description may be, in characters. */
export declare const MAX_DESCRIPTION_CHARS = 500;
export type RepeatName = RepeatRule['kind'];
/** A new item, in the user's local time. */
export interface CalendarItem {
    /** Atomic delete-and-add, keyed by the original item id. */
    readonly replaceId?: string;
    readonly title: string;
    readonly kind: string;
    readonly description?: string | undefined;
    readonly date?: string | undefined;
    readonly time?: string | undefined;
    readonly endDate?: string | undefined;
    readonly endTime?: string | undefined;
    readonly repeat?: RepeatName | undefined;
    /** ISO weekdays of a weekly repeat; defaults to the weekday of `date`. */
    readonly weekdays?: readonly number[] | undefined;
}
/** A reminder as a tool gives it, in the user's local time. Omitted fields keep an edited reminder's values. */
export interface ReminderInput {
    readonly minutesBefore?: number | undefined;
    readonly date?: string | undefined;
    readonly time?: string | undefined;
    readonly text?: string | undefined;
    readonly wechat?: boolean | undefined;
    readonly throughQuiet?: boolean | undefined;
}
/** What a reminder's checks need to know of the call. */
export interface ReminderContext {
    readonly now: number;
    readonly zone: string;
    /** Whether WeChat can take it now. */
    readonly chat: boolean;
    /** Whether the call's turn holds a message from the user, which alone can ask for quiet hours. */
    readonly fromUser: boolean;
    readonly quiet: QuietSettings;
}
/** The outcome: the new text and the item touched, or why not. */
export type ScheduleResult = {
    readonly ok: true;
    readonly text: string;
    readonly item: ScheduleItem;
    readonly reminder?: Reminder;
} | {
    readonly ok: false;
    readonly message: string;
};
/** Readers can skip broken entries for display. Writers must account for every field and id. */
export declare function scheduleForChange(text: string | undefined): ScheduleItem[];
/** @returns the first thing wrong with the given dates and times, if any. */
export declare function invalidTiming(item: Partial<CalendarItem>): string | undefined;
/** @returns the item's line for the model, title and description: "#a1b2 11/05 周四 14:30 · 日程 · 看牙医 — Description: 带医保卡，二楼 203". */
export declare function itemLine(item: ScheduleItem, zone: string): string;
/** One reminder whose time has come. */
export interface DueReminder {
    /** What it is remembered by once sent: the reminder and the moment it was meant for. */
    readonly key: string;
    readonly intendedAt: number;
    /** Delivery time after adjusting for quiet hours. */
    readonly at: number;
    readonly item: ScheduleItem;
    readonly reminder: Reminder;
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
export declare function dueReminders(items: readonly ScheduleItem[], quiet: QuietSettings, from: number, now: number, zone: string, sent: (key: string) => boolean, retries?: ReadonlySet<string>): DueReminder[];
/** @returns how a reminder reads to the model: "#r1c2 30 min before (11/05 周四 14:00) · app + WeChat: "…"". */
export declare function reminderLine(item: ScheduleItem, reminder: Reminder, zone: string): string;
/**
 * Add an item, with the reminders given for it.
 * @param text - the file, undefined when absent.
 * @param item - the new item, in local time.
 * @param reminders - its reminders.
 * @param ctx - the call's time, zone, and channels.
 * @param random - for new ids.
 * @returns the outcome, and the sentences on when each reminder will be sent.
 */
export declare function addSchedule(text: string | undefined, item: CalendarItem, reminders: readonly ReminderInput[], ctx: ReminderContext, random?: () => number): ScheduleResult & {
    readonly sentences?: readonly string[];
};
/**
 * Delete an item with its reminders: it is done, cancelled, or about to be added again changed.
 * @param text - the file.
 * @param match - its #id or title.
 * @param on - a local date it falls on, to tell same-named items apart.
 * @param zone - the user's IANA zone.
 * @returns the outcome, with the item as it was.
 */
export declare function deleteSchedule(text: string | undefined, match: string, on: string | undefined, zone: string): ScheduleResult;
/** What to do to a reminder. */
export type ReminderEdit = {
    readonly action: 'add';
    readonly schedule: string;
    readonly on?: string | undefined;
    readonly input: ReminderInput;
} | {
    readonly action: 'update';
    readonly reminder: string;
    readonly input: ReminderInput;
} | {
    readonly action: 'delete';
    readonly reminder: string;
};
/**
 * Add, change, or delete one reminder.
 * @param text - the file.
 * @param edit - which and how.
 * @param ctx - the call's time, zone, and channels.
 * @param random - for a new id.
 * @returns the outcome, with the item and the reminder, and when it will be sent.
 */
export declare function editReminder(text: string | undefined, edit: ReminderEdit, ctx: ReminderContext, random?: () => number): ScheduleResult & {
    readonly sentence?: string;
};
/**
 * Mark reminders that come once as sent.
 * @param text - the file.
 * @param ids - the reminders sent.
 * @param at - when.
 * @returns the new text, or undefined when none of them is there.
 */
export declare function markSent(text: string | undefined, ids: readonly string[], at: number): string | undefined;
/** A delayed acknowledgement must only apply to the version that entered the queue. */
export declare function markSentItems(items: readonly ScheduleItem[], ids: ReadonlySet<string>, at: number): string | undefined;
/**
 * Remove dated items that ended before the first of last month, and repeating
 * ones that stopped before it, which the task board's calendar no longer shows;
 * their reminders go with them.
 * @param text - the file.
 * @param now - the current instant.
 * @param zone - the user's IANA zone.
 * @returns the new text, or undefined when nothing is over.
 */
export declare function pruneSchedule(text: string | undefined, now: number, zone: string): string | undefined;
/**
 * The schedule as the assistant reads it each turn: every item with its #id and
 * its reminders, in the user's time.
 * @param items - the schedule.
 * @param now - the current instant, or the start of today to keep the text the same all day.
 * @param zone - the user's IANA zone.
 * @returns the context's text.
 */
export declare function scheduleView(items: readonly ScheduleItem[], now: number, zone: string): string;
/**
 * The items of a Markdown `ddl.md` from earlier versions, without its done ones
 * and with no reminders, which it left to the host.
 * @param text - the old file.
 * @param taken - items already in `schedule.json`, whose ids the new ones keep clear of.
 * @param random - for new ids.
 * @returns the items.
 */
export declare function itemsFromDdl(text: string, taken?: readonly ScheduleItem[], random?: () => number): ScheduleItem[];
/**
 * @param entry - an entry.
 * @param zone - the user's IANA zone.
 * @returns whether it has a clock time a reminder can lead: not all day, and
 * not a date-only deadline stored as 23:59.
 */
export declare function hasClockTime(entry: DdlEntry, zone: string): boolean;
