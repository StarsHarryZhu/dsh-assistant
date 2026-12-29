/**
 * Versioned task board shared by the host and the conversation views.
 * The assistant supplies the wording and worker. The host follows that
 * worker's lifecycle and stores timestamps as UTC epoch milliseconds.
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
/** Keep the user's wording on one line. */
export declare function taskTitle(text: string): string;
/** @returns the detail's lines, trimmed, blank ones dropped, cut to the limit. */
export declare function taskDetail(text: string): string;
/** A missing file starts empty. An invalid or newer file must never be overwritten. */
export declare function decodeTasks(text: string | undefined): Task[] | undefined;
/** Display-only callers can still render the conversation when the file is damaged. */
export declare function parseTasks(text: string | undefined): Task[];
export declare function writeTasks(tasks: readonly Task[]): string;
/**
 * @param taken - the ids in use.
 * @param random - a source of numbers in [0, 1).
 * @returns a new id, four lowercase letters and digits.
 */
export declare function newTaskId(taken: ReadonlySet<string>, random?: () => number): string;
/** @returns the id a reference names ("#a1b2" or "a1b2"), or undefined when it names none. */
export declare function taskIdOf(reference: string): string | undefined;
