/**
 * One week of the user's schedule laid out on a time grid, in their zone: seven
 * day columns, a time axis wide enough for every timed item (08:00 to 22:00 at
 * least), the whole-day and many-day items in a row above it, and items that
 * overlap side by side. Pure: the task board's week view and the schedule
 * picture both draw from it. Reminders are not part of the schedule it shows.
 * @module dsh-assisstant/shared/week-layout
 */
import type { DdlEntry } from './ddl.ts';
/** Days in a week. */
export declare const WEEK_DAYS = 7;
/** One day of the week. */
export interface WeekColumn {
    /** "YYYY-MM-DD". */
    readonly iso: string;
    /** "12/12". */
    readonly label: string;
    /** "周六". */
    readonly weekday: string;
    readonly today: boolean;
}
/** A timed item on one day. */
export interface WeekBlock {
    /** Its column. */
    readonly day: number;
    readonly kind: string;
    readonly title: string;
    /** "09:30–10:30", "19:00", or "截止 14:00". */
    readonly label: string;
    /** Minutes after that day's 00:00. */
    readonly start: number;
    readonly end: number;
    /** Side by side with what it overlaps: its place among `lanes`. */
    readonly lane: number;
    readonly lanes: number;
    /** Due at that time, rather than happening then. */
    readonly deadline: boolean;
    readonly past: boolean;
}
/** A whole-day, many-day, or date-only item, in the row above the grid. */
export interface WeekBar {
    /** First and last column it covers in this week. */
    readonly from: number;
    readonly to: number;
    readonly kind: string;
    readonly title: string;
    /** "", "至 12/26", "09:00 – 12/26 18:00", or "截止". */
    readonly label: string;
    readonly past: boolean;
}
/** The week as drawn. */
export interface WeekLayout {
    readonly days: readonly WeekColumn[];
    /** The axis, in whole hours: from its first hour up to its last. */
    readonly startHour: number;
    readonly endHour: number;
    readonly blocks: readonly WeekBlock[];
    readonly bars: readonly WeekBar[];
}
/** @returns the Monday of the week holding a date. */
export declare function weekStart(iso: string): string;
/**
 * Lay out a week.
 * @param entries - the schedule.
 * @param first - its first day, "YYYY-MM-DD": a Monday on the board, today in the picture.
 * @param now - the current instant.
 * @param zone - the user's IANA zone.
 * @returns the layout.
 */
export declare function weekLayout(entries: readonly DdlEntry[], first: string, now: number, zone: string): WeekLayout;
