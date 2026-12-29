/**
 * Edits of `tasks.json`, the task board: the assistant's (`task_set`), the
 * host's as a task's worker works and ends (`host/task-status.ts`), and the
 * user's from the board (ignore, archive, restore, delete). Pure: text in, text out.
 * The format is `shared/tasks.ts`'s.
 *
 * A finished or failed task is the user's. The host expires completed tasks
 * after the assistant's retention period. Archived tasks stay. Whether a
 * task with a worker is working, done, or failed follows that worker (the
 * user's choice, 2026-12-11); the assistant sets only `todo`.
 * @module dsh-assisstant/host/records/tasks
 */
import type { Task } from '../../shared/tasks.ts';
import type { BoardRequest } from '../../shared/settings.ts';
/** Require a lossless read before any change, including background updates. */
export declare function tasksForChange(text: string | undefined): Task[];
/** Expiry is measured from completion or dismissal. Never rewrite an unchanged board. */
export declare function pruneCompletedTasks(text: string | undefined, days: number, now: number): string | undefined;
/** What the assistant asks of the board. */
export interface TaskEdit {
    readonly action: 'add' | 'change' | 'remove';
    /** The task, by its id ("#a1b2") or title; for change and remove. */
    readonly match?: string | undefined;
    readonly title?: string | undefined;
    readonly detail?: string | undefined;
    /** Back to not started; the other statuses follow the worker. */
    readonly status?: 'todo' | undefined;
    /** The worker's session id; an empty string clears it. */
    readonly worker?: string | undefined;
}
/** Where a worker stands, as the host follows it. */
export interface WorkState {
    readonly status: 'working' | 'done' | 'error';
    /** For a failed worker: why, in the user's language, shown at the end of the task's detail. */
    readonly note?: string;
}
/** How the line the host adds to a failed task's detail starts. */
export declare const ERROR_LINE = "\u9519\u8BEF\uFF1A";
/**
 * A task as its worker's state leaves it: working, done, or failed with the
 * reason as the last line of its detail; an earlier reason goes.
 * @param task - a task that is not archived.
 * @param state - its worker's state.
 * @param now - the current instant.
 * @returns the task.
 */
export declare function followWorker(task: Task, state: WorkState, now: number): Task;
/** What the user asks of the board. */
export type BoardAction = BoardRequest['action'];
/** The outcome: the new text and the task touched, or why not. */
export type TaskResult = {
    readonly ok: true;
    readonly text: string;
    readonly task: Task;
    readonly cut: boolean;
} | {
    readonly ok: false;
    readonly message: string;
};
/**
 * Apply the assistant's edit. A task given a worker follows that worker at once:
 * working, or done or failed when the host has already seen it end.
 * @param text - the file, undefined when absent.
 * @param edit - the edit.
 * @param now - the current instant.
 * @param random - a source of numbers in [0, 1), for a new id.
 * @param stateOf - where a worker stands, when the host has seen it.
 * @returns the outcome.
 */
export declare function editTasks(text: string | undefined, edit: TaskEdit, now: number, random?: () => number, stateOf?: (worker: string) => WorkState | undefined): TaskResult;
/**
 * Apply the user's action from the board.
 * @param text - the file, undefined when absent.
 * @param action - ignore a failure, archive, restore, or delete.
 * @param id - the task's id.
 * @param now - when the user dismissed a failure.
 * @returns the new text, or undefined when there is nothing to do.
 */
export declare function boardAction(text: string | undefined, action: BoardAction, id: string, now?: number): string | undefined;
/** @returns one task as the model reads it: `#a1b2 working "查机票" (worker session-…)`. */
export declare function taskLine(task: Task): string;
/**
 * The board as the model reads it: what is not done yet, and how many are done.
 * @param text - the file, undefined when absent.
 * @returns plain English.
 */
export declare function openTasksText(text: string | undefined): string;
