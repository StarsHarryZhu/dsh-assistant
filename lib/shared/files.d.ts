/**
 * The workspace files both halves read: the host writes them through the record
 * tools, and the task board reads them through the host's workspace file service.
 * Paths are relative to the assistant's workspace.
 * @module dsh-assisstant/shared/files
 */
/** The schedule, with repeating items, undated to-dos, and each item's reminders: kept only by the schedule tools. */
export declare const CALENDAR_FILE = "schedule.json";
/** The Markdown schedule earlier versions wrote, moved into {@link CALENDAR_FILE} once and then renamed. */
export declare const OLD_CALENDAR_FILE = "ddl.md";
/** Pictures the assistant makes for the user, such as the week's schedule: kept a few days. */
export declare const EXPORTS_FOLDER = "exports";
/** What the assistant knows about its user, the time zone among it. */
export declare const PROFILE_FILE = "profile.md";
/** The task board: the work handed to workers, kept by the assistant conversation. */
export declare const TASKS_FILE = "tasks.md";
