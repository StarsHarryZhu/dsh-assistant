/**
 * The task board's calendar: the schedule placed on the days of one month, in
 * the user's zone. One-off items show on every day they span, repeating ones on
 * every day their rule falls on, and nothing shows outside the calendar's window.
 * @module dsh-assisstant/shared/schedule
 */
import type { DdlEntry } from './ddl.ts';
/** One item on one day. */
export interface DayItem {
    /** `DDL`, `日程`, or `项目`. */
    readonly kind: string;
    readonly title: string;
    /** What the title leaves out, when the item has it. */
    readonly description?: string;
    /** Its local `HH:MM` on this day; undefined when it takes the whole day, or goes on from an earlier one. */
    readonly time?: string;
    /** Its local `HH:MM` end, when it starts on this day and ends later the same day. */
    readonly end?: string;
    /** "MM/DD HH:MM" of its end, on its first day, when it ends on another day. */
    readonly until?: string;
    /** Its rule and when it stops ("每周三，12/20 止"), for a repeating item. */
    readonly repeat?: string;
    readonly done: boolean;
    /** Whether it is over: it ended, or on this day fell, before now. */
    readonly past: boolean;
    /** Whether it began on an earlier day. */
    readonly continued: boolean;
}
/** One day of the grid. */
export interface MonthDay {
    /** "YYYY-MM-DD". */
    readonly iso: string;
    readonly day: number;
    /** Whether it belongs to the month shown, not a neighbour filling the first or last week. */
    readonly inMonth: boolean;
    readonly today: boolean;
    readonly items: readonly DayItem[];
}
/** @returns "YYYY-MM" of a month that many months away. */
export declare function addMonths(month: string, months: number): string;
/**
 * Place the schedule on the weeks of one month, Monday first.
 * @param entries - the parsed `ddl.md`.
 * @param month - "YYYY-MM".
 * @param window - the days the calendar may show, `from` inclusive and `to` exclusive.
 * @param now - the current instant.
 * @param zone - the user's IANA zone.
 * @returns the weeks, each of seven days.
 */
export declare function monthGrid(entries: readonly DdlEntry[], month: string, window: {
    readonly from: string;
    readonly to: string;
}, now: number, zone: string): MonthDay[][];
/**
 * @param entries - the parsed `ddl.md`.
 * @returns the items without a date, open ones first.
 */
export declare function undatedItems(entries: readonly DdlEntry[]): DdlEntry[];
