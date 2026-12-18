/**
 * `schedule.json`: the user's schedule, repeating items, and undated to-dos, each
 * with the reminders the assistant wrote for it. Pure: text in, items out, and
 * back. Only the schedule tools write it (host/records/calendar.ts); the host
 * reads it for the assistant's context, `/ddl`, the daily brief, and the
 * reminders it sends, and the task board's page for its calendar.
 * @module dsh-assisstant/shared/schedule-store
 */
import type { Repeat } from './ddl.ts';
/** The format's version, written into the file. */
export declare const SCHEDULE_VERSION = 1;
/** The same 30-day bound applies to files and tool arguments. */
export declare const MAX_MINUTES_BEFORE: number;
/** One reminder: sent by the host at its time, word for word. */
export interface Reminder {
    readonly id: string;
    /** Before each time the item starts (its 00:00 when it has no clock time). */
    readonly minutesBefore?: number;
    /** A fixed instant, UTC ms: for an item that does not repeat. */
    readonly at?: number;
    /** What the user reads, in their language. */
    readonly text: string;
    /** Sent on WeChat as well as shown in the app. */
    readonly wechat: boolean;
    /** Sent at its time even inside quiet hours, which only the user can ask for. */
    readonly throughQuiet?: true;
    /** When it was sent, for one that comes once. */
    readonly sentAt?: number;
}
/** One item. Neither `start` nor `repeat`: an undated to-do. */
export interface ScheduleItem {
    readonly id: string;
    readonly title: string;
    /** `日程`, `DDL`, or `项目`. */
    readonly kind: string;
    /** What the short title leaves out: place, people, what to bring. One line. */
    readonly description?: string;
    /** Start (or the only time), UTC ms. */
    readonly start?: number;
    /** End of a span, UTC ms. */
    readonly end?: number;
    readonly repeat?: Repeat;
    readonly reminders: readonly Reminder[];
}
/**
 * Read `schedule.json`.
 * @param text - the file, undefined when absent.
 * @returns every well-formed item, a repeated id read once; anything else is skipped.
 */
export declare function parseSchedule(text: string | undefined): ScheduleItem[];
/** Also used by the host to compare the original JSON to its decoded records before edits. */
export declare function scheduleItems(parsed: unknown): ScheduleItem[];
/**
 * Write `schedule.json`: repeating items, then dated ones by time, then undated to-dos.
 * @param items - the items.
 * @returns the file's text.
 */
export declare function writeSchedule(items: readonly ScheduleItem[]): string;
/** @returns every id the items and their reminders use. */
export declare function scheduleIds(items: readonly ScheduleItem[]): Set<string>;
