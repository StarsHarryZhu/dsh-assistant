/**
 * The task board's file, `tasks.md`: the work the assistant conversation hands
 * to workers, kept by that conversation alone (the user's choice, 2026-12-07),
 * and read by the task board. The user reads it, so the format words are
 * Chinese and titles and details are in the user's own words.
 *
 * Line format, one section per status:
 * `- [#a1b2] 标题 · 小帮手 session-… · 更新 2026-12-07T10:05Z`, a done or
 * archived task ending `· 完成 <UTC>` instead, then its details as lines
 * indented by two spaces. The id is the host's, four lowercase letters and
 * digits; the board refers to a task by it.
 * @module dsh-assisstant/shared/tasks
 */
/** Where a task stands. Only the user archives, and only what is done. */
export type TaskStatus = 'todo' | 'working' | 'done' | 'archived';
/** The statuses the assistant conversation may set. */
export declare const MODEL_TASK_STATUSES: readonly ["todo", "working", "done"];
/** One task. */
export interface Task {
    readonly id: string;
    readonly title: string;
    readonly status: TaskStatus;
    /** The worker it was handed to, a session id. */
    readonly worker?: string;
    /** What it is and how it stands, in the user's words; may span lines; empty when none. */
    readonly detail: string;
    /** When it last changed, or for a done or archived task when it was done; epoch ms. */
    readonly at: number;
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
