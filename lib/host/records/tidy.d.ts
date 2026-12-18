/**
 * Keeping the records free of what is over (the user's rule, 2026-12-03). What a
 * date decides, the host deletes by itself once a day: schedule items that ended
 * before the first of last month (the task board's calendar shows the rest, the
 * user's choice, 2026-12-07), completed tasks past their retention period, and
 * list items ticked off over a week ago. Whether the rest
 * still matters takes judgment, so once a day the model is shown what there is,
 * what names only dates that have passed first, and deletes what has expired.
 * @module dsh-assisstant/host/records/tidy
 */
import type { RecordStore } from './store.ts';
/** Each category can complete or retry independently. */
export type RunCleanup = (name: string, clean: () => void) => void;
/**
 * Delete what its date says is over.
 * @param store - the user's records.
 * @param zone - the user's IANA zone.
 * @param now - the current instant.
 * @param completedTaskDays - days to retain completed tasks for this assistant, or zero to keep them.
 * @param run - the heartbeat isolates failures and skips categories already completed today.
 */
export declare function pruneRecords(store: RecordStore, zone: string, now: number, completedTaskDays?: number, run?: RunCleanup): void;
/**
 * @param text - free text.
 * @param written - the day it was written, "YYYY-MM-DD".
 * @param today - the local date.
 * @returns whether it names dates and all of them have passed.
 */
export declare function datesPassed(text: string, written: string, today: string): boolean;
/**
 * What the records hold that only judgment can call over.
 * @param store - the user's records.
 * @param zone - the user's IANA zone.
 * @param now - the current instant.
 * @returns plain text for the model, or undefined when nothing is recorded.
 */
export declare function tidyView(store: RecordStore, zone: string, now: number): string | undefined;
