/**
 * The task board's file, `tasks.md`: the work the assistant hands to workers,
 * and read by the task board. The assistant adds its tasks and names the worker
 * of each; whether a task is working, done, or failed the host follows from
 * that worker (the user's choice, 2026-12-11). The user reads it, so the format words are
 * Chinese and titles and details are in the user's own words.
 *
 * Line format, one section per status:
 * `- [#a1b2] 标题 · 员工 session-… · 更新 2026-12-07T10:05Z`, a done task
 * ending `· 完成 <UTC>` instead, a failed one `· 报错 <UTC>`, and a failure
 * the user dismissed `· 忽视 <UTC>`. Archiving keeps the marker. Details are lines
 * indented by two spaces. The id is the host's, four lowercase letters and
 * digits; the board refers to a task by it.
 * @module dsh-assisstant/shared/tasks
 */
/** Where a task stands. Only the user archives, and only what is done or failed. */
export type TaskStatus = 'todo' | 'working' | 'error' | 'done' | 'archived';
/** The statuses the assistant may set; the others follow the task's worker. */
export declare const MODEL_TASK_STATUSES: readonly ["todo"];
/** One task. */
export interface Task {
    readonly id: string;
    readonly title: string;
    readonly status: TaskStatus;
    /** The worker it was handed to, a session id. */
    readonly worker?: string;
    /** What it is and how it stands, in the user's words; may span lines; empty when none. */
    readonly detail: string;
    /** When it last changed, or for a done, failed, or archived task when it ended; epoch ms. */
    readonly at: number;
    /** For an archived task: it had failed, so restoring it puts it back among the failed. */
    readonly failed?: true;
    /** The user moved a failed task to Done, keeping its detail and worker for reference. */
    readonly ignored?: true;
}
/** The longest detail a task keeps, in characters. */
export declare const MAX_TASK_DETAIL = 600;
/** Each status's section heading, in file order. */
export declare const TASK_SECTIONS: readonly (readonly [TaskStatus, string])[];
/** @returns the text on one line, with the field separator taken out. */
export declare function taskTitle(text: string): string;
/** @returns the detail's lines, trimmed, blank ones dropped, cut to the limit. */
export declare function taskDetail(text: string): string;
/**
 * Parse `tasks.md`.
 * @param text - the file, or undefined when there is none.
 * @returns every well-formed task, in file order; other lines are skipped.
 */
export declare function parseTasks(text: string | undefined): Task[];
/**
 * Remove only expired entries and their indented detail lines from Done.
 * Keep other sections and unrecognized text verbatim during unattended cleanup.
 * @returns the edited text, or undefined when no write is needed.
 */
export declare function pruneCompletedTasks(text: string | undefined, days: number, now: number): string | undefined;
/**
 * Write `tasks.md`: every section, newest first within each.
 * @param tasks - the tasks.
 * @returns the file.
 */
export declare function writeTasks(tasks: readonly Task[]): string;
/**
 * @param taken - the ids in use.
 * @param random - a source of numbers in [0, 1).
 * @returns a new id, four lowercase letters and digits.
 */
export declare function newTaskId(taken: ReadonlySet<string>, random?: () => number): string;
/** @returns the id a reference names ("#a1b2" or "a1b2"), or undefined when it names none. */
export declare function taskIdOf(reference: string): string | undefined;
