/**
 * The workspace files both halves read: the host writes them through the record
 * tools, and the task board reads them through the host's workspace file service.
 * Paths are relative to the assistant's workspace.
 * @module dsh-assisstant/shared/files
 */
/** The schedule, with repeating items: DDLs, events, and project deadlines. */
export declare const CALENDAR_FILE = "ddl.md";
/** What the assistant knows about its user, the time zone among it. */
export declare const PROFILE_FILE = "profile.md";
/** The task board: the work handed to workers, kept by the assistant conversation. */
export declare const TASKS_FILE = "tasks.md";
